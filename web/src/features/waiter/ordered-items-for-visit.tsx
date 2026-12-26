/**
 * Module Phục vụ 1 (v1.1) — "Món đã gọi" và nút "+" trên bảng thao tác bàn.
 *
 * Thay cho nút "Xem đơn đã gọi": thứ Phục vụ cần khi mở một bàn là danh sách
 * món đang có trên bàn, không phải một nút dẫn sang màn khác rồi quay lại.
 *
 * Hai luật quan trọng hơn vẻ ngoài:
 *
 * 1. "Xác nhận lên đơn" đi cùng đường với nút Gửi của màn Gọi món: 5 giây Hoàn tác, lỗi thì món nằm ở dòng báo đỏ.
 * 2. Một lần bấm = một đơn. `submittedRef` chặn cú bấm thứ hai trước khi React kịp render lại.
 */
import { AlertCircle, Plus, ReceiptText } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { formatVnd } from "@/features/waiter-menu/menu-price"
import { useVisitItems } from "./use-visit-items"
import { orderOutbox } from "@/features/waiter-menu/order-outbox-store"
import type { WaiterVisitItem } from "@/features/waiter-menu/waiter-order-api"
import { isApiError } from "@/services"
import {
  addReorder,
  reorderBlockedReason,
  reorderCartLines,
  reorderItemCount,
  reorderKey,
  reorderLines,
  reorderPriceChange,
  reorderSummary,
  reorderTotalVnd,
  type ReorderDraft,
} from "./reorder-model"

function ItemRow({
  item,
  added,
  disabled,
  onAdd,
  onOpenOrders,
}: {
  item: WaiterVisitItem
  added: number
  disabled: boolean
  onAdd: () => void
  onOpenOrders: () => void
}) {
  const blocked = reorderBlockedReason(item)
  const priceChange = reorderPriceChange(item)
  const detail = [item.variantDisplayName, item.preparationStation === "KITCHEN" ? "Bếp" : null]
    .filter(Boolean)
    .join(" · ")
  return (
    <li className="flex items-start gap-3 border-t border-border-subtle py-2.5 first:border-t-0">
      {/*
        Chạm giữ mở màn Đơn của bàn, nơi có thao tác hủy món và ghi hao (V6).
        Nút "Xem chi tiết đơn" ở cuối danh sách là đường vào nhìn thấy được;
        chạm giữ chỉ là lối tắt, vì không ai tự đoán ra một cử chỉ.
      */}
      <button
        type="button"
        onContextMenu={(event) => {
          event.preventDefault()
          onOpenOrders()
        }}
        onClick={onOpenOrders}
        className="min-w-0 flex-1 text-left"
      >
        <p className="text-sm font-semibold text-foreground">
          <span className="tnum">{item.quantity}×</span> {item.itemName}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {detail} · <span className="tnum">{formatVnd(item.unitPriceVnd)}</span>
          {item.note ? <span className="ml-1 rounded bg-amber-100 px-1 text-amber-900">{item.note}</span> : null}
        </p>
        {blocked ? <p className="mt-1 text-xs text-destructive">{blocked}</p> : null}
        {priceChange ? (
          <p className="mt-1 text-xs text-amber-700">
            Giá mới <span className="tnum font-semibold">{formatVnd(priceChange.to)}</span> — gọi thêm sẽ tính giá này.
          </p>
        ) : null}
      </button>
      <div className="flex shrink-0 items-center gap-2">
        {added > 0 ? (
          <span className="tnum rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary-ink">
            +{added}
          </span>
        ) : null}
        <Button
          type="button"
          size="icon"
          className="size-11"
          disabled={disabled || blocked !== null}
          aria-label={`Gọi thêm một phần ${item.itemName}${item.note ? ` (${item.note})` : ""}`}
          onClick={onAdd}
        >
          <Plus className="size-5" aria-hidden />
        </Button>
      </div>
    </li>
  )
}

export interface WaiterOrderedItemsProps {
  visitId: number
  /** Tên chỗ ngồi trong dòng báo gửi đơn. */
  place: string
  /** Quyền `order.create`: không có thì danh sách chỉ để đọc. */
  canOrder: boolean
  /** Mở màn "Đơn của bàn" — nơi có thao tác hủy món và ghi hao. */
  onOpenOrders: () => void
  /** Đơn đã vào hàng chờ gửi. Cửa sổ bàn đóng lại ở đây: lớp phủ còn đó thì không bấm được Hoàn tác. */
  onSubmitted?: () => void
}

export function WaiterOrderedItems(props: WaiterOrderedItemsProps) {
  return <OrderedItemsForVisit key={props.visitId} {...props} />
}

function OrderedItemsForVisit({ visitId, place, canOrder, onOpenOrders, onSubmitted }: WaiterOrderedItemsProps) {
  const [draft, setDraft] = useState<ReorderDraft>({})
  const submittedRef = useRef(false)

  const items = useVisitItems(visitId)

  const lines = reorderLines(draft, items.data?.items ?? [])
  const count = reorderItemCount(lines)

  function submit() {
    const box = orderOutbox()
    const cartLines = reorderCartLines(lines)
    if (!box || !cartLines.length || submittedRef.current) return
    submittedRef.current = true
    setDraft({})
    box.add({ visitId, place, lines: cartLines })
    onSubmitted?.()
  }

  if (items.isPending) {
    return (
      <section className="grid gap-2" aria-label="Đang tải món đã gọi">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-16" />
      </section>
    )
  }

  if (items.isError) {
    // Bản demo không có đơn và nói thẳng điều đó, thay vì hiện một lỗi đỏ ở
    // mọi bàn và làm người xem demo tưởng hệ thống đang hỏng.
    if (isApiError(items.error) && items.error.code === "ORDER_REQUIRES_HTTP") {
      return (
        <p className="rounded-lg border border-dashed border-border bg-surface-1 p-3 text-sm text-muted-foreground">
          Bản demo không tạo đơn, nên chưa có món nào để liệt kê.
        </p>
      )
    }
    return (
      <p role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <span>
          Không tải được món đã gọi.{" "}
          <button type="button" className="underline" onClick={() => void items.refetch()}>
            Thử lại
          </button>
        </span>
      </p>
    )
  }

  const view = items.data
  if (!view || view.items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border bg-surface-1 p-3 text-sm text-muted-foreground">
        Bàn chưa gọi món nào. Bấm <strong className="text-foreground">Gọi món</strong> để lên đơn đầu tiên.
      </p>
    )
  }

  return (
    <section className="grid gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">
          Món đã gọi <span className="text-muted-foreground">· {view.orderCount} đơn</span>
        </h3>
        <span className="text-sm text-muted-foreground">
          Tổng <strong className="tnum text-foreground">{formatVnd(view.netAmountVnd)}</strong>
        </span>
      </div>

      <ul className="rounded-lg border border-border px-3">
        {view.items.map((item) => (
          <ItemRow
            key={reorderKey(item)}
            item={item}
            added={draft[reorderKey(item)] ?? 0}
            disabled={!canOrder}
            onAdd={() => {
              submittedRef.current = false
              setDraft((current) => addReorder(current, item))
            }}
            onOpenOrders={onOpenOrders}
          />
        ))}
      </ul>

      <button
        type="button"
        onClick={onOpenOrders}
        className="inline-flex min-h-11 items-center justify-self-start py-2 text-xs text-muted-foreground underline focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none"
      >
        <ReceiptText className="mr-1 inline size-3.5" aria-hidden />
        Xem chi tiết đơn · hủy món
      </button>

      {count > 0 ? (
        <div className="mt-1 grid gap-2 rounded-xl border-2 border-primary bg-surface-1 p-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-semibold">Gọi thêm · {count} món</span>
            <strong className="tnum text-base text-primary-ink">{formatVnd(reorderTotalVnd(lines))}</strong>
          </div>
          <p className="text-xs leading-snug text-muted-foreground">{reorderSummary(lines)}</p>
          <div className="grid grid-cols-[auto_1fr] gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => setDraft({})}
            >
              Bỏ chọn
            </Button>
            <Button
              type="button"
              className="h-11"
              onClick={submit}
            >
              Xác nhận lên đơn
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
