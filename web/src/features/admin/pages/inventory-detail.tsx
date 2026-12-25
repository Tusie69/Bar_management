/**
 * Việc 505 — chi tiết một mặt hàng tại MỘT quán: phiếu, lần đếm, số lệch.
 *
 * Mọi lần đọc và ghi ở đây mang `venueId` của quán đang xem, không phải quán đang mở trên thanh địa chỉ.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { LoaderCircle, RotateCcw } from "lucide-react"
import { useId, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import {
  DOCUMENT_KIND_LABEL,
  formatQuantity,
  STOCK_LEVEL_LABEL,
  type BaseUnit,
  type CombinedInventory,
  type CombinedInventoryRow,
  type StockCountEntry,
  type StockItem,
  type StockMovementEntry,
  type StockSalesEntry,
} from "@/features/inventory/inventory-data"
import { fmtAuditTime } from "../audit-format"
import {
  estimateCaution,
  findCount,
  signedQuantity,
  varianceAmountVnd,
  varianceHint,
  venueNameOf,
  writeErrorMessage,
} from "./inventory-model"
import { INVENTORY_KEY, useVenueContext, useVenueHistory, useVenueItem } from "./inventory-queries"
import { reviewVariance, voidCount, type VenueContext } from "./inventory-venue-api"
import { money, moneyOrDash } from "./reports-model"
import { ReportProblem } from "./reports-page"

const BASE_UNIT: Readonly<Record<BaseUnit, string>> = { ML: "ml", G: "g", PIECE: "cái" }
const TEXT_MAX = 200
const AMBER = "border-transparent bg-[var(--adm-tint-amber)] text-[var(--admin-state-soon-ink)]"

export function InventoryDetailDialog({
  row,
  venues,
  venueId,
  onVenueChange,
  onClose,
}: {
  row: CombinedInventoryRow
  venues: CombinedInventory["venues"]
  venueId: number
  onVenueChange: (venueId: number) => void
  onClose: () => void
}) {
  const cell = row.venues.find((candidate) => candidate.venueId === venueId)
  const stocked = venues.filter((venue) => row.venues.some((candidate) => candidate.venueId === venue.venueId))
  const venueName = venues.find((venue) => venue.venueId === venueId)?.venueName
  const venueLabel = venueName ?? venueNameOf(venueId)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="admin-portal adm-dialog max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto border-[var(--adm-border)] p-4 sm:max-w-2xl sm:p-6">
        <DialogHeader className="min-w-0 pr-10 text-left">
          <DialogTitle className="adm-h2 break-words">
            {row.name} · {venueLabel}
          </DialogTitle>
          <DialogDescription className="adm-supporting break-words">
            Mã {row.code} · {row.category}
          </DialogDescription>
        </DialogHeader>
        {stocked.length > 1 ? (
          <div role="group" aria-label="Xem tại quán" className="flex flex-wrap gap-2">
            {stocked.map((venue) => (
              <Button
                key={venue.venueId}
                type="button"
                variant={venue.venueId === venueId ? "default" : "outline"}
                aria-pressed={venue.venueId === venueId}
                onClick={() => onVenueChange(venue.venueId)}
              >
                {venue.venueName}
              </Button>
            ))}
          </div>
        ) : null}
        {cell ? (
          // `key`: đổi quán thì bỏ hết nội dung đang gõ, không để ghi chú của quán này gửi sang quán kia.
          <InventoryItemDetail
            key={`${venueId}-${cell.itemId}`}
            venueId={venueId}
            venueName={venueLabel}
            itemId={cell.itemId}
          />
        ) : (
          <p className="adm-body">
            {venueName
              ? `Mặt hàng này không còn trong kho của ${venueName}.`
              : `Không còn xem được kho của ${venueLabel}. Hãy đăng xuất rồi đăng nhập lại.`}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function InventoryItemDetail({
  venueId,
  venueName,
  itemId,
}: {
  venueId: number
  venueName: string
  itemId: number
}) {
  const context = useVenueContext()
  const queryClient = useQueryClient()
  const query = useVenueItem(context, venueId, itemId)
  const [notice, setNotice] = useState<string | null>(null)
  const [openForm, setOpenForm] = useState<string | null>(null)

  if (query.isPending) {
    return (
      <div className="grid gap-3" role="status" aria-label="Đang tải chi tiết mặt hàng">
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    )
  }
  if (!query.data) return <ReportProblem error={query.error} onRetry={() => void query.refetch()} />

  const { detail, canWrite } = query.data
  const { item, entries } = detail
  const caution = estimateCaution(item.salesCheck, item.missingRecipes ?? [])
  const writer = canWrite && context ? context : null
  /** Ghi không được thì luôn đọc lại: có thể máy khác vừa sửa, hoặc mạng rớt sau khi máy chủ đã lưu. */
  const failed = async (error: unknown) => {
    const result = await query.refetch()
    // Bảng gộp phía sau cũng có thể đã cũ; khóa của nó bắt đầu bằng quán đang mở.
    void queryClient.invalidateQueries({ queryKey: [...INVENTORY_KEY, context?.current.venueId] })
    setNotice(writeErrorMessage(error, !result.isError))
  }
  const reload = async () => {
    const result = await query.refetch()
    if (!result.isError) setNotice(null)
  }
  const done = (message: string) => {
    setNotice(null)
    setOpenForm(null)
    toast.success(message)
  }

  return (
    <div className="grid min-w-0 gap-4">
      <ItemFacts item={item} />
      {caution ? <p className="adm-supporting break-words">{caution}</p> : null}
      {notice || query.isError ? (
        <div role="alert" className="grid gap-2 rounded-xl bg-[var(--adm-tint-amber)] p-3">
          {notice ? <p className="adm-body">{notice}</p> : null}
          {query.isError ? (
            <>
              <p className="adm-body">Chưa tải lại được. Số đang hiện có thể đã cũ.</p>
              <Button type="button" variant="outline" className="justify-self-start" onClick={() => void reload()}>
                <RotateCcw aria-hidden /> Tải lại
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      <section className="grid min-w-0 gap-2" aria-label="Phiếu và lần đếm">
        <h3 className="adm-h3">Phiếu và lần đếm</h3>
        {entries.length === 0 ? (
          <p className="adm-body text-[var(--adm-text-muted)]">Chưa có phiếu hay lần đếm nào.</p>
        ) : (
          <ul className="grid gap-2">
            {entries.map((entry, index) => (
              <li
                key={
                  entry.type === "COUNT"
                    ? `count-${entry.lineId}`
                    : `${entry.type}-${entry.type === "SALES" ? entry.at : entry.id}-${index}`
                }
                className="grid min-w-0 gap-2 rounded-xl border border-[var(--adm-border)] p-3"
              >
                {entry.type === "COUNT" ? (
                  <CountEntry
                    entry={entry}
                    item={item}
                    actions={
                      writer ? (
                        <CountActions
                          context={writer}
                          venueId={venueId}
                          venueName={venueName}
                          entry={entry}
                          busy={query.isFetching}
                          openForm={openForm}
                          onOpenForm={(form) => {
                            setNotice(null)
                            setOpenForm(form)
                          }}
                          onDone={done}
                          onFailed={failed}
                        />
                      ) : null
                    }
                  />
                ) : entry.type === "SALES" ? (
                  <SalesEntry entry={entry} unitName={item.unitName} />
                ) : (
                  <MovementEntry entry={entry} unitName={item.unitName} />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function ItemFacts({ item }: { item: StockItem }) {
  const estimate = item.estimate ?? null
  const facts: [string, string][] = [
    [
      "Đáng lẽ còn",
      estimate === null ? STOCK_LEVEL_LABEL.UNKNOWN : `${formatQuantity(estimate)} ${item.unitName.toLowerCase()}`,
    ],
    ["Giá nhập gần nhất", item.lastUnitPriceVnd === null ? "Chưa có" : `${money(item.lastUnitPriceVnd)} trước VAT`],
    ["Dung tích", `${item.unitName} ${formatQuantity(item.unitContent)} ${BASE_UNIT[item.baseUnit]}`],
    ["Mức tối thiểu", item.minQuantity === null ? "Chưa đặt" : formatQuantity(item.minQuantity)],
  ]
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-xl bg-[var(--adm-surface-sunken)] p-3 sm:grid-cols-4">
      {facts.map(([label, value]) => (
        <div key={label} className="grid min-w-0 content-start gap-0.5">
          <dt className="adm-caption">{label}</dt>
          <dd className="adm-label break-words tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function EntryHead({ title, at, by, quantity }: { title: string; at: string; by: string; quantity: string }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="adm-label">{title}</p>
        <p className="adm-caption break-words">
          {fmtAuditTime(at)} · {by}
        </p>
      </div>
      <p className="adm-label shrink-0 tabular-nums">{quantity}</p>
    </div>
  )
}

function SalesEntry({ entry, unitName }: { entry: StockSalesEntry; unitName: string }) {
  return (
    <>
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="adm-label">Dùng cho món đã bán</p>
          <p className="adm-caption">Tính theo công thức, đến {fmtAuditTime(entry.at)}</p>
        </div>
        <p className="adm-label shrink-0 tabular-nums">
          {signedQuantity(entry.quantity)} {unitName.toLowerCase()}
        </p>
      </div>
      <p className="adm-supporting break-words">
        {entry.dishes.map((dish) => `${dish.name} × ${dish.made}: ${formatQuantity(dish.quantity)}`).join(" · ")}
      </p>
    </>
  )
}

function MovementEntry({ entry, unitName }: { entry: StockMovementEntry; unitName: string }) {
  const notes = [
    entry.supplierName,
    entry.reason,
    entry.amountVnd === null ? null : `${money(entry.amountVnd)} trước VAT`,
  ]
  const note = notes.filter(Boolean).join(" · ")
  return (
    <>
      <EntryHead
        title={DOCUMENT_KIND_LABEL[entry.type]}
        at={entry.at}
        by={entry.by}
        quantity={`${signedQuantity(entry.quantity)} ${unitName.toLowerCase()}`}
      />
      {note ? <p className="adm-supporting break-words">{note}</p> : null}
    </>
  )
}

function CountEntry({ entry, item, actions }: { entry: StockCountEntry; item: StockItem; actions: ReactNode }) {
  const variance = entry.variance ?? null
  const expected = entry.expected ?? null
  return (
    <>
      <EntryHead
        title="Đếm hàng"
        at={entry.at}
        by={entry.by}
        quantity={`${formatQuantity(entry.quantity)} ${item.unitName.toLowerCase()}`}
      />
      {variance === null || expected === null ? (
        <p className="adm-supporting">Lần đếm đầu kỳ: là mốc bắt đầu, chưa có số lệch.</p>
      ) : (
        <>
          <p className="adm-body flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
            <span>Đáng lẽ còn {formatQuantity(expected)}</span>
            <span className="font-semibold">Lệch {signedQuantity(variance)}</span>
            <span>Ước {moneyOrDash(varianceAmountVnd(variance, item.lastUnitPriceVnd))}</span>
            {entry.needsReview ? <Badge className={AMBER}>Cần xem</Badge> : null}
          </p>
          <p className="adm-supporting">{varianceHint(entry)}</p>
        </>
      )}
      {entry.reviewedAt ? (
        <p className="adm-supporting break-words">
          {entry.needsReview ? "Từng xem lúc" : "Đã xem lúc"} {fmtAuditTime(entry.reviewedAt)}
          {entry.needsReview ? ", nhưng số lệch đã đổi từ đó" : ""}
          {entry.reviewNote ? ` · ${entry.reviewNote}` : ""}
        </p>
      ) : null}
      {actions}
    </>
  )
}

interface WriteProps {
  context: VenueContext
  venueId: number
  venueName: string
  entry: StockCountEntry
  /** Đang đọc lại số: khóa nút để không gửi con số sắp bị thay. */
  busy: boolean
  onDone: (message: string) => void
  onFailed: (error: unknown) => Promise<void>
}

function CountActions({
  openForm,
  onOpenForm,
  ...props
}: WriteProps & { openForm: string | null; onOpenForm: (form: string | null) => void }) {
  const { entry } = props
  const reviewForm = `review-${entry.lineId}`
  const voidForm = `void-${entry.lineId}`
  const reviewable = entry.needsReview === true && entry.variance !== null && entry.variance !== undefined
  if (openForm === reviewForm && reviewable) {
    return <ReviewForm {...props} variance={entry.variance!} onCancel={() => onOpenForm(null)} />
  }
  if (openForm === voidForm) return <VoidForm {...props} onCancel={() => onOpenForm(null)} />
  return (
    <div className="flex flex-wrap gap-2">
      {reviewable ? (
        <Button type="button" onClick={() => onOpenForm(reviewForm)}>
          Đánh dấu đã xem
        </Button>
      ) : null}
      <Button type="button" variant="outline" onClick={() => onOpenForm(voidForm)}>
        Hủy lần đếm
      </Button>
    </div>
  )
}

function ReviewForm({
  context,
  venueId,
  venueName,
  entry,
  variance,
  busy,
  onDone,
  onFailed,
  onCancel,
}: WriteProps & { variance: number; onCancel: () => void }) {
  const queryClient = useQueryClient()
  const [note, setNote] = useState("")
  const save = useMutation({
    mutationFn: () => reviewVariance(context, venueId, { lineId: entry.lineId, varianceSeen: variance, note }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: INVENTORY_KEY })
      onDone(`Đã ghi nhận đã xem ở ${venueName}.`)
    },
    onError: onFailed,
  })
  return (
    <WriteForm
      label="Ghi chú (không bắt buộc)"
      value={note}
      onChange={setNote}
      submitLabel={`Đã xem số ${signedQuantity(variance)}`}
      pending={save.isPending}
      disabled={busy}
      onSubmit={() => save.mutate()}
      onCancel={onCancel}
    />
  )
}

function VoidForm({
  context,
  venueId,
  venueName,
  entry,
  busy,
  onDone,
  onFailed,
  onCancel,
}: WriteProps & { onCancel: () => void }) {
  const queryClient = useQueryClient()
  const history = useVenueHistory(context, venueId)
  const [reason, setReason] = useState("")
  const save = useMutation({
    mutationFn: (version: number) => voidCount(context, venueId, { countId: entry.id, version, reason }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: INVENTORY_KEY })
      onDone(`Đã hủy lần đếm ở ${venueName}.`)
    },
    onError: async (error) => {
      await history.refetch()
      await onFailed(error)
    },
  })

  if (history.isPending) {
    return (
      <p role="status" className="adm-supporting">
        Đang mở lần đếm…
      </p>
    )
  }
  const found = history.data ? findCount(history.data, entry.id) : null
  if (found?.state !== "READY") {
    return (
      <div className="grid gap-2">
        <p role="alert" className="adm-body">
          {found === null
            ? `Chưa đọc được lần đếm này. ${history.error instanceof Error ? history.error.message : ""}`
            : found.state === "VOIDED"
              ? "Lần đếm này đã được hủy."
              : "Lần đếm này quá cũ để hủy tại đây. Máy chủ chỉ mở 50 lần đếm gần nhất của quán."}
        </p>
        <div className="flex flex-wrap gap-2">
          {found === null ? (
            <Button
              type="button"
              variant="outline"
              disabled={history.isFetching}
              onClick={() => void history.refetch()}
            >
              <RotateCcw aria-hidden /> Thử lại
            </Button>
          ) : null}
          <Button type="button" variant="ghost" onClick={onCancel}>
            Đóng
          </Button>
        </div>
      </div>
    )
  }
  const { count } = found
  return (
    <WriteForm
      intro={
        count.lines.length > 1
          ? `Lần đếm này gồm ${count.lines.length} mặt hàng. Hủy là bỏ kết quả đếm của tất cả, không riêng mặt hàng này.`
          : "Hủy rồi thì tồn và số lệch được tính lại theo lần đếm trước đó."
      }
      label="Lý do hủy"
      value={reason}
      onChange={setReason}
      required
      destructive
      submitLabel={`Hủy lần đếm ở ${venueName}`}
      pending={save.isPending}
      disabled={busy || history.isFetching}
      onSubmit={() => save.mutate(count.version)}
      onCancel={onCancel}
    />
  )
}

function WriteForm({
  intro,
  label,
  value,
  onChange,
  required = false,
  destructive = false,
  submitLabel,
  pending,
  disabled,
  onSubmit,
  onCancel,
}: {
  intro?: string
  label: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  destructive?: boolean
  submitLabel: string
  pending: boolean
  disabled: boolean
  onSubmit: () => void
  onCancel: () => void
}) {
  const id = useId()
  return (
    <form
      className="grid gap-2 rounded-xl bg-[var(--adm-surface-sunken)] p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending && !disabled && (!required || value.trim())) onSubmit()
      }}
    >
      {intro ? <p className="adm-body">{intro}</p> : null}
      <Label htmlFor={id} className="adm-label">
        {label}
      </Label>
      <Textarea
        id={id}
        value={value}
        maxLength={TEXT_MAX}
        required={required}
        disabled={pending}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant={destructive ? "destructive" : "default"}
          disabled={pending || disabled || (required && !value.trim())}
        >
          {pending ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          Thôi
        </Button>
      </div>
    </form>
  )
}
