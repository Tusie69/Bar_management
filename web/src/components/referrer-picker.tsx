/**
 * Tag phụ của nguồn đặt bàn (Hưng chốt 20/12/2026).
 *
 * - `ReferrerPicker`: hiện ngay dưới ô Nguồn. Nguồn Cổ đông → nút tên cổ đông của quán, chọn một hoặc nhiều
 *   (bắt buộc ít nhất một). Nguồn Nhân sự → nút tên nhân viên "Tên - Vai", chọn một (không bắt buộc).
 *   Cả hai kèm nút "Sửa danh sách" (22/12/2026): nhân sự cần `booking.referrer.manage`, cổ đông cần
 *   `booking.shareholder.manage`.
 * - `ReferrerManager`: thêm / đổi tên / ẩn cổ đông hoặc nhân viên của quán. Dùng chung cho hộp thoại trong form đặt
 *   bàn, mục "Danh sách nhân sự" ở menu ☰ (dưới "Cổ đông") và trang "Nhân viên & cổ đông" của Admin tổng.
 */
import { Check, Crown, Pencil, Plus, Users } from "lucide-react"
import { useId, useState } from "react"
import { toast } from "sonner"
import { SettingsDisclosure } from "@/components/settings-disclosure"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { BookingSourceCode } from "@/domain/enums"
import type { BookingReferrer, ReferrerKind, ReferrerView, StaffRole } from "@/domain/models"
import { MAX_REFERRER_NAME_LENGTH, referrerKindOf, STAFF_ROLES } from "@/domain/referrers"
import { useReferrers, useSaveReferrer } from "@/hooks/use-data"
import { cn } from "@/lib/utils"
import { ApiError } from "@/services/contracts"
import { useCan } from "@/state/session"
import { useBackLayer } from "@/lib/use-back-layer"

const chipBase = cn(
  "inline-flex h-10 min-w-0 items-center justify-center gap-1 rounded-md border px-2.5 text-[13px] whitespace-nowrap outline-none select-none",
  "transition-[transform,background-color,border-color,color,box-shadow] duration-[var(--duration-hover)] ease-[var(--ease-spring-default)]",
  "focus-visible:ring-[3px] focus-visible:ring-primary/25 active:scale-[0.97]",
)

const chipOff = "border-border bg-surface-1 font-medium text-tx-1 hover:border-border-strong hover:bg-surface-2"
/** Nút cổ đông đã chọn: vàng đồng, cùng họ màu với ⭐ Bàn sếp. */
const chipGold = "gm-gold-chip border-transparent font-semibold shadow-xs"
const chipOn = "border-primary bg-primary-tint font-semibold text-primary-ink shadow-xs"

const KIND_TEXT: Record<ReferrerKind, { noun: string; title: string; placeholder: string; hint: string }> = {
  SHAREHOLDER: {
    noun: "cổ đông",
    title: "Cổ đông",
    placeholder: "Tên cổ đông, vd. Mr Việt",
    hint: "Danh sách riêng của quán này. Ẩn một người thì booking cũ vẫn giữ tên.",
  },
  STAFF: {
    noun: "nhân viên",
    title: "Nhân viên",
    placeholder: "Tên nhân viên, vd. Bằng",
    hint: "Booking ghi “Tên - Vai”. Nhân viên nghỉ thì ẩn đi, booking cũ vẫn giữ tên.",
  },
}

export interface ReferrerPickerProps {
  source: BookingSourceCode
  value: number[]
  onChange: (ids: number[]) => void
  error?: string | null
  /** Tag đã lưu trên booking (khi sửa) — vẫn hiện dù người đó đã bị ẩn khỏi danh sách. */
  stored?: BookingReferrer[]
  className?: string
}

export function ReferrerPicker({ source, value, onChange, error, stored = [], className }: ReferrerPickerProps) {
  const kind = referrerKindOf(source)
  const id = useId()
  const referrers = useReferrers({ enabled: kind !== null })
  const canManageStaff = useCan("booking.referrer.manage")
  const canManageShareholders = useCan("booking.shareholder.manage")
  const canEditHere = kind === "SHAREHOLDER" ? canManageShareholders : canManageStaff
  const [managing, setManaging] = useState(false)
  useBackLayer({
    open: managing && kind !== null,
    onBack: () => {
      setManaging(false)
      return "close"
    },
  })
  if (!kind) return null

  const listed = (referrers.data ?? []).filter((item) => item.kind === kind)
  // Người đã ẩn nhưng còn trên booking đang sửa: vẫn hiện để không mất khi lưu.
  const extra: ReferrerView[] = stored
    .filter((item) => item.kind === kind && !listed.some((row) => row.id === item.id))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      displayName: item.label,
      staffRole: null,
      label: item.label,
      isActive: false,
      version: 0,
    }))
  const options = [...listed, ...extra]
  const toggle = (refId: number) => {
    if (kind === "SHAREHOLDER") {
      onChange(value.includes(refId) ? value.filter((v) => v !== refId) : [...value, refId])
    } else {
      onChange(value.includes(refId) ? [] : [refId])
    }
  }

  return (
    <div className={cn("flex flex-col gap-1.5", className)} data-testid="referrer-picker" data-kind={kind}>
      <div className="flex items-center justify-between gap-2">
        <span id={`${id}-label`} className="text-[12px] font-medium text-tx-2">
          {kind === "SHAREHOLDER" ? (
            <>
              Cổ đông <span className="font-normal text-tx-3">· chọn một hoặc nhiều</span>
            </>
          ) : (
            <>
              Nhân viên giới thiệu <span className="font-normal text-tx-3">· không bắt buộc</span>
            </>
          )}
        </span>
        {canEditHere ? (
          <button
            type="button"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium whitespace-nowrap text-primary-ink hover:bg-surface-2"
            onClick={() => setManaging(true)}
          >
            <Pencil className="size-3.5" aria-hidden />
            Sửa danh sách
          </button>
        ) : null}
      </div>
      <div
        role="group"
        aria-labelledby={`${id}-label`}
        aria-invalid={!!error}
        className={cn("flex flex-wrap gap-1.5", kind === "SHAREHOLDER" && "grid grid-cols-3 gap-1.5")}
      >
        {referrers.isLoading ? <span className="text-[12px] text-tx-3">Đang tải danh sách…</span> : null}
        {referrers.isError ? (
          <span className="text-[12px] text-st-noshow-ink">
            Không tải được danh sách. Kiểm tra kết nối rồi mở lại form.
          </span>
        ) : null}
        {!referrers.isLoading && !referrers.isError && options.length === 0 ? (
          <span className="text-[12px] text-tx-3">
            {`Chưa có ${KIND_TEXT[kind].noun} nào.${canEditHere ? " Bấm “Sửa danh sách” để thêm." : ""}`}
          </span>
        ) : null}
        {options.map((item) => {
          const on = value.includes(item.id)
          return (
            <button
              key={item.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              title={item.isActive ? item.label : `${item.label} (đã ẩn khỏi danh sách)`}
              className={cn(
                chipBase,
                on ? (kind === "SHAREHOLDER" ? chipGold : chipOn) : chipOff,
                !item.isActive && "border-dashed",
              )}
              onClick={() => toggle(item.id)}
            >
              {on && kind === "STAFF" ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
              <span className="truncate">{item.label}</span>
            </button>
          )
        })}
      </div>
      {error ? (
        <span role="alert" className="text-xs text-st-noshow-ink">
          {error}
        </span>
      ) : null}
      <Dialog open={managing} onOpenChange={setManaging}>
        <DialogContent className="top-[calc(var(--kb-top,0px)+12px)] bottom-[calc(var(--kb-inset,0px)+12px)] max-h-[calc(100dvh-var(--kb-top,0px)-var(--kb-inset,0px)-24px)] overflow-y-auto overscroll-contain p-4 sm:max-w-md sm:p-6">
          <DialogHeader>
            <DialogTitle>{`Danh sách ${KIND_TEXT[kind].noun}`}</DialogTitle>
            <DialogDescription>{KIND_TEXT[kind].hint}</DialogDescription>
          </DialogHeader>
          <ReferrerManager kind={kind} />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function managerError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "Tài khoản không có quyền sửa danh sách này."
    return error.message
  }
  return "Không gọi được máy chủ. Kiểm tra kết nối rồi thử lại."
}

function RoleButtons({
  value,
  onChange,
  name,
}: {
  value: StaffRole
  onChange: (role: StaffRole) => void
  name: string
}) {
  return (
    <div role="radiogroup" aria-label={name} className="grid grid-cols-7 gap-1">
      {STAFF_ROLES.map((role) => {
        const on = value === role.value
        return (
          <button
            key={role.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={role.label}
            className={cn(chipBase, "h-9 px-0 text-[12px]", on ? chipOn : chipOff)}
            onClick={() => onChange(role.value)}
          >
            {role.tag}
          </button>
        )
      })}
    </div>
  )
}

/** Thêm / sửa / ẩn cổ đông hoặc nhân viên của quán đang đăng nhập. */
export function ReferrerManager({ kind, className }: { kind: ReferrerKind; className?: string }) {
  const text = KIND_TEXT[kind]
  const isStaff = kind === "STAFF"
  const canManage = useCan(isStaff ? "booking.referrer.manage" : "booking.shareholder.manage")
  const list = useReferrers({ includeInactive: true })
  const save = useSaveReferrer()
  const [name, setName] = useState("")
  const [role, setRole] = useState<StaffRole>("PV")
  const [editing, setEditing] = useState<{ id: number; name: string; role: StaffRole } | null>(null)
  const people = (list.data ?? []).filter((item) => item.kind === kind)
  const trimmed = name.replace(/\s+/g, " ").trim()

  const add = () => {
    if (!trimmed) return
    save.mutate(
      isStaff
        ? { action: "create", kind: "STAFF", displayName: trimmed, staffRole: role }
        : { action: "create", kind: "SHAREHOLDER", displayName: trimmed },
      {
        onSuccess: (created) => {
          setName("")
          toast.success(`Đã thêm ${created.label}.`)
        },
        onError: (caught) => toast.error(managerError(caught)),
      },
    )
  }

  return (
    <div className={cn("flex flex-col gap-4", className)} data-testid="referrer-manager" data-kind={kind}>
      {canManage ? (
        <form
          className="flex flex-col gap-2 rounded-lg border border-border bg-surface-1 p-3"
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <span className="text-[12px] font-medium text-tx-2">{`Thêm ${text.noun}`}</span>
          <Input
            aria-label={`Tên ${text.noun}`}
            placeholder={text.placeholder}
            maxLength={MAX_REFERRER_NAME_LENGTH}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          {isStaff ? <RoleButtons value={role} onChange={setRole} name="Vai của nhân viên mới" /> : null}
          <div className="flex items-center justify-between gap-2">
            {isStaff ? (
              <span className="tnum text-[12px] text-tx-3">
                Tag:{" "}
                <b className="text-tx-1">
                  {trimmed ? `${trimmed} - ${STAFF_ROLES.find((r) => r.value === role)?.tag}` : "—"}
                </b>
              </span>
            ) : (
              <span />
            )}
            <Button type="submit" size="sm" disabled={!trimmed || save.isPending}>
              <Plus className="size-4" aria-hidden />
              Thêm
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-[12px] text-tx-3">Tài khoản chỉ xem được danh sách, không sửa được.</p>
      )}

      <section className="flex flex-col gap-1.5" aria-label={`${text.title} của quán`}>
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-tx-2">
          {isStaff ? <Users className="size-3.5" aria-hidden /> : <Crown className="size-3.5" aria-hidden />}
          {`${text.title} (${people.filter((item) => item.isActive).length} đang dùng)`}
        </span>
        {list.isLoading ? <span className="text-[12px] text-tx-3">Đang tải…</span> : null}
        {list.isError ? <span className="text-[12px] text-st-noshow-ink">{managerError(list.error)}</span> : null}
        {list.data && people.length === 0 ? (
          <span className="text-[12px] text-tx-3">{`Chưa có ${text.noun} nào.`}</span>
        ) : null}
        <ul
          className={cn(
            "flex flex-col divide-y divide-border rounded-lg border border-border",
            !people.length && "hidden",
          )}
        >
          {people.map((item) => {
            const isEditing = editing?.id === item.id
            return (
              <li key={item.id} className={cn("flex flex-col gap-2 px-3 py-2", !item.isActive && "bg-surface-2/60")}>
                {isEditing ? (
                  <>
                    <Input
                      aria-label={`Tên mới của ${item.label}`}
                      maxLength={MAX_REFERRER_NAME_LENGTH}
                      value={editing.name}
                      onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                    />
                    {isStaff ? (
                      <RoleButtons
                        value={editing.role}
                        onChange={(next) => setEditing({ ...editing, role: next })}
                        name={`Vai mới của ${item.label}`}
                      />
                    ) : null}
                    <div className="flex justify-end gap-2">
                      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        Huỷ
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!editing.name.trim() || save.isPending}
                        onClick={() =>
                          save.mutate(
                            {
                              action: "update",
                              id: item.id,
                              version: item.version,
                              displayName: editing.name,
                              ...(isStaff ? { staffRole: editing.role } : {}),
                            },
                            {
                              onSuccess: () => setEditing(null),
                              onError: (caught) => toast.error(managerError(caught)),
                            },
                          )
                        }
                      >
                        Lưu
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn("truncate text-sm font-medium", !item.isActive && "text-tx-3 line-through")}>
                      {item.label}
                    </span>
                    {canManage ? (
                      <span className="flex shrink-0 gap-1">
                        {item.isActive ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setEditing({ id: item.id, name: item.displayName, role: item.staffRole ?? "PV" })
                            }
                          >
                            Sửa
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={save.isPending}
                          onClick={() =>
                            save.mutate(
                              { action: "update", id: item.id, version: item.version, isActive: !item.isActive },
                              { onError: (caught) => toast.error(managerError(caught)) },
                            )
                          }
                        >
                          {item.isActive ? "Ẩn" : "Hiện lại"}
                        </Button>
                      </span>
                    ) : null}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

/** Mục "Danh sách nhân sự" trong trang Cấu hình quán. Chỉ hiện với ai có quyền sửa danh sách. */
export function StaffListSettings() {
  const canManage = useCan("booking.referrer.manage")
  const list = useReferrers({ includeInactive: true, enabled: canManage })
  if (!canManage) return null
  const active = list.data?.filter((item) => item.kind === "STAFF" && item.isActive).length
  return (
    <SettingsDisclosure
      title="Danh sách nhân sự"
      summary={active === undefined ? undefined : `${active} người`}
      testId="staff-list-settings"
    >
      <ReferrerManager kind="STAFF" className="p-3" />
    </SettingsDisclosure>
  )
}

/** Nhãn vàng đồng tên cổ đông (và nhãn thường cho nhân viên) — dùng trong khung chi tiết bàn / booking. */
export function ReferrerBadges({ referrers, className }: { referrers?: BookingReferrer[]; className?: string }) {
  const shareholders = (referrers ?? []).filter((item) => item.kind === "SHAREHOLDER")
  const staff = (referrers ?? []).filter((item) => item.kind === "STAFF")
  if (!shareholders.length && !staff.length) return null
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} data-testid="referrer-badges">
      {shareholders.map((item) => (
        <span
          key={item.id}
          className="gm-gold-chip inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-semibold"
          title="Khách của cổ đông"
        >
          <span aria-hidden>⭐</span>
          <span>
            <span className="sr-only">Cổ đông </span>
            {item.label}
          </span>
        </span>
      ))}
      {staff.map((item) => (
        <span
          key={item.id}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-surface-2 px-2.5 text-[12.5px] font-medium text-tx-1"
          title="Nhân viên giới thiệu"
        >
          <Users className="size-3.5" aria-hidden />
          {item.label}
        </span>
      ))}
    </div>
  )
}
