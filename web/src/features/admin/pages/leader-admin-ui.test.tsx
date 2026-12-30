import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { ReconciliationView } from "@/services/contracts"
import { SelfApprovedSection } from "./self-approved-section"
import { ZoneAlert } from "./service-teams-page"

vi.mock("@/state/session", () => ({ useCan: () => true, useSession: () => null }))

it("Đối soát: ai, bàn, giờ, món, tiền của từng đơn leader tự duyệt", () => {
  const orders: NonNullable<ReconciliationView["selfApproved"]> = [
    {
      orderId: 5,
      visitId: 7,
      approvedBy: "Lan",
      submittedAt: "2027-01-04T14:05:00.000Z",
      tableCodes: ["A1", "A2"],
      socialLabel: null,
      amountVnd: 100_000,
      lines: [{ itemName: "Bia", variantDisplayName: "Ly", quantity: 3, cancelledQuantity: 1 }],
    },
  ]
  const html = renderToStaticMarkup(<SelfApprovedSection orders={orders} />)
  for (const text of ["Leader tự duyệt", "Lan", "21:05", "A1", "A2", "3× Bia (Ly)", "đã trả 1", "100.000"])
    expect(html).toContain(text)
  expect(renderToStaticMarkup(<SelfApprovedSection orders={[]} />)).toContain("Không có đơn nào")
})

it("Nhóm và khu: báo đỏ từng khu thiếu leader, đủ thì im", () => {
  const html = renderToStaticMarkup(<ZoneAlert zones={["Khu B", "Quầy Bar"]} leaderOrdersOn />)
  expect(html).toContain('role="alert"')
  expect(html).toContain("Khu B chưa có leader")
  expect(html).toContain("Quầy Bar chưa có leader")
  expect(renderToStaticMarkup(<ZoneAlert zones={[]} leaderOrdersOn />)).toBe("")
})
