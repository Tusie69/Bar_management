import { TooltipProvider } from "@/components/ui/tooltip"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({ denied: [] as string[], venueId: 11 }))
vi.mock("@/services", () => ({ api: {}, newIdempotencyKey: () => "k" }))
vi.mock("@/hooks/use-action", () => ({ useAction: () => ({ pending: false, run: async () => null }) }))
vi.mock("@/hooks/use-data", () => ({
  useBusinessDate: () => "2026-12-22",
  useCustomerSuggestions: () => ({ data: undefined }),
}))
vi.mock("@/state/session", () => ({
  useCan: (permission: string) => !env.denied.includes(permission),
  useSession: (select: (state: { principal: { venueId: number } }) => unknown) =>
    select({ principal: { venueId: env.venueId } }),
}))
vi.mock("@/components/dialogs", () => ({ ConfirmAction: () => null }))

import type { SocialGroupView } from "@/domain/social"
import { ReceptionSocial, SocialGroupForm, SocialGroups } from "./social-sheet"

const group = (patch: Partial<SocialGroupView> = {}): SocialGroupView => ({
  visitId: 7,
  version: 1,
  socialNo: 1,
  label: "Nam",
  guestName: "Nam",
  partySize: 3,
  startedAt: new Date("2026-12-22T16:10:00Z"),
  payment: "NONE",
  guestMix: { local: 1, russian: 2, european: 0, asian: 0, foreignUnknown: 0 },
  phoneLast3: null,
  ...patch,
})
const draw = (groups: SocialGroupView[]) =>
  renderToStaticMarkup(
    <SocialGroups
      social={{ tableId: 99, groupCount: groups.length, guestCount: 3, groups }}
      businessDate="2026-12-22"
      startPick={() => {}}
      onClose={() => {}}
    />,
  )
const button = (html: string, text: string) => html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${text}`))?.[0]

beforeEach(() => {
  env.denied = []
  env.venueId = 11
})

describe("danh sách khu Social của Lễ tân", () => {
  it("hiện đúng nhãn và tổng tại MID9, ẩn dữ liệu cũ khi chuyển quán", () => {
    const render = () =>
      renderToStaticMarkup(
        <TooltipProvider>
          <ReceptionSocial
            social={{ tableId: 99, groupCount: 1, guestCount: 3, groups: [group()] }}
            businessDate="2026-12-22"
            startPick={() => {}}
          />
        </TooltipProvider>,
      )
    expect(render()).toContain('aria-label="Khách đứng, 1 nhóm · 3 khách"')
    for (const id of [12, 1]) {
      env.venueId = id
      expect(render()).not.toContain("Khách đứng")
    }
  })

  it("nhóm chưa có bill: cho về được, không có nhãn tiền", () => {
    const html = draw([group()])
    expect(html).toContain("Nam")
    expect(html).not.toContain("đang có bill")
    expect(button(html, "Khách về")).not.toMatch(/disabled=""/)
  })

  it("nhóm còn nợ: khóa nút Khách về và nói lý do", () => {
    const html = draw([group({ payment: "OPEN" })])
    expect(html).toContain("đang có bill")
    expect(button(html, "Khách về")).toMatch(/disabled=""/)
    expect(html).toContain("thu xong mới cho khách về được")
  })

  it("không có quyền thì không có nút tương ứng", () => {
    env.denied = ["visit.walkin", "visit.move", "visit.end"]
    const html = draw([group()])
    for (const text of ["Khách lẻ", "Thêm nhóm", "Sửa", "Xếp vào bàn", "Khách về"]) expect(html).not.toContain(text)
  })
})

describe("form nhóm Social", () => {
  const form = (value?: SocialGroupView) =>
    renderToStaticMarkup(<SocialGroupForm group={value} businessDate="2026-12-22" onDone={() => {}} />)

  it("nhóm đã lưu SĐT thì không được để trống tên", () => {
    const html = form(group({ guestName: null, phoneLast3: "567" }))
    expect(html).toContain("cần có tên")
    expect(button(html, "Lưu nhóm")).toMatch(/disabled=""/)
  })

  it("nhóm mới có ô SĐT, nhóm đang sửa có nút xóa hẳn", () => {
    expect(form()).toContain("Số điện thoại")
    expect(form()).not.toContain("Xóa hẳn")
    expect(form(group())).toContain("Xóa hẳn (nhập nhầm)")
  })
})
