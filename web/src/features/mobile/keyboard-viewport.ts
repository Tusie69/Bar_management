/**
 * Vị trí khung app khi bàn phím ảo đang mở.
 *
 * iPhone 11/12/2026: Safari KHÔNG co trang khi bàn phím mở (bỏ qua `interactive-widget`), mà cuộn
 * khung nhìn lên (`visualViewport.offsetTop > 0`) để lộ ô đang nhập. Khung app `position: fixed;
 * top: 0` vì thế bị đẩy lên theo: phần đầu form (ô giờ) chui khỏi màn hình, còn dưới đáy — giữa form
 * và bàn phím — lộ ra một khoảng trống đúng bằng đoạn Safari đã cuộn. Nên khung phải bám theo
 * `offsetTop`, không chỉ co chiều cao.
 */
export interface KeyboardViewportMetrics {
  /** Chiều cao phần nhìn thấy (null = bàn phím đóng, để CSS tự lo). */
  height: number | null
  /** Khoảng Safari đã cuộn khung nhìn xuống; khung app dời xuống đúng bằng chừng đó. */
  top: number
  /** Khoảng từ đáy phần nhìn thấy tới đáy trang — chỗ bàn phím chiếm. */
  inset: number
}

export function keyboardViewportMetrics(
  innerHeight: number,
  viewport: { height: number; offsetTop: number; scale: number },
): KeyboardViewportMetrics {
  const shrunk = viewport.scale === 1 && viewport.height < innerHeight - 1
  if (!shrunk) return { height: null, top: 0, inset: 0 }
  const top = Math.max(0, Math.round(viewport.offsetTop))
  return {
    height: viewport.height,
    top,
    inset: Math.max(0, Math.round(innerHeight - viewport.height - top)),
  }
}
