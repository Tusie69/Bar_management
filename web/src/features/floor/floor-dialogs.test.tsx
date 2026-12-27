import type { ComponentProps, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GuestMix } from "@/domain/guest-mix"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const buttons = vi.hoisted(() => new Map<string, ComponentProps<"button">>())
vi.mock("@/components/ui/button", () => ({
  Button: ({ variant: _v, size: _s, ...props }: ComponentProps<"button"> & { variant?: string; size?: string }) => {
    buttons.set(props["aria-label"] ?? String(props.children), props)
    return <button {...props} />
  },
}))
vi.mock("@/components/ui/dialog", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Dialog: Box,
    DialogContent: Box,
    DialogDescription: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: Box,
  }
})

import { GuestCountDialog } from "./floor-dialogs"

const MIX: GuestMix = { local: 2, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }
const render = (guests: { partySize: number; guestMix?: GuestMix | null }, readOnly = false) => {
  const onConfirm = vi.fn(async () => undefined)
  const html = renderToStaticMarkup(
    <GuestCountDialog
      open
      onOpenChange={() => undefined}
      title="Check-in Nam"
      description="Bàn B3"
      guests={guests}
      readOnly={readOnly}
      confirmLabel="Check-in"
      onConfirm={onConfirm}
    />,
  )
  return { html, onConfirm }
}

beforeEach(() => buttons.clear())

describe("GuestCountDialog", () => {
  it("hộp check-in cho sửa số khách theo tệp", () => {
    const { html } = render({ partySize: 5, guestMix: MIX })
    expect(html).toContain("Tăng khách Nga")
    expect(html).toContain(">5 khách<")
    expect(html).not.toContain("Đổi số khách cần sửa booking trước")
  })
  it("booking cũ chưa phân loại: không chạm thì chỉ gửi số khách", () => {
    const { html, onConfirm } = render({ partySize: 5, guestMix: null })
    expect(html).toContain("5 khách, chưa có quốc tịch")
    buttons.get("Check-in")!.onClick!({} as never)
    expect(onConfirm).toHaveBeenCalledWith({ partySize: 5 })
  })
  it("chỗ máy chủ không nhận sửa số thì chỉ đọc, kèm tệp khách", () => {
    const { html } = render({ partySize: 5, guestMix: MIX }, true)
    expect(html).toContain("5 khách (Local 2, NNN Nga 3)")
    expect(html).not.toContain("Tăng khách")
  })
})
