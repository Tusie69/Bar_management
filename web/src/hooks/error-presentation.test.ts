import { describe, expect, it } from "vitest"
import { errorPresentation } from "./error-presentation"
import { apiErrorMessage } from "@/services/error-messages"

/**
 * 16/12/2026 (bản thật): lỗi luật như "ghép bàn khác khu" hiện trong hộp "Dữ liệu vừa thay đổi"
 * với nút "Đã hiểu, xem dữ liệu mới", giống lỗi hệ thống. Chỉ khi dữ liệu thật sự vừa đổi trên
 * máy khác mới mở hộp đó; lỗi luật là một thông báo ngắn.
 */
describe("cách hiện lỗi từ máy chủ", () => {
  it("dữ liệu đổi trên máy khác thì mở hộp xung đột", () => {
    for (const code of [
      "VERSION_CONFLICT",
      "TABLE_GROUP_VERSION_CONFLICT",
      "CUSTOMER_VERSION_CONFLICT",
      "TABLE_GROUP_CONFLICT",
      "TABLE_CONFLICT",
      "TABLE_ALREADY_OCCUPIED",
      "ENTRY_ALREADY_CLAIMED",
      "UNDO_CONFLICT_MODIFIED",
      "CONCURRENT_UPDATE_RETRY",
    ]) {
      expect(errorPresentation(code, 409).kind, code).toBe("dialog")
    }
  })

  it("luật từ chối (409) chỉ là thông báo ngắn, không phải hộp dữ liệu thay đổi", () => {
    for (const code of [
      "CROSS_ZONE_MERGE_DISABLED",
      "TABLE_ZONE_MISMATCH",
      "TABLE_KIND_MISMATCH",
      "TABLE_NOT_ADJACENT",
      "TABLE_GROUP_MULTIPLE_CLAIMS",
      "TABLE_GROUP_MIXED_STATE",
      "TABLE_ALREADY_GROUPED",
      "GROUP_SYMBOL_UNAVAILABLE",
      "NO_SYMBOL_AVAILABLE",
      "BOOKING_NOT_EDITABLE",
      "SOME_NEW_RULE",
    ]) {
      expect(errorPresentation(code, 409).kind, code).toBe("toast")
    }
  })

  it("thông báo ngắn giữ tiêu đề riêng của luật ghép bàn", () => {
    expect(errorPresentation("TABLE_GROUP_MIXED_STATE", 409)).toEqual({
      kind: "toast",
      title: "Không ghép bàn trống với bàn đang có khách",
    })
    expect(errorPresentation("BOOKING_NOT_EDITABLE", 409)).toEqual({ kind: "toast" })
  })

  it("ghép bàn khác khu: một câu ngắn", () => {
    expect(apiErrorMessage("CROSS_ZONE_MERGE_DISABLED", "x")).toBe("Không ghép được bàn khác khu.")
  })
})
