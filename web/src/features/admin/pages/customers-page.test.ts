import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { MemoryRouter, Route, Routes } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CustomerProfile, CustomerSummary, CustomerVisit } from "@/domain/models"

const state = vi.hoisted(() => ({
  guestMix: true,
  list: [] as unknown[],
  profile: undefined as unknown,
  useCustomers: vi.fn(),
}))
vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined })
})

vi.mock("@/domain/guest-mix-venue", () => ({ supportsGuestMix: () => state.guestMix, guestMixEnabled: true }))
vi.mock("@/state/session", () => ({ useSession: () => null }))
vi.mock("@/services", () => ({ api: { mode: "http" } }))
vi.mock("@/components/reveal-phone", () => ({ RevealPhone: () => null }))
vi.mock("@/hooks/use-data", () => ({
  useCustomers: (...args: unknown[]) => {
    state.useCustomers(...args)
    return { data: state.list, isPending: false, isError: false }
  },
  useCustomer: () => ({ data: state.profile, isPending: false, isError: false }),
  useCatalog: () => ({ data: { tables: [] } }),
  useNow: () => new Date("2026-12-24T13:00:00Z"),
}))

import AdminCustomersPage from "./customers-page"

const at = new Date("2026-12-20T13:00:00Z")
const summary: CustomerSummary = {
  id: 7,
  displayName: "Ivan",
  phoneLast3: "678",
  phoneMasked: "*******678",
  visitCount: 2,
  lastVisitAt: at,
  totalSpentVnd: 385_000,
}
const visit = {
  id: 1,
  origin: "WALK_IN",
  guestCount: 2,
  startedAt: at,
  endedAt: at,
  endReason: "GUEST_LEFT",
  tableIds: [],
  symbolNo: null,
  businessDate: "2026-12-20",
  note: null,
  orderedItems: [{ name: "Gin Tonic", variantName: "Ly", quantity: 3 }],
} as unknown as CustomerVisit
const profile: CustomerProfile = {
  ...summary,
  version: 1,
  notes: null,
  createdAt: at,
  visits30d: 2,
  visits90d: 2,
  averageParty: 2,
  visitsByMonth: [],
  paidVisitCount: 2,
  averageSpentVnd: 192_500,
  visits: [visit],
  reservations: [],
}

/** Chữ trên trang, bỏ thẻ và mốc chú thích React chèn giữa các đoạn chữ. */
function page(path: string): string {
  const html = renderToString(
    createElement(
      MemoryRouter,
      { initialEntries: [`/admin/customers${path}`] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/admin/customers/*", element: createElement(AdminCustomersPage) }),
      ),
    ),
  )
  return html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|")
}

beforeEach(() => {
  state.guestMix = true
  state.list = [summary]
  state.profile = profile
  state.useCustomers.mockClear()
})

describe("Khách hàng · lọc theo nhóm và tổng chi tiêu", () => {
  it("MID9 và Blank có bốn nhóm; chọn Nga thì hỏi máy chủ đúng nhóm đó", () => {
    const text = page("?g=russian")
    for (const label of ["|Việt|", "|Nga|", "|Châu Âu|", "|Châu Á|"]) expect(text).toContain(label)
    expect(state.useCustomers).toHaveBeenLastCalledWith("", "russian")
    expect(text).toContain("385.000đ")
    expect(text).toContain("gồm VAT")
  })

  it("21GAM không hiện bộ lọc nhóm và bỏ qua nhóm ghi sẵn trên đường dẫn", () => {
    state.guestMix = false
    expect(page("?g=russian")).not.toContain("Châu Âu")
    expect(state.useCustomers).toHaveBeenLastCalledWith("", null)
  })

  it("khách chưa có bill hiện Chưa có dữ liệu, không hiện 0", () => {
    state.list = [{ ...summary, totalSpentVnd: null }]
    const text = page("")
    expect(text).toContain("Chưa có dữ liệu")
    expect(text).not.toContain("|0đ|")
  })

  it("người không có quyền xem tiền thì không có cột chi tiêu", () => {
    const { totalSpentVnd: _hidden, ...rest } = summary
    state.list = [rest]
    expect(page("")).not.toContain("Tổng chi tiêu")
  })
})

describe("Hồ sơ khách · chi tiêu và món đã gọi", () => {
  it("hiện tổng, trung bình mỗi lượt đã thu và món của từng lượt", () => {
    const text = page("/7")
    expect(text).toContain("385.000đ")
    expect(text).toContain("192.500đ")
    expect(text).toContain("gồm VAT")
    expect(text).toContain("3 × Gin Tonic (Ly)")
  })

  it("chưa có bill thì hai ô chi tiêu là Chưa có dữ liệu", () => {
    state.profile = { ...profile, totalSpentVnd: null, averageSpentVnd: null, paidVisitCount: 0 }
    const text = page("/7")
    expect(text.match(/Chưa có dữ liệu/g)).toHaveLength(2)
    expect(text).not.toContain("|0đ|")
  })

  it("không có quyền xem tiền thì nói rõ, không báo là chưa có dữ liệu", () => {
    const { totalSpentVnd: _total, averageSpentVnd: _average, paidVisitCount: _count, ...rest } = profile
    state.profile = rest
    const text = page("/7")
    expect(text).toContain("Cần quyền xem báo cáo")
    expect(text).not.toContain("Chưa có dữ liệu")
  })
})
