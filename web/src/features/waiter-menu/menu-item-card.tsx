/**
 * Module Phục vụ 3 — thẻ món.
 *
 * - Món một đơn vị: tên · giá · − / số / +.
 * - Món hai đơn vị: mỗi đơn vị một nút ghi rõ tên và giá, chạm là thêm một.
 * - Món từ ba đơn vị: "+" mở cửa sổ chọn. Nút quá nhỏ dễ nhầm Ly với Chai, sai tiền triệu.
 *
 * Chạm vào TÊN món vẫn mở cửa sổ chi tiết (bước 6): chọn đơn vị, số lượng, ghi chú.
 */
import { Minus, Plus } from "lucide-react"
import type { ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { AddButton } from "./add-button"
import type { OrderedChoice } from "./already-ordered"
import type { Cart } from "./cart-model"
import {
  cardAddMode,
  cardCartLine,
  cardCartQuantity,
  cardPriceLabel,
  defaultVariant,
  sellableVariants,
  unitCartLine,
  unitCartQuantity,
} from "./menu-card-model"
import type { WaiterMenuItem, WaiterMenuVariant } from "./menu-model"
import { formatVnd } from "./menu-price"

export interface MenuItemActions {
  /** Mở cửa sổ chi tiết (bước 6). */
  onOpen: (item: WaiterMenuItem) => void
  onAdd: (item: WaiterMenuItem, variant: WaiterMenuVariant, count: number) => void
  /** Bớt một phần của dòng này. */
  onRemove: (cartLineId: string) => void
}

function CardFrame({ inCart, className, children }: { inCart: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-xl border bg-surface-1 px-3 py-2 transition-colors",
        inCart ? "border-2 border-primary" : "border-border",
        className,
      )}
    >
      {children}
    </div>
  )
}

function NameButton({
  item,
  detail,
  soldOut = false,
  onOpen,
}: {
  item: WaiterMenuItem
  detail?: string
  soldOut?: boolean
  onOpen: MenuItemActions["onOpen"]
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className="min-h-11 min-w-0 flex-1 py-1 text-left focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none"
    >
      <span className="flex flex-wrap items-center gap-x-2">
        <span className="text-sm leading-snug font-semibold text-foreground">{item.name}</span>
        {soldOut ? <Badge variant="secondary">Tạm hết</Badge> : null}
      </span>
      {detail ? <span className="tnum mt-0.5 block text-xs font-medium text-primary-ink">{detail}</span> : null}
    </button>
  )
}

function RemoveButton({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="shrink-0"
      aria-label={`Bớt một ${what}`}
      onClick={onClick}
    >
      <Minus className="size-4" aria-hidden />
    </Button>
  )
}

function InCart({ label, quantity }: { label: string; quantity: number }) {
  return (
    <output className="tnum min-w-5 shrink-0 text-center text-sm font-bold" aria-label={`${label} trong giỏ`}>
      {quantity}
    </output>
  )
}

/** Một đơn vị cụ thể của món, ở mục "Bàn này đã gọi". */
export function OrderedChoiceCard({
  choice: { item, variant },
  cart,
  onOpen,
  onAdd,
  onRemove,
}: { choice: OrderedChoice; cart: Cart } & MenuItemActions) {
  const quantity = unitCartQuantity(cart, variant.variantId)
  const line = unitCartLine(cart, variant.variantId)
  const what = `${variant.displayName} ${item.name}`
  return (
    <CardFrame inCart={quantity > 0} className="flex items-center gap-2">
      <NameButton item={item} detail={`${formatVnd(variant.amountVnd)} · ${variant.displayName}`} onOpen={onOpen} />
      {line ? <RemoveButton what={what} onClick={() => onRemove(line.cartLineId)} /> : null}
      {quantity > 0 ? <InCart label={what} quantity={quantity} /> : null}
      <AddButton
        size="icon"
        className="shrink-0"
        label={`Gọi thêm một ${what}`}
        onAdd={(count) => onAdd(item, variant, count)}
      >
        <Plus className="size-4" aria-hidden />
      </AddButton>
    </CardFrame>
  )
}

export function MenuItemCard({
  item,
  cart,
  onOpen,
  onAdd,
  onRemove,
}: { item: WaiterMenuItem; cart: Cart } & MenuItemActions) {
  const mode = cardAddMode(item)
  const quantity = cardCartQuantity(cart, item)

  if (mode === "units") {
    return (
      <CardFrame inCart={quantity > 0} className="grid gap-1 pb-3">
        <NameButton item={item} onOpen={onOpen} />
        <div className="grid grid-cols-2 gap-2">
          {sellableVariants(item).map((variant) => {
            const count = unitCartQuantity(cart, variant.variantId)
            const line = unitCartLine(cart, variant.variantId)
            const what = `${variant.displayName} ${item.name}`
            return (
              <div key={variant.variantId} className="flex min-w-0 items-center gap-1">
                <AddButton
                  variant={count > 0 ? "default" : "outline"}
                  className="h-12 min-w-0 flex-1 px-2"
                  label={count > 0 ? `Gọi thêm một ${what}, trong giỏ ${count}` : `Gọi thêm một ${what}`}
                  onAdd={(many) => onAdd(item, variant, many)}
                >
                  <span className="grid min-w-0 leading-tight">
                    <span className="flex min-w-0 justify-center gap-1 text-sm font-semibold">
                      <span className="truncate">{variant.displayName}</span>
                      {count > 0 ? <span className="tnum shrink-0">×{count}</span> : null}
                    </span>
                    <span className="tnum text-xs font-medium">{formatVnd(variant.amountVnd)}</span>
                  </span>
                </AddButton>
                {line ? <RemoveButton what={what} onClick={() => onRemove(line.cartLineId)} /> : null}
              </div>
            )
          })}
        </div>
      </CardFrame>
    )
  }

  const variant = defaultVariant(item)
  const line = cardCartLine(cart, item)
  return (
    <CardFrame inCart={quantity > 0} className="flex items-center gap-2">
      <NameButton item={item} detail={cardPriceLabel(item, formatVnd)} soldOut={mode === "blocked"} onOpen={onOpen} />
      {line ? <RemoveButton what={`phần ${item.name}`} onClick={() => onRemove(line.cartLineId)} /> : null}
      {quantity > 0 ? <InCart label={item.name} quantity={quantity} /> : null}
      {mode === "direct" && variant ? (
        <AddButton
          size="icon"
          className="shrink-0"
          label={`Gọi thêm một phần ${item.name}`}
          onAdd={(count) => onAdd(item, variant, count)}
        >
          <Plus className="size-4" aria-hidden />
        </AddButton>
      ) : (
        <Button
          type="button"
          size="icon"
          className="shrink-0"
          disabled={mode === "blocked"}
          aria-label={mode === "sheet" ? `Chọn đơn vị cho ${item.name}` : `Gọi thêm một phần ${item.name}`}
          onClick={() => onOpen(item)}
        >
          <Plus className="size-4" aria-hidden />
        </Button>
      )}
    </CardFrame>
  )
}
