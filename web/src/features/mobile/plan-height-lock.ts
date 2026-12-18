import { useEffect, useLayoutEffect, useState, type RefObject } from "react"

/** Đóng ô tìm xong, chờ bàn phím trượt xuống tối đa chừng này rồi cho sơ đồ khớp lại màn hình. */
const KEYBOARD_CLOSE_MS = 1000

/**
 * 18/12/2026: bấm kính lúp là bàn phím ảo trượt lên, khung app co theo từng nấc và sơ đồ khớp lại ở mỗi
 * nấc, nên nhìn như zoom ra zoom vào liên tục. Trong lúc tìm, sơ đồ giữ nguyên chiều cao trước khi bàn
 * phím mở và để bàn phím đè lên; đóng ô tìm thì giữ tới khi bàn phím xuống hẳn.
 *
 * Trả về chiều cao tối thiểu cho lớp chứa sơ đồ (null = không giữ). `areaRef` là vùng chứa thật, vẫn co
 * theo màn hình. `enabled` tắt (mở form, chọn bàn) hoặc bề ngang đổi (xoay máy) thì bỏ giữ ngay.
 */
export function usePlanHeightLock(
  areaRef: RefObject<HTMLElement | null>,
  searching: boolean,
  enabled: boolean,
): number | null {
  const [locked, setLocked] = useState<number | null>(null)

  // Đo ngay trong lượt vẽ mở ô tìm: ô vừa được focus nhưng bàn phím chưa kịp làm đổi kích thước.
  useLayoutEffect(() => {
    if (!searching) return
    const height = areaRef.current?.clientHeight
    if (height) setLocked((current) => current ?? height)
  }, [areaRef, searching])

  useEffect(() => {
    const area = areaRef.current
    if (locked === null || !area) return
    if (!enabled) {
      setLocked(null)
      return
    }
    const width = area.clientWidth
    const observer = new ResizeObserver(() => {
      const rotated = Math.abs(area.clientWidth - width) >= 1
      const keyboardGone = !searching && area.clientHeight >= locked - 1
      if (rotated || keyboardGone) setLocked(null)
    })
    observer.observe(area)
    const timer = searching ? undefined : window.setTimeout(() => setLocked(null), KEYBOARD_CLOSE_MS)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [areaRef, enabled, locked, searching])

  return enabled ? locked : null
}
