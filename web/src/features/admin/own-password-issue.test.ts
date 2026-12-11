import { describe, expect, it } from "vitest"
import { ownPasswordIssue } from "./own-password-issue"

describe("Đổi mật khẩu của tôi (cổng Quản trị)", () => {
  it("cần mật khẩu hiện tại", () => {
    expect(ownPasswordIssue("", "matkhau8", "matkhau8")).toBe("Chưa nhập mật khẩu hiện tại.")
  })

  it("nhận mật khẩu mới 8 ký tự chữ thường", () => {
    expect(ownPasswordIssue("cu-12345", "matkhau8", "matkhau8")).toBeNull()
  })

  it("từ chối mật khẩu mới dưới 8 ký tự", () => {
    expect(ownPasswordIssue("cu-12345", "abc1234", "abc1234")).toContain("8")
  })

  it("hai ô mật khẩu mới phải giống nhau", () => {
    expect(ownPasswordIssue("cu-12345", "matkhau8", "matkhau9")).toBe("Hai ô mật khẩu mới chưa giống nhau.")
  })

  it("mật khẩu mới phải khác mật khẩu cũ", () => {
    expect(ownPasswordIssue("matkhau8", "matkhau8", "matkhau8")).toBe("Mật khẩu mới phải khác mật khẩu hiện tại.")
  })
})
