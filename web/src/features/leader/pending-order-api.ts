/**
 * Đợt 4 — đơn chờ leader duyệt, và việc của leader trong ngày.
 *
 * Bản mô phỏng từ chối (501) như luồng gửi đơn: một đơn "đã duyệt" trong bản demo là một đơn không có ở Bar.
 */
import type { MenuPriceChange } from "@/features/waiter-menu/cart-model"
import { requireHttp, type PreparationStation, type WaiterOrderDetail } from "@/features/waiter-menu/waiter-order-api"

export interface PendingOrderLine {
  lineNo: number
  variantId: number
  itemName: string
  variantDisplayName: string
  unitCode: string
  preparationStation: PreparationStation
  unitPriceVnd: number
  quantity: number
  /** Số leader cho qua; 0 là bỏ món, `null` là chưa quyết. */
  approvedQuantity: number | null
  dropReason: string | null
  note: string | null
}

export interface PendingOrderView {
  id: number
  version: number
  status: "WAITING" | "APPROVED" | "CANCELLED" | "WITHDRAWN" | "EXPIRED"
  visitId: number
  tableCodes: string[]
  zoneCodes: string[]
  orderedByUserId: number
  orderedByDisplayName: string
  submittedAt: string
  itemCount: number
  totalAmountVnd: number
  lines: PendingOrderLine[]
  /** Người đang xem duyệt hoặc huỷ được đơn này. */
  canDecide: boolean
  canWithdraw: boolean
  /** Món vừa hết, giá vừa đổi trong lúc chờ. */
  warnings: {
    variants: { variantId: number; itemName: string; variantDisplayName: string; reason: string }[]
    changes: MenuPriceChange[]
  }
  decidedByDisplayName: string | null
  decidedAt: string | null
  reason: string | null
  orderId: number | null
}

export interface ApprovePendingOrderBody {
  /** Đủ mọi dòng của đơn; `quantity: 0` là bỏ món. */
  lines: { lineNo: number; quantity: number; reason?: string }[]
  confirmedPrices?: { variantId: number; priceId: number; priceVersion: number }[]
}

type OrderRef = Pick<PendingOrderView, "id" | "version">

export async function fetchPendingOrders(
  wanted: { scope: "mine" | "zone" } | { visitId: number },
): Promise<PendingOrderView[]> {
  const query = "visitId" in wanted ? `visitId=${wanted.visitId}` : `scope=${wanted.scope}`
  const response = await requireHttp().get<{ pendingOrders: PendingOrderView[] }>(`/waiter/pending-orders?${query}`)
  return response.pendingOrders
}

async function decide<T>(order: OrderRef, action: string, body: object, idempotencyKey: string): Promise<T> {
  return requireHttp().post<T>(
    `/waiter/pending-orders/${order.id}/${action}`,
    { ...body, expectedVersion: order.version, idempotencyKey },
    { idempotencyKey },
  )
}

export const approvePendingOrder = (order: OrderRef, body: ApprovePendingOrderBody, idempotencyKey: string) =>
  decide<{ pendingOrder: PendingOrderView; order: WaiterOrderDetail }>(order, "approve", body, idempotencyKey)

export const cancelPendingOrder = (order: OrderRef, reason: string, idempotencyKey: string) =>
  decide<{ pendingOrder: PendingOrderView }>(order, "cancel", { reason }, idempotencyKey)

export const withdrawPendingOrder = (order: OrderRef, idempotencyKey: string) =>
  decide<{ pendingOrder: PendingOrderView }>(order, "withdraw", {}, idempotencyKey)

export interface ServicePerson {
  membershipId: number
  displayName: string
}

export interface MyService {
  /** Khu người này đang giữ hôm nay, kể cả khu giữ thay. */
  zones: string[]
  isManager: boolean
  membershipId: number
  /** Người giao bàn được; rỗng khi người này không giao bàn. */
  people: ServicePerson[]
}

export async function fetchMyService(): Promise<MyService> {
  return requireHttp().get<MyService>("/service-teams/mine")
}

export async function assignTable(tableId: number, membershipId: number | null): Promise<void> {
  await requireHttp().put(`/service-teams/tables/${tableId}/assignee`, { membershipId })
}
