/** Giữ đủ lâu thì chạy đúng một lần. Nhả sớm, trượt ra, ngón thứ hai, mất tiêu điểm: không có gì xảy ra. */
export const COLLECT_HOLD_MS = 800

export interface HoldPress {
  /** `source` là mã ngón tay hoặc phím. Đang giữ mà có nguồn khác bấm vào thì hủy. */
  press(source: string): void
  cancel(): void
}

export function createHoldPress(deps: {
  onHold: () => void
  onHolding: (holding: boolean) => void
  ms?: number
}): HoldPress {
  let held: { source: string; timer: ReturnType<typeof setTimeout> } | null = null
  const cancel = () => {
    if (!held) return
    clearTimeout(held.timer)
    held = null
    deps.onHolding(false)
  }
  return {
    cancel,
    press(source) {
      if (held) {
        // Phím giữ lâu tự lặp lại: cùng nguồn thì không phải là cú bấm mới.
        if (held.source !== source) cancel()
        return
      }
      const timer = setTimeout(() => {
        cancel()
        deps.onHold()
      }, deps.ms ?? COLLECT_HOLD_MS)
      held = { source, timer }
      deps.onHolding(true)
    },
  }
}
