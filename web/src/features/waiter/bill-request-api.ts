/**
 * 26/12/2026 — Phục vụ báo Thu ngân rằng một bàn muốn trả tiền.
 *
 * Phần gọi máy chủ và phần quyết định nói gì với nhân viên nằm ở đây; nút bấm ở `bill-request-control.tsx`.
 */
import type { VisitBottleStatus } from "@/features/bottle-events/bottle-event-api"
import { requireHttp } from "@/features/waiter-menu/waiter-order-api"
import { isApiError } from "@/services"

/** `changed: false` là đã có người báo trước; máy chủ giữ tên và giờ của người đó. */
export async function requestVisitBill(visitId: number): Promise<{ changed: boolean }> {
  const { changed } = await requireHttp().put<{ changed?: boolean }>(`/waiter/visits/${visitId}/bill-request`, {})
  return { changed: changed !== false }
}

export async function withdrawVisitBill(visitId: number): Promise<void> {
  await requireHttp().delete(`/waiter/visits/${visitId}/bill-request`)
}

export interface BillRequestDeps {
  /** Gửi nốt đơn đang chờ của bàn; `false` khi còn đơn chưa xuống quầy. */
  settled(visitId: number): Promise<boolean>
  request(visitId: number): Promise<{ changed: boolean }>
  withdraw(visitId: number): Promise<void>
  /** Tải lại những màn đang hiện báo; xong mới trả lời, để nút không nhấp nháy về trạng thái cũ. */
  refresh(): Promise<unknown>
  showUndo(message: string, opts?: { onUndo?: () => void }): void
  showError(title: string, description?: string): void
}

export type BillRequestResult =
  { kind: "requested" } | { kind: "short"; status: VisitBottleStatus } | { kind: "failed" }

/** Máy chủ đã trả lời và từ chối, khác với mất mạng hay máy chủ lỗi: thử lại ngay cũng vẫn vậy. */
const refusal = (error: unknown) =>
  isApiError(error) && error.status >= 400 && error.status < 500 ? error.message : undefined

function reportFailure(deps: BillRequestDeps, what: string, error: unknown): void {
  const reason = refusal(error)
  deps.showError(reason ? what : `${what}. Thử lại`, reason)
}

export async function sendBillRequest(
  deps: BillRequestDeps,
  { visitId, place, onAccepted }: { visitId: number; place: string; onAccepted?: () => void },
): Promise<BillRequestResult> {
  // Báo trước rồi đơn mới tới sau thì máy chủ lại bỏ báo, và khách nhận hóa đơn thiếu món.
  if (!(await deps.settled(visitId))) {
    deps.showError("Chưa báo được Thu ngân", "Bàn này còn đơn chưa gửi xong. Xử lý dòng báo đỏ trước.")
    return { kind: "failed" }
  }
  try {
    const { changed } = await deps.request(visitId)
    if (changed) deps.showUndo(`Đã báo Thu ngân: ${place}`, { onUndo: () => void undoBillRequest(deps, visitId) })
    else deps.showUndo(`${place} đã được báo trước rồi`)
    onAccepted?.()
  } catch (error) {
    if (isApiError(error) && error.code === "BOTTLE_MINIMUM_NOT_MET") {
      return { kind: "short", status: error.details as unknown as VisitBottleStatus }
    }
    reportFailure(deps, "Chưa báo được Thu ngân", error)
    // Bị từ chối nghĩa là bàn đã khác với thứ máy này đang vẽ.
    if (refusal(error)) await deps.refresh()
    return { kind: "failed" }
  }
  await deps.refresh()
  return { kind: "requested" }
}

/** Bỏ báo, từ nút Hoàn tác hoặc nút Bỏ báo. `false` khi không bỏ được. */
export async function undoBillRequest(deps: BillRequestDeps, visitId: number): Promise<boolean> {
  try {
    await deps.withdraw(visitId)
  } catch (error) {
    reportFailure(deps, "Chưa bỏ báo được", error)
    return false
  }
  await deps.refresh()
  return true
}
