import { describe, expect, it, vi } from "vitest"
import { emptyGuestMix } from "./guest-mix"
import { socialTooltipLines, visitPlaceName, visitPlaceText, type SocialGroupView } from "./social"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const group = (no: number): SocialGroupView => ({
  visitId: no,
  version: 1,
  socialNo: no,
  label: `Nhóm ${no}`,
  guestName: `Nhóm ${no}`,
  partySize: 2,
  guestMix: { ...emptyGuestMix(1), russian: 1 },
  startedAt: new Date(),
  payment: "NONE",
})
const groups = (count: number) => Array.from({ length: count }, (_, i) => group(i + 1))

describe("khu Social", () => {
  it("bong bóng liệt kê tối đa 12 nhóm rồi báo còn bao nhiêu", () => {
    expect(socialTooltipLines(groups(12))).toHaveLength(12)
    expect(socialTooltipLines(groups(14)).slice(-2)).toEqual([
      "Nhóm 12 · 2 khách (Local 1, NNN Nga 1)",
      "và 2 nhóm nữa",
    ])
  })

  it("chỗ của lượt khách: tên nhóm Social thay cho mã bàn SOCIAL", () => {
    expect(visitPlaceText({ tableCodes: ["SOCIAL"], socialLabel: "Nam" })).toBe("Social · Nam")
    expect(visitPlaceName({ tableCodes: ["SOCIAL"], socialLabel: "Nam" })).toBe("Social · Nam")
    expect(visitPlaceName({ tableCodes: ["A1", "A2"], socialLabel: null })).toBe("Bàn A1 + A2")
    expect(visitPlaceName({ tableCodes: [] })).toBe("")
  })
})
