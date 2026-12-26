/**
 * Module Phục vụ 3 — giỏ gọi món gắn với một Phiên bàn và một người đăng nhập.
 *
 * Hook này chỉ làm ba việc: giữ giỏ trong bộ nhớ, ghi nháp vào `sessionStorage`
 * theo phân vùng `userId + venueId + visitId`, và sinh mã chống trùng mới mỗi
 * lần giỏ đổi. Toàn bộ luật của giỏ nằm trong `cart-model.ts`, nơi test chạy
 * được mà không cần React.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  readWaiterCartDraft,
  removeWaiterCartDraft,
  waiterCartKey,
  writeWaiterCartDraft,
} from "@/domain/waiter-cart-storage"
import { newIdempotencyKey } from "@/services"
import {
  addToCart,
  applyPriceChanges,
  cartExceedsMoneyLimit,
  cartIsFull,
  cartItemCount,
  cartTotalVnd,
  emptyCart,
  mergeLines,
  parseCart,
  reconcileCart,
  removeLine,
  removeVariants,
  setLineNote,
  setLineQuantity,
  type AddToCartInput,
  type Cart,
  type CartLine,
  type MenuPriceChange,
} from "./cart-model"
import type { WaiterMenuItem } from "./menu-model"

export interface WaiterCartController {
  cart: Cart
  itemCount: number
  totalVnd: number
  exceedsMoneyLimit: boolean
  isFull: boolean
  add: (input: AddToCartInput) => void
  /** Mọi thao tác sửa/xóa đi theo `cartLineId`: hai dòng cùng biến thể khác ghi chú là hai dòng. */
  setQuantity: (cartLineId: string, quantity: number) => void
  setNote: (cartLineId: string, note: string) => void
  remove: (cartLineId: string) => void
  applyPrices: (changes: readonly MenuPriceChange[]) => void
  dropVariants: (variantIds: readonly number[]) => void
  /**
   * Lấy hết món ra khỏi giỏ để gửi. Nháp bị xóa NGAY: màn đóng trước khi nháp kịp xóa thì mở lại thấy giỏ cũ và gọi
   * thành hai lần. Bấm hai lần liền thì lần sau nhận mảng rỗng.
   */
  take: () => CartLine[]
  /** Nhận món trở lại; trả phần không nhét vừa. */
  restore: (lines: readonly CartLine[]) => CartLine[]
  dropped: CartLine[]
  dismissDropped: () => void
}

/** Trả món vào giỏ nháp của một bàn khi màn Gọi món của bàn đó đang đóng. */
export function restoreToDraft(input: {
  userId: number
  venueId: number
  visitId: number
  lines: readonly CartLine[]
}): void {
  const key = waiterCartKey(input.userId, input.venueId, input.visitId)
  const draft = parseCart(readWaiterCartDraft(key), input.visitId, newIdempotencyKey())
  const base = draft ?? emptyCart(input.visitId, newIdempotencyKey())
  writeWaiterCartDraft(key, mergeLines(base, input.lines, newIdempotencyKey()).cart)
}

/** VisitMenu tạo lại giỏ khi đổi quán, nhân viên hoặc lượt. */
export function useWaiterCart(input: {
  items: readonly WaiterMenuItem[] | undefined
  visitId: number
  userId: number | null
  venueId: number | null
}): WaiterCartController {
  const { visitId, userId, venueId } = input
  const storageKey = userId !== null && venueId !== null ? waiterCartKey(userId, venueId, visitId) : null
  const [cart, setCart] = useState<Cart>(() => {
    const fresh = emptyCart(visitId, newIdempotencyKey())
    if (!storageKey) return fresh
    return parseCart(readWaiterCartDraft(storageKey), visitId, fresh.submitKey) ?? fresh
  })

  const [checkedItems, setCheckedItems] = useState<readonly WaiterMenuItem[]>()
  const [dropped, setDropped] = useState<CartLine[]>([])
  const dismissDropped = useCallback(() => setDropped([]), [])

  // Đối chiếu trước khi hiển thị và lưu nháp. Giữ khóa gửi nếu giỏ không đổi.
  if (input.items && input.items !== checkedItems) {
    setCheckedItems(input.items)
    const result = reconcileCart(cart, input.items, newIdempotencyKey())
    if (result.dropped.length) {
      setCart(result.cart)
      setDropped(result.dropped)
    }
  }

  useEffect(() => {
    if (!storageKey) return
    if (cart.lines.length === 0) removeWaiterCartDraft(storageKey)
    else writeWaiterCartDraft(storageKey, cart)
  }, [cart, storageKey])

  const add = useCallback((value: AddToCartInput) => {
    // Một mã mới cho dòng mới, và một mã chống trùng mới cho giỏ: hai thứ khác
    // nhau, cùng sinh từ cùng một nguồn ngẫu nhiên.
    setCart((current) => addToCart(current, value, newIdempotencyKey(), newIdempotencyKey()))
  }, [])
  const setQuantity = useCallback((cartLineId: string, quantity: number) => {
    setCart((current) => setLineQuantity(current, cartLineId, quantity, newIdempotencyKey()))
  }, [])
  const setNote = useCallback((cartLineId: string, note: string) => {
    setCart((current) => setLineNote(current, cartLineId, note, newIdempotencyKey()))
  }, [])
  const remove = useCallback((cartLineId: string) => {
    setCart((current) => removeLine(current, cartLineId, newIdempotencyKey()))
  }, [])
  const applyPrices = useCallback((changes: readonly MenuPriceChange[]) => {
    setCart((current) => applyPriceChanges(current, changes, newIdempotencyKey()))
  }, [])
  const dropVariants = useCallback((variantIds: readonly number[]) => {
    setCart((current) => removeVariants(current, variantIds, newIdempotencyKey()))
  }, [])
  const takenKey = useRef<string | null>(null)
  const take = useCallback(() => {
    // Mã giỏ đổi theo nội dung, nên cùng một mã là cùng một lần bấm.
    if (takenKey.current === cart.submitKey) return []
    takenKey.current = cart.submitKey
    if (storageKey) removeWaiterCartDraft(storageKey)
    setCart(emptyCart(visitId, newIdempotencyKey()))
    return cart.lines
  }, [cart, storageKey, visitId])
  const restore = useCallback(
    (lines: readonly CartLine[]) => {
      const merged = mergeLines(cart, lines, newIdempotencyKey())
      if (storageKey) writeWaiterCartDraft(storageKey, merged.cart)
      setCart(merged.cart)
      return merged.overflow
    },
    [cart, storageKey],
  )

  return useMemo(
    () => ({
      cart,
      itemCount: cartItemCount(cart),
      totalVnd: cartTotalVnd(cart),
      exceedsMoneyLimit: cartExceedsMoneyLimit(cart),
      isFull: cartIsFull(cart),
      add,
      setQuantity,
      setNote,
      remove,
      applyPrices,
      dropVariants,
      take,
      restore,
      dropped,
      dismissDropped,
    }),
    [cart, add, setQuantity, setNote, remove, applyPrices, dropVariants, take, restore, dropped, dismissDropped],
  )
}
