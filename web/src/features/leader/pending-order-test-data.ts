/** Đơn chờ mẫu cho test. */
import type { PendingOrderView } from "./pending-order-api"

const line = (lineNo: number, itemName: string, unitPriceVnd: number, quantity: number) => ({
  lineNo,
  variantId: 100 + lineNo,
  itemName,
  variantDisplayName: "Ly",
  unitCode: "GLASS",
  preparationStation: "BAR" as const,
  unitPriceVnd,
  quantity,
  approvedQuantity: null,
  dropReason: null,
  note: null,
})
export const pendingOrder = (patch: Partial<PendingOrderView> = {}): PendingOrderView => ({
  id: 7,
  version: 1,
  status: "WAITING",
  visitId: 42,
  tableCodes: ["A1"],
  zoneCodes: ["A"],
  orderedByUserId: 9,
  orderedByDisplayName: "Hoa",
  submittedAt: "2027-01-04T14:40:00.000Z",
  itemCount: 3,
  totalAmountVnd: 180_000,
  lines: [line(1, "Bia", 50_000, 2), line(2, "Khoai", 80_000, 1)],
  canDecide: true,
  canWithdraw: false,
  warnings: { variants: [], changes: [] },
  decidedByDisplayName: null,
  decidedAt: null,
  reason: null,
  orderId: null,
  ...patch,
})
