/**
 * Thu chung nhiều bàn trong một lần giữ.
 *
 * Kiểm số tiền của MỌI bàn trước, rồi mới xuất hóa đơn lần lượt, rồi mới thu. Bàn nào vướng thì dừng ở đó, nói tên bàn,
 * chưa thu đồng nào. Lần thu là một giao dịch ở máy chủ: đủ mọi tờ hoặc không tờ nào.
 */
import { isOutcomeUnknown } from "@/features/payment/payment-submit"
import {
  formatVnd,
  isCollectionLocked,
  type BillGroup,
  type CollectGroupInput,
  type GroupPreview,
  type PayBillSummary,
  type PaymentApi,
} from "@/services/payment"
import { placeName } from "./quick-collect-model"

export interface GroupProblem {
  text: string
  /** Mất trả lời lúc thu: phải gửi lại đúng yêu cầu cũ mới biết đã ghi hay chưa. */
  uncertain: boolean
}

export interface GroupCollectorDeps {
  api: Pick<PaymentApi, "getSessionBills" | "previewBill" | "issueInvoice">
  fetchPreview: (billIds: readonly number[]) => Promise<GroupPreview>
  collectGroup: (input: CollectGroupInput, idempotencyKey: string) => Promise<BillGroup>
  newKey: () => string
  setBusy: (busy: boolean) => void
  setProblem: (problem: GroupProblem | null) => void
  refresh: () => Promise<void>
}

export type GroupRow = Pick<PayBillSummary, "visitId" | "code" | "tables" | "dueVnd">
export type GroupPay = Omit<CollectGroupInput, "billIds" | "expectedTotalVnd">

export const groupTotal = (rows: readonly GroupRow[]): number => rows.reduce((sum, row) => sum + row.dueVnd, 0)

/** Việc bị dừng vì một lý do người thu đọc được. */
class Stopped extends Error {}

export function createGroupCollector(deps: GroupCollectorDeps) {
  let running = false
  const issueKeys = new Map<string, string>()
  let pending: { input: CollectGroupInput; key: string } | null = null

  const reason = (error: unknown) =>
    error instanceof Error && error.message ? error.message : "Có lỗi, chưa ghi nhận khoản nào."

  async function exclusive<T>(work: () => Promise<T>): Promise<T | null> {
    if (running) return null
    running = true
    deps.setBusy(true)
    deps.setProblem(null)
    try {
      return await work()
    } catch (error) {
      const uncertain = pending !== null
      deps.setProblem({
        text: uncertain
          ? "Mất kết nối, chưa biết đã ghi nhận hay chưa. Giữ lại nút bên dưới để kiểm tra, máy chủ không ghi hai lần."
          : reason(error),
        uncertain,
      })
      if (!uncertain) await deps.refresh()
      return null
    } finally {
      running = false
      deps.setBusy(false)
    }
  }

  /** Tờ chưa thu và phần chưa lên hóa đơn của một bàn, khớp đúng số tiền đang hiện. */
  async function check(row: GroupRow) {
    const place = placeName(row)
    try {
      const session = await deps.api.getSessionBills(row.visitId)
      const unpaid = session.bills.filter((bill) => (bill.billStatus ?? bill.status) !== "PAID")
      if (unpaid.some((bill) => bill.needsRecalculation))
        throw new Stopped("có món vừa hủy. Mở riêng bàn này để tính lại bill")
      if (unpaid.some(isCollectionLocked)) throw new Stopped("có bill không thu được nữa")
      const preview = session.unbilledLineCount > 0 ? await deps.api.previewBill(row.visitId) : null
      const dueVnd = unpaid.reduce((sum, bill) => sum + bill.dueVnd, 0) + (preview?.dueVnd ?? 0)
      if (dueVnd !== row.dueVnd)
        throw new Stopped(dueVnd ? `vừa đổi số tiền thành ${formatVnd(dueVnd)}` : "không còn gì để thu")
      return { row, place, billIds: unpaid.map((bill) => bill.billId!), preview }
    } catch (error) {
      throw new Stopped(`${place}: ${reason(error)}. Chưa thu bàn nào.`)
    }
  }

  async function issue({ row, place, preview }: Awaited<ReturnType<typeof check>>): Promise<number[]> {
    if (!preview || preview.dueVnd <= 0) return []
    const signature = `${row.visitId}:${preview.version}:${preview.dueVnd}`
    const key = issueKeys.get(signature) ?? deps.newKey()
    issueKeys.set(signature, key)
    try {
      const bill = await deps.api.issueInvoice(row.visitId, preview.version, key, preview.dueVnd)
      issueKeys.delete(signature)
      return [bill.billId!]
    } catch (error) {
      if (!isOutcomeUnknown(error)) issueKeys.delete(signature)
      throw new Stopped(`${place}: chưa xuất được hóa đơn. ${reason(error)} Chưa thu bàn nào.`)
    }
  }

  async function prepared(rows: readonly GroupRow[]): Promise<GroupPreview> {
    const checked = await Promise.all(rows.map(check))
    const billIds: number[] = []
    for (const table of checked) billIds.push(...table.billIds, ...(await issue(table)))
    const preview = await deps.fetchPreview(billIds)
    if (preview.totalVnd !== groupTotal(rows))
      throw new Stopped(`Tổng vừa đổi thành ${formatVnd(preview.totalVnd)}. Chưa thu bàn nào.`)
    return preview
  }

  async function send(): Promise<BillGroup> {
    const { input, key } = pending!
    try {
      const group = await deps.collectGroup(input, key)
      pending = null
      return group
    } catch (error) {
      if (!isOutcomeUnknown(error)) pending = null
      throw error
    }
  }

  return {
    /** Xuất đủ hóa đơn và lấy mã QR chung. */
    prepare: (rows: readonly GroupRow[]): Promise<GroupPreview | null> =>
      exclusive(async () => {
        const preview = await prepared(rows)
        await deps.refresh()
        return preview
      }),

    /** `ready`: kết quả của `prepare` cho đúng tổng này; vắng thì tự chuẩn bị. */
    collect: (rows: readonly GroupRow[], pay: GroupPay, ready: GroupPreview | null): Promise<BillGroup | null> =>
      exclusive(async () => {
        const { bills, totalVnd } = ready ?? (await prepared(rows))
        pending = {
          input: { ...pay, billIds: bills.map((bill) => bill.billId), expectedTotalVnd: totalVnd },
          key: deps.newKey(),
        }
        return send()
      }),

    /** Sau khi mất trả lời: gửi lại y hệt yêu cầu cũ, cùng mã. */
    retry: (): Promise<BillGroup | null> => exclusive(send),
  }
}
