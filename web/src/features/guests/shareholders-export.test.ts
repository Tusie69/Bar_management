import { describe, expect, it } from "vitest"
import type { LookupCustomer } from "@/domain/models"
import { csvCell, shareholdersCsv, shareholdersFileName } from "./shareholders-export"

const base: LookupCustomer = {
  id: 1,
  name: "Anh Tùng",
  phoneNumber: "+84901234678",
  visitCount: 3,
  lastReservationAt: null,
  lastVisitAt: new Date("2026-12-10T15:00:00Z"),
  isShareholder: true,
  version: 2,
}

describe("xuất cổ đông CSV", () => {
  it("có BOM, tiêu đề, số điện thoại dạng 0xxx và ngày dd/mm/yyyy", () => {
    const csv = shareholdersCsv([base, { ...base, id: 2, name: "Chị Lan", phoneNumber: null, lastVisitAt: null }])
    expect(csv.startsWith("﻿")).toBe(true)
    const lines = csv.slice(1).trimEnd().split("\r\n")
    expect(lines[0]).toBe("STT,Tên,Số điện thoại,Số lượt đến,Lần đến gần nhất")
    expect(lines[1]).toBe("1,Anh Tùng,0901 234 678,3,10/12/2026")
    expect(lines[2]).toBe("2,Chị Lan,,3,")
  })

  it("bọc ô có dấu phẩy/ngoặc kép và chặn công thức", () => {
    expect(csvCell('A, "B"')).toBe('"A, ""B"""')
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)")
  })

  it("tên file theo ngày", () => {
    expect(shareholdersFileName(new Date("2026-12-12T05:00:00Z"))).toBe("co-dong-2026-12-12.csv")
  })
})
