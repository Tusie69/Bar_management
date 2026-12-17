import { describe, expect, it } from 'vitest'

import { resolveUndoHistory, type UndoHistoryRow } from '../src/modules/operations/undo-history.js'

/** Dựng nhật ký theo thứ tự thời gian; hàm nhận dòng mới nhất trước như câu SELECT. */
function history(...entries: Array<Partial<UndoHistoryRow> & { action: string }>) {
  const rows = entries.map((entry, index): UndoHistoryRow => ({
    id: index + 1,
    entity_type: 'visit',
    entity_id: 1,
    entity_version_before: 1,
    entity_version_after: 2,
    is_undoable: 1,
    compensated_by: null,
    ...entry,
  }))
  const state = resolveUndoHistory([...rows].reverse())
  return {
    undo: state.undo && [state.undo.row.id, state.undo.currentVersion],
    redo: state.redo && [state.redo.row.id, state.redo.currentVersion],
  }
}

const move = (before: number, extra: Partial<UndoHistoryRow> = {}) => ({
  action: 'VISIT_TABLES_MOVED', entity_version_before: before, entity_version_after: before + 1, ...extra,
})
const undoMove = (before: number, extra: Partial<UndoHistoryRow> = {}) => ({
  ...move(before, extra), action: 'UNDO_VISIT_TABLES_MOVED',
})
const redoMove = (before: number, extra: Partial<UndoHistoryRow> = {}) => ({
  ...move(before, extra), action: 'REDO_VISIT_TABLES_MOVED',
})

describe('resolveUndoHistory', () => {
  it('offers nothing for an empty session', () => {
    expect(history()).toEqual({ undo: null, redo: null })
  })

  it('steps back to the previous operation after an undo, at the version the undo left behind', () => {
    expect(history(move(1), move(2))).toEqual({ undo: [2, 3], redo: null })
    expect(history(move(1), move(2, { compensated_by: 3 }), undoMove(3))).toEqual({ undo: [1, 4], redo: [3, 4] })
    expect(history(
      move(1, { compensated_by: 4 }), move(2, { compensated_by: 3 }), undoMove(3), undoMove(4),
    )).toEqual({ undo: null, redo: [4, 5] })
  })

  it('redoes in the original order, also at the current version', () => {
    expect(history(
      move(1, { compensated_by: 4 }), move(2, { compensated_by: 3 }),
      undoMove(3), undoMove(4, { compensated_by: 5 }), redoMove(5),
    )).toEqual({ undo: [5, 6], redo: [3, 6] })
  })

  it('keeps versions of different parties apart', () => {
    expect(history(
      move(7, { entity_id: 8 }), move(1, { compensated_by: 3 }), undoMove(2),
    )).toEqual({ undo: [1, 8], redo: [3, 3] })
  })

  it('drops redo once a new operation is made, and can still undo what came before', () => {
    expect(history(
      move(1), move(2, { compensated_by: 3 }), undoMove(3), move(4),
    )).toEqual({ undo: [4, 5], redo: null })
    expect(history(
      move(1), move(2, { compensated_by: 3 }), undoMove(3), move(4, { compensated_by: 5 }), undoMove(5),
    )).toEqual({ undo: [1, 6], redo: [5, 6] })
  })

  it('never reaches past an operation that cannot be undone', () => {
    const checkIn = { action: 'RESERVATION_CHECKED_IN', entity_type: 'reservation', is_undoable: 0 }
    expect(history(move(1), checkIn)).toEqual({ undo: null, redo: null })
    expect(history(move(1), checkIn, move(2, { compensated_by: 4 }), undoMove(3)))
      .toEqual({ undo: null, redo: [4, 4] })
    expect(history(move(1), move(2, { is_undoable: 0 }))).toEqual({ undo: null, redo: null })
  })

  it('continues past an undone Trả bàn, which itself has no redo', () => {
    expect(history(
      move(1),
      { action: 'VISIT_CLOSED', entity_version_before: 2, entity_version_after: 3, compensated_by: 3 },
      { action: 'UNDO_VISIT_CLOSED', entity_version_before: 3, entity_version_after: 4, is_undoable: 0 },
    )).toEqual({ undo: [1, 4], redo: null })
  })

  it('reports no usable version when someone else changed the party in between', () => {
    // Máy khác đưa khách từ bản 2 lên bản 3 trước khi máy này thao tác tiếp.
    expect(history(move(1), move(3, { compensated_by: 3 }), undoMove(4))).toEqual({ undo: [1, null], redo: [3, 5] })
  })
})
