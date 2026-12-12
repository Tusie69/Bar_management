/**
 * 12/12/2026: icon "Khách sự kiện" — khách được áp dụng sự kiện. Hình lấy từ sticker Telegram
 * "Memo" (tờ giấy + bút chì) anh gửi, xuất thành PNG 96×96 để ô bàn nhỏ trên điện thoại vẫn nét
 * mà không phải tải thư viện chạy hoạt hình. Văn bản thuần (Xuất text Zalo) dùng 📝, cùng hình.
 */
import eventStickerUrl from "@/assets/event-sticker.png"
import { cn } from "@/lib/utils"

export const EVENT_STICKER_SRC: string = eventStickerUrl
export const EVENT_GUEST_LABEL = "Khách sự kiện"
/** Ký hiệu thay thế cho chỗ chỉ hiện được chữ. */
export const EVENT_GUEST_EMOJI = "📝"

export function EventStickerIcon({ className, title }: { className?: string; title?: string }) {
  return (
    <img
      src={EVENT_STICKER_SRC}
      alt=""
      aria-hidden
      draggable={false}
      title={title}
      className={cn("inline-block size-[1.15em] shrink-0 object-contain align-[-0.2em] select-none", className)}
      data-icon="event"
    />
  )
}
