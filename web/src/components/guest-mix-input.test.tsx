import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix, setGuestGroup, type GuestMix } from "@/domain/guest-mix"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

// Môi trường test không có DOM: nút giả ghi lại props để gọi thẳng onClick như một lần chạm.
const buttons = vi.hoisted(() => new Map<string, ComponentProps<"button">>())
vi.mock("@/components/ui/button", () => ({
  Button: ({ variant: _v, size: _s, ...props }: ComponentProps<"button"> & { variant?: string; size?: string }) => {
    buttons.set(props["aria-label"] ?? String(props.children), props)
    return <button {...props} />
  },
}))

import { shownCount, typeCount } from "./guest-count-draft"
import { GuestMixField, GuestMixInput } from "./guest-mix-input"

const mix = (patch: Partial<GuestMix>): GuestMix => ({ ...emptyGuestMix(0), ...patch })
const render = (value: GuestMix, props: Partial<ComponentProps<typeof GuestMixInput>> = {}) => {
  const onChange = vi.fn()
  return { onChange, html: renderToStaticMarkup(<GuestMixInput value={value} onChange={onChange} {...props} />) }
}
const tap = (label: string) => buttons.get(label)!.onClick!({} as never)

beforeEach(() => buttons.clear())

describe("GuestMixInput", () => {
  it("bàn toàn khách Việt: gọn, chỉ hiện dòng nước ngoài để mở", () => {
    const { html } = render(emptyGuestMix(4))
    expect(html).toContain("Khách Việt")
    expect(html).toContain("Khách nước ngoài")
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain("Tổng: 4 khách")
    expect(html).not.toContain("Tăng khách Nga")
    expect(html).not.toContain("Không có khách Việt")
  })

  it("đã có khách nước ngoài: mở sẵn bốn nhóm, kèm gợi ý xếp nhóm", () => {
    const { html } = render(mix({ local: 2, russian: 3, asian: 1 }))
    expect(html).toContain('aria-expanded="true"')
    for (const group of ["Nga", "Âu", "Á", "chưa rõ"]) {
      expect(html).toContain(`aria-label="Tăng khách ${group}"`)
      expect(html).toContain(`aria-label="Giảm khách ${group}"`)
    }
    expect(html).toContain("Mỹ, Úc tính vào Âu. Hàn, Nhật, Trung tính vào Á.")
    expect(html).toContain("Tổng: 6 khách")
  })

  it("nút tăng giảm báo đúng tệp mới và giữ nguyên các nhóm khác", () => {
    const { onChange } = render(mix({ local: 2, russian: 3 }))
    tap("Tăng khách Nga")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 2, russian: 4 }))
    tap("Tăng khách Âu")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 2, russian: 3, european: 1 }))
    tap("Giảm khách Việt")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 1, russian: 3 }))
    tap("Không có khách Việt")
    expect(onChange).toHaveBeenLastCalledWith(mix({ russian: 3 }))
  })

  it("khóa nút giảm khi tổng về 0, khóa nút tăng khi chạm giới hạn", () => {
    render(emptyGuestMix(1))
    expect(buttons.get("Giảm khách Việt")!.disabled).toBe(true)
    render(mix({ russian: 1 }))
    expect(buttons.get("Giảm khách Nga")!.disabled).toBe(true)
    expect(buttons.get("Giảm khách Việt")!.disabled).toBe(true)
    render(mix({ local: 1, russian: 1 }))
    expect(buttons.get("Giảm khách Việt")!.disabled).toBe(false)
    render(mix({ local: 58, russian: 2 }), { max: 60 })
    expect(buttons.get("Tăng khách Việt")!.disabled).toBe(true)
    expect(buttons.get("Tăng khách Nga")!.disabled).toBe(true)
  })

  it("nút nhanh 1 đến 8 đặt số khách Việt; bản compact bỏ nút nhanh", () => {
    const { onChange, html } = render(mix({ local: 2, russian: 1 }))
    expect(html).toContain('aria-label="8 khách Việt"')
    tap("6 khách Việt")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 6, russian: 1 }))
    expect(render(emptyGuestMix(2), { compact: true }).html).not.toContain('aria-label="8 khách Việt"')
  })

  it("disabled khóa mọi nút sửa số", () => {
    render(mix({ local: 3, russian: 3 }), { disabled: true })
    for (const [label, props] of buttons) if (/^(Tăng|Giảm|\d)/.test(label)) expect(props.disabled, label).toBe(true)
  })
})

describe("GuestMixField", () => {
  it("bản ghi cũ hiện Chưa phân loại, chạm Phân loại mới tạo tệp từ số khách đang lưu", () => {
    const onChange = vi.fn()
    const html = renderToStaticMarkup(<GuestMixField stored={{ partySize: 5 }} edited={null} onChange={onChange} />)
    expect(html).toContain("Chưa phân loại 5 khách")
    expect(html).not.toContain("Tổng:")
    expect(html).not.toContain("Bỏ phân loại")
    tap("Phân loại")
    expect(onChange).toHaveBeenCalledWith(emptyGuestMix(5))
  })
  it("đã phân loại thì hiện ô nhập theo tệp", () => {
    expect(
      renderToStaticMarkup(
        <GuestMixField
          stored={{ partySize: 5, guestMix: mix({ local: 5 }) }}
          edited={null}
          onChange={() => undefined}
        />,
      ),
    ).toContain("Tổng: 5 khách")
  })
  it("lỡ chạm Phân loại thì Bỏ phân loại trả về trạng thái chưa chạm", () => {
    const onChange = vi.fn()
    renderToStaticMarkup(<GuestMixField stored={{ partySize: 5 }} edited={mix({ local: 6 })} onChange={onChange} />)
    tap("Bỏ phân loại")
    expect(onChange).toHaveBeenCalledWith(null)
  })
  it("bản ghi đang có tệp thì không có nút Bỏ phân loại", () => {
    const html = renderToStaticMarkup(
      <GuestMixField
        stored={{ partySize: 5, guestMix: mix({ local: 5 }) }}
        edited={mix({ local: 6 })}
        onChange={() => undefined}
      />,
    )
    expect(html).not.toContain("Bỏ phân loại")
  })
})

describe("gõ số khách Việt", () => {
  /** Như ô nhập: mỗi lần gõ, trình duyệt nối phím vào chữ đang hiện. */
  const session = (start: GuestMix) => {
    let value = start
    let draft: ReturnType<typeof typeCount> | null = null
    const apply = (count: number) => (value = setGuestGroup(value, "local", count, 60)).local
    return {
      key: (text: string) => (draft = typeCount(text, value.local, apply)),
      press: (digit: string) => (draft = typeCount(shownCount(draft, value.local) + digit, value.local, apply)),
      step: (by: number) => apply(value.local + by),
      shown: () => shownCount(draft, value.local),
      count: () => value.local,
    }
  }
  it("gõ 0 rồi 5 ra 5, không ra 15", () => {
    const input = session(emptyGuestMix(2))
    input.key("0")
    expect(input.shown()).toBe("0")
    input.press("5")
    expect(input.count()).toBe(5)
  })
  it("xóa trắng để gõ lại thì giữ số cũ; quá giới hạn vẫn hiện chữ đang gõ", () => {
    const input = session(emptyGuestMix(4))
    input.key("")
    expect([input.shown(), input.count()]).toEqual(["", 4])
    input.key("75")
    expect([input.shown(), input.count()]).toEqual(["75", 60])
  })
  it("bấm + khi ô còn đang gõ thì hiện số mới", () => {
    const input = session(emptyGuestMix(2))
    input.key("5")
    input.step(1)
    expect(input.shown()).toBe("6")
  })
})
