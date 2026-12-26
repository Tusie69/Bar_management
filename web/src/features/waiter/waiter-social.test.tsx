import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { SocialGroupView } from "@/domain/social"
import { preparationTableLabel } from "../preparation/preparation-presentation"
import { ReadyTicketCard } from "./waiter-notifications"
import { buildSocialSheetView, WaiterSocialList } from "./waiter-social"

const group: SocialGroupView = {
  visitId: 7,
  version: 2,
  socialNo: 4,
  label: "Khách lẻ #4",
  guestName: null,
  partySize: 2,
  startedAt: new Date("2026-12-22T16:10:00Z"),
  payment: "OPEN",
}

describe("khu Social của Phục vụ", () => {
  it("danh sách có tên nhóm và nhãn tiền", () => {
    const html = renderToStaticMarkup(
      <WaiterSocialList social={{ tableId: 1, groupCount: 1, guestCount: 2, groups: [group] }} onPick={() => {}} />,
    )
    expect(html).toContain("Khách lẻ #4")
    expect(html).toContain("đang có bill")
  })

  it("mở đúng lượt khách, gọi món được, không đổi hay ghép bàn", () => {
    const view = buildSocialSheetView(group, new Date("2026-12-22T16:40:00Z"), true)
    expect(view).toMatchObject({ title: "Social · Khách lẻ #4", servedLabel: "30 phút", currentTableIds: [] })
    expect(view.capability).toMatchObject({ visitId: 7, canOrder: true, canRearrange: false })
  })

  it("phiếu Bar/Bếp và báo xong món ghi tên nhóm, không ghi SOCIAL", () => {
    expect(preparationTableLabel(["SOCIAL"], "Nam")).toBe("Social · Nam")
    expect(preparationTableLabel(["A1"], null)).toBe("A1")
    const html = renderToStaticMarkup(
      <ReadyTicketCard
        notification={{
          eventId: 1,
          ticketId: 1,
          visitId: 7,
          orderedByUserId: 1,
          station: "BAR",
          audience: "ORDERED_BY_USER",
          createdAt: "2026-12-22T16:40:00Z",
          acknowledgedAt: null,
          tableCodes: ["SOCIAL"],
          socialLabel: "Nam",
        }}
        onOpen={() => {}}
      />,
    )
    expect(html).toContain("đã xong món cho Social · Nam")
  })
})

it("mỗi nhóm đứng có sẵn nút Gọi món, chỉ khi người dùng gọi món được", () => {
  const social = { tableId: 1, groupCount: 1, guestCount: 2, groups: [group] }
  const label = `aria-label="Gọi món: ${group.label}"`
  expect(renderToStaticMarkup(<WaiterSocialList social={social} onPick={() => {}} onOrder={() => {}} />)).toContain(
    label,
  )
  expect(renderToStaticMarkup(<WaiterSocialList social={social} onPick={() => {}} />)).not.toContain(label)
})
