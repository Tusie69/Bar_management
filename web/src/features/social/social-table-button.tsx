/**
 * Bàn ảo SOCIAL trên sơ đồ (22/12/2026): khách đứng không có bàn. Nằm thành một dải ngay dưới sơ đồ nên không bao giờ
 * đè ô bàn hay nút nổi, ở cả ba cơ sở và mọi cỡ máy.
 */
import { Users } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { socialSummary, socialTooltipLines, type SocialView } from "@/domain/social"
import { cn } from "@/lib/utils"

export function SocialTableButton({
  social,
  onOpen,
  className,
}: {
  social: SocialView
  onOpen: () => void
  className?: string
}) {
  const summary = socialSummary(social)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Khách đứng, ${summary}`}
          className={cn(
            "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-primary/60 bg-[var(--primary-tint)] px-3 text-sm font-semibold text-primary-ink transition-colors hover:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none",
            className,
          )}
        >
          <Users className="size-4 shrink-0" aria-hidden />
          <span>Khách đứng</span>
          <span className="tnum font-medium">· {summary}</span>
        </button>
      </TooltipTrigger>
      {social.groups.length ? (
        <TooltipContent side="top" className="max-w-[min(90vw,320px)] text-left">
          <ul className="grid gap-0.5">
            {socialTooltipLines(social.groups).map((line, index) => (
              <li key={index} className="truncate">
                {line}
              </li>
            ))}
          </ul>
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
