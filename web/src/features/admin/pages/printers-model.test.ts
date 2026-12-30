import { describe, expect, it } from "vitest"
import {
  agentStatus,
  printerErrorText,
  printerForm,
  printerIssue,
  printerUpdate,
  testResult,
  type PrinterRow,
} from "./printers-model"

const row: PrinterRow = {
  station: "BAR",
  agentId: 3,
  isEnabled: true,
  paperMm: 58,
  addressKind: "NETWORK",
  address: "192.0.2.10",
  lastError: null,
  lastTest: null,
}

describe("mục Máy in của trang Cấu hình", () => {
  it("trạm chưa khai thì mở ra với giấy 58 mm, máy in mạng, đang tắt", () => {
    expect(printerForm("KITCHEN", undefined)).toEqual({
      station: "KITCHEN",
      agentId: null,
      isEnabled: false,
      paperMm: 58,
      addressKind: "NETWORK",
      address: "",
    })
    expect(printerForm("BAR", row)).toEqual(printerUpdate(printerForm("BAR", row)))
  })

  it("báo lỗi trước khi gửi, bằng tiếng Việt", () => {
    const issue = (extra: Partial<PrinterRow>) => printerIssue({ ...printerForm("BAR", row), ...extra })
    expect(issue({})).toBeNull()
    expect(issue({ address: "192.0.2.10:9100" })).toBeNull()
    expect(issue({ address: "" })).toContain("địa chỉ")
    expect(issue({ address: "may-in" })).toContain("192.0.2.10")
    expect(issue({ address: "192.0.2.999" })).toContain("192.0.2.10")
    expect(issue({ addressKind: "WINDOWS_SHARE", address: "\\\\MAY-BAR\\May in" })).toBeNull()
    expect(issue({ addressKind: "WINDOWS_SHARE", address: "\\\\MÁY\\in" })).toContain("không dấu")
    expect(issue({ agentId: null })).toContain("máy tính")
    expect(issue({ agentId: null, isEnabled: false })).toBeNull()
  })

  it("mã lỗi nào cũng thành câu cho nhân viên đọc, mã lạ cũng vậy", () => {
    for (const code of [
      "PRINTER_UNREACHABLE",
      "PRINTER_TIMEOUT",
      "PRINTER_NOT_FOUND",
      "PRINTER_ADDRESS_INVALID",
      "PRINTER_WRITE_FAILED",
      "PRINTER_OUT_OF_PAPER",
      "PRINTER_PAPER_ENDED",
      "RENDER_FAILED",
      "UNKNOWN",
      "NO_REPORT",
      "MA_MOI",
    ])
      expect(printerErrorText(code)).not.toContain("_")
    expect(printerErrorText("PRINTER_OUT_OF_PAPER")).toContain("Hết giấy")
  })

  it("trạng thái máy tính chạy chương trình in", () => {
    const agent = { id: 1, name: "Máy Thu ngân", lastSeenAt: null, isOnline: false }
    expect(agentStatus(agent)).toBe("Chưa chạy lần nào")
    expect(agentStatus({ ...agent, lastSeenAt: "2027-01-05T14:34:00.000Z", isOnline: true })).toBe("Đang kết nối")
    expect(agentStatus({ ...agent, lastSeenAt: "2027-01-05T14:34:00.000Z" })).toBe(
      "Mất kết nối, lần cuối thấy lúc 21:34 ngày 05/01",
    )
  })

  it("kết quả In thử", () => {
    const test = (status: string, errorCode: string | null = null) =>
      testResult({ status, errorCode, requestedAt: "2027-01-05T14:34:00.000Z" })
    expect(testResult(null)).toBeNull()
    expect(test("PENDING")).toMatchObject({ waiting: true })
    expect(test("PROCESSING")).toMatchObject({ waiting: true })
    expect(test("DELIVERED")).toMatchObject({ waiting: false, failed: false })
    expect(test("FAILED", "PRINTER_UNREACHABLE")).toMatchObject({ waiting: false, failed: true })
  })
})
