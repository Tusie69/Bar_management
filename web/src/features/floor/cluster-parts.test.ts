import { describe, expect, it } from "vitest"
import type { TableView } from "@/domain/models"
import { clusterParts } from "./floor-visual-rules"

const t = (id: number, x: number, y: number): TableView =>
  ({ id, code: `T${id}`, kind: "TABLE", x, y, w: 30, h: 20, zoneId: 1 }) as unknown as TableView

describe("clusterParts — 19/12/2026 ghép bàn khác khu", () => {
  it("cụm liền nhau vẫn là một khung", () => {
    const a = t(1, 0, 0)
    const b = t(2, 32, 0)
    expect(clusterParts([a, b], [a, b, t(3, 0, 100)]).map((p) => p.map((x) => x.id))).toEqual([[1, 2]])
  })

  it("hai bàn xa nhau có bàn khách khác ở giữa thành hai khung", () => {
    const a = t(1, 0, 0)
    const b = t(2, 0, 120)
    const between = t(3, 0, 60)
    expect(clusterParts([a, b], [a, between, b]).map((p) => p.map((x) => x.id))).toEqual([[1], [2]])
  })

  it("không có gì ở giữa thì vẫn gộp một khung", () => {
    const a = t(1, 0, 0)
    const b = t(2, 0, 120)
    expect(clusterParts([a, b], [a, b, t(3, 200, 60)])).toHaveLength(1)
  })
})
