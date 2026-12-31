import {
  ArrowLeftRight,
  AlertTriangle,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Gem,
  ListPlus,
  LogOut,
  Moon,
  Search,
  Settings,
  Sun,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { GuestMixField } from "@/components/guest-mix-input"
import { AutoCountSwitches } from "@/components/auto-count-switches"
import { SocialSwitch } from "@/components/social-switch"
import { ReferrerManager } from "@/components/referrer-picker"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { roleCan, type Permission } from "@/domain/access"
import { PURGE_ENTRY_TEXT } from "@/domain/entry-purge"
import { ROLE_LABEL } from "@/domain/enums"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { editedGuests, guestCountText, type GuestMix } from "@/domain/guest-mix"
import type { ReservationView } from "@/domain/models"
import { usePresenceController } from "@/lib/motion"
import { fmtTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { NAV, navVisible, REPORTS_PATH } from "@/app/nav"
import { switchableAreas, WORK_AREA } from "@/domain/work-areas"
import { useWorkAreas } from "@/features/work-areas/use-work-areas"
import { useBackLayer } from "@/lib/use-back-layer"
import type { Alert } from "../floor/alerts"
import { OptionalTablesButton } from "../floor/optional-tables-button"
import { useMobileActions } from "./actions"
import { useM, type Confirm } from "./context"
import { alertSectionTitle } from "./menu-alerts"
import { tableText } from "./model"
import { useRestoreTriggerFocus } from "./overlay-focus"
import { EmptyBox } from "./ui"

function sheetContentClass(isReceptionist: boolean, className?: string) {
  return cn(
    "w-full gap-0 overflow-hidden rounded-t-[20px] border-t border-border bg-surface-1 p-0 shadow-[var(--shadow-float)]",
    isReceptionist && "mx-auto max-w-[var(--gm-max-w)]",
    className,
  )
}

function SheetBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-2", className)}>{children}</div>
}

function SheetCloseFooter({ onClose }: { onClose: () => void }) {
  return (
    <SheetFooter className="border-t border-border/70 bg-surface-1 px-4 pt-3 pb-[calc(14px+var(--bottom-safe))]">
      <Button
        type="button"
        variant="secondary"
        size="lg"
        onClick={onClose}
        className="h-12 w-full rounded-xl font-medium"
      >
        Đóng
      </Button>
    </SheetFooter>
  )
}

/**
 * Màn con "Cài đặt" của sheet Tài khoản (12/12/2026): phiên đăng nhập + Đăng xuất, giao diện Sáng/Tối,
 * và — với vai được mở — dòng dẫn sang trang cấu hình quán đầy đủ.
 */
function SettingsView({
  name,
  role,
  theme,
  onTheme,
  loggingOut,
  onLogout,
  onOpenVenueSettings,
  canToggleCounts,
  canToggleSocial,
}: {
  name: string | null
  role: string
  theme: "light" | "dark"
  onTheme: (value: "light" | "dark") => void
  loggingOut: boolean
  onLogout: (() => void) | null
  onOpenVenueSettings: (() => void) | null
  canToggleCounts: boolean
  canToggleSocial: boolean
}) {
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5">
        <span className="eyebrow px-0.5 pt-1">Giao diện</span>
        <div className="flex min-h-12 shrink-0 items-center gap-3 rounded-2xl border border-border bg-background px-3.5 py-1.5">
          <span className="flex-1 text-[14px] font-medium text-tx-1">Chế độ hiển thị</span>
          <ThemeToggle value={theme} onChange={onTheme} />
        </div>
      </div>
      {canToggleCounts ? <AutoCountSwitches canEdit /> : null}
      {canToggleSocial ? <SocialSwitch canEdit /> : null}
      {onOpenVenueSettings ? (
        <div className="shrink-0 overflow-hidden rounded-2xl border border-border bg-background">
          <MenuRow icon={Settings} label="Cấu hình quán" onClick={onOpenVenueSettings} />
        </div>
      ) : null}
      {name !== null ? (
        <div className="flex shrink-0 flex-col gap-1.5">
          <span className="eyebrow px-0.5 pt-1">Tài khoản</span>
          <div className="shrink-0 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-background">
            <div className="flex min-h-14 items-center gap-3 px-3.5 py-2">
              <span
                aria-hidden
                className="grid size-9 shrink-0 place-items-center rounded-full bg-primary-tint text-[14px] font-bold text-primary-ink"
              >
                {name.trim().charAt(0).toUpperCase() || "?"}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-semibold text-tx-strong">{name}</span>
                <span className="text-[12px] text-[var(--text-muted)]">{role}</span>
              </span>
            </div>
            {onLogout ? (
              <button
                type="button"
                disabled={loggingOut}
                onClick={onLogout}
                className="gm-press-card flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left text-[15px] font-semibold text-[var(--st-late-ink)] hover:bg-[var(--destructive-tint)] disabled:opacity-60"
              >
                <LogOut className="size-4 shrink-0" aria-hidden />
                {loggingOut ? "Đang đăng xuất…" : "Đăng xuất"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Một dòng trong danh sách trang của sheet Tài khoản: icon nhỏ, tên, mũi tên. */
function MenuRow({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="gm-press-card flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-surface-2"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-tint text-primary-ink">
        <Icon className="size-4" strokeWidth={1.9} aria-hidden />
      </span>
      <span className="flex-1 text-[15px] font-medium text-tx-strong">{label}</span>
      <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
    </button>
  )
}

/** Bộ chọn Sáng/Tối cỡ nhỏ, nằm gọn bên phải một dòng. */
function ThemeToggle({ value, onChange }: { value: "light" | "dark"; onChange: (v: "light" | "dark") => void }) {
  const opts: ["light" | "dark", string, LucideIcon][] = [
    ["light", "Sáng", Sun],
    ["dark", "Tối", Moon],
  ]
  return (
    <div role="radiogroup" aria-label="Giao diện" className="flex gap-0.5 rounded-lg bg-surface-3/85 p-0.5">
      {opts.map(([key, label, Icon]) => {
        const on = key === value
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(key)}
            className={cn(
              "gm-press inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[13px] transition-[background-color,color]",
              on ? "bg-surface-1 font-semibold text-tx-strong shadow-[var(--shadow-xs)]" : "font-medium text-tx-2",
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {label}
          </button>
        )
      })}
    </div>
  )
}

function SheetItem({
  icon: Icon,
  label,
  sub,
  onClick,
}: {
  icon: LucideIcon
  label: string
  sub: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="gm-press-card flex min-h-[66px] items-center gap-3.5 rounded-2xl border border-border bg-background px-3.5 py-3 text-left text-tx-1 hover:border-border-strong"
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary-tint text-primary-ink">
        <Icon className="size-5" strokeWidth={1.85} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold text-tx-strong">{label}</span>
        <span className="text-[13px] leading-snug text-[var(--text-muted)]">{sub}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
    </button>
  )
}

export function CreateSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useM()
  const isReceptionist = m.role === "RECEPTIONIST"
  const focus = useRestoreTriggerFocus(open)
  const items: { icon: LucideIcon; label: string; sub: string; permission: Permission; go: () => void }[] = [
    {
      icon: CalendarPlus,
      label: "Đặt bàn",
      sub: "Booking cho giờ sau, có hẹn giờ đến",
      permission: "reservation.create",
      go: () => m.openForm({ mode: "booking" }),
    },
    {
      icon: UserPlus,
      label: "Mở bàn Walk-in",
      sub: "Khách đã đến, xếp bàn ngay",
      permission: "visit.walkin",
      go: () => m.openForm({ mode: "walkin" }),
    },
    {
      icon: ListPlus,
      label: "Thêm danh sách chờ",
      sub: "Khách đến nhưng chưa có bàn phù hợp",
      permission: "waitlist.create",
      go: () => m.openForm({ mode: "walkin" }),
    },
  ]
  useBackLayer({
    open: open,
    onBack: () => {
      onClose()
      return "close"
    },
  })
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-gm
        data-gm-overlay-id={focus.overlayId}
        data-receptionist-frame={isReceptionist ? "true" : undefined}
        side="bottom"
        onCloseAutoFocus={focus.onCloseAutoFocus}
        className={sheetContentClass(isReceptionist)}
      >
        <SheetHeader className="px-4 pt-5 pb-2 text-left">
          <SheetTitle className="text-[19px] font-bold tracking-[-0.015em] text-tx-strong">Tạo mới</SheetTitle>
          <SheetDescription className="sr-only">Chọn loại thao tác đặt bàn hoặc tiếp nhận khách mới</SheetDescription>
        </SheetHeader>
        <SheetBody className="pb-3">
          {items
            .filter((i) => roleCan(m.role, i.permission))
            .map((i) => (
              <SheetItem key={i.label} icon={i.icon} label={i.label} sub={i.sub} onClick={i.go} />
            ))}
        </SheetBody>
        <SheetCloseFooter onClose={onClose} />
      </SheetContent>
    </Sheet>
  )
}

function AlertRow({ alert, onOpen }: { alert: Alert; onOpen: (a: Alert) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(alert)}
      className="gm-press-card flex min-h-14 w-full items-start gap-3 rounded-2xl border border-border bg-background px-3.5 py-3 text-left text-tx-1 hover:border-border-strong"
    >
      <span
        className="grid size-9 shrink-0 place-items-center rounded-xl"
        style={{ background: `var(--st-${alert.tone}-tint)`, color: `var(--st-${alert.tone}-ink)` }}
      >
        <Clock className="size-4" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[14px] font-semibold text-tx-strong">{alert.title}</span>
        <span className="text-[13px] leading-snug text-[var(--text-muted)]">{alert.detail}</span>
      </span>
      <ChevronRight className="mt-1 size-4 shrink-0 text-subtle" aria-hidden />
    </button>
  )
}

function AlertList({ alerts, onOpen }: { alerts: Alert[]; onOpen: (alert: Alert) => void }) {
  return alerts.length ? (
    alerts.map((alert) => <AlertRow key={alert.key} alert={alert} onOpen={onOpen} />)
  ) : (
    <EmptyBox title="Chưa có cảnh báo" body="Chưa có cảnh báo trong ca." />
  )
}

export function AlertsSheet({
  open,
  alerts,
  onOpen,
  onClose,
}: {
  open: boolean
  alerts: Alert[]
  onOpen: (a: Alert) => void
  onClose: () => void
}) {
  const m = useM()
  const isReceptionist = m.role === "RECEPTIONIST"
  const focus = useRestoreTriggerFocus(open)
  useBackLayer({
    open: open,
    onBack: () => {
      onClose()
      return "close"
    },
  })
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-gm
        data-gm-overlay-id={focus.overlayId}
        data-receptionist-frame={isReceptionist ? "true" : undefined}
        side="bottom"
        onCloseAutoFocus={focus.onCloseAutoFocus}
        className={sheetContentClass(isReceptionist)}
      >
        <SheetHeader className="px-4 pt-5 pb-2 text-left">
          <SheetTitle className="text-[19px] font-bold tracking-[-0.015em] text-tx-strong">Thông báo</SheetTitle>
          <SheetDescription className="sr-only">Cảnh báo booking và trạng thái bàn trong ca</SheetDescription>
        </SheetHeader>
        <SheetBody className="pb-3">
          <AlertList alerts={alerts} onOpen={onOpen} />
        </SheetBody>
        <SheetCloseFooter onClose={onClose} />
      </SheetContent>
    </Sheet>
  )
}

/** Demo user, theme and the pages that are not in the tab bar (Khách, Báo cáo, Cài đặt). */
export function AccountSheet({
  open,
  onClose,
  alerts,
  onOpenNotifications,
  onOpenAlert,
  focusAfterClose,
}: {
  open: boolean
  onClose: () => void
  alerts: Alert[]
  onOpenNotifications: () => void
  onOpenAlert: (alert: Alert) => void
  focusAfterClose: () => boolean
}) {
  const { user, users, theme, setUser, setTheme, principal, permissions, portal, logout } = useSession()
  const navigate = useNavigate()
  const [loggingOut, setLoggingOut] = useState(false)
  const isReceptionist = user.role === "RECEPTIONIST"
  const focus = useRestoreTriggerFocus(open)
  const allows = (permission: Permission): boolean =>
    api.mode === "http" ? permissions.includes(permission) : roleCan(user.role, permission)
  // NA-53: `/guests` có mục riêng bên dưới (tên và mô tả nói đúng việc nó làm,
  // và nó phụ thuộc một quyền), nên bỏ khỏi danh sách "mở trang đầy đủ" chung.
  const more = NAV.filter((n) => ["/payment", REPORTS_PATH].includes(n.to)).filter((n) =>
    navVisible(n, { role: user.role, portal, can: allows }),
  )
  // Chỉ hiện khi tài khoản tra cứu được. Không có quyền mà vẫn hiện thì bấm vào
  // chỉ gặp một màn báo "không được tra cứu khách" — một nút dẫn tới ngõ cụt.
  const canLookup = allows("customer.directory.lookup")
  // Feedback 12/12/2026: bỏ dòng mô tả dưới mỗi trang, ẩn "Huỷ thanh toán" (chưa dùng tới), thêm
  // "Cổ đông" (cùng quyền đọc với Tra cứu khách).
  const pages: { to: string; label: string; icon: LucideIcon }[] = [
    ...(canLookup
      ? [
          { to: "/guests", label: "Tra cứu khách", icon: Search },
          { to: "/shareholders", label: "Cổ đông", icon: Gem },
        ]
      : []),
  ]
  // Người thay ca chuyển khu vực ở đây; "Thu tiền" đã có trong danh sách trên.
  const access = useWorkAreas()
  const covering = access.extra.includes("floor")
  const areas = switchableAreas(access, "floor").filter(
    (area) => area !== "payment" || !more.some((n) => n.to === "/payment"),
  )
  const morePages: typeof pages = [
    ...more.map((n) => ({ to: n.to, label: n.label, icon: n.icon })),
    ...areas.map((area) => ({
      to: WORK_AREA[area].path,
      label: `Chuyển sang ${WORK_AREA[area].label}`,
      icon: ArrowLeftRight,
    })),
  ]
  const pageRow = (item: (typeof pages)[number]) => (
    <MenuRow
      key={item.to}
      icon={item.icon}
      label={item.label}
      onClick={() => {
        onClose()
        navigate(item.to)
      }}
    />
  )
  // Feedback 12/12/2026 (lần 2): Sáng/Tối và Đăng xuất chuyển vào "Cài đặt" — một màn con ngay trong
  // sheet này. Trang /settings đầy đủ là cấu hình quán của Chủ quán/Admin (Lễ tân không vào được),
  // nên chỉ hiện thành một dòng trong màn con với vai được mở nó.
  // 22/12/2026: "Danh sách nhân sự" ra khỏi Cài đặt, thành màn con riêng ngay dưới "Cổ đông".
  const [view, setView] = useState<"main" | "settings" | "staff">("main")
  if (!open && view !== "main") setView("main")
  useBackLayer({
    open: open,
    onBack: () => {
      if (view !== "main") {
        setView("main")
        return "stay"
      }
      onClose()
      return "close"
    },
  })
  const settingsNav = NAV.find((n) => n.to === "/settings")
  const canOpenVenueSettings =
    !isReceptionist &&
    !covering &&
    !!settingsNav &&
    settingsNav.available !== false &&
    (!settingsNav.permission || allows(settingsNav.permission))
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-gm
        data-gm-overlay-id={focus.overlayId}
        data-receptionist-frame={isReceptionist ? "true" : undefined}
        side="bottom"
        onCloseAutoFocus={(event) => {
          focus.onCloseAutoFocus(event)
          if (focusAfterClose()) event.preventDefault()
        }}
        className={sheetContentClass(isReceptionist)}
      >
        <SheetHeader className="px-4 pt-5 pb-2 text-left">
          <SheetTitle className="flex items-center gap-1 pr-10 text-[19px] font-bold tracking-[-0.015em] text-tx-strong">
            {view !== "main" ? (
              <button
                type="button"
                onClick={() => setView("main")}
                aria-label="Quay lại Tài khoản"
                className="gm-press -ml-2 grid size-9 place-items-center rounded-lg text-tx-2 hover:bg-surface-2"
              >
                <ChevronLeft className="size-5" aria-hidden />
              </button>
            ) : null}
            {{ main: "Tài khoản", settings: "Cài đặt", staff: "Danh sách nhân sự" }[view]}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {isReceptionist
              ? "Xem thông báo trong ca và quản lý tài khoản, giao diện"
              : "Chọn giao diện sáng tối, tài khoản và trang mở rộng"}
          </SheetDescription>
        </SheetHeader>
        {view === "settings" ? (
          <SheetBody className="gap-3 pb-4">
            <SettingsView
              name={principal?.displayName ?? user.displayName}
              role={ROLE_LABEL[user.role]}
              theme={theme}
              onTheme={setTheme}
              loggingOut={loggingOut}
              onLogout={
                principal
                  ? () => {
                      setLoggingOut(true)
                      void logout().finally(() => {
                        setLoggingOut(false)
                        onClose()
                      })
                    }
                  : null
              }
              canToggleCounts={allows("guest_count.auto.configure")}
              canToggleSocial={allows("venue.social.configure")}
              onOpenVenueSettings={
                canOpenVenueSettings
                  ? () => {
                      onClose()
                      navigate("/settings")
                    }
                  : null
              }
            />
          </SheetBody>
        ) : view === "staff" ? (
          <SheetBody className="gap-3 pb-4">
            <ReferrerManager kind="STAFF" />
          </SheetBody>
        ) : (
          <SheetBody className="gap-3 pb-3">
            {isReceptionist ? (
              <details
                className="group rounded-2xl border border-border bg-background"
                onToggle={(event) => {
                  if (open && event.currentTarget.open) onOpenNotifications()
                }}
              >
                <summary className="gm-press-card flex min-h-11 cursor-pointer list-none items-center justify-between rounded-2xl px-4 text-[15px] font-semibold text-tx-strong hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
                  {alertSectionTitle(alerts.length)}
                  <ChevronRight className="size-4 shrink-0 text-subtle group-open:rotate-90" aria-hidden />
                </summary>
                <div className="grid gap-2 px-2 pb-2">
                  <AlertList alerts={alerts} onOpen={onOpenAlert} />
                </div>
              </details>
            ) : null}
            {/* Bộ đổi vai trò là công cụ của bản mock: nó bấm một phát là thành
              người khác, nên trên bản đã deploy nó vừa vô nghĩa vừa gây hiểu nhầm
              rằng tài khoản thật đổi được vai ngay tại đây. Bản HTTP chỉ hiện khối
              "Phiên đăng nhập" bên dưới, là phiên thật do server cấp. */}
            {api.mode === "mock" ? (
              <div className="flex flex-col gap-1.5">
                <span className="eyebrow px-0.5 pt-1">Đổi vai trò để thử</span>
                <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-background">
                  {users.map((u) => {
                    const active = u.id === user.id
                    return (
                      <button
                        key={u.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setUser(u.id)
                          onClose()
                        }}
                        className={cn(
                          "gm-press-card flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2.5 text-left",
                          active ? "bg-primary-tint" : "bg-background hover:bg-surface-2",
                        )}
                      >
                        <span
                          className={cn(
                            "text-[15px] font-medium",
                            active ? "font-semibold text-primary-ink" : "text-tx-strong",
                          )}
                        >
                          {u.displayName}
                        </span>
                        <span className="flex items-center gap-2 text-[13px] text-[var(--text-muted)]">
                          <span>{ROLE_LABEL[u.role]}</span>
                          {active ? <Check className="size-4 text-primary-ink" aria-hidden /> : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
            <OptionalTablesButton className="w-full" />
            <div className="flex shrink-0 flex-col gap-1.5">
              <span className="eyebrow px-0.5 pt-1">Trang khác</span>
              <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-background">
                {pages.map(pageRow)}
                {allows("booking.referrer.manage") ? (
                  <MenuRow icon={Users} label="Danh sách nhân sự" onClick={() => setView("staff")} />
                ) : null}
                {morePages.map(pageRow)}
                <MenuRow icon={Settings} label="Cài đặt" onClick={() => setView("settings")} />
              </div>
            </div>
          </SheetBody>
        )}
      </SheetContent>
    </Sheet>
  )
}

export function StatusDialog({ r, onClose }: { r: ReservationView | null; onClose: () => void }) {
  const m = useM()
  const a = useMobileActions()
  const isReceptionist = m.role === "RECEPTIONIST"
  const focus = useRestoreTriggerFocus(Boolean(r))
  const [cachedR, setCachedR] = useState<ReservationView | null>(r)
  useBackLayer({
    open: Boolean(r),
    onBack: () => {
      onClose()
      return "close"
    },
  })
  if (r && r !== cachedR) {
    setCachedR(r)
  }
  const activeR = r ?? cachedR

  const close = (fn: () => unknown) => () => {
    onClose()
    void fn()
  }

  const opts: { label: string; dot: string; sub?: string; disabled?: boolean; go: () => void }[] = activeR
    ? (() => {
        const hold = a.bookingPolicy(activeR)
        const canLate =
          hold.canLate &&
          !activeR.lateConfirmedAt &&
          activeR.businessDate === m.today &&
          m.now.getTime() >= activeR.expectedAt.getTime() &&
          m.can("reservation.update")

        if (activeR.status === "BOOKED") {
          return canLate ? [{ label: "Tới muộn", dot: "var(--st-late)", go: close(() => a.confirmLate(activeR)) }] : []
        }
        if (activeR.status === "CHECKED_IN") {
          return [
            { label: "Đổi bàn", dot: "var(--st-reserved)", go: close(() => a.move(activeR)) },
            { label: "Nhả bàn khi khách rời", dot: "var(--st-oos)", go: close(() => a.release(activeR)) },
          ]
        }
        return []
      })()
    : []

  return (
    <Dialog open={Boolean(r)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-gm
        data-gm-overlay-id={focus.overlayId}
        data-receptionist-frame={isReceptionist ? "true" : undefined}
        showCloseButton={false}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        aria-label="Đổi trạng thái booking"
        className="max-w-[min(calc(100%-2rem),400px)] gap-0 overflow-hidden rounded-2xl border-border bg-surface-1 p-0 shadow-[var(--shadow-float)]"
      >
        <DialogHeader className="border-b border-border px-5 pt-5 pb-3.5 text-center sm:text-center">
          <DialogTitle className="text-[17px] font-semibold tracking-[-0.015em] text-tx-strong">
            Đổi trạng thái booking
          </DialogTitle>
          <DialogDescription className="text-[13px] text-[var(--text-muted)]">
            {activeR
              ? `${activeR.displayName}, ${fmtTime(activeR.expectedAt)}, ${tableText(activeR.tableIds, m.model)}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col divide-y divide-border">
          {opts.map((o) => (
            <button
              key={o.label}
              type="button"
              onClick={o.go}
              disabled={o.disabled}
              className="gm-press-card flex min-h-[54px] items-center gap-3.5 px-5 py-2.5 text-left text-tx-1 disabled:opacity-45"
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: o.dot }} aria-hidden />
              <span className="flex flex-1 flex-col">
                <span className="text-[15px] font-medium text-tx-strong">{o.label}</span>
                {o.sub ? <span className="text-xs text-subtle">{o.sub}</span> : null}
              </span>
              <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
            </button>
          ))}
          {!opts.length ? (
            <span className="px-5 py-4 text-center text-[14px] text-[var(--text-muted)]">
              Booking đã đóng, không còn thao tác.
            </span>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-[52px] w-full rounded-none border-t border-border text-[15px] font-semibold text-primary-ink hover:bg-surface-2"
        >
          Đóng
        </Button>
      </DialogContent>
    </Dialog>
  )
}

export function ConfirmDialog({ c, onClose }: { c: Confirm | null; onClose: () => void }) {
  const guestMixEnabled = useGuestMixEnabled()
  const m = useM()
  const isReceptionist = m.role === "RECEPTIONIST"
  const focus = useRestoreTriggerFocus(Boolean(c))
  const [cachedC, setCachedC] = useState<Confirm | null>(c)
  const [inProgress, setInProgress] = useState(false)
  // null = chưa chạm vào số khách của hộp check-in.
  const [editedMix, setEditedMix] = useState<GuestMix | null>(null)

  if (c && c !== cachedC) {
    setCachedC(c)
    setEditedMix(null)
    if (inProgress) setInProgress(false)
  }

  useBackLayer({
    open: Boolean(c),
    onBack: () => {
      if (inProgress) return "stay"
      onClose()
      return "close"
    },
  })

  const active = c ?? cachedC

  return (
    <AlertDialog
      open={Boolean(c)}
      onOpenChange={(next) => {
        if (!next && !inProgress) onClose()
      }}
    >
      <AlertDialogContent
        data-gm
        data-gm-overlay-id={focus.overlayId}
        data-receptionist-frame={isReceptionist ? "true" : undefined}
        size="sm"
        onCloseAutoFocus={focus.onCloseAutoFocus}
        aria-label={active?.title ?? "Xác nhận"}
        className="max-h-[calc(100dvh-2rem)] max-w-[min(calc(100%-2rem),380px)] scrollbar-thin gap-4 overflow-y-auto rounded-2xl border-border bg-surface-1 p-5 shadow-[var(--shadow-float)]"
      >
        <AlertDialogHeader>
          <AlertDialogMedia className="size-11 rounded-xl bg-st-late-tint text-st-late-ink">
            <AlertTriangle className="size-5" aria-hidden />
          </AlertDialogMedia>
          <AlertDialogTitle className="text-[17px] font-semibold tracking-[-0.015em] text-tx-strong">
            {active?.title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[14px] leading-relaxed text-pretty text-[var(--text-muted)]">
            {active?.body}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {active?.guests && !guestMixEnabled ? (
          // 21GAM: đổi số khách thì sửa booking trước khi nhận khách.
          <p className="tnum m-0 text-[14px] font-medium text-tx-strong">{`Số khách: ${active.guests.partySize} khách`}</p>
        ) : active?.guests ? (
          <GuestMixField
            stored={active.guests}
            edited={editedMix}
            onChange={setEditedMix}
            compact
            disabled={inProgress}
          />
        ) : null}
        <AlertDialogFooter className="grid grid-cols-2 gap-2.5 pt-1">
          <AlertDialogCancel
            disabled={inProgress}
            onClick={onClose}
            className="h-12 rounded-xl border-border-strong text-[15px] font-medium"
          >
            Quay lại
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={inProgress}
            onClick={(e) => {
              e.preventDefault()
              if (inProgress || !active) return
              setInProgress(true)
              onClose()
              void active
                .run(active.guests && editedGuests(active.guests, editedMix))
                .finally(() => setInProgress(false))
            }}
            className="h-12 rounded-xl text-[15px] font-semibold"
          >
            {active?.label ?? "Xác nhận"}
          </AlertDialogAction>
          {active?.purge ? (
            <Button
              type="button"
              variant="ghost"
              disabled={inProgress}
              onClick={() => {
                onClose()
                active.purge?.()
              }}
              className="col-span-2 h-11 rounded-xl text-[14px] font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {PURGE_ENTRY_TEXT.button}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Reserves the banner row in-flow and syncs the single MobileApp Toast15 vertical offset. */
export function ToastSlot({ className }: { className?: string }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const slot = ref.current
    const shell = slot?.closest<HTMLElement>("[data-gm-shell-content]")
    if (!slot || !shell) return

    const sync = () => {
      const top = slot.getBoundingClientRect().top - shell.getBoundingClientRect().top
      shell.style.setProperty("--gm-toast-top", `${Math.round(top)}px`)
    }
    sync()

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null
    ro?.observe(slot)
    if (slot.parentElement) ro?.observe(slot.parentElement)
    const prevSibling = slot.parentElement?.previousElementSibling
    if (prevSibling) ro?.observe(prevSibling)
    ro?.observe(shell)

    const scroller = slot.closest<HTMLElement>("[data-scroll]")
    scroller?.addEventListener("scroll", sync, { passive: true })
    return () => {
      ro?.disconnect()
      scroller?.removeEventListener("scroll", sync)
    }
  }, [])

  return (
    <div ref={ref} aria-hidden className={cn("shrink-0", className)} style={{ height: "var(--gm-toast-h, 0px)" }} />
  )
}

/** 15': light floating banner, never blocks, keeps mounted through exit animation. */
export function Toast15({
  r,
  onView,
  onClose,
}: {
  r: ReservationView | null
  onView: () => void
  onClose: () => void
}) {
  const m = useM()
  const { isOpen, present, markExited } = usePresenceController({ open: Boolean(r) })
  const [cachedR, setCachedR] = useState<ReservationView | null>(r)
  const hostRef = useRef<HTMLDivElement>(null)

  if (r && r !== cachedR) {
    setCachedR(r)
  }

  useLayoutEffect(() => {
    const el = hostRef.current
    const shell = el?.closest<HTMLElement>("[data-gm-shell-content]")
    if (!shell) return
    const syncHeight = () => {
      const h = el && isOpen && present ? Math.ceil(el.getBoundingClientRect().height) : 0
      shell.style.setProperty("--gm-toast-h", `${h}px`)
    }
    syncHeight()
    if (!el || !isOpen || !present || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(syncHeight)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isOpen, present, cachedR])

  useEffect(() => {
    if (!isOpen && present && typeof window !== "undefined") {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      if (reduced) {
        const id = window.setTimeout(markExited, 150)
        return () => window.clearTimeout(id)
      }
      const fallback = window.setTimeout(markExited, 260)
      return () => window.clearTimeout(fallback)
    }
  }, [isOpen, present, markExited])

  if (!present || !cachedR) return null

  return (
    <div
      ref={hostRef}
      style={{ top: "var(--gm-toast-top, 0px)" }}
      // 06/12/2026 (a Hưng): thông báo nằm trên MỌI phần tử của trang (nút nổi ☰/ⓘ/tìm của sơ đồ
      // dùng z-10…z-20 và đứng sau trong DOM nên từng đè lên thông báo). Hộp thoại/bảng kéo lên
      // render qua portal ra body (z-50, ngoài khung này) nên vẫn che được thông báo khi mở.
      data-gm-toast-host=""
      className="pointer-events-none absolute inset-x-0 z-[100] px-3 pt-1.5 pb-1"
    >
      <div
        role={isOpen ? "status" : undefined}
        aria-hidden={!isOpen || undefined}
        inert={!isOpen}
        data-state={isOpen ? "open" : "closed"}
        onAnimationEnd={() => {
          if (!isOpen) markExited()
        }}
        // Khi đang hiện, thân thông báo nhận chạm: nó đã đè lên nút ☰/Đếm khách/Ngày, nên một cú chạm
        // vào vùng icon đồng hồ không được "xuyên" xuống bấm nhầm nút đang bị che phía dưới.
        className={cn(
          "gm-toast-banner mx-auto flex w-full max-w-[var(--gm-max-w)] items-center gap-2.5 rounded-2xl border border-border bg-surface-1 py-2 pr-1.5 pl-3 shadow-[var(--shadow-sm)]",
          isOpen ? "pointer-events-auto" : "pointer-events-none",
        )}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-st-late-tint text-st-late-ink">
          <Clock className="size-[17px]" aria-hidden />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] leading-snug font-semibold text-tx-strong">
            {cachedR.displayName} đã trễ {m.th.late} phút
          </span>
          <span className="tnum truncate text-[12.5px] text-[var(--text-muted)]">
            {guestCountText(cachedR)} · {tableText(cachedR.tableIds, m.model)} · hẹn {fmtTime(cachedR.expectedAt)}
          </span>
        </span>
        <button
          type="button"
          onClick={onView}
          className={cn(
            "gm-press h-11 min-w-11 shrink-0 rounded-xl px-3 text-[14px] font-semibold text-primary-ink hover:bg-primary-tint",
            isOpen ? "pointer-events-auto" : "pointer-events-none",
          )}
        >
          Xem
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng thông báo"
          className={cn(
            "gm-press grid size-11 min-h-11 min-w-11 shrink-0 place-items-center rounded-xl text-subtle hover:bg-surface-2 hover:text-tx-1",
            isOpen ? "pointer-events-auto" : "pointer-events-none",
          )}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  )
}
