import { Clock3, UsersRound } from "lucide-react"
import { UnlinkedBadge } from "@/components/entry-actions"
import { Badge } from "@/components/ui/badge"
import { guestCountText } from "@/domain/guest-mix"
import { SOCIAL_PAYMENT_LABEL, type SocialGroupView } from "@/domain/social"
import { fmtTime } from "@/lib/time"

/** Tên, giờ vào, số khách và nhãn tiền của một nhóm; Lễ tân và Phục vụ dùng chung. */
export function SocialGroupLine({ group }: { group: SocialGroupView }) {
  const payment = SOCIAL_PAYMENT_LABEL[group.payment]
  return (
    <span className="grid min-w-0 gap-1">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[15px] font-semibold text-tx-strong">{group.label}</span>
        {payment ? (
          <Badge variant={group.payment === "OPEN" ? "default" : "secondary"} className="shrink-0">
            {payment}
          </Badge>
        ) : null}
      </span>
      <span className="tnum flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-tx-2">
        <span className="inline-flex items-center gap-1">
          <Clock3 className="size-3.5" aria-hidden /> {fmtTime(group.startedAt)}
        </span>
        <span className="inline-flex items-center gap-1">
          <UsersRound className="size-3.5" aria-hidden /> {guestCountText(group)}
        </span>
        {group.customerId === null ? <UnlinkedBadge /> : null}
        {group.phoneLast3 ? <span>SĐT ···{group.phoneLast3}</span> : null}
      </span>
    </span>
  )
}
