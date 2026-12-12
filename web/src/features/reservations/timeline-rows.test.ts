import { describe, expect, test } from "vitest"
import type { TableView } from "@/domain/models"
import { timelineRows } from "./timeline-rows"

const table = (code: string, zoneCode: string, seqNo: number | null = null) =>
  ({ code, zoneCode, seqNo, kind: seqNo === null ? "TABLE" : "BAR_SEAT" }) as TableView

describe("hàng của lịch theo bàn", () => {
  test("cơ sở 1: khu A, B, C rồi Bar, bàn theo mã tự nhiên, ghế bar theo số", () => {
    const rows = timelineRows([table("BAR02", "BAR", 2), table("A10", "A"), table("B3", "B"), table("A2", "A"),
      table("BAR01", "BAR", 1), table("C1", "C")], ["A", "B", "C", "BAR"])
    expect(rows.map((t) => t.code)).toEqual(["A2", "A10", "B3", "C1", "BAR01", "BAR02"])
  })

  test("MID9: theo thứ tự khu của sơ đồ, không bỏ sót khu V/D/E/G", () => {
    const rows = timelineRows([table("G1", "G"), table("V2", "V"), table("BAR01", "BAR", 1), table("D1", "D"),
      table("E1", "E"), table("V10", "V")], ["V", "D", "BAR", "E", "G"])
    expect(rows.map((t) => t.code)).toEqual(["V2", "V10", "D1", "BAR01", "E1", "G1"])
  })

  test("bàn thuộc khu không có trên sơ đồ vẫn có hàng, đứng cuối", () => {
    const rows = timelineRows([table("X1", "X"), table("A1", "A")], ["A"])
    expect(rows.map((t) => t.code)).toEqual(["A1", "X1"])
  })
})
