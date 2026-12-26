/**
 * Đơn chờ gửi của người đang đăng nhập, ở quán đang mở.
 *
 * Lưu trong `localStorage` theo người và quán: app bị đóng thì đơn còn, hết phiên đăng nhập thì đơn vẫn chờ đúng người
 * đó, và người khác đăng nhập cùng máy không thấy.
 */
import { useSyncExternalStore } from "react"
import { api, newIdempotencyKey } from "@/services"
import { useSession } from "@/state/session"
import { createOrderOutbox, type OrderOutbox, type PendingOrder, type SentOrder } from "./order-outbox"
import { submitWaiterOrder } from "./waiter-order-api"

const PREFIX = "21gam.waiter-outbox.v1"
const TAB_KEY = "21gam.tab-id.v1"

/** Mã của tab, sống qua lần tải lại trang. */
let tabId: string | null = null
function currentTab(): string {
  if (tabId) return tabId
  try {
    tabId = sessionStorage.getItem(TAB_KEY)
    if (!tabId) sessionStorage.setItem(TAB_KEY, (tabId = newIdempotencyKey()))
  } catch {
    tabId ??= newIdempotencyKey()
  }
  return tabId
}

type SentListener = (entry: PendingOrder, order: SentOrder) => void
let onSent: SentListener | null = null
/** Nơi duy nhất nghe "đơn đã xuống quầy" là `OrderOutboxHost`. */
export function setOrderSentListener(listener: SentListener | null): void {
  onSent = listener
}

let current: { key: string; box: OrderOutbox } | null = null

function outboxFor(userId: number | undefined, venueId: number | undefined): OrderOutbox | null {
  if (api.mode !== "http" || userId === undefined || venueId === undefined) return null
  const key = `${PREFIX}:${userId}:${venueId}`
  if (current?.key !== key) {
    const box = createOrderOutbox({
      send: (payload, keepalive) => submitWaiterOrder(payload, { keepalive }),
      // Trả lời muộn của người vừa đăng xuất thì không báo cho người mới.
      onSent: (entry, order) => (current?.box === box ? onSent?.(entry, order) : undefined),
      storage: localStorage,
      storageKey: key,
      owner: currentTab(),
      now: () => Date.now(),
      newKey: newIdempotencyKey,
    })
    current = { key, box }
  }
  return current.box
}

export function orderOutbox(): OrderOutbox | null {
  const { principal } = useSession.getState()
  return outboxFor(principal?.id, principal?.venueId)
}

export function useOrderOutboxBox(): OrderOutbox | null {
  const userId = useSession((state) => state.principal?.id)
  const venueId = useSession((state) => state.principal?.venueId)
  return outboxFor(userId, venueId)
}

const NONE: readonly PendingOrder[] = []
const noSubscription = () => () => {}
const nothing = () => NONE

export function useOrderOutbox(): readonly PendingOrder[] {
  const box = useOrderOutboxBox()
  const snapshot = box?.getSnapshot ?? nothing
  return useSyncExternalStore(box?.subscribe ?? noSubscription, snapshot, snapshot)
}
