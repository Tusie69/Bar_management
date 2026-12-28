/**
 * Ô Khách đứng trên sơ đồ bàn (27/12/2026): bàn ảo nhận nhiều nhóm, nằm ở chỗ trống khai báo trong sơ đồ của quán
 * (`VenueLayout.standingRect`) nên không thay ô bàn nào. Vẽ bằng SVG cùng lớp với ô bàn để giãn và phóng theo sơ đồ.
 */
import type { KeyboardEvent } from "react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { socialSummary, socialTooltipLines, type SocialView } from "@/domain/social"
import type { Rect } from "@/domain/venue-layout"

export interface StandingTileProps {
  social: SocialView
  /** Vắng khi đang chọn bàn cho việc khác: ô vẫn ở đó nhưng mờ và không bấm được. */
  onOpen?: () => void
}

export function StandingTile({ social, onOpen, rect, dim }: StandingTileProps & { rect: Rect; dim: boolean }) {
  const summary = socialSummary(social)
  const midX = rect.x + rect.width / 2
  const midY = rect.y + rect.height / 2
  const tile = (
    <g
      data-standing-tile="1"
      role="button"
      tabIndex={onOpen ? 0 : -1}
      aria-disabled={onOpen ? undefined : true}
      aria-label={`Khách đứng, ${summary}`}
      opacity={dim || !onOpen ? 0.35 : 1}
      className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[3]"
      onClick={onOpen}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        onOpen?.()
      }}
    >
      <rect
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        rx={8}
        fill={social.groupCount ? "var(--primary-tint)" : "var(--surface-1)"}
        stroke="var(--primary)"
        strokeWidth={1.4}
        strokeDasharray="4 3"
      />
      <text x={midX} y={midY - 8} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--primary-ink)">
        Khách đứng
      </text>
      <text textAnchor="middle" className="tnum" fontSize={9.6} fontWeight={600} fill="var(--primary-ink)">
        <tspan x={midX} y={midY + 5}>
          {`${social.groupCount} nhóm`}
        </tspan>
        <tspan x={midX} y={midY + 17}>
          {`${social.guestCount} khách`}
        </tspan>
      </text>
    </g>
  )
  if (!onOpen || !social.groups.length) return tile
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tile}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-[min(90vw,320px)] text-left">
        <ul className="grid gap-0.5">
          {socialTooltipLines(social.groups).map((line, index) => (
            <li key={index} className="truncate">
              {line}
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  )
}
