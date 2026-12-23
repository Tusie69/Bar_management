import { describe, expect, it } from "vitest"
import { localPhone, suggestionQuery } from "./customer-suggestion"

describe("từ khoá gợi ý khách cũ", () => {
  it("tên từ 2 ký tự", () => {
    expect(suggestionQuery("T", "")).toBeNull()
    expect(suggestionQuery(" Tú ", "")).toBe("Tú")
    expect(suggestionQuery("0901", "")).toBeNull()
    expect(suggestionQuery("a".repeat(121), "")).toBeNull()
  })
  it("ô SĐT đang có số thì chỉ theo số: 3 số cuối hoặc đủ 10 số", () => {
    expect(suggestionQuery("", "678")).toBe("678")
    expect(suggestionQuery("Tú", "0901 234 678")).toBe("0901234678")
    expect(suggestionQuery("Tú", "0901")).toBeNull()
    expect(suggestionQuery("", "1901234678")).toBeNull()
  })
  it("đổi E.164 về dạng form nhận", () => {
    expect(localPhone("+84901234678")).toBe("0901234678")
  })
})
