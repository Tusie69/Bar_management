/**
 * Khu Social của Phục vụ: chọn một nhóm khách đứng rồi dùng đúng bảng thao tác của bàn (gọi món, đơn, tạm tính).
 *
 * Ngoại lệ được phép của quy tắc "Phục vụ không thấy khách": nhóm đứng không có số bàn nên phải thấy TÊN để chọn đúng
 * nhóm. Không bao giờ có số điện thoại.
 */
import { ChevronRight } from "lucide-react"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { socialSummary, visitPlaceText, type SocialGroupView, type SocialView } from "@/domain/social"
import { fmtTime } from "@/lib/time"
import { SocialGroupLine } from "../social/social-group-line"
import { waiterServedDuration } from "./waiter-access"
import { BILL_REQUEST_TONE } from "./waiter-phase"
import type { WaiterSheetView } from "./waiter-table-sheet"

/** Bảng thao tác của một nhóm: như bàn đang phục vụ, nhưng không có gì để đổi, ghép hay tách. */
export function buildSocialSheetView(group: SocialGroupView, serverNow: Date, canOrder: boolean): WaiterSheetView {
  const place = visitPlaceText({ socialLabel: group.label })
  return {
    title: place,
    place,
    tableCodes: [],
    zoneName: "Khu Social",
    capability: {
      phase: "serving",
      visitPhase: null,
      canOrder,
      canViewOrders: true,
      canRearrange: false,
      visitId: group.visitId,
      notice: null,
    },
    guestCount: group.partySize,
    openedAtLabel: fmtTime(group.startedAt),
    servedLabel: waiterServedDuration(group.startedAt, serverNow),
    turnCount: null,
    groupId: null,
    visitVersion: group.version,
    currentTableIds: [],
    billRequest: group.billRequest ?? null,
  }
}

export function WaiterSocialList({ social, onPick }: { social: SocialView; onPick: (visitId: number) => void }) {
  if (!social.groups.length)
    return <p className="px-4 py-8 text-center text-sm text-muted-foreground">Chưa có nhóm nào ở khu Social.</p>
  return (
    <ul className="divide-y divide-border px-4 pb-6">
      {social.groups.map((group) => (
        <li key={group.visitId}>
          <button
            type="button"
            className="flex min-h-16 w-full items-center gap-3 py-2 text-left"
            onClick={() => onPick(group.visitId)}
          >
            <span className="grid min-w-0 flex-1 gap-1">
              <SocialGroupLine group={group} />
              {group.billRequest ? (
                <span
                  className="w-fit rounded-full border px-2 py-0.5 text-xs font-semibold"
                  style={{
                    borderColor: BILL_REQUEST_TONE.color,
                    background: BILL_REQUEST_TONE.tint,
                    color: BILL_REQUEST_TONE.ink,
                  }}
                >
                  {`${BILL_REQUEST_TONE.label} lúc ${fmtTime(group.billRequest.requestedAt)}`}
                </span>
              ) : null}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

export function WaiterSocialSheet({
  social,
  open,
  side,
  onClose,
  onPick,
}: {
  social: SocialView
  open: boolean
  side: "bottom" | "right"
  onClose: () => void
  onPick: (visitId: number) => void
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side={side} className={side === "bottom" ? "max-h-[85dvh] overflow-y-auto" : "overflow-y-auto"}>
        <SheetHeader>
          <SheetTitle>Khu Social</SheetTitle>
          <SheetDescription className="tnum">{socialSummary(social)}</SheetDescription>
        </SheetHeader>
        <WaiterSocialList social={social} onPick={onPick} />
      </SheetContent>
    </Sheet>
  )
}
