import type { TableLiveState, TableView } from "@/domain/models"
import { useAction } from "@/hooks/use-action"
import { api } from "@/services"

export type SpareDecision = { action: "mark" | "unmark"; allowed: boolean; reason?: string }

export function spareDecision(input: {
  table: TableView
  state: TableLiveState
  hasClaim: boolean
  inGroup: boolean
  canConfigure: boolean
}): SpareDecision {
  const action = input.table.isSpare ? "unmark" : "mark"
  if (!input.canConfigure) return { action, allowed: false, reason: "Bạn không có quyền quản lý bàn sơ cua." }
  if (input.inGroup) return { action, allowed: false, reason: "Bàn đang thuộc nhóm ghép. Vui lòng tách nhóm trước." }
  /**
   * Feedback 04/12/2026 (a Hưng): "bàn 21 bấm thả Sơ cua thì chưa chuyển thành bàn thường được".
   *
   * Bàn vừa `is_spare` vừa `OUT_OF_SERVICE` hiển thị là `oos`, và nút vẫn cho bấm "Bỏ sơ cua".
   * Lệnh chạy thành công, cờ sơ cua mất — nhưng bàn vẫn ngưng phục vụ, vì trạng thái
   * `OUT_OF_SERVICE` đứng trước mọi nhánh khác khi suy ra trạng thái hiển thị. Nhìn từ sơ đồ thì
   * đúng là "bấm xong không đổi gì".
   *
   * Nên chặn tại đây và nói đúng việc cần làm, thay vì để lệnh chạy mà kết quả không như mong đợi.
   * Cố ý **không** tự động mở lại bàn: "Ngưng phục vụ" là quyết định có lý do và có nhật ký riêng.
   */
  if (input.table.status === "OUT_OF_SERVICE" || input.state === "oos") {
    return {
      action,
      allowed: false,
      reason: "Bàn đang ngưng phục vụ. Mở lại phục vụ trước thì bàn mới thành bàn thường.",
    }
  }
  if (input.hasClaim || !["free", "spare"].includes(input.state)) {
    return { action, allowed: false, reason: "Không thể đổi sơ cua khi bàn có booking, khách hoặc đang được giữ." }
  }
  return { action, allowed: true }
}

export function useSpareToggle(): { toggle: (table: TableView) => Promise<boolean>; pending: boolean } {
  const { run, pending } = useAction()
  return {
    toggle: async (table) =>
      !!(await run(() =>
        api.setTableStatus(table.id, table.version, {
          isSpare: !table.isSpare,
          reason: "Nhân viên cập nhật cờ bàn sơ cua.",
        }),
      )),
    pending,
  }
}
