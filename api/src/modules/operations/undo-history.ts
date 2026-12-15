/**
 * 15/12/2026 — chọn thao tác ↶ / ↷ kế tiếp của một phiên đăng nhập, hoàn tác được nhiều bước liên tiếp.
 *
 * Nhật ký chỉ ghi thêm: mỗi lần hoàn tác / làm lại là một dòng mới trỏ về dòng nó bù. Vì vậy không cần lưu
 * ngăn xếp riêng: thao tác chưa bị bù mới nhất là bước hoàn tác kế tiếp, dòng UNDO_ chưa bị bù mới nhất là
 * bước làm lại kế tiếp.
 *
 * Không bao giờ nhảy qua một thao tác không hoàn tác được (check-in, hủy booking…): bấm ↶ mà đảo một việc
 * cũ hơn việc vừa làm thì Lễ tân không lường được.
 */

/** Bấm ↶ liền được chừng này bước. */
export const MAX_UNDO_STEPS = 20
/** Mỗi bước hoàn tác thêm một dòng bù, nên lùi N bước cần đọc 2N dòng. */
export const UNDO_HISTORY_ROWS = MAX_UNDO_STEPS * 2

export const supportedActions: ReadonlySet<string> = new Set([
  'RESERVATION_TABLES_REASSIGNED',
  'RESERVATION_TABLES_MERGED',
  'VISIT_TABLES_MOVED',
  'VISIT_TABLES_MERGED',
  // 13/12/2026: Trả bàn bằng tay. Chỉ hoàn tác (mở lại lượt khách), không làm lại:
  // dòng UNDO_VISIT_CLOSED ghi is_undoable = 0.
  'VISIT_CLOSED',
])

export interface UndoHistoryRow {
  id: number
  action: string
  entity_type: string
  entity_id: number
  entity_version_before: number | null
  entity_version_after: number | null
  is_undoable: number
  compensated_by: number | null
}

export interface UndoStep<Row extends UndoHistoryRow> {
  row: Row
  /**
   * Phiên bản mà khách/booking phải đang mang để bù được thao tác này. Khác `entity_version_after` khi các
   * thao tác sau nó trên cùng khách đã được hoàn tác (mỗi lần bù tăng một bản). `null`: có người khác sửa
   * khách này xen giữa, không bù an toàn được.
   */
  currentVersion: number | null
}

export function baseAction(action: string): string {
  let result = action
  while (result.startsWith('UNDO_') || result.startsWith('REDO_')) result = result.slice(5)
  return result
}

const isUndoRow = (row: UndoHistoryRow) => row.action.startsWith('UNDO_')
const isRedoRow = (row: UndoHistoryRow) => row.action.startsWith('REDO_')

/** Hoàn tác Trả bàn không làm lại được, nhưng vẫn cho lùi tiếp về thao tác trước đó. */
const isClosedVisitUndo = (row: UndoHistoryRow) => isUndoRow(row) && baseAction(row.action) === 'VISIT_CLOSED'

function versionAfterLaterSteps(row: UndoHistoryRow, newerRows: UndoHistoryRow[]): number | null {
  let version = row.entity_version_after === null ? null : Number(row.entity_version_after)
  // `newerRows` mới nhất trước; đi từ cũ tới mới, mỗi dòng phải nối đúng vào bản trước đó.
  for (const next of [...newerRows].reverse()) {
    if (next.entity_type !== row.entity_type || Number(next.entity_id) !== Number(row.entity_id)) continue
    if (version === null || next.entity_version_after === null || Number(next.entity_version_before) !== version) return null
    version = Number(next.entity_version_after)
  }
  return version
}

/** @param rows nhật ký của một phiên đăng nhập, dòng MỚI NHẤT trước. */
export function resolveUndoHistory<Row extends UndoHistoryRow>(
  rows: Row[],
): { undo: UndoStep<Row> | null; redo: UndoStep<Row> | null } {
  let undo: UndoStep<Row> | null = null
  let redo: UndoStep<Row> | null = null
  let redoOpen = true
  for (const [index, row] of rows.entries()) {
    const usable = supportedActions.has(baseAction(row.action)) && (Boolean(row.is_undoable) || isClosedVisitUndo(row))
    if (!usable) break
    const step = () => ({ row, currentVersion: versionAfterLaterSteps(row, rows.slice(0, index)) })
    if (isUndoRow(row)) {
      if (isClosedVisitUndo(row)) redoOpen = false
      else if (redoOpen && redo === null && row.compensated_by === null) redo = step()
      continue
    }
    if (row.compensated_by === null && undo === null) undo = step()
    // Thao tác mới (không phải làm lại) xoá các bước làm lại có trước nó.
    if (!isRedoRow(row)) redoOpen = false
    if (undo !== null && (redo !== null || !redoOpen)) break
  }
  return { undo, redo }
}
