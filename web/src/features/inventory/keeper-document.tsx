import { Check, Plus, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { formatVnd } from "@/services/payment/calc"
import {
  DOCUMENT_KIND_LABEL,
  useStockHistory,
  useStockItems,
  type DocumentKind,
  type StockItem,
  type StockTimingRequired,
} from "./inventory-data"
import {
  answerTimings,
  buildDocument,
  clearTimings,
  documentTotal,
  emptyDocument,
  formatAmountInput,
  searchItems,
  toggleLine,
  unitPrice,
  type DocumentDraft,
  type DocumentDraftLine,
  type KeyKeeper,
  type TimingAnswers,
} from "./keeper-model"
import { CARD, focusFirstError, itemSubtitle, momentText } from "./keeper-format"
import { BottomBar, LoadGate, Notice, ScreenHeader, SearchBox, TextField } from "./keeper-ui"
import { useKeeperWrite } from "./use-keeper-write"

interface Props {
  kind: DocumentKind
  draft: DocumentDraft
  setDraft: (change: (draft: DocumentDraft) => DocumentDraft) => void
  keys: KeyKeeper
  onClose: () => void
}

const REASON_HINT: Readonly<Record<DocumentKind, string>> = {
  RECEIPT: "",
  WASTE: "Ví dụ: vỡ chai, hỏng, hết hạn",
  OTHER_OUT: "Ví dụ: tiếp khách, cho quán khác mượn",
}

export function KeeperDocument(props: Props) {
  const items = useStockItems()
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState(false)
  return (
    <LoadGate query={items} header={<ScreenHeader title={DOCUMENT_KIND_LABEL[props.kind]} onBack={props.onClose} />}>
      {(data) =>
        picking ? (
          <ItemPicker
            {...props}
            items={data.items}
            onDone={() => {
              setPicking(false)
              setPicked(true)
            }}
          />
        ) : (
          <DocumentForm {...props} items={data.items} picked={picked} onPick={() => setPicking(true)} />
        )
      }
    </LoadGate>
  )
}

function DocumentForm({
  kind,
  draft,
  setDraft,
  keys,
  onClose,
  items,
  picked,
  onPick,
}: Props & { items: StockItem[]; picked: boolean; onPick: () => void }) {
  const suppliers = useStockHistory().data?.suppliers
  const { send, sending } = useKeeperWrite(keys)
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [asked, setAsked] = useState<StockTimingRequired["items"] | null>(null)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!picked) return
    const inputs = [...(form.current?.querySelectorAll<HTMLInputElement>("li input") ?? [])]
    inputs.find((input) => input.value === "")?.focus()
  }, [picked])
  const receipt = kind === "RECEIPT"
  const built = buildDocument(kind, draft, items)
  const errors = checked && !built.ok ? built.errors : null
  const total = documentTotal(draft)

  const setLine = (itemId: number, change: Partial<DocumentDraftLine>) =>
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.itemId === itemId ? { ...line, ...change } : line)),
    }))

  const save = async (source: DocumentDraft) => {
    const next = buildDocument(kind, source, items)
    setChecked(true)
    setFailure(null)
    if (!next.ok) return focusFirstError(form.current)
    const result = await send({ type: "document.create", body: next.body })
    if (!result) return
    if (result.ok) {
      setDraft(emptyDocument)
      toast.success(`Đã lưu phiếu ${DOCUMENT_KIND_LABEL[kind].toLowerCase()}`)
      return onClose()
    }
    if (result.error?.code === "STOCK_TIMING_REQUIRED") {
      return setAsked((result.error.details as unknown as StockTimingRequired).items)
    }
    if (result.error?.code === "VERSION_CONFLICT") {
      setDraft(clearTimings)
      return setFailure("Lần đếm gần nhất vừa thay đổi. Bấm Lưu phiếu để chọn lại hàng vào, ra trước hay sau lần đếm.")
    }
    setFailure(result.message)
  }

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save(draft)
      }}
    >
      <ScreenHeader title={DOCUMENT_KIND_LABEL[kind]} onBack={onClose} disabled={sending} />
      <fieldset disabled={sending} className="grid min-w-0 gap-3">
        {receipt ? (
          <TextField
            label="Nhà cung cấp (nếu có)"
            maxLength={160}
            suggestions={suppliers}
            value={draft.supplierName}
            onChange={(event) => {
              const supplierName = event.target.value
              setDraft((current) => ({ ...current, supplierName }))
            }}
          />
        ) : (
          <TextField
            label="Lý do"
            required
            maxLength={200}
            placeholder={REASON_HINT[kind]}
            error={errors?.reason}
            value={draft.reason}
            onChange={(event) => {
              const reason = event.target.value
              setDraft((current) => ({ ...current, reason }))
            }}
          />
        )}
        <ul className="grid gap-2">
          {draft.lines.map((line) => (
            <DocumentLine
              key={line.itemId}
              line={line}
              item={items.find((item) => item.id === line.itemId)}
              receipt={receipt}
              errors={errors?.lines[line.itemId]}
              onChange={(change) => setLine(line.itemId, change)}
              onRemove={() =>
                setDraft((current) => ({
                  ...current,
                  lines: current.lines.filter((other) => other.itemId !== line.itemId),
                }))
              }
            />
          ))}
        </ul>
        <Button type="button" variant="outline" className="w-full border-dashed" onClick={onPick}>
          <Plus aria-hidden /> {draft.lines.length ? "Thêm mặt hàng" : "Chọn mặt hàng"}
        </Button>
      </fieldset>
      <BottomBar>
        {failure || errors ? (
          <Notice tone="error">{failure ?? errors?.form ?? "Còn chỗ chưa đúng, xem dòng chữ đỏ."}</Notice>
        ) : null}
        {receipt && draft.lines.length ? (
          <p className="flex justify-between text-sm">
            <span>Tổng trước VAT</span>
            <strong className="tnum text-base">{formatVnd(total)}</strong>
          </p>
        ) : null}
        <Button type="submit" size="lg" disabled={sending}>
          {sending ? "Đang lưu…" : "Lưu phiếu"}
        </Button>
      </BottomBar>
      {asked ? (
        <TimingDialog
          asked={asked}
          receipt={receipt}
          onCancel={() => setAsked(null)}
          onAnswer={(answers) => {
            const answered = answerTimings(draft, asked, answers)
            setAsked(null)
            setDraft(() => answered)
            void save(answered)
          }}
        />
      ) : null}
    </form>
  )
}

function DocumentLine({
  line,
  item,
  receipt,
  errors,
  onChange,
  onRemove,
}: {
  line: DocumentDraftLine
  item: StockItem | undefined
  receipt: boolean
  errors?: { item?: string; quantity?: string; amount?: string }
  onChange: (change: Partial<DocumentDraftLine>) => void
  onRemove: () => void
}) {
  const price = unitPrice(line.quantity, line.amount)
  const last = item?.lastUnitPriceVnd
  return (
    <li className={`${CARD} p-3`}>
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words">{line.itemName}</p>
          {item ? <p className="text-xs text-muted-foreground">{itemSubtitle(item)}</p> : null}
          {errors?.item ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              {errors.item}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-mt-1.5 -mr-1.5"
          aria-label={`Bỏ ${line.itemName}`}
          onClick={onRemove}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className={receipt ? "grid grid-cols-[2fr_3fr] gap-3" : ""}>
        <TextField
          label={`Số ${item?.unitName.toLowerCase() ?? "lượng"}`}
          aria-label={`Số ${item?.unitName.toLowerCase() ?? "lượng"} ${line.itemName}`}
          inputMode="decimal"
          error={errors?.quantity}
          value={line.quantity}
          onChange={(event) => onChange({ quantity: event.target.value })}
        />
        {receipt ? (
          <TextField
            label="Thành tiền trước VAT"
            aria-label={`Thành tiền trước VAT ${line.itemName}`}
            inputMode="numeric"
            error={errors?.amount}
            value={line.amount}
            onChange={(event) => onChange({ amount: formatAmountInput(event.target.value) })}
          />
        ) : null}
      </div>
      {receipt && (price !== null || last) ? (
        <p className="tnum mt-2 text-xs text-muted-foreground">
          {[
            price === null ? "" : `Mỗi ${item?.unitName.toLowerCase() ?? "đơn vị"} ${formatVnd(price)}`,
            last ? `Lần trước ${formatVnd(last)}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </li>
  )
}

function ItemPicker({ kind, draft, setDraft, items, onDone }: Props & { items: StockItem[]; onDone: () => void }) {
  const [query, setQuery] = useState("")
  const found = searchItems(items, query)
  const lines = new Map(draft.lines.map((line) => [line.itemId, line]))
  return (
    <div>
      <ScreenHeader title={`${DOCUMENT_KIND_LABEL[kind]}: chọn hàng`} onBack={onDone} />
      <SearchBox value={query} onChange={setQuery} autoFocus />
      {found.length ? (
        <ul className={`${CARD} mt-3 divide-y divide-border-subtle overflow-hidden`}>
          {found.map((item) => {
            const line = lines.get(item.id)
            const typed = Boolean(line && (line.quantity || line.amount))
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:ring-inset aria-pressed:bg-primary-tint"
                  aria-pressed={line !== undefined}
                  onClick={() => setDraft((current) => toggleLine(current, item))}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words">{item.name}</span>
                    <span className="block text-xs text-muted-foreground">{itemSubtitle(item)}</span>
                  </span>
                  {typed ? <span className="text-xs text-muted-foreground">Đã ghi số</span> : null}
                  {line ? <Check className="size-5 text-primary-ink" aria-hidden /> : null}
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="p-6 text-center text-sm text-muted-foreground">
          Không thấy mặt hàng này. Hàng mới thì thêm ở Danh mục hàng trước.
        </p>
      )}
      <BottomBar>
        <Button type="button" size="lg" onClick={onDone}>
          Xong{lines.size ? ` (${lines.size})` : ""}
        </Button>
      </BottomBar>
    </div>
  )
}

function TimingDialog({
  asked,
  receipt,
  onCancel,
  onAnswer,
}: {
  asked: StockTimingRequired["items"]
  receipt: boolean
  onCancel: () => void
  onAnswer: (answers: TimingAnswers) => void
}) {
  const [answers, setAnswers] = useState<TimingAnswers>({})
  const verb = receipt ? "về" : "ra"
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Hàng vừa được đếm</DialogTitle>
          <DialogDescription>Trả lời để kho không cộng hoặc trừ hai lần.</DialogDescription>
        </DialogHeader>
        {asked.map((entry) => (
          <fieldset key={entry.itemId} className="min-w-0">
            <legend className="mb-2 text-sm">
              <strong className="block text-base break-words">{entry.itemName}</strong>
              Hàng này {verb} trước hay sau lần đếm lúc {momentText(entry.countedAt)}?
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["BEFORE_LAST_COUNT", "Trước khi đếm"],
                  ["AFTER_LAST_COUNT", "Sau khi đếm"],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  variant={answers[entry.itemId] === value ? "default" : "outline"}
                  aria-pressed={answers[entry.itemId] === value}
                  onClick={() => setAnswers((current) => ({ ...current, [entry.itemId]: value }))}
                >
                  {label}
                </Button>
              ))}
            </div>
          </fieldset>
        ))}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Quay lại phiếu
          </Button>
          <Button
            type="button"
            disabled={asked.some((entry) => !answers[entry.itemId])}
            onClick={() => onAnswer(answers)}
          >
            Lưu phiếu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
