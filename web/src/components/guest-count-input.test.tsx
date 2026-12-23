import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { emptyGuestMix } from "@/domain/guest-mix"

vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: false }))

import { GuestMixField, GuestMixInput, GuestMixLine } from "./guest-mix-input"

const noop = () => undefined
const radios = (html: string) => [...html.matchAll(/role="radio"/g)].length

it("21GAM: form đặt bàn là hàng 1–8 và 9+, không có tệp khách", () => {
  const html = renderToStaticMarkup(<GuestMixInput value={emptyGuestMix(4)} onChange={noop} />)
  expect(radios(html)).toBe(9)
  expect(html).toMatch(/aria-checked="true" aria-label="4 khách"/)
  expect(html).not.toMatch(/Việt|nước ngoài/)
})

it("21GAM: từ 9 khách hiện ô gõ số", () => {
  const html = renderToStaticMarkup(<GuestMixInput value={emptyGuestMix(12)} onChange={noop} />)
  expect(html).toMatch(/aria-checked="true" aria-label="9 khách trở lên"/)
  expect(html).toContain('value="12"')
})

it("21GAM: Walk-in tại bàn chỉ có nút tới giới hạn, hộp ngắn dùng − / +", () => {
  const quick = renderToStaticMarkup(
    <GuestMixInput value={emptyGuestMix(2)} onChange={noop} max={6} countLayout="quick" />,
  )
  expect(radios(quick)).toBe(6)
  const stepper = renderToStaticMarkup(<GuestMixInput value={emptyGuestMix(2)} onChange={noop} compact />)
  expect(radios(stepper)).toBe(0)
  expect(stepper).toContain("Tăng số khách")
})

it("21GAM: sửa booking hiện thẳng số khách, không bắt phân loại, kể cả bản ghi đã có tệp", () => {
  const guestMix = { ...emptyGuestMix(2), russian: 3 }
  const html = renderToStaticMarkup(
    <>
      <GuestMixField stored={{ partySize: 5, guestMix }} edited={null} onChange={noop} />
      <GuestMixLine mix={guestMix} />
    </>,
  )
  expect(html).toMatch(/aria-checked="true" aria-label="5 khách"/)
  expect(html).not.toMatch(/Phân loại|phân loại|Nga/)
})
