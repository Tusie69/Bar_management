/**
 * 13/12/2026 — vùng kéo-để-huỷ: hộp xác nhận sau khi thả bàn vào khung danh sách khách quầy bar.
 *
 * - Booking: "Hủy booking?" có chọn lý do, y như nút Hủy booking trong chi tiết bàn.
 * - Khách đang ngồi không qua hộp này: Trả bàn chạy ngay, có nút Hoàn tác (mở lại lượt khách).
 */
import { ConfirmAction } from "@/components/dialogs"
import { PurgeEntryButton } from "@/components/purge-entry"
import { CANCEL_REASONS, type ReservationCloseReason } from "@/domain/enums"
import type { ClaimView } from "@/domain/models"
import { useAction } from "@/hooks/use-action"
import type { BusinessDate } from "@/lib/time"
import { api } from "@/services"

export type DropCancelRequest = { kind: "cancelBooking"; claim: ClaimView } | null

export function DropCancelDialog({
  request,
  onClose,
  label,
  businessDate,
}: {
  request: DropCancelRequest
  onClose: () => void
  label: (tableId: number) => string
  /** Ngày kinh doanh của sơ đồ đang mở. */
  businessDate: BusinessDate | undefined
}) {
  const { run } = useAction()
  const claim = request?.claim
  const tables = claim ? claim.tableIds.map(label).join(" + ") : ""
  return (
    <>
      <ConfirmAction
        open={request?.kind === "cancelBooking"}
        onOpenChange={(open) => (open ? undefined : onClose())}
        // 17/12/2026: gọn trong một màn, không mô tả — chỉ cảnh báo huỷ booking bàn nào.
        title={tables ? `Hủy booking bàn ${tables}?` : "Hủy booking?"}
        compact
        confirmLabel="Hủy booking"
        reasons={CANCEL_REASONS}
        requireNoteFor="OTHER"
        secondary={
          claim?.reservationId ? (
            <PurgeEntryButton
              target={{ kind: "booking", id: claim.reservationId, version: claim.version }}
              businessDate={businessDate}
              onPurged={onClose}
            />
          ) : null
        }
        onConfirm={async (reason, note) => {
          if (!claim?.reservationId) return
          const r = await run(() =>
            api.cancelReservation(claim.reservationId!, claim.version, reason as ReservationCloseReason, note),
          )
          if (r) onClose()
        }}
      />
    </>
  )
}
