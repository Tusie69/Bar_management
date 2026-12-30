// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type OptionalTablesView } from "@/services/contracts"

const state = vi.hoisted(() => ({
  can: true,
  pending: false,
  view: undefined as unknown,
}))

vi.mock("@/state/session", () => ({ useCan: () => state.can }))
vi.mock("@/hooks/use-data", () => ({
  useOptionalTables: () => ({ data: state.view }),
  useSetOptionalTablesVisible: () => ({ isPending: state.pending, mutate: vi.fn() }),
}))

import { OptionalTablesButton, optionalTablesError } from "./optional-tables-button"

const view = (patch: Partial<OptionalTablesView> = {}): OptionalTablesView => ({
  available: true,
  visible: false,
  codes: ["C3", "A7"],
  ...patch,
})

describe("nút hiện, ẩn bàn C3 và A7", () => {
  beforeEach(() => {
    state.can = true
    state.pending = false
    state.view = view()
  })

  it("chữ theo trạng thái đang có", () => {
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toContain("Hiện bàn C3, A7")
    state.view = view({ visible: true })
    const html = renderToStaticMarkup(<OptionalTablesButton />)
    expect(html).toContain("Ẩn bàn C3, A7")
    expect(html).toContain('aria-pressed="true"')
  })

  it("ghi đúng bàn của quán, theo thứ tự máy chủ trả về", () => {
    state.view = view({ codes: ["G4", "V8"] })
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toContain("Hiện bàn G4, V8")
  })

  it("vùng chạm cao ít nhất 44 px", () => {
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toContain("min-h-11")
  })

  it("quán khác, chưa tải xong hoặc thiếu quyền thì không có nút", () => {
    state.view = view({ available: false, codes: [] })
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toBe("")
    state.view = undefined
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toBe("")
    state.view = view()
    state.can = false
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toBe("")
  })

  it("đang gửi thì khoá nút", () => {
    state.pending = true
    expect(renderToStaticMarkup(<OptionalTablesButton />)).toMatch(/<button[^>]* disabled=""/)
  })
})

describe("báo lý do chưa ẩn được", () => {
  const blocked = (tables: unknown) => new ApiError(409, "OPTIONAL_TABLE_IN_USE", "Bàn đang dùng.", { tables })

  it("nêu từng bàn và lý do", () => {
    expect(optionalTablesError(blocked([{ code: "C3", reason: "BOOKED", date: "2027-01-02" }]))).toBe(
      "Chưa ẩn được: C3 có booking ngày 02/01.",
    )
    expect(
      optionalTablesError(
        blocked([
          { code: "A7", reason: "OCCUPIED" },
          { code: "C3", reason: "GROUPED" },
        ]),
      ),
    ).toBe("Chưa ẩn được: A7 đang có khách; C3 đang ghép với bàn khác.")
  })

  it("lỗi khác giữ câu của máy chủ; lỗi lạ có câu chung", () => {
    expect(optionalTablesError(new ApiError(403, "FORBIDDEN", "Bạn không có quyền."))).toBe("Bạn không có quyền.")
    expect(optionalTablesError(blocked(undefined))).toBe("Bàn đang dùng.")
    expect(optionalTablesError("x")).toBe("Không lưu được. Vui lòng thử lại.")
  })
})
