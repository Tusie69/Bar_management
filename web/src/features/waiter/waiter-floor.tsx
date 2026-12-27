/**
 * Module Phục vụ 1 — sơ đồ bàn của ca hiện tại.
 *
 * Dùng LẠI `FloorCanvas` của Lễ tân, không sao chép nó. Sơ đồ là thứ nhân viên
 * đã học vị trí từng ô; hai bản vẽ song song sẽ lệch nhau ngay lần đầu có ai
 * kê lại bàn, và lúc đó không ai biết bản nào đúng.
 *
 * `hideGuestNames` được bật, nhưng nó KHÔNG phải chốt bảo mật: phép chiếu của
 * Phục vụ không mang tên khách, nên không có gì để ẩn. Cờ này chỉ để canvas
 * không vẽ một ô trống ở chỗ đáng ra có nhãn tên.
 *
 * Phục vụ chỉ xem ca hiện tại: không lịch chọn ngày, không timeline đặt bàn
 * tương lai, không danh sách booking, không Bàn chờ, không nút tạo booking hay
 * mở Walk-in. Những thứ đó không có ở đây vì chúng không được mount, không
 * phải vì chúng bị ẩn bằng CSS.
 */
import type { ComponentProps } from "react"
import { FloorCanvas, type FloorCellTone } from "@/features/floor/floor-canvas"
import type { FloorGroup, FloorTableState, TableView, ZoneView } from "@/domain/models"

export interface WaiterFloorProps extends Pick<
  Extract<ComponentProps<typeof FloorCanvas>, { readOnly?: false }>,
  "tableDrag" | "onTableDoubleTap" | "tableAcceptsDoubleTap" | "onTableSweep" | "flashIds" | "removedIds" | "standing"
> {
  tables: TableView[]
  zones: ZoneView[]
  states: Map<number, FloorTableState>
  groups: FloorGroup[]
  now: Date
  selectedIds: number[]
  onTableClick: (tableId: number) => void
  /**
   * Trượt sơ đồ cho bàn vừa chọn nằm giữa phần còn thấy khi cửa sổ bàn mở. Đang chọn nhiều bàn (ghép, đổi) thì
   * tắt: sơ đồ trượt ngay dưới ngón tay sẽ làm bàn đang rê tới bị sót.
   */
  followSelection: boolean
  /** Sáu trạng thái lượt khách; xem `waiter-phase.ts`. */
  cellTones?: ReadonlyMap<number, FloorCellTone>
  className?: string
}

export function WaiterFloor({
  tables,
  zones,
  states,
  groups,
  now,
  selectedIds,
  onTableClick,
  followSelection,
  cellTones,
  className,
  ...actions
}: WaiterFloorProps) {
  return (
    <FloorCanvas
      {...actions}
      mode="live"
      tables={tables}
      zones={zones}
      states={states}
      groups={groups}
      now={now}
      selectedIds={selectedIds}
      onTableClick={onTableClick}
      cellTones={cellTones}
      hideGuestNames
      // Khoá camera và luôn fit cả sơ đồ: Phục vụ cầm điện thoại một tay, không
      // có nhịp nào để pan/zoom giữa lúc đang nhận món.
      mobileShell
      preserveWidthFit={followSelection}
      className={className}
      ariaLabel="Sơ đồ bàn ca hiện tại"
    />
  )
}
