import { AtSign, Star } from "lucide-react"
import type { SocialPlatform } from "@/components/booking-pickers"
import { cn } from "@/lib/utils"

const BADGE: Record<SocialPlatform, string> = {
  FB: "bg-[#1877f2]",
  IG: "bg-[linear-gradient(45deg,#f9a13a,#e1306c_55%,#833ab4)]",
  TIKTOK: "bg-[#111111]",
  THREADS: "bg-[#111111]",
  GG_REVIEW: "bg-[#f5a800]",
}

function Glyph({ platform }: { platform: SocialPlatform }) {
  // Cỡ và màu đặt thẳng ở đây để không bị quy tắc `[&_svg]` của ô chọn ghi đè.
  const cls = "size-3.5 text-white"
  switch (platform) {
    case "FB":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor">
          <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
        </svg>
      )
    case "IG":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth={2.2}>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.2" cy="6.8" r="0.6" fill="currentColor" />
        </svg>
      )
    case "TIKTOK":
      return (
        <svg
          viewBox="0 0 24 24"
          className={cls}
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M10 11.5a4.5 4.5 0 1 0 4 4.5V3c.4 3 2.4 5 5.5 5.3" />
        </svg>
      )
    case "THREADS":
      return <AtSign className={cls} strokeWidth={2.4} />
    case "GG_REVIEW":
      return <Star className={cls} fill="currentColor" />
  }
}

/** Biểu tượng nhỏ của nền tảng mạng xã hội; chỉ để trang trí, tên luôn hiện bên cạnh. */
export function SocialPlatformIcon({ platform, className }: { platform: SocialPlatform; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-md dark:ring-1 dark:ring-white/20",
        BADGE[platform],
        className,
      )}
    >
      <Glyph platform={platform} />
    </span>
  )
}
