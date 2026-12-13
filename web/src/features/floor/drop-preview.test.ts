import { describe, expect, it } from "vitest"
import type { ClaimView } from "@/domain/models"
import { DROP_VOCAB, joinCodes, previewTableDrop, shortName, type DropTone } from "./drop-preview"
import { resolveTableDrop, type DropPermissions, type TableDropPlan } from "./table-drag"
import type { FloorModel } from "./use-floor-model"

const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ kind: "reservation", tableIds: [], partySize: 2, version: 1, displayName: "Khách", ...over }) as ClaimView

const LABELS: Record<number, string> = { 2: "A2", 3: "B3", 4: "B4", 5: "B5", 6: "B6", 7: "B7", 8: "B8", 11: "A1", 12: "A2b", 13: "A3", 14: "A4" }

/**
 * B7 + B8 booking 1 (Lan, nhóm), B4 booking 2 (Nguyễn Văn An Khang), A2 khách đang ngồi (Minh), B3 trống,
 * B5 trống, B6 giữ từ Bàn chờ; cụm trống A1 + A2b, cụm trống A3 + A4.
 */
function model(): FloorModel {
  const lan = claim({ reservationId: 1, tableIds: [7, 8], displayName: "Lan" })
  const an = claim({ reservationId: 2, tableIds: [4], displayName: "Nguyễn Văn An Khang" })
  const minh = claim({ kind: "visit", visitId: 9, tableIds: [2], displayName: "Minh" })
  const hold = claim({ kind: "waitlist_hold", waitlistEntryId: 3, tableIds: [6], displayName: "Chờ" })
  const claims = new Map<number, ClaimView>([[7, lan], [8, lan], [4, an], [2, minh], [6, hold]])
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

function preview(fromId: number, toId: number | null, opts: { pending?: number[]; perms?: DropPermissions; hide?: boolean } = {}) {
  const m = model()
  const plan = toId === null ? null : resolveTableDrop(m, fromId, toId, opts.pending ?? [], opts.perms ?? ALL)
  return previewTableDrop(plan, {
    fromIds: m.states.get(fromId)?.claim?.tableIds ?? [fromId],
    label: m.label,
    nameOf: (c) => (opts.hide ? null : c.displayName),
    groupOf: (id) => m.floor!.groups.find((g) => g.tableIds.includes(id))?.tableIds ?? [id],
    idleGroup: fromId === 11,
  })
}

describe("14/12/2026 — nhãn kéo nói đúng việc sẽ làm", () => {
  it("đổi bàn sang bàn trống", () => {
    expect(preview(2, 3)).toEqual({ tone: "move", text: "Đổi bàn A2 → B3" })
    expect(preview(7, 3)).toEqual({ tone: "move", text: "Đổi bàn B7 + B8 → B3" })
  })

  it("đổi chỗ hai bên, có tên (cắt 14 ký tự); ẩn tên thì không có tên", () => {
    expect(preview(7, 4)).toEqual({ tone: "swap", text: "Đổi chỗ B7 + B8 ↔ B4 · Lan ↔ Nguyễn Văn An …" })
    expect(preview(2, 4)).toEqual({ tone: "swap", text: "Đổi chỗ A2 ↔ B4 · Minh ↔ Nguyễn Văn An …" })
    expect(preview(2, 4, { hide: true })).toEqual({ tone: "swap", text: "Đổi chỗ A2 ↔ B4" })
  })

  it("ghép bàn trống, gộp hai cụm, thêm bàn cho khách", () => {
    expect(preview(3, 5)).toEqual({ tone: "merge", text: "Ghép B3 + B5" })
    expect(preview(11, 13)).toEqual({ tone: "merge", text: "Gộp cụm A1 + A2b với A3 + A4" })
    expect(preview(3, 2)).toEqual({ tone: "merge", text: "Thêm B3 cho Minh (A2)" })
    expect(preview(3, 2, { hide: true })).toEqual({ tone: "merge", text: "Thêm B3 cho A2" })
  })

  it("bị chặn: lý do từ đúng hàm quyết định", () => {
    expect(preview(2, 6)).toEqual({ tone: "blocked", text: "Không thả được · B6 đang giữ từ Bàn chờ. Đổi bàn trong chi tiết bàn." })
    expect(preview(2, 3, { pending: [3] })).toEqual({ tone: "blocked", text: "Không thả được · B3 đang chờ check-in." })
    expect(preview(2, 4, { perms: { ...ALL, canAssign: false } })).toEqual({
      tone: "blocked",
      text: "Không thả được · Chưa có quyền đổi chỗ khách đang ngồi.",
    })
    expect(preview(3, 2, { perms: { ...ALL, canCombine: false } })).toEqual({
      tone: "blocked",
      text: "Không thả được · Chưa có quyền ghép bàn cho khách.",
    })
  })

  it("chưa chọn bàn đích hoặc thả lên chính mình", () => {
    expect(preview(2, null)).toEqual({ tone: "idle", text: "Kéo A2 sang bàn khác" })
    expect(preview(11, null)).toEqual({ tone: "idle", text: "Thả ra chỗ trống để tách A1" })
    expect(preview(7, 8)).toEqual({ tone: "idle", text: "Kéo B7 + B8 sang bàn khác" })
  })

  it("rút gọn tên và danh sách bàn", () => {
    expect(shortName("Lan")).toBe("Lan")
    expect(shortName("Nguyễn Văn An Khang")).toBe("Nguyễn Văn An …")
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
    const perms: DropPermissions[] = [ALL, { ...ALL, canAssign: false }, { ...ALL, canCombine: false }, { ...ALL, canMoveVisit: false }]
    for (const p of perms)
      for (const from of ids)
        for (const to of ids) {
          const m = model()
          const plan = resolveTableDrop(m, from, to, [5], p)
          expect(preview(from, to, { pending: [5], perms: p }).tone, `${from}→${to}`).toBe(toneOf[plan.kind])
        }
  })
})
