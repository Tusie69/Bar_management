/** Chữ đang gõ trong ô số khách, kèm số nó đã cho ra sau khi chặn giới hạn. */
export interface CountDraft {
  text: string
  count: number
}

/**
 * Giữ nguyên chữ người dùng gõ tới khi rời ô. So với số ĐÃ chặn chứ không phải số vừa gõ: gõ "0" bị nâng
 * thành 1 mà ô hiện "1" ngay thì phím "5" tiếp theo ra 15.
 */
export function typeCount(text: string, current: number, apply: (count: number) => number): CountDraft {
  const trimmed = text.trim()
  return /^\d+$/.test(trimmed) ? { text: trimmed, count: apply(Number(trimmed)) } : { text: "", count: current }
}

/** Số đổi từ chỗ khác (nút − / +) thì chữ đang gõ hết đúng, hiện số mới. */
export function shownCount(draft: CountDraft | null, value: number): string {
  return draft?.count === value ? draft.text : String(value)
}
