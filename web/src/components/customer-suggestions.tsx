import { Link2, UserRoundCheck, X } from "lucide-react"
import { useEffect, useState } from "react"
import { suggestionQuery } from "@/domain/customer-suggestion"
import type { CustomerSuggestion } from "@/domain/models"
import type { CustomerLink } from "@/hooks/use-customer-link"
import { useCustomerSuggestions } from "@/hooks/use-data"
import { fmtBusinessDate, businessDateOf } from "@/lib/time"
import { cn } from "@/lib/utils"
import { useCan } from "@/state/session"

/** Chờ ngừng gõ rồi mới hỏi máy chủ. */
const TYPING_PAUSE_MS = 300

/** Khách cũ của quán khớp hai ô đang gõ. Rỗng khi chưa đủ chữ để tra, đang gõ, hoặc vai không được tra cứu. */
export function useSuggestedCustomers(name: string, phone: string): { items: CustomerSuggestion[]; searched: boolean } {
  const canLookup = useCan("customer.directory.lookup")
  const query = canLookup ? suggestionQuery(name, phone) : null
  const [settled, setSettled] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [query])
  const ready = query !== null && query === settled
  const result = useCustomerSuggestions(ready ? query : null)
  return ready ? { items: result.data ?? [], searched: result.isSuccess } : { items: [], searched: false }
}

export const visitCountText = (customer: Pick<CustomerSuggestion, "visitCount" | "lastVisitAt">): string =>
  customer.visitCount
    ? `Đã đến ${customer.visitCount} lần${
        customer.lastVisitAt ? `, gần nhất ${fmtBusinessDate(businessDateOf(customer.lastVisitAt), "short")}` : ""
      }`
    : "Chưa đến lần nào"

/**
 * Gợi ý khách cũ dưới ô tên/SĐT của mọi form nhận khách. Chạm là GẮN lượt này vào đúng hồ sơ đó (27/12/2026), chạm lại
 * để bỏ. Danh sách và khách đã gắn chỉ có 3 số cuối; không mở số đầy đủ.
 */
export function CustomerSuggestions({
  name,
  phone,
  link,
  className,
}: {
  name: string
  phone: string
  link: CustomerLink
  className?: string
}) {
  const { items } = useSuggestedCustomers(name, phone)
  if (link.linked) return <LinkedCustomer customer={link.linked} onUnlink={link.unlink} className={className} />
  if (!items.length) return null
  return (
    <CustomerPickList items={items} onPick={link.link} title="Khách cũ, chạm để gắn" className={className} />
  )
}

export function CustomerPickList({
  items,
  onPick,
  title,
  disabled = false,
  className,
}: {
  items: readonly CustomerSuggestion[]
  onPick: (customer: CustomerSuggestion) => void
  title: string
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label="Khách cũ của quán"
      data-testid="customer-suggestions"
      className={cn("flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface-1", className)}
    >
      <span className="px-3 pt-2 pb-1 text-xs text-tx-2">{title}</span>
      <ul className="m-0 max-h-56 list-none divide-y divide-border overflow-y-auto p-0">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              disabled={disabled}
              // Giữ con trỏ ở ô đang gõ: bàn phím điện thoại đóng lại sẽ đẩy danh sách đi trước khi kịp chạm.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(item)}
              className="flex min-h-11 w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-surface-2 disabled:opacity-60"
            >
              <UserRoundCheck className="size-4 shrink-0 text-primary-ink" aria-hidden />
              <CustomerLine customer={item} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CustomerLine({ customer }: { customer: CustomerSuggestion }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-tx-1">
          {customer.name ?? "Khách chưa cho tên"}
          {customer.isShareholder ? <span title="Khách cổ đông"> 💎</span> : null}
        </span>
        <span className="tnum block text-xs text-tx-2">{visitCountText(customer)}</span>
      </span>
      <span className="tnum shrink-0 text-sm text-tx-2">
        {customer.phoneLast3 ? `•••${customer.phoneLast3}` : "Chưa có số"}
      </span>
    </>
  )
}

function LinkedCustomer({
  customer,
  onUnlink,
  className,
}: {
  customer: CustomerSuggestion
  onUnlink: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      aria-pressed
      aria-label={`Đã gắn ${customer.name ?? "khách cũ"}, chạm để bỏ`}
      data-testid="linked-customer"
      onClick={onUnlink}
      className={cn(
        "flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl border border-primary bg-primary-tint px-3 py-1.5 text-left",
        className,
      )}
    >
      <Link2 className="size-4 shrink-0 text-primary-ink" aria-hidden />
      <CustomerLine customer={customer} />
      <X className="size-4 shrink-0 text-tx-2" aria-hidden />
    </button>
  )
}
