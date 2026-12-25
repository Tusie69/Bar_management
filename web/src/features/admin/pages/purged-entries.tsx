/**
 * Q42 — booking và lượt khách đã xóa hẳn, chỉ hiện trong Nhật ký. Mọi màn khác vẫn không biết gì về chúng.
 * SĐT chỉ hiện ba số cuối; xem đủ số cần quyền mở số và được ghi lại ngay trong danh sách này.
 */
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RevealPhone } from "@/components/reveal-phone"
import { RESERVATION_STATUS_LABEL } from "@/domain/enums"
import { fmtBusinessDate } from "@/lib/time"
import { api } from "@/services"
import type { PurgedEntryView } from "@/services/contracts"
import { fmtAuditTime } from "../audit-format"

const KIND_LABEL = { BOOKING: "Booking", WALK_IN: "Walk-in", SOCIAL: "Khách Social" } as const

export function PurgedEntries({ from, to }: { from: string; to: string }) {
  const client = useQueryClient()
  const pages = useInfiniteQuery({
    queryKey: ["admin", "purged-entries", from, to],
    queryFn: ({ pageParam }) =>
      api.listPurgedEntries({
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(pageParam ? { before: pageParam } : {}),
      }),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
  })
  const entries = pages.data?.pages.flatMap((page) => page.entries) ?? []
  const reveal = async (id: number, reason: string) => {
    const phone = await api.revealPurgedPhone(id, reason)
    void client.invalidateQueries({ queryKey: ["admin", "purged-entries"] })
    void client.invalidateQueries({ queryKey: ["admin", "audit"] })
    return phone
  }
  return (
    <section data-adm-reveal className="adm-card min-w-0 p-4 sm:p-5">
      <h2 className="adm-h2">Booking đã xóa hẳn</h2>
      <p className="adm-supporting mt-0.5 break-words text-[var(--adm-text-muted)]">
        Chỉ hiện ở đây, không vào sơ đồ, danh sách, báo cáo hay text Zalo. Không khôi phục được.
      </p>
      {pages.isPending ? (
        <p role="status" className="adm-body mt-4">
          Đang tải…
        </p>
      ) : pages.isError ? (
        <div role="alert" className="mt-4 grid justify-items-start gap-2">
          <p className="adm-error">Không tải được danh sách booking đã xóa hẳn.</p>
          <Button type="button" variant="outline" className="h-11" onClick={() => void pages.refetch()}>
            Thử lại
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <p className="adm-body mt-4 text-[var(--adm-text-muted)]">Không có booking nào bị xóa hẳn trong khoảng này.</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {entries.map((entry) => (
            <PurgedEntryCard key={entry.id} entry={entry} onReveal={(reason) => reveal(entry.id, reason)} />
          ))}
        </ul>
      )}
      {pages.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          className="mt-3 h-11"
          disabled={pages.isFetchingNextPage}
          onClick={() => void pages.fetchNextPage()}
        >
          Xem cũ hơn
        </Button>
      ) : null}
    </section>
  )
}

export function PurgedEntryCard({
  entry,
  onReveal,
}: {
  entry: PurgedEntryView
  onReveal: (reason: string) => Promise<string>
}) {
  const fact = (label: string, value: string | null) =>
    value ? (
      <div className="min-w-0">
        <dt className="adm-caption text-[var(--adm-text-muted)]">{label}</dt>
        <dd className="adm-body break-words">{value}</dd>
      </div>
    ) : null
  const status = entry.status as keyof typeof RESERVATION_STATUS_LABEL | null
  return (
    <li className="grid gap-3 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{KIND_LABEL[entry.kind]}</Badge>
        <strong className="adm-body min-w-0 flex-1 font-medium break-words">
          {entry.guestName ?? "Khách không tên"}
        </strong>
        <span className="adm-caption text-[var(--adm-text-muted)]">
          {entry.purgedBy} xóa lúc {fmtAuditTime(entry.purgedAt)}
        </span>
      </div>
      <RevealPhone customerId={null} last3={entry.phoneLast3} reveal={onReveal} />
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-4">
        {fact("Mã", entry.reservationId ? `Booking #${entry.reservationId}` : `Lượt #${entry.visitId}`)}
        {fact("Ngày của ca", fmtBusinessDate(entry.businessDate, "short"))}
        {fact("Giờ hẹn", entry.expectedAt && fmtAuditTime(entry.expectedAt).slice(0, -3))}
        {fact("Giờ vào bàn", entry.arrivedAt && fmtAuditTime(entry.arrivedAt).slice(0, -3))}
        {fact("Bàn", entry.tableCodes.join(" + "))}
        {fact("Phiên", entry.sessionNo === null ? null : String(entry.sessionNo))}
        {fact("Số khách", entry.partySize === null ? null : String(entry.partySize))}
        {fact("Trạng thái lúc xóa", status && (RESERVATION_STATUS_LABEL[status] ?? status))}
        {fact("Nguồn", entry.source)}
        {fact("Người nhập", entry.createdBy)}
        {fact("Nhập lúc", entry.createdAt && fmtAuditTime(entry.createdAt))}
        {fact("Ghi chú", entry.note)}
      </dl>
      <div>
        <p className="adm-label">Ai đã mở SĐT</p>
        {entry.phoneAccess.length ? (
          <ul className="mt-1 grid gap-1">
            {entry.phoneAccess.map((access, index) => (
              <li key={`${access.at}:${index}`} className="adm-supporting break-words">
                {fmtAuditTime(access.at)}, {access.actor}: {access.actionLabel}
                {access.afterPurge ? " (sau khi đã xóa)" : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="adm-supporting">Chưa ai mở số.</p>
        )}
      </div>
    </li>
  )
}
