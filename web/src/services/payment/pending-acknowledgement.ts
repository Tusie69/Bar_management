/**
 * Đợt 4 — xuất bill hoặc thu tiền khi bàn còn đơn chờ leader.
 *
 * Máy chủ từ chối lần đầu và nói bàn nào, món nào. Người thu chọn Vẫn tiếp tục thì gửi lại kèm `acknowledgePendingOrders`.
 * Nằm ở tầng gửi để mọi đường thu tiền (một bàn, thu nhanh, thu chung, thẻ, ghi nợ) đều hỏi, không màn nào quên.
 */
import { isApiError } from "@/services/contracts"

export interface WaitingTable {
  visitId: number
  tableCodes: string[]
  pendingOrders: {
    id: number
    itemCount: number
    items: { itemName: string; variantDisplayName: string; quantity: number }[]
  }[]
}

type Acknowledgement = { acknowledgePendingOrders?: true }
type Asker = (tables: WaitingTable[]) => Promise<boolean>

/** Đủ cho một lần giữ (xuất bill rồi thu). Để lâu hơn thì phải hỏi lại, vì thu xong là đơn đó tự huỷ. */
const AGREED_FOR_MS = 60_000

let ask: Asker | null = null
const agreedOrders = new Map<number, number>()
/** Mã chống trùng đã gửi kèm xác nhận: gửi lại phải đúng nội dung đó, nếu không máy chủ coi là yêu cầu khác. */
const agreedKeys = new Set<string>()

export function setPendingOrdersAsker(asker: Asker | null): void {
  ask = asker
}

const waitingTables = (error: unknown): WaitingTable[] | null =>
  isApiError(error) && error.code === "PENDING_ORDERS_WAITING" ? (error.details.tables as WaitingTable[]) : null

export async function acknowledgingPending<T>(
  idempotencyKey: string,
  send: (acknowledgement: Acknowledgement) => Promise<T>,
): Promise<T> {
  const agreed: Acknowledgement = { acknowledgePendingOrders: true }
  if (agreedKeys.has(idempotencyKey)) return send(agreed)
  try {
    return await send({})
  } catch (error) {
    const tables = waitingTables(error)
    if (!tables) throw error
    const ids = tables.flatMap((table) => table.pendingOrders.map((order) => order.id))
    const known = ids.every((id) => (agreedOrders.get(id) ?? -Infinity) > Date.now() - AGREED_FOR_MS)
    if (!known && !(await ask?.(tables))) throw error
    if (!known) for (const id of ids) agreedOrders.set(id, Date.now())
    agreedKeys.add(idempotencyKey)
    return send(agreed)
  }
}
