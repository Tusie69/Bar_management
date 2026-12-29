import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/services/contracts"
import { acknowledgingPending, setPendingOrdersAsker, type WaitingTable } from "./pending-acknowledgement"

const table = (...ids: number[]): WaitingTable => ({
  visitId: 7,
  tableCodes: ["A1"],
  pendingOrders: ids.map((id) => ({
    id,
    itemCount: 2,
    items: [{ itemName: "Bia", variantDisplayName: "Ly", quantity: 2 }],
  })),
})
const refusal = (...ids: number[]) =>
  new ApiError(409, "PENDING_ORDERS_WAITING", "Bàn A1 còn 1 đơn chờ leader.", { tables: [table(...ids)] })
const ACK = { acknowledgePendingOrders: true }

/** Máy chủ giả: từ chối tới khi yêu cầu nói đã biết. */
const server = (...ids: number[]) =>
  vi.fn(async (ack: { acknowledgePendingOrders?: true }) => {
    if (!ack.acknowledgePendingOrders) throw refusal(...ids)
    return "xong"
  })

describe("thu tiền khi bàn còn đơn chờ leader", () => {
  const ask = vi.fn(async (_tables: WaitingTable[]) => true)
  beforeEach(() => {
    ask.mockReset().mockResolvedValue(true)
    setPendingOrdersAsker(ask)
    vi.useRealTimers()
  })

  it("không còn đơn chờ thì gửi một lần, không thêm trường nào, không hỏi", async () => {
    const send = vi.fn(async () => "xong")
    expect(await acknowledgingPending("k-1", send)).toBe("xong")
    expect(send.mock.calls).toEqual([[{}]])
    expect(ask).not.toHaveBeenCalled()
  })

  it("còn đơn chờ: hỏi với đúng bàn và món, chọn Vẫn tiếp tục thì gửi lại kèm xác nhận", async () => {
    const send = server(11)
    expect(await acknowledgingPending("k-2", send)).toBe("xong")
    expect(ask).toHaveBeenCalledWith([table(11)])
    expect(send.mock.calls).toEqual([[{}], [ACK]])
  })

  it("chọn Quay lại: không gửi lần hai, lỗi của máy chủ tới tay màn đang thu", async () => {
    ask.mockResolvedValue(false)
    const send = server(21)
    await expect(acknowledgingPending("k-3", send)).rejects.toMatchObject({ code: "PENDING_ORDERS_WAITING" })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("một lần giữ xuất bill rồi thu chỉ hỏi một lần; có đơn mới thì hỏi lại; để lâu cũng hỏi lại", async () => {
    vi.useFakeTimers()
    await acknowledgingPending("k-4", server(31))
    await acknowledgingPending("k-5", server(31))
    expect(ask).toHaveBeenCalledTimes(1)
    await acknowledgingPending("k-6", server(31, 32))
    expect(ask).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(61_000)
    await acknowledgingPending("k-7", server(31))
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it("mất mạng sau khi đã xác nhận: gửi lại cùng mã thì cùng nội dung, để máy chủ nhận ra là yêu cầu cũ", async () => {
    let lost = true
    const send = vi.fn(async (ack: { acknowledgePendingOrders?: true }) => {
      if (!ack.acknowledgePendingOrders) throw refusal(41)
      if (lost) {
        lost = false
        throw new ApiError(0, "NETWORK_ERROR", "Mất mạng")
      }
      return "xong"
    })
    await expect(acknowledgingPending("k-8", send)).rejects.toMatchObject({ code: "NETWORK_ERROR" })
    expect(await acknowledgingPending("k-8", send)).toBe("xong")
    expect(send.mock.calls).toEqual([[{}], [ACK], [ACK]])
  })

  it("lỗi khác không hỏi gì", async () => {
    const conflict = new ApiError(409, "VERSION_CONFLICT", "Đổi rồi")
    await expect(acknowledgingPending("k-9", async () => Promise.reject(conflict))).rejects.toBe(conflict)
    expect(ask).not.toHaveBeenCalled()
  })
})
