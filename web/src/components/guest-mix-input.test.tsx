import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix, newGuestMix, setGuestGroup, type GuestMix } from "@/domain/guest-mix"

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
  it("tám ô đúng thứ tự, mọi ô bắt đầu từ 0, tổng ở đầu mục", () => {
    const { html } = render(newGuestMix(4))
    expect([...html.matchAll(/aria-label="Tăng khách ([^"]*)"/g)].map((match) => match[1])).toEqual([
      "Việt",
      "Âu",
      "Nga",
      "Trung",
      "Ấn",
      "Nhật",
      "Hàn",
      "Á khác",
    ])
    expect(html).toContain(">0 khách<")
    expect(html).not.toContain("data-filled")
    expect(html).not.toContain("Chưa rõ")
    // Chưa chạm quốc tịch nào thì chưa có nút bớt và ô gõ số.
    expect(html).toContain("Chạm để thêm")
    expect(html).not.toContain("Giảm khách")
  })

  it("ô có khách được tô màu, tổng cộng đủ mọi nước", () => {
    const { html } = render(mix({ local: 2, asian: 3, asianDetail: { chinese: 0, indian: 0, japanese: 0, korean: 1 } }))
    expect(html).toContain(">5 khách<")
    // Việt, Hàn, Á khác.
    expect(html.match(/data-filled="true"/g)).toHaveLength(3)
  })

  it("nút tăng giảm báo đúng quốc tịch mới và giữ nguyên các ô khác", () => {
    const { onChange } = render(mix({ local: 2, russian: 3 }))
    // Mở bản ghi đã có: nút bớt và ô gõ số đứng sẵn ở quốc tịch đầu tiên có khách.
    expect([...buttons.keys()].filter((label) => label.startsWith("Giảm"))).toEqual(["Giảm khách Việt"])
    tap("Tăng khách Nga")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 2, russian: 4 }))
    tap("Tăng khách Hàn")
    expect(onChange).toHaveBeenLastCalledWith(
      mix({ local: 2, russian: 3, asian: 1, asianDetail: { chinese: 0, indian: 0, japanese: 0, korean: 1 } }),
    )
    tap("Giảm khách Việt")
    expect(onChange).toHaveBeenLastCalledWith(mix({ local: 1, russian: 3 }))
  })

  it("tổng về 0 được, chạm giới hạn thì không thêm nữa", () => {
    const { onChange } = render(emptyGuestMix(1))
    tap("Giảm khách Việt")
    expect(onChange).toHaveBeenLastCalledWith(emptyGuestMix(0))
    const full = render(mix({ local: 58, russian: 2 }), { max: 60 })
    tap("Tăng khách Việt")
    tap("Tăng khách Nga")
    expect(full.onChange).not.toHaveBeenCalled()
  })

  it("bản ghi cũ: khách Á chưa tách hiện riêng tên, Chưa rõ chỉ bớt được", () => {
    const { html, onChange } = render(mix({ local: 1, asian: 2, foreignUnknown: 2 }))
    expect(html).toContain("Á chưa tách")
    expect(html).not.toContain("Á khác")
    tap("Chọn Chưa rõ")
    expect(onChange).not.toHaveBeenCalled()
    const only = render(mix({ foreignUnknown: 2 }))
    tap("Giảm khách Chưa rõ")
    expect(only.onChange).toHaveBeenLastCalledWith(mix({ foreignUnknown: 1 }))
  })

  it("disabled khóa mọi nút sửa số", () => {
    render(mix({ local: 3, russian: 3 }), { disabled: true })
    for (const [label, props] of buttons) if (/^(Tăng|Giảm|\d)/.test(label)) expect(props.disabled, label).toBe(true)
  })
})

describe("GuestMixField", () => {
  it("check-in booking cũ: mời phân loại, chạm mới đếm từ 0", () => {
    const onChange = vi.fn()
    const html = renderToStaticMarkup(<GuestMixField stored={{ partySize: 5 }} edited={null} onChange={onChange} />)
    expect(html).toContain("5 khách, chưa có quốc tịch")
    expect(html).not.toContain("Tăng khách")
    tap("Phân loại")
    expect(onChange).toHaveBeenCalledWith(emptyGuestMix(0))
  })
  it("form bắt buộc mở sẵn các ô từ 0 và nhắc số khách đang ghi, không có nút Để sau", () => {
    const html = renderToStaticMarkup(
      <GuestMixField stored={{ partySize: 5 }} edited={null} onChange={() => undefined} required />,
    )
    expect(html).toContain("Đang ghi 5 khách, chưa có quốc tịch.")
    expect(html).toContain(">0 khách<")
    expect(html).not.toContain("Để sau")
  })
  it("đã phân loại thì hiện ô nhập theo quốc tịch", () => {
    expect(
      renderToStaticMarkup(
        <GuestMixField
          stored={{ partySize: 5, guestMix: mix({ local: 5 }) }}
          edited={null}
          onChange={() => undefined}
        />,
      ),
    ).toContain(">5 khách<")
  })
  it("lỡ chạm Phân loại thì Để sau trả về trạng thái chưa chạm", () => {
    const onChange = vi.fn()
    renderToStaticMarkup(<GuestMixField stored={{ partySize: 5 }} edited={mix({ local: 6 })} onChange={onChange} />)
    tap("Để sau")
    expect(onChange).toHaveBeenCalledWith(null)
  })
  it("bản ghi đang có tệp thì không có nút Để sau", () => {
    const html = renderToStaticMarkup(
      <GuestMixField
        stored={{ partySize: 5, guestMix: mix({ local: 5 }) }}
        edited={mix({ local: 6 })}
        onChange={() => undefined}
      />,
    )
    expect(html).not.toContain("Để sau")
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
