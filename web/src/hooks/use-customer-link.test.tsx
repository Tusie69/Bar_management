import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { CustomerSuggestion } from "@/domain/models"
import { chosenClassification, suggestedClassification, useCustomerLink } from "./use-customer-link"

const lan: CustomerSuggestion = {
  id: 7,
  name: "Chi Lan",
  phoneLast3: null,
  isShareholder: false,
  visitCount: 2,
  lastVisitAt: null,
}

/** Môi trường test không có DOM: mỗi bước chạy trong một lượt vẽ, React vẽ lại ngay khi state đổi. */
function play(steps: ((form: { name: string; phone: string }, link: ReturnType<typeof useCustomerLink>) => void)[]) {
  const form = { name: "lan", phone: "0900000001" }
  const seen: (number | null)[] = []
  const queue = [...steps]
  function Form() {
    const link = useCustomerLink(form.name, form.phone, (guest) => Object.assign(form, guest))
    seen.push(link.linked?.id ?? null)
    queue.shift()?.(form, link)
    return null
  }
  renderToStaticMarkup(<Form />)
  return { form, seen }
}

describe("useCustomerLink", () => {
  it("chạm khách cũ: điền tên hồ sơ, để trống SĐT, giữ khách đang gắn", () => {
    const { form, seen } = play([(_form, link) => link.link(lan)])
    expect(form).toEqual({ name: "Chi Lan", phone: "" })
    expect(seen.at(-1)).toBe(7)
  })
  it("chạm lại thì bỏ gắn", () => {
    expect(play([(_form, link) => link.link(lan), (_form, link) => link.unlink()]).seen.at(-1)).toBeNull()
  })
  it("O/N hiện theo hồ sơ; chỉ gửi khi Lễ tân tự chọn", () => {
    expect(suggestedClassification(null)).toBe("UNCLASSIFIED")
    expect(suggestedClassification(lan)).toBe("RETURNING")
    expect(suggestedClassification({ ...lan, visitCount: 0 })).toBe("NEW")
    expect(chosenClassification(null)).toEqual({})
    expect(chosenClassification("NEW")).toEqual({ classification: "NEW", guestType: "NEW" })
  })
})
