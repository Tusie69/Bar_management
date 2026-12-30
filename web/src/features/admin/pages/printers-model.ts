/** Đợt 4 — dữ liệu và câu chữ của mục Máy in ở trang Cấu hình. */
import { fmtTime } from "@/lib/time"

export type PrinterStation = "BAR" | "KITCHEN"
export type AddressKind = "NETWORK" | "WINDOWS_SHARE"

export interface PrintAgentView {
  id: number
  name: string
  lastSeenAt: string | null
  isOnline: boolean
}

export interface PrinterForm {
  station: PrinterStation
  agentId: number | null
  isEnabled: boolean
  paperMm: 58 | 80
  addressKind: AddressKind
  address: string
}

export interface TestPrint {
  status: string
  requestedAt: string
  errorCode: string | null
}

export interface PrinterRow extends PrinterForm {
  lastError: string | null
  lastTest: TestPrint | null
}

export interface PrinterSettings {
  agents: PrintAgentView[]
  printers: PrinterRow[]
}

export const PRINTER_STATIONS: readonly PrinterStation[] = ["BAR", "KITCHEN"]
export const stationName = (station: PrinterStation) => (station === "BAR" ? "Bar" : "Bếp")

export function printerForm(station: PrinterStation, row: PrinterRow | undefined): PrinterForm {
  return {
    station,
    agentId: row?.agentId ?? null,
    isEnabled: row?.isEnabled ?? false,
    paperMm: row?.paperMm ?? 58,
    addressKind: row?.addressKind ?? "NETWORK",
    address: row?.address ?? "",
  }
}

export const printerUpdate = (form: PrinterForm): PrinterForm => ({ ...form, address: form.address.trim() })

const NETWORK_ADDRESS = /^((25[0-5]|2[0-4]\d|1?\d?\d)(\.|(?=:|$))){4}(:\d{1,5})?$/
const SHARE_ADDRESS = /^\\\\[A-Za-z0-9][A-Za-z0-9.-]*\\[A-Za-z0-9][A-Za-z0-9 _.-]*$/

/** Máy chủ kiểm lại; ở đây chỉ để người gõ biết ngay sai chỗ nào. */
export function printerIssue(form: PrinterForm): string | null {
  const address = form.address.trim()
  if (!address) return "Nhập địa chỉ máy in."
  if (form.addressKind === "NETWORK" && !NETWORK_ADDRESS.test(address))
    return "Địa chỉ phải là số IP, ví dụ 192.0.2.10. Số này có trên tờ tự kiểm tra của máy in."
  if (form.addressKind === "WINDOWS_SHARE" && !SHARE_ADDRESS.test(address))
    return "Địa chỉ phải có dạng \\\\TEN-MAY\\TEN-MAY-IN, tên không dấu."
  if (form.isEnabled && form.agentId === null) return "Chọn máy tính chạy chương trình in trước khi bật."
  return null
}

const ERROR_TEXT: Record<string, string> = {
  PRINTER_UNREACHABLE: "Không gọi được máy in. Kiểm tra máy in có bật, dây mạng và địa chỉ.",
  PRINTER_TIMEOUT: "Máy in nhận lệnh rồi đứng im. Tắt máy in 10 giây rồi bật lại.",
  PRINTER_NOT_FOUND: "Windows không thấy máy in chia sẻ này. Kiểm tra tên máy tính và tên chia sẻ.",
  PRINTER_ADDRESS_INVALID: "Địa chỉ máy in sai dạng.",
  PRINTER_WRITE_FAILED: "Máy in ngắt kết nối giữa chừng. Kiểm tra dây mạng.",
  PRINTER_OUT_OF_PAPER: "Hết giấy.",
  PRINTER_PAPER_ENDED: "Hết giấy giữa chừng.",
  RENDER_FAILED: "Chương trình in không vẽ được phiếu. Gửi file nhật ký cho người quản lý hệ thống.",
  NO_REPORT: "Chương trình in nhận phiếu nhưng không báo kết quả. Mở lại chương trình in.",
}

export const printerErrorText = (code: string): string =>
  ERROR_TEXT[code] ?? "Chưa in được, chưa rõ lý do. Gửi file nhật ký cho người quản lý hệ thống."

const dayMonth = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit" })

export function agentStatus(agent: PrintAgentView): string {
  if (agent.isOnline) return "Đang kết nối"
  if (!agent.lastSeenAt) return "Chưa chạy lần nào"
  const seen = new Date(agent.lastSeenAt)
  return `Mất kết nối, lần cuối thấy lúc ${fmtTime(seen)} ngày ${dayMonth.format(seen).replace("-", "/")}`
}

export function testResult(test: TestPrint | null): { text: string; waiting: boolean; failed: boolean } | null {
  if (!test) return null
  if (test.status === "PENDING" || test.status === "PROCESSING")
    return { text: "Đang in thử…", waiting: true, failed: false }
  const at = fmtTime(new Date(test.requestedAt))
  return test.status === "DELIVERED"
    ? { text: `In thử lúc ${at}: đã gửi tới máy in.`, waiting: false, failed: false }
    : { text: `In thử lúc ${at}: ${printerErrorText(test.errorCode ?? "")}`, waiting: false, failed: true }
}
