import { describe, expect, it } from "vitest"
import type { ClaimView } from "@/domain/models"
import { DROP_VOCAB, joinCodes, previewTableDrop, type DropTone } from "./drop-preview"
import { resolveTableDrop, type DropPermissions, type TableDropPlan } from "./table-drag"
import { fromVenueLocal } from "@/lib/time"
import type { FloorModel } from "./use-floor-model"

const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ kind: "reservation", tableIds: [], partySize: 2, version: 1, displayName: "Khách", ...over }) as ClaimView

const LABELS: Record<number, string> = {
  2: "A2",
  3: "B3",
  4: "B4",
  5: "B5",
  6: "B6",
  7: "B7",
  8: "B8",
  11: "A1",
  12: "A2b",
  13: "A3",
  14: "A4",
}

/**
 * B7 + B8 booking 1 (Lan, nhóm), B4 booking 2 (Nguyễn Văn An Khang), A2 khách đang ngồi (Minh), B3 trống,
 * B5 trống, B6 giữ từ Bàn chờ; cụm trống A1 + A2b, cụm trống A3 + A4.
 */
function model(): FloorModel {
  const lan = claim({ reservationId: 1, tableIds: [7, 8], displayName: "Lan" })
  const an = claim({ reservationId: 2, tableIds: [4], displayName: "Nguyễn Văn An Khang" })
  const minh = claim({ kind: "visit", visitId: 9, tableIds: [2], displayName: "Minh" })
  const hold = claim({ kind: "waitlist_hold", waitlistEntryId: 3, tableIds: [6], displayName: "Chờ" })
  const claims = new Map<number, ClaimView>([
    [7, lan],
    [8, lan],
    [4, an],
    [2, minh],
    [6, hold],
  ])
  const ids = [2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14]
  return {
    states: new Map(ids.map((id) => [id, { tableId: id, claim: claims.get(id) ?? null }])),
    freeIds: new Set(ids.filter((id) => !claims.has(id))),
    label: (id: number) => LABELS[id] ?? String(id),
    floor: {
      businessDate: "2026-12-14",
      groups: [
        { id: 1, symbolNo: 1, tableIds: [7, 8] },
        { id: 2, symbolNo: 2, tableIds: [11, 12], version: 1 },
        { id: 3, symbolNo: 3, tableIds: [13, 14], version: 1 },
      ],
    },
  } as unknown as FloorModel
}

const ALL: DropPermissions = { canMoveVisit: true, canAssign: true, canCombine: true, canGroup: true }

function preview(
  fromId: number,
  toId: number | null,
  opts: { pending?: number[]; perms?: DropPermissions; saving?: boolean } = {},
) {
  const m = model()
  const plan =
    toId === null ? null : resolveTableDrop(m, fromId, toId, opts.pending ?? [], opts.perms ?? ALL, opts.saving)
  return previewTableDrop(plan, {
    fromIds: m.states.get(fromId)?.claim?.tableIds ?? [fromId],
    overId: toId,
    label: m.label,
    groupOf: (id) => m.floor!.groups.find((g) => g.tableIds.includes(id))?.tableIds ?? [id],
    idleGroup: fromId === 11,
  })
}

/** Góp ý 14/12/2026: nhãn chỉ nói bàn nào sang bàn nào; loại thao tác do biểu tượng + màu nói. */
describe("14/12/2026 — nhãn kéo chỉ còn mã bàn", () => {
  it("đổi bàn sang bàn trống", () => {
    expect(preview(2, 3)).toMatchObject({ tone: "move", text: "A2 → B3" })
    expect(preview(7, 3)).toMatchObject({ tone: "move", text: "B7 + B8 → B3" })
  })

  it("đổi chỗ hai bên, không có tên khách", () => {
    expect(preview(7, 4)).toMatchObject({ tone: "swap", text: "B7 + B8 ↔ B4" })
    expect(preview(2, 4)).toMatchObject({ tone: "swap", text: "A2 ↔ B4" })
  })

  it("ghép bàn trống, gộp hai cụm, thêm bàn cho khách", () => {
    expect(preview(3, 5)).toMatchObject({ tone: "merge", text: "B3 + B5" })
    expect(preview(11, 13)).toMatchObject({ tone: "merge", text: "A1 + A2b + A3 + A4" })
    expect(preview(3, 2)).toMatchObject({ tone: "merge", text: "B3 + A2" })
  })

  it("bị chặn: vẫn chỉ mã bàn (lý do báo khi thả)", () => {
    expect(preview(2, 6)).toMatchObject({ tone: "blocked", text: "A2 → B6" })
    expect(preview(2, 3, { pending: [3] })).toMatchObject({ tone: "blocked", text: "A2 → B3" })
    expect(preview(2, 4, { perms: { ...ALL, canAssign: false } })).toMatchObject({ tone: "blocked", text: "A2 → B4" })
  })

  it("đang lưu thao tác trước: nhãn báo chặn, đúng như lúc thả", () => {
    expect(preview(2, 3, { saving: true })).toMatchObject({ tone: "blocked", text: "A2 → B3" })
    expect(resolveTableDrop(model(), 2, 3, [], ALL, true)).toEqual({
      kind: "blocked",
      message: "Đang lưu thao tác trước. Đợi một chút rồi kéo lại.",
    })
  })

  it("chưa chọn bàn đích hoặc thả lên chính mình", () => {
    expect(preview(2, null)).toMatchObject({ tone: "idle", text: "A2 → ?" })
    expect(preview(11, null)).toMatchObject({ tone: "idle", text: "Tách A1" })
    expect(preview(7, 8)).toMatchObject({ tone: "idle", text: "B7 + B8 → ?" })
  })

  it("viền bàn đích theo đúng quyết định thả, không phải cả cụm", () => {
    expect(preview(2, 3).targetIds).toEqual([3])
    expect(preview(7, 4).targetIds).toEqual([4])
    expect(preview(3, 5).targetIds).toEqual([5])
    expect(preview(11, 13).targetIds).toEqual([13, 14])
    expect(preview(3, 2).targetIds).toEqual([2])
    expect(preview(2, 6).targetIds).toEqual([6])
    expect(preview(2, null).targetIds).toEqual([])
  })

  it("danh sách bàn dài gộp lại", () => {
    expect(joinCodes(["A1", "A2"])).toBe("A1 + A2")
    expect(joinCodes(["A1", "A2", "A3", "A4"])).toBe("A1 + A2 + 2 bàn")
  })

  it("từ vựng chung cho chú giải", () => {
    expect(DROP_VOCAB.move.verb).toBe("Đổi bàn")
    expect(DROP_VOCAB.swap.verb).toBe("Đổi chỗ")
    expect(DROP_VOCAB.merge.verb).toBe("Ghép")
    expect(DROP_VOCAB.blocked.verb).toBe("Không thả được")
  })

  it("preview equals the plan onDrop acts on", () => {
    const toneOf: Record<TableDropPlan["kind"], DropTone> = {
      none: "idle",
      blocked: "blocked",
      move: "move",
      swap: "swap",
      swapSeated: "swap",
      merge: "merge",
      combine: "merge",
    }
    const ids = [2, 3, 4, 5, 6, 7, 8, 11, 13]
    const perms: DropPermissions[] = [
      ALL,
      { ...ALL, canAssign: false },
      { ...ALL, canCombine: false },
      { ...ALL, canMoveVisit: false },
    ]
    for (const p of perms)
      for (const from of ids)
        for (const to of ids) {
          const m = model()
          const plan = resolveTableDrop(m, from, to, [5], p)
          expect(preview(from, to, { pending: [5], perms: p }).tone, `${from}→${to}`).toBe(toneOf[plan.kind])
        }
  })
})

describe("review 14/12/2026 — chữ trên nhãn đọc được ở cả chế độ sáng và tối", () => {
  it("mỗi loại nhãn có màu chữ riêng", () => {
    expect(DROP_VOCAB.move.fgVar).toBe("var(--primary-foreground)")
    expect(DROP_VOCAB.swap.fgVar).toBe("var(--drop-swap-fg)")
    expect(DROP_VOCAB.merge.fgVar).toBe("var(--drop-merge-fg)")
    expect(DROP_VOCAB.blocked.fgVar).toBe("var(--destructive-foreground)")
  })
})

describe("21/12/2026 — nhãn kéo kèm giờ đặt của bàn đích", () => {
  const at = fromVenueLocal("2026-12-21", "21:30")
  const bookingAt = (ids: readonly number[]) => (ids.includes(3) ? at : null)
  const withBooking = (fromId: number, toId: number) => {
    const m = model()
    return previewTableDrop(resolveTableDrop(m, fromId, toId, [], ALL), {
      fromIds: m.states.get(fromId)?.claim?.tableIds ?? [fromId],
      overId: toId,
      label: m.label,
      groupOf: (id) => m.floor!.groups.find((g) => g.tableIds.includes(id))?.tableIds ?? [id],
      idleGroup: false,
      bookingAt,
    })
  }

  it("đổi bàn sang bàn có lịch đặt: thêm đuôi giờ", () => {
    expect(withBooking(2, 3)).toMatchObject({ tone: "move", text: "A2 → B3 · đặt 21:30" })
  })

  it("ghép bàn có lịch đặt vào khách đang ngồi: thêm đuôi giờ", () => {
    expect(withBooking(3, 2)).toMatchObject({ tone: "merge", text: "B3 + A2 · đặt 21:30" })
  })

  it("đổi chỗ và bàn không có lịch: không có đuôi", () => {
    expect(withBooking(2, 4)).toMatchObject({ tone: "swap", text: "A2 ↔ B4" })
    expect(withBooking(2, 5)).toMatchObject({ tone: "move", text: "A2 → B5" })
  })
})
