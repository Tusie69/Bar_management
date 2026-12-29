/**
 * Yêu cầu 27/12/2026: "Sửa số khách" và "Gắn khách" cho một booking Đã đặt hoặc một lượt khách. Dùng chung cho khung bàn
 * điện thoại, khung bàn máy tính, khu Social và danh sách "Chưa gắn khách".
 */
import { UserRoundPlus, UsersRound } from "lucide-react"
import { useState } from "react"
import { GuardedButton } from "@/components/common"
import { CustomerPickList, useSuggestedCustomers } from "@/components/customer-suggestions"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { StoredGuests } from "@/domain/guest-mix"
import type { ClaimView } from "@/domain/models"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { GuestCountDialog } from "@/features/floor/floor-dialogs"
import { useAction } from "@/hooks/use-action"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { isPlausibleVnPhone } from "@/lib/text"
import { cn } from "@/lib/utils"
import { api, isApiError } from "@/services"
import type { EntryRef } from "@/services/contracts"
import { useCan } from "@/state/session"
import { useBackLayer } from "@/lib/use-back-layer"

/** Booking hoặc lượt khách của một bàn. `null` khi chỗ giữ chưa có booking. */
export function claimEntry(claim: ClaimView): EntryRef | null {
  if (claim.visitId !== null) return { kind: "visit", id: claim.visitId, version: claim.version }
  if (claim.reservationId === null) return null
  // Chỗ giữ từ Bàn chờ: `version` là của mục chờ, phiên bản booking nằm riêng.
  return { kind: "reservation", id: claim.reservationId, version: claim.reservationVersion ?? claim.version }
}

/** Khách đang gắn. `id: null` là chưa gắn, lúc đó `name` là tên đã nhập trên lượt. */
export interface EntryCustomer {
  id: number | null
  name: string | null
  phoneLast3: string | null
}

export function UnlinkedBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center rounded-full border border-dashed border-border-strong px-2 py-0.5 text-xs font-medium text-tx-2",
        className,
      )}
    >
      Chưa gắn khách
    </span>
  )
}

/** Máy khác vừa đổi lượt này: hộp đang giữ phiên bản cũ nên phải đóng, mở lại mới thấy số mới. */
const isStaleEntry = (error: unknown): boolean =>
  isApiError(error) &&
  ["VERSION_CONFLICT", "VISIT_ALREADY_CLOSED", "BOOKING_NOT_EDITABLE", "ENTRY_NOT_LINKABLE"].includes(error.code)

/** Hai nút trong khung bàn. Không vẽ gì khi chỗ giữ chưa có booking. */
export function ClaimEntryActions({ claim, capacity }: { claim: ClaimView; capacity: number }) {
  const entry = claimEntry(claim)
  if (!entry) return null
  return (
    <EntryActions
      entry={entry}
      guests={claim}
      capacity={capacity}
      // Máy chủ cũ không gửi `customerId`: không biết đã gắn hay chưa thì không mời gắn.
      customer={
        claim.customerId === undefined
          ? null
          : { id: claim.customerId, name: claim.displayName || null, phoneLast3: claim.phoneLast3 }
      }
    />
  )
}

export function EntryActions({
  entry,
  guests,
  customer,
  capacity,
  className,
}: {
  entry: EntryRef
  /** null = lượt này không sửa số khách ở đây. */
  guests: StoredGuests | null
  customer: EntryCustomer | null
  /** Tổng số ghế của các bàn; vượt thì báo, không chặn. */
  capacity: number
  className?: string
}) {
  const editable = useGuestMixEnabled() ? guests : null
  const linkable = useCan("customer.directory.lookup") ? customer : null
  if (!editable && !linkable) return null
  return (
    <div className={cn("grid gap-2", editable && linkable && "grid-cols-2", className)}>
      {editable ? <EditGuestsButton entry={entry} guests={editable} capacity={capacity} /> : null}
      {linkable ? <LinkCustomerButton entry={entry} customer={linkable} /> : null}
    </div>
  )
}

function EditGuestsButton({ entry, guests, capacity }: { entry: EntryRef; guests: StoredGuests; capacity: number }) {
  // Chụp lại lúc mở: gửi đúng phiên bản Lễ tân đang nhìn, máy khác sửa trước thì máy chủ báo tải lại.
  const [opened, setOpened] = useState<{ entry: EntryRef; guests: StoredGuests } | null>(null)
  const { run } = useAction()
  return (
    <>
      <GuardedButton
        permission="reservation.update"
        variant="outline"
        className="min-h-11"
        onClick={() => setOpened({ entry, guests: { partySize: guests.partySize, guestMix: guests.guestMix } })}
      >
        <UsersRound /> Sửa số khách
      </GuardedButton>
      <GuestCountDialog
        open={opened !== null}
        onOpenChange={(open) => !open && setOpened(null)}
        title="Sửa số khách"
        description="Chỉ đổi số khách và quốc tịch. Tiền và bill đã xuất giữ nguyên."
        guests={opened?.guests ?? guests}
        required
        capacity={capacity}
        confirmLabel="Lưu số khách"
        onConfirm={async ({ partySize, guestMix }) => {
          if (!opened) return
          let stale = false
          const saved = await run(() =>
            api
              .updateGuests({ ...opened.entry, partySize, guestMix: guestMix ?? opened.guests.guestMix ?? null })
              .catch((error: unknown) => {
                stale = isStaleEntry(error)
                throw error
              }),
          )
          if (saved || stale) setOpened(null)
        }}
      />
    </>
  )
}

export function LinkCustomerButton({
  entry,
  customer,
  className,
}: {
  entry: EntryRef
  customer: EntryCustomer
  className?: string
}) {
  const [open, setOpen] = useState(false)
  useBackLayer({
    open: open,
    onBack: () => {
      setOpen(false)
      return "close"
    },
  })
  const canLookup = useCan("customer.directory.lookup")
  if (!canLookup) return null
  return (
    <>
      <GuardedButton
        permission="reservation.update"
        variant="outline"
        className={cn("min-h-11", className)}
        onClick={() => setOpen(true)}
      >
        <UserRoundPlus /> {customer.id === null ? "Gắn khách" : "Đổi khách"}
      </GuardedButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] scrollbar-thin overflow-y-auto">
          {/* Nội dung chỉ dựng khi mở, nên giữ đúng phiên bản và khách lúc Lễ tân mở hộp. */}
          <LinkCustomerBody entry={entry} customer={customer} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  )
}

function LinkCustomerBody({
  entry: opened,
  customer,
  onClose,
}: {
  entry: EntryRef
  customer: EntryCustomer
  onClose: () => void
}) {
  const [entry] = useState(opened)
  const [version, setVersion] = useState(opened.version)
  const [current, setCurrent] = useState(customer)
  const [query, setQuery] = useState("")
  const [name, setName] = useState(customer.name ?? "")
  const { run, pending } = useAction()
  const [idempotencyKey, renewKey] = useIdempotencyKey()
  // Một ô cho cả ba cách tìm: chữ là tên, chỉ có số là 3 số cuối hoặc SĐT.
  const isNumber = /^[\d\s().+-]+$/.test(query.trim())
  const { items, searched } = useSuggestedCustomers(isNumber ? "" : query, isNumber ? query : "")
  const others = items.filter((item) => item.id !== current.id)
  const newPhone = isNumber && isPlausibleVnPhone(query) ? query.trim() : null
  const addsToCurrent = current.id !== null && current.phoneLast3 === null

  const submit = async (choice: { customerId: number | null } | { phone: string; name?: string }) => {
    let stale = false
    const result = await run((_reason, confirmations) =>
      api
        .linkCustomer({
          ...entry,
          version,
          idempotencyKey,
          ...choice,
          ...(confirmations?.customerTransferConfirmed ? { confirmTransfer: true } : {}),
        })
        .catch((error: unknown) => {
          stale = isStaleEntry(error)
          throw error
        }),
    )
    if (stale) onClose()
    if (!result) return
    renewKey()
    if (result.customer) onClose()
    else {
      // Gắn nhầm: đã bỏ gắn, ở lại hộp để chọn đúng người.
      setVersion(result.version)
      setCurrent({ id: null, name: current.name, phoneLast3: null })
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{current.id === null ? "Gắn khách" : "Đổi khách"}</DialogTitle>
        <DialogDescription>
          {current.id === null
            ? `${current.name ? `Tên đã nhập: ${current.name}. ` : ""}Tìm khách cũ, hoặc nhập SĐT vừa hỏi được.`
            : `Đang gắn: ${current.name ?? "Khách chưa cho tên"}, ${current.phoneLast3 ? `•••${current.phoneLast3}` : "chưa có số"}.`}
        </DialogDescription>
      </DialogHeader>
      {current.id !== null ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={pending}
          onClick={() => void submit({ customerId: null })}
        >
          Gắn nhầm, chọn lại
        </Button>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor="link-query">Tên, 3 số cuối hoặc SĐT</Label>
        <Input
          id="link-query"
          className="h-11"
          autoComplete="off"
          maxLength={120}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {others.length ? (
        <CustomerPickList
          items={others}
          title="Chạm để gắn"
          disabled={pending}
          onPick={(item) => void submit({ customerId: item.id })}
        />
      ) : null}
      {searched && !others.length && !newPhone ? (
        <p role="status" className="text-sm text-tx-2">
          Không có khách khớp. Nhập đủ SĐT để tạo hồ sơ.
        </p>
      ) : null}
      {newPhone && searched && !items.length ? (
        <div className="grid gap-2 rounded-xl border border-border bg-surface-1 p-3">
          <p className="text-sm text-tx-2">
            {addsToCurrent ? "Số này chưa có hồ sơ, sẽ thêm vào khách đang gắn." : "Số này chưa có hồ sơ, sẽ tạo mới."}
          </p>
          {addsToCurrent ? null : (
            <div className="grid gap-1.5">
              <Label htmlFor="link-name">Tên khách</Label>
              <Input
                id="link-name"
                className="h-11"
                autoComplete="off"
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          )}
          <Button
            type="button"
            className="min-h-11"
            disabled={pending}
            onClick={() => void submit({ phone: newPhone, ...(name.trim() ? { name: name.trim() } : {}) })}
          >
            {addsToCurrent ? "Thêm số và lưu" : "Tạo hồ sơ và gắn"}
          </Button>
        </div>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Đóng
        </Button>
      </DialogFooter>
    </>
  )
}
