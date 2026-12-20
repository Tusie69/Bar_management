/**
 * Nút ⭐ Cổ đông trên sơ đồ (Hưng chốt 20/12/2026).
 *
 * - Nằm ngay dưới nhóm nút cộng/trừ khách, trong cột nút tương tác, trên mọi sơ đồ (21GAM, MID9, Blank và sơ đồ
 *   chỉ xem của Admin tổng).
 * - Góc trên phải nút là số bàn đang có cổ đông, cùng kiểu badge số khách trên ô bàn. 0 bàn: số 0 màu xám.
 * - Nhấn: các bàn có cổ đông sáng viền hoàng kim, bàn khác mờ đi. Nhấn lại để tắt. Chỉ làm sáng, không mở danh sách.
 */
import { Star } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { ShareholderSpotlightState } from "./use-shareholder-spotlight"
import { cn } from "@/lib/utils"

export function ShareholderStarButton({
  spotlight,
  className,
  size = "dock",
}: {
  spotlight: ShareholderSpotlightState
  className?: string
  /** `dock`: ô 36px trong cột nút của Lễ tân; `floating`: nút kính mờ 44px trên sơ đồ chỉ xem. */
  size?: "dock" | "floating"
}) {
  const { count, active, toggle } = spotlight
  // Số đổi thì badge "nảy" một nhịp để Lễ tân để ý.
  const previous = useRef(count)
  const [bump, setBump] = useState(false)
  useEffect(() => {
    if (previous.current === count) return
    previous.current = count
    setBump(true)
    const timer = setTimeout(() => setBump(false), 500)
    return () => clearTimeout(timer)
  }, [count])
  const label = active
    ? `Tắt làm sáng bàn cổ đông (${count} bàn)`
    : `Làm sáng bàn có cổ đông, đang có ${count} bàn`
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={active ? "Tắt làm sáng bàn cổ đông" : "Bàn có cổ đông"}
      data-testid="shareholder-star"
      onClick={toggle}
      className={cn(
        "gm-press gm-star-btn grid shrink-0 place-items-center",
        size === "dock"
          ? "size-9 min-h-[36px] min-w-[36px] rounded-xl hover:bg-surface-3/70"
          : "gm-glass-chrome size-11 rounded-xl hover:bg-surface-1",
        className,
      )}
    >
      <Star className={size === "dock" ? "size-[18px]" : "size-5"} strokeWidth={2.2} fill="currentColor" aria-hidden />
      <span className="gm-star-badge" data-zero={count === 0} data-bump={bump} aria-hidden>
        {count}
      </span>
    </button>
  )
}
