/** Giữ đủ lâu thì chạy đúng một lần. Nhả sớm, trượt ra, ngón thứ hai, mất tiêu điểm: không có gì xảy ra. */
export const COLLECT_HOLD_MS = 800

/**
 * Đếm từng nhịp ngắn thay vì một đồng hồ dài. Máy khựng lâu chỉ tính là một nhịp, nên cú nhả tay đang chờ được xử lý
 * trước khi đủ giờ, và cú chạm ngắn không thành khoản thu.
 */
const TICK_MS = 100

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
  let held: { source: string; timer: ReturnType<typeof setTimeout> | undefined } | null = null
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
      const press = { source, timer: undefined as ReturnType<typeof setTimeout> | undefined }
      const wait = (leftMs: number) => {
        press.timer = setTimeout(
          () => {
            if (held !== press) return
            if (leftMs > TICK_MS) return wait(leftMs - TICK_MS)
            cancel()
            deps.onHold()
          },
          Math.min(leftMs, TICK_MS),
        )
      }
      held = press
      wait(deps.ms ?? COLLECT_HOLD_MS)
      deps.onHolding(true)
    },
  }
}
