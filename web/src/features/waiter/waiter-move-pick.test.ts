import { expect, it } from "vitest"
import type { FloorActionModel } from "../floor/floor-actions"
import { movePickState } from "./waiter-move-pick"

it("chọn nhiều bàn, dùng phiên bản mới nhất và dừng khi đoàn đổi chỗ", () => {
  const pick = { visitId: 8, version: 1, sourceIds: [1], partySize: 4 }
  const claim = { visitId: 8, version: 2, tableIds: [1] }
  const model = {
    states: new Map([
      [1, { claim }],
      [2, { claim: { ...claim, visitId: 9 } }],
      [3, {}],
      [4, { nextBookingAt: new Date("2026-12-21T14:30:00Z") }],
    ]),
    freeIds: new Set([3, 4]),
    label: (id: number) => "A" + id,
  } as unknown as FloorActionModel
  const state = movePickState(model, pick, [])!
  expect([1, 2, 3, 4, 5].map(state.canPick)).toEqual([false, false, true, true, false])
  expect(state.claim.version).toBe(2)
  expect(state.hint).toBe("Chạm một hoặc nhiều bàn trống cho đoàn 4 khách.")
  expect(movePickState(model, pick, [3, 4])?.hint).toBe("A4 có lịch đặt 21:30. Vẫn chuyển được.")
  claim.tableIds = [1, 3]
  expect(movePickState(model, pick, [])).toBeNull()
  model.states.delete(1)
  expect(movePickState(model, pick, [])).toBeNull()
})
