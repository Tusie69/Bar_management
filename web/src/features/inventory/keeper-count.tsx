import { Minus, Plus } from "lucide-react"
import { memo, useCallback, useId, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useStockItems, type StockCountInput, type StockItem, type StockItemList } from "./inventory-data"
import {
  buildCount,
  countEntryText,
  filterCountItems,
  setCountEntry,
  staleItemIds,
  type CountDraft,
  type CountEntry,
  type KeyKeeper,
} from "./keeper-model"
import { CARD, focusFirstError, itemSubtitle } from "./keeper-format"
import { BottomBar, LoadGate, Notice, ScreenHeader, SearchBox, TextField } from "./keeper-ui"
import { useKeeperWrite } from "./use-keeper-write"

export interface CountWork {
  draft: CountDraft
  note: string
}
interface Props {
  work: CountWork
  setWork: Dispatch<SetStateAction<CountWork>>
  keys: KeyKeeper
  onClose: () => void
}

/** Cố ý không hiện số lần trước, mức tồn hay "Sắp hết" ở đây: người đếm phải ghi theo kệ, không chép theo máy. */
export function KeeperCount(props: Props) {
  const items = useStockItems()
  return (
    <LoadGate query={items} header={<ScreenHeader title="Đếm hàng" onBack={props.onClose} />}>
      {(data) => <CountForm {...props} data={data} />}
    </LoadGate>
  )
}

function CountForm({ work, setWork, keys, onClose, data }: Props & { data: StockItemList }) {
  const { draft, note } = work
  const { items } = data
  const { send, sending } = useKeeperWrite(keys)
  const [query, setQuery] = useState("")
  const [all, setAll] = useState(false)
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<StockCountInput | null>(null)
  const root = useRef<HTMLDivElement>(null)

  const built = buildCount(draft, note, items)
  const errors = checked && !built.ok ? built.errors : null
  const stale = staleItemIds(draft, items)
  const due = items.filter((item) => item.due)
  const missed = due.filter((item) => !(item.id in draft)).length
  const shown = filterCountItems(items, { query, all, draft })
  const entered = Object.keys(draft).length

  const change = useCallback(
    (itemId: number, next: Partial<CountEntry>) =>
      setWork((current) => ({ ...current, draft: setCountEntry(current.draft, itemId, next) })),
    [setWork],
  )

  const review = () => {
    setChecked(true)
    setFailure(null)
    if (built.ok) return setConfirming(built.body)
    // Ô sai có thể đang bị ô tìm hoặc bộ lọc che.
    setQuery("")
    focusFirstError(root.current)
  }
  const save = async (body: StockCountInput) => {
    const result = await send({ type: "count.submit", body })
    if (!result) return
    if (!result.ok) return setFailure(result.message)
    setWork({ draft: {}, note: "" })
    toast.success(`Đã lưu số đếm ${body.lines.length} mặt hàng`)
    onClose()
  }

  return (
    <div ref={root}>
      <ScreenHeader title="Đếm hàng" onBack={onClose} disabled={sending} />
      <fieldset disabled={sending} className="grid min-w-0 gap-3">
        {data.unfinishedTickets > 0 ? (
          <Notice>Bar/Bếp còn {data.unfinishedTickets} phiếu chưa xong. Nên đợi xong rồi đếm, số sẽ đúng hơn.</Notice>
        ) : null}
        <SearchBox value={query} onChange={setQuery} />
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Lọc mặt hàng">
          <Button type="button" variant={all ? "outline" : "default"} aria-pressed={!all} onClick={() => setAll(false)}>
            Cần đếm ({due.length})
          </Button>
          <Button type="button" variant={all ? "default" : "outline"} aria-pressed={all} onClick={() => setAll(true)}>
            Tất cả
          </Button>
        </div>
        {stale.length ? (
          <Notice
            tone="error"
            action={
              <Button
                type="button"
                variant="outline"
                onClick={() => stale.forEach((id) => change(id, { full: "", tenths: null }))}
              >
                Bỏ số của hàng đã ẩn
              </Button>
            }
          >
            Vừa bị ẩn ở máy khác:{" "}
            {stale.map((id) => items.find((item) => item.id === id)?.name ?? `hàng #${id}`).join(", ")}
          </Notice>
        ) : null}
        {shown.length ? (
          <ul className="grid gap-2">
            {shown.map((item) => (
              <CountRow
                key={item.id}
                item={item}
                entry={draft[item.id]}
                error={errors?.lines[item.id]}
                onChange={change}
              />
            ))}
          </ul>
        ) : (
          <p className={`${CARD} p-6 text-center text-sm text-muted-foreground`}>
            {query.trim()
              ? all
                ? "Không thấy mặt hàng này."
                : "Không có trong hàng cần đếm. Thử bấm Tất cả."
              : all
                ? "Kho chưa có mặt hàng nào."
                : "Chưa có hàng đến hạn đếm."}
          </p>
        )}
        <TextField
          label="Ghi chú (nếu có)"
          maxLength={200}
          value={note}
          onChange={(event) => {
            const text = event.target.value
            setWork((current) => ({ ...current, note: text }))
          }}
        />
      </fieldset>
      <BottomBar>
        {failure || errors ? (
          <Notice tone="error">{failure ?? errors?.form ?? "Còn số chưa đúng, xem dòng chữ đỏ."}</Notice>
        ) : null}
        <Button type="button" size="lg" disabled={sending || entered === 0} onClick={review}>
          {sending ? "Đang lưu…" : `Lưu số đếm (${entered})`}
        </Button>
      </BottomBar>
      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Lưu số đếm {confirming?.lines.length} mặt hàng?</AlertDialogTitle>
            <AlertDialogDescription>
              {missed ? `Còn ${missed} mặt hàng cần đếm chưa ghi số. ` : ""}
              Lưu rồi thì chỉ quản lý hủy được. Ghi sai thì đếm lại.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Xem lại</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirming && void save(confirming)}>Lưu số đếm</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const TENTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

const CountRow = memo(function CountRow({
  item,
  entry,
  error,
  onChange,
}: {
  item: StockItem
  entry: CountEntry | undefined
  error?: string
  onChange: (itemId: number, next: Partial<CountEntry>) => void
}) {
  const id = useId()
  const full = entry?.full ?? ""
  const value = /^\d{0,5}$/.test(full.trim()) ? Number(full) : null
  const text = countEntryText(entry, item)
  const fullLabel = item.countsTenths ? `${item.unitName} nguyên` : `Số ${item.unitName.toLowerCase()}`
  const step = (delta: number) => onChange(item.id, { full: String(Math.max(0, (value ?? 0) + delta)) })
  return (
    <li className={`${CARD} p-3`}>
      <p className="font-semibold break-words">{item.name}</p>
      <p className="mb-2 text-xs text-muted-foreground">{itemSubtitle(item)}</p>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="grid gap-1.5">
          <FieldLabel htmlFor={`${id}-full`}>{fullLabel}</FieldLabel>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={`Bớt một ${item.name}`}
              disabled={value === null}
              onClick={() => step(-1)}
            >
              <Minus aria-hidden />
            </Button>
            <Input
              id={`${id}-full`}
              className="tnum h-11 w-16 px-1 text-center text-lg font-semibold md:text-lg"
              inputMode="numeric"
              autoComplete="off"
              aria-label={`${fullLabel} ${item.name}`}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              value={full}
              onChange={(event) => onChange(item.id, { full: event.target.value })}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={`Thêm một ${item.name}`}
              disabled={value === null || value >= 99_999}
              onClick={() => step(1)}
            >
              <Plus aria-hidden />
            </Button>
          </div>
        </div>
        {item.countsTenths ? (
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={`${id}-open`}>{item.unitName} mở</FieldLabel>
            <Select
              value={entry?.tenths == null ? "" : String(entry.tenths)}
              onValueChange={(next) => next !== "" && onChange(item.id, { tenths: Number(next) })}
            >
              <SelectTrigger
                id={`${id}-open`}
                className="tnum w-24 text-base data-[size=default]:h-11"
                aria-label={`${item.unitName} mở ${item.name}`}
              >
                <SelectValue placeholder="Chọn" />
              </SelectTrigger>
              <SelectContent position="popper">
                {TENTHS.map((tenth) => (
                  <SelectItem key={tenth} value={String(tenth)} className="tnum min-h-11 text-base">
                    0,{tenth}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      {error ? (
        <FieldError id={`${id}-error`} className="mt-2">
          {error}
        </FieldError>
      ) : null}
      {entry ? (
        <div className="mt-1 flex items-center justify-between gap-2 text-sm">
          <span>
            {text ? (
              <>
                Sẽ lưu <strong className="tnum">{text}</strong>
              </>
            ) : null}
          </span>
          <Button
            type="button"
            variant="ghost"
            className="-mr-2 text-muted-foreground"
            aria-label={`Bỏ số của ${item.name}`}
            onClick={() => onChange(item.id, { full: "", tenths: null })}
          >
            Bỏ số này
          </Button>
        </div>
      ) : null}
    </li>
  )
})
