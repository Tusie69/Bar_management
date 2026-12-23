import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { SocialSwitch } from "@/components/social-switch"

const session = vi.hoisted(() => ({ principal: { venueId: 11 } }))
vi.mock("@/state/session", () => ({
  useSession: (select: (state: typeof session) => unknown) => select(session),
}))
vi.mock("@/hooks/use-data", () => ({
  useVenueSettings: () => ({ data: { socialEnabled: true } }),
  useSetSocialEnabled: () => ({ isPending: false }),
}))

describe("Khách đứng theo quán của phiên đăng nhập", () => {
  it("ẩn công tắc ngoài MID9 dù dữ liệu cũ vẫn bật", () => {
    const draw = (venueId: number) => {
      session.principal.venueId = venueId
      return renderToStaticMarkup(<SocialSwitch canEdit />)
    }
    expect(draw(11)).toContain("Khách đứng")
    for (const id of [12, 1, 999]) expect(draw(id)).toBe("")
    expect(draw(11)).toContain("Khách đứng")
  })
})
