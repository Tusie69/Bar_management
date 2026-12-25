import { ChevronDown } from "lucide-react"
import { useId, useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldError, FieldLabel } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { newIdempotencyKey } from "@/services"
import { formatVnd } from "@/services/payment/calc"
import { DOCUMENT_KIND_LABEL, formatQuantity, type StockDocument, type StockHistory } from "./inventory-data"
import { createKeyKeeper, mergeHistory, type HistoryEntry } from "./keeper-model"
import { CARD, momentText } from "./keeper-format"
import { Notice } from "./keeper-ui"
import { useKeeperWrite } from "./use-keeper-write"

const FIRST_PAGE = 10

export function KeeperHistory({ history, canWrite }: { history: StockHistory; canWrite: boolean }) {
  const [all, setAll] = useState(false)
  const [voidingId, setVoidingId] = useState<number | null>(null)
  const entries = mergeHistory(history)
  // Lấy lại theo id để sau khi tải lại, hộp thoại dùng đúng phiên bản mới nhất của phiếu.
  const voiding = history.documents.find((document) => document.id === voidingId) ?? null

  if (!entries.length) {
    return <p className={`${CARD} p-4 text-center text-sm text-muted-foreground`}>Chưa có phiếu hay lần đếm nào.</p>
  }
  return (
    <>
      <ul className="grid gap-2">
        {(all ? entries : entries.slice(0, FIRST_PAGE)).map((row) => (
          <HistoryCard key={row.key} row={row} onVoid={canWrite ? setVoidingId : undefined} />
        ))}
      </ul>
      {!all && entries.length > FIRST_PAGE ? (
        <Button type="button" variant="outline" className="mt-2 w-full" onClick={() => setAll(true)}>
          Xem thêm {entries.length - FIRST_PAGE}
        </Button>
      ) : null}
      {voiding ? <VoidDialog key={voiding.id} document={voiding} onClose={() => setVoidingId(null)} /> : null}
    </>
  )
}

function HistoryCard({ row, onVoid }: { row: HistoryEntry; onVoid?: (id: number) => void }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const { entry } = row
  const voided = entry.voidedAt !== null
  const title = row.type === "count" ? "Đếm hàng" : DOCUMENT_KIND_LABEL[row.entry.kind]
  const by = row.type === "count" ? row.entry.countedBy : row.entry.createdBy
  const extra =
    row.type === "count" ? row.entry.note : [row.entry.supplierName, row.entry.reason].filter(Boolean).join(" · ")
  const receipt = row.type === "document" && row.entry.kind === "RECEIPT"
  const total = entry.lines.reduce((sum, line) => sum + (line.amountVnd ?? 0), 0)

  return (
    <li className={cn(CARD, "overflow-hidden")}>
      <button
        type="button"
        className="flex min-h-14 w-full items-center gap-3 px-3 py-2.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:ring-inset"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("font-semibold", voided && "text-muted-foreground line-through")}>
              {title} · {entry.lines.length} mặt hàng
            </span>
            {voided ? <Badge variant="outline">Đã hủy</Badge> : null}
          </span>
          <span className={cn("block text-xs text-muted-foreground", voided && "line-through")}>
            {momentText(row.at)} · {by}
          </span>
          {extra ? (
            <span className={cn("block text-sm break-words", voided && "text-muted-foreground line-through")}>
              {extra}
            </span>
          ) : null}
          {voided ? <span className="block text-sm break-words">Lý do hủy: {entry.voidReason}</span> : null}
        </span>
        {receipt ? (
          <span className={cn("tnum shrink-0 text-sm font-semibold", voided && "text-muted-foreground line-through")}>
            {formatVnd(total)}
          </span>
        ) : null}
        <ChevronDown
          className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {open ? (
        <div id={id} className="border-t border-border-subtle px-3 py-2">
          <ul className={cn("grid gap-1.5 text-sm", voided && "text-muted-foreground line-through")}>
            {entry.lines.map((line) => (
              <li key={line.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">{line.itemName}</span>
                <span className="tnum shrink-0 text-right">
                  {formatQuantity(line.quantity)} {line.unitName}
                  {line.amountVnd === null ? null : (
                    <span className="block text-xs text-muted-foreground">{formatVnd(line.amountVnd)}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {row.type === "document" && !voided && onVoid ? (
            <Button
              type="button"
              variant="outline"
              className="mt-3 w-full text-destructive"
              onClick={() => onVoid(entry.id)}
            >
              Hủy phiếu
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function VoidDialog({ document, onClose }: { document: StockDocument; onClose: () => void }) {
  const [keys] = useState(() => createKeyKeeper(newIdempotencyKey))
  const { send, sending } = useKeeperWrite(keys)
  const [reason, setReason] = useState("")
  const [missing, setMissing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const id = useId()
  const voided = document.voidedAt !== null

  const submit = async () => {
    const text = reason.trim()
    if (!text) return setMissing(true)
    setFailure(null)
    const result = await send({
      type: "document.void",
      id: document.id,
      body: { version: document.version, reason: text },
    })
    if (!result) return
    if (!result.ok) return setFailure(result.message)
    toast.success("Đã hủy phiếu")
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Hủy phiếu {DOCUMENT_KIND_LABEL[document.kind].toLowerCase()}?</DialogTitle>
          <DialogDescription>
            {document.lines.length} mặt hàng, lập lúc {momentText(document.createdAt)}. Hủy rồi không khôi phục được,
            phải lập phiếu mới.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <FieldLabel htmlFor={id}>Lý do hủy</FieldLabel>
          <Textarea
            id={id}
            maxLength={200}
            disabled={sending || voided}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${id}-error` : undefined}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              setMissing(false)
            }}
          />
          {missing ? <FieldError id={`${id}-error`}>Ghi lý do hủy.</FieldError> : null}
        </div>
        {failure ? <Notice tone="error">{failure}</Notice> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={sending} onClick={onClose}>
            {voided ? "Đóng" : "Giữ phiếu"}
          </Button>
          {voided ? null : (
            <Button type="button" variant="destructive" disabled={sending} onClick={() => void submit()}>
              {sending ? "Đang hủy…" : "Hủy phiếu"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
