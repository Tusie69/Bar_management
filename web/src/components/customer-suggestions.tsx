import { LoaderCircle, UserRoundCheck } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { localPhone, suggestionQuery } from "@/domain/customer-suggestion"
import type { CustomerSuggestion } from "@/domain/models"
import { reportError } from "@/hooks/use-action"
import { useCustomerSuggestions } from "@/hooks/use-data"
import { fmtBusinessDate, businessDateOf } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useCan } from "@/state/session"

/** Chờ ngừng gõ rồi mới hỏi máy chủ. */
const TYPING_PAUSE_MS = 300

/**
 * Đầu việc 108 (chốt 21/12/2026): gợi ý khách cũ của quán ngay dưới ô tên/SĐT của form đặt bàn, chạm để điền.
 *
 * Danh sách chỉ có 3 số cuối. Số đầy đủ chỉ tải khi đã chạm một khách và tài khoản có `customer.phone.reveal`;
 * không có quyền đó thì chỉ điền tên. Vai không được tra cứu khách thì không thấy gì.
 */
export function CustomerSuggestions({
  name,
  phone,
  onPick,
  className,
}: {
  name: string
  phone: string
  /** Trường vắng = hồ sơ không có, form giữ nguyên ô đó. */
  onPick: (guest: { name?: string; phone?: string }) => void
  className?: string
}) {
  const canLookup = useCan("customer.directory.lookup")
  const canReveal = useCan("customer.phone.reveal")
  const query = canLookup ? suggestionQuery(name, phone) : null
  const [settled, setSettled] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [query])
  /** Từ khoá của lần chọn vừa rồi: điền xong thì không gợi ý lại chính khách đó. */
  const [pickedQuery, setPickedQuery] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const ready = query !== null && query === settled && query !== pickedQuery
  const items = useCustomerSuggestions(ready ? query : null).data ?? []
  if (!ready || !items.length) return null

  const fill = (guest: { name?: string; phone?: string }) => {
    setPickedQuery(suggestionQuery(guest.name ?? name, guest.phone ?? phone))
    onPick(guest)
  }
  const pick = async (item: CustomerSuggestion) => {
    if (!item.phoneLast3 || !canReveal) {
      fill({ ...(item.name ? { name: item.name } : {}) })
      if (item.phoneLast3) toast.info("Đã điền tên. Tài khoản này không xem được số đầy đủ, hãy nhập số nếu cần.")
      return
    }
    setBusyId(item.id)
    try {
      const guest = await api.getCustomerForBooking(item.id)
      fill({
        ...(guest.name ? { name: guest.name } : {}),
        ...(guest.phoneNumber ? { phone: localPhone(guest.phoneNumber) } : {}),
      })
    } catch (error) {
      reportError(error)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      role="group"
      aria-label="Khách cũ của quán"
      data-testid="customer-suggestions"
      className={cn("flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface-1", className)}
    >
      <span className="px-3 pt-2 pb-1 text-xs text-tx-2">Khách cũ, chạm để điền</span>
      <ul className="m-0 max-h-56 list-none divide-y divide-border overflow-y-auto p-0">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              disabled={busyId !== null}
              // Giữ con trỏ ở ô đang gõ: bàn phím điện thoại đóng lại sẽ đẩy danh sách đi trước khi kịp chạm.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void pick(item)}
              className="flex min-h-11 w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-surface-2 disabled:opacity-60"
            >
              {busyId === item.id ? (
                <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <UserRoundCheck className="size-4 shrink-0 text-primary-ink" aria-hidden />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-tx-1">
                  {item.name ?? "Khách chưa cho tên"}
                  {item.isShareholder ? <span title="Khách cổ đông"> 💎</span> : null}
                </span>
                <span className="tnum block text-xs text-tx-2">
                  {item.visitCount
                    ? `Đã đến ${item.visitCount} lần${
                        item.lastVisitAt ? `, gần nhất ${fmtBusinessDate(businessDateOf(item.lastVisitAt), "short")}` : ""
                      }`
                    : "Chưa đến lần nào"}
                </span>
              </span>
              {item.phoneLast3 ? <span className="tnum shrink-0 text-sm text-tx-2">•••{item.phoneLast3}</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
