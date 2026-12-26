/**
 * Làm mới dữ liệu sau thao tác và khi máy khác đổi sơ đồ (P2-06).
 *
 * Máy chủ trả `X-Change-Seq` cho thao tác ghi, cùng thước đo với tín hiệu trực tiếp. Lần làm mới bắt đầu sau khi thao
 * tác đã lưu thì đã đọc được mọi thay đổi tới số đó, nên tín hiệu mang số đó hoặc nhỏ hơn không cần làm mới lại. Số lớn
 * hơn là thay đổi của người khác và luôn được làm mới.
 */
import type { QueryClient } from "@tanstack/react-query"

/** Gộp các tín hiệu tới sát nhau; không dời hạn, nên máy khác thấy thay đổi chậm nhất sau bấy nhiêu. */
const SIGNAL_DELAY_MS = 400

export function createLiveRefresh() {
  let ownSeq = -1
  let coveredSeq = -1
  let pendingSeq = -1
  let timer: ReturnType<typeof setTimeout> | null = null

  /**
   * Text xuất tải sẵn không theo các lần làm mới chung: đó là truy vấn nặng nhất và bấm Xuất luôn lấy bản mới.
   */
  const refreshAll = (qc: QueryClient): Promise<void> => {
    coveredSeq = Math.max(coveredSeq, ownSeq)
    return qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "booking-export" })
  }

  return {
    refreshAll,
    noteOwnChange(seq: number): void {
      if (Number.isSafeInteger(seq)) ownSeq = Math.max(ownSeq, seq)
    },
    onSignal(qc: QueryClient, seq: number): void {
      pendingSeq = Math.max(pendingSeq, seq)
      timer ??= setTimeout(() => {
        timer = null
        const seen = pendingSeq
        pendingSeq = -1
        if (seen > coveredSeq) void refreshAll(qc)
      }, SIGNAL_DELAY_MS)
    },
    cancel(): void {
      if (timer !== null) clearTimeout(timer)
      timer = null
      pendingSeq = -1
    },
  }
}

export const liveRefresh = createLiveRefresh()
export const refreshAll = liveRefresh.refreshAll
