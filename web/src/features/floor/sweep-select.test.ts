import { describe, expect, it } from "vitest"
import { sweepSelection, tablesAlongSegment } from "./sweep-select"

/** Dải ghế bar MID9: 9 ghế cao 30, khe 6, tâm x 249, ghế 9 ở trên cùng (y 265). */
const seats = Array.from({ length: 9 }, (_, i) => ({ id: 9 - i, x: 249, y: 265 + i * 36, w: 142, h: 30 }))

describe("tablesAlongSegment", () => {
  it("rê dọc qua dải ghế: đủ 9 ghế theo thứ tự gặp", () => {
    expect(tablesAlongSegment(seats, { x: 249, y: 260 }, { x: 249, y: 553 })).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
  })

  it("rê nhanh: chỉ có hai đầu đoạn vẫn không sót ghế ở giữa", () => {
    expect(tablesAlongSegment(seats, { x: 240, y: 265 }, { x: 260, y: 409 })).toEqual([9, 8, 7, 6, 5])
  })

  it("rê ngược lên: thứ tự theo hướng rê", () => {
    expect(tablesAlongSegment(seats, { x: 249, y: 409 }, { x: 249, y: 337 })).toEqual([5, 6, 7])
  })

  it("quẹt sượt mép ô bên cạnh (trong 20% sát mép) không tính ô đó", () => {
    const col = [
      { id: 100, x: 79, y: 300, w: 110, h: 46 }, // mép phải 134
      { id: 200, x: 249, y: 300, w: 142, h: 30 },
    ]
    // Đi dọc x 131: trong ô 100 nhưng nằm ở 20% sát mép phải (phần giữa chỉ tới x 112).
    expect(tablesAlongSegment(col, { x: 131, y: 260 }, { x: 131, y: 340 })).toEqual([])
    expect(tablesAlongSegment(col, { x: 100, y: 260 }, { x: 100, y: 340 })).toEqual([100])
  })

  it("đứng yên trong một ô: trả ô đó", () => {
    expect(tablesAlongSegment(seats, { x: 249, y: 265 }, { x: 249, y: 265 })).toEqual([9])
  })
})

describe("sweepSelection (kiểu tô)", () => {
  /** Lựa chọn là tập hợp: so sau khi sắp xếp. */
  const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b)
  const groups = [[3, 4]]
  const membersOf = (id: number) => groups.find((g) => g.includes(id)) ?? [id]

  it("bàn đầu chưa chọn: thêm mọi bàn đi qua, qua một bàn của cụm thì thêm cả cụm", () => {
    expect(sorted(sweepSelection({ base: [9], swept: [7, 6, 5, 4], membersOf }))).toEqual(sorted([9, 7, 6, 5, 4, 3]))
  })

  it("đang thêm mà rê qua bàn đã chọn: giữ nguyên, không bỏ", () => {
    expect(sorted(sweepSelection({ base: [6], swept: [7, 6, 5], membersOf }))).toEqual(sorted([6, 7, 5]))
  })

  it("bàn đầu đã chọn: bỏ mọi bàn đi qua", () => {
    expect(sorted(sweepSelection({ base: [9, 8, 7, 6], swept: [8, 7, 1], membersOf }))).toEqual(sorted([9, 6]))
  })

  it("bàn đầu thuộc cụm đã chọn đủ: bỏ cả cụm", () => {
    expect(sorted(sweepSelection({ base: [3, 4, 5], swept: [4, 5], membersOf }))).toEqual(sorted([]))
  })

  it("Sửa cụm: bàn của cụm đang sửa thêm/bỏ từng bàn", () => {
    expect(sorted(sweepSelection({ base: [3, 4], swept: [4], membersOf, editMembers: [3, 4] }))).toEqual(sorted([3]))
    expect(sorted(sweepSelection({ base: [3], swept: [4, 5], membersOf, editMembers: [3, 4] }))).toEqual(sorted([3, 4, 5]))
  })

  it("không có bàn nào đi qua: giữ nguyên lựa chọn", () => {
    expect(sorted(sweepSelection({ base: [1, 2], swept: [], membersOf }))).toEqual(sorted([1, 2]))
  })
})
