import { describe, expect, it } from "vitest"
import { estimateSvgTextWidth } from "./floor-visual-rules"
import { resolveReceptionCellLayout } from "./reception-cell-layout"

const B = { code: "B22", w: 55, h: 41 }
const A = { code: "A3", w: 56, h: 34 }
const C = { code: "C2", w: 48, h: 38 }

describe("Ô bàn Lễ tân theo mẫu a Hưng 05/12/2026", () => {
  it('dòng 1 "mã - tên", dòng 2 đồng hồ + giờ + 3 số cuối, đồng hồ đứng ngay trước giờ', () => {
    const layout = resolveReceptionCellLayout({
      table: B, strokeWidth: 2, claim: { displayName: "Hưng" }, subText: "21:45 •257", timeIcon: true, suppressGuestName: false,
    })
    expect(layout.mode).toBe("single")
    expect(layout.codeLine).toBeUndefined()
    expect(layout.primaryLine.text).toBe("B22 - Hưng")
    expect(layout.subLine).toMatchObject({ text: "21:45 •257", showTimeIcon: true })
    const sub = layout.subLine!
    const textLeft = sub.x - estimateSvgTextWidth(sub.text, sub.fontSize, sub.letterSpacing, 600) / 2
    // Đồng hồ rộng 4,8: mép phải của nó phải nằm trước chữ, không chồng lên giờ.
    expect(sub.iconX + 2.4).toBeLessThanOrEqual(textLeft)
    expect(layout.primaryLine.y).toBeLessThan(sub.y)
  })

  it("cả ô khu A (56x34) và khu C (48x38) vẫn đủ giờ + 3 số cuối cùng đồng hồ", () => {
    for (const table of [A, C]) {
      const layout = resolveReceptionCellLayout({
        table, strokeWidth: 2, claim: { displayName: "Minh" }, subText: "22:00 •202", timeIcon: true, suppressGuestName: false,
      })
      expect(layout.subLine?.showTimeIcon).toBe(true)
      expect(layout.primaryLine.text).toBe(`${table.code} - Minh`)
    }
  })

  it("tên dài thì cắt cuối bằng …, không bao giờ mất mã bàn", () => {
    const layout = resolveReceptionCellLayout({
      table: C, strokeWidth: 2, claim: { displayName: "Nguyễn Hoàng Bảo Trâm" }, subText: "22:00", timeIcon: true, suppressGuestName: false,
    })
    expect(layout.primaryLine.text.startsWith("C2 - Ng")).toBe(true)
    expect(layout.primaryLine.text.endsWith("…")).toBe(true)
  })

  it("ô to hơn thì chữ to theo (khu B 55x41) nhưng có trần", () => {
    const a = resolveReceptionCellLayout({ table: A, strokeWidth: 2, claim: { displayName: "X" }, subText: "21:00", timeIcon: true, suppressGuestName: false })
    const b = resolveReceptionCellLayout({ table: B, strokeWidth: 2, claim: { displayName: "X" }, subText: "21:00", timeIcon: true, suppressGuestName: false })
    expect(a.primaryLine.fontSize).toBe(8.2)
    expect(b.primaryLine.fontSize).toBeGreaterThan(8.2)
    expect(b.primaryLine.fontSize).toBeLessThanOrEqual(9.2)
  })

  it("không có khách (trống / sơ cua / ngưng phục vụ): chỉ mã bàn, không chữ trạng thái", () => {
    const layout = resolveReceptionCellLayout({ table: A, strokeWidth: 2, claim: null, subText: "", timeIcon: false, suppressGuestName: false })
    expect(layout.mode).toBe("code_only")
    expect(layout.primaryLine.text).toBe("A3")
    expect(layout.subLine).toBeUndefined()
  })
})

describe("15/12/2026: đuôi số có biểu tượng điện thoại", () => {
  const est = (s: string, size: number, ls: number) => estimateSvgTextWidth(s, size, ls, 600)

  it("ô đủ rộng: giờ, rồi biểu tượng điện thoại, rồi 3 số — không chồng nhau, nằm trong ô", () => {
    for (const table of [B, A, C, { code: "D6", w: 110, h: 46 }]) {
      const layout = resolveReceptionCellLayout({
        table, strokeWidth: 2, claim: { displayName: "Minh" }, subText: "22:00", phoneDigits: "785", timeIcon: true, suppressGuestName: false,
      })
      const sub = layout.subLine!
      expect(sub.text).toBe("22:00")
      expect(sub.phone?.text).toBe("785")
      const timeRight = sub.x + est(sub.text, sub.fontSize, sub.letterSpacing) / 2
      const phone = sub.phone!
      const digitsLeft = phone.x - est(phone.text, sub.fontSize, sub.letterSpacing) / 2
      const digitsRight = phone.x + est(phone.text, sub.fontSize, sub.letterSpacing) / 2
      // Biểu tượng rộng 5,4.
      expect(phone.iconX - 2.7).toBeGreaterThan(timeRight)
      expect(phone.iconX + 2.7).toBeLessThanOrEqual(digitsLeft)
      expect(digitsRight).toBeLessThanOrEqual(table.w / 2)
      expect(sub.phone).toBeDefined()
    }
  })

  it("ô hẹp như hàng V của MID9 (50x46): vẫn đủ biểu tượng điện thoại, bỏ đồng hồ nếu cần", () => {
    const layout = resolveReceptionCellLayout({
      table: { code: "V6", w: 50, h: 46 }, strokeWidth: 2, claim: { displayName: "Phạm Quốc Khoa" }, subText: "21:05", phoneDigits: "311", timeIcon: true, suppressGuestName: false,
    })
    expect(layout.subLine?.phone?.text).toBe("311")
  })

  it("ô quá hẹp cho biểu tượng: quay về một dòng chữ dạng •785", () => {
    const layout = resolveReceptionCellLayout({
      table: { code: "X1", w: 30, h: 30 }, strokeWidth: 2, claim: { displayName: "An" }, subText: "22:00", phoneDigits: "785", timeIcon: true, suppressGuestName: false,
    })
    expect(layout.subLine?.phone).toBeUndefined()
    expect(layout.subLine?.text).toBe("22:00 •785")
  })

  it("chỉ có đuôi số, không có giờ: biểu tượng + 3 số, ô vẫn hai dòng", () => {
    const layout = resolveReceptionCellLayout({
      table: B, strokeWidth: 2, claim: { displayName: "Hưng" }, subText: "", phoneDigits: "257", timeIcon: false, suppressGuestName: false,
    })
    expect(layout.subLine?.text).toBe("")
    expect(layout.subLine?.phone?.text).toBe("257")
    expect(layout.primaryLine.y).toBeLessThan(layout.subLine!.y)
  })
})
