import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const granted = vi.hoisted(() => new Set<string>())

vi.mock("@/state/session", () => ({ useCan: (permission: string) => granted.has(permission) }))
vi.mock("@/hooks/use-data", () => ({
  useReferrers: () => ({ data: [], isLoading: false, isError: false }),
  useSaveReferrer: () => ({ mutate: () => {}, isPending: false }),
}))

import { ReferrerPicker } from "./referrer-picker"

const html = (source: "STAFF" | "SHAREHOLDER") =>
  renderToString(<ReferrerPicker source={source} value={[]} onChange={() => {}} />)

describe("ReferrerPicker: nút Sửa danh sách trong form đặt bàn", () => {
  beforeEach(() => granted.clear())

  it("chỉ có quyền nhân sự thì không có nút ở cổ đông", () => {
    granted.add("booking.referrer.manage")
    expect(html("STAFF")).toContain("Sửa danh sách</button>")
    expect(html("SHAREHOLDER")).not.toContain("Sửa danh sách")
  })

  it("có cả hai quyền (Lễ tân, Admin, Chủ quán) thì sửa được cả hai", () => {
    granted.add("booking.referrer.manage")
    granted.add("booking.shareholder.manage")
    expect(html("STAFF")).toContain("Sửa danh sách</button>")
    expect(html("SHAREHOLDER")).toContain("Sửa danh sách</button>")
  })

  it("không có quyền thì không có nút", () => {
    expect(html("STAFF")).not.toContain("Sửa danh sách")
    expect(html("SHAREHOLDER")).not.toContain("Sửa danh sách")
  })
})
