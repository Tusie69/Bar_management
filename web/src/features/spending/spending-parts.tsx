/** Từng phần của trang "Đề xuất chi", nhận dữ liệu qua props để kiểm được mà không cần máy chủ. */
import { useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { TextField } from "@/features/cashier-tools/parts"
import { momentText } from "@/features/inventory/keeper-format"
import { formatNumberVnd, formatVnd } from "@/services/payment"
import {
  useReceiptImage,
  useSetAmount,
  type BotStatus,
  type Proposal,
  type ProposalDetail,
  type ProposalStatus,
  type SpendingReceipt,
} from "./spending-data"
import { eventText, flagsOf, parseAmountDigits, STATUS_LABEL, UNKNOWN_AMOUNT } from "./spending-format"

/** Khớp giới hạn của máy chủ. */
const MAX_AMOUNT_VND = 100_000_000_000

const STATUS_TONE: Readonly<Record<ProposalStatus, string>> = {
  PENDING: "bg-st-upcoming-tint text-st-upcoming-ink",
  APPROVED: "bg-st-reserved-tint text-st-reserved-ink",
  REJECTED: "bg-secondary text-secondary-foreground",
  PAID: "bg-st-seated-tint text-st-seated-ink",
}

export function BotLine({ bot }: { bot: BotStatus }) {
  if (!bot.isLinked) {
    return (
      <p role="alert" className="text-sm font-medium text-destructive">
        Chưa gắn nhóm Telegram nào vào quán này, nên chưa có đề xuất mới.
      </p>
    )
  }
  const text = bot.lastOkAt ? `Bot nhận tin lần cuối lúc ${momentText(bot.lastOkAt)}.` : "Bot chưa chạy lần nào."
  return bot.isStale ? (
    <p role="alert" className="text-sm font-medium text-destructive">
      {text} Bot đang ngừng: tin gửi lúc này chưa hiện ở đây. Ngừng quá 24 giờ thì Telegram xoá tin chờ.
    </p>
  ) : (
    <p className="text-sm text-muted-foreground">{text}</p>
  )
}

export function ProposalSummary({ proposal }: { proposal: Proposal }) {
  const { amountVnd, decidedName, paidName } = proposal
  return (
    <span className="grid min-w-0 gap-1.5">
      <span className="flex min-w-0 items-start justify-between gap-3">
        <span className="line-clamp-3 min-w-0 font-medium break-words">{proposal.content}</span>
        {amountVnd === null ? null : (
          <span className="shrink-0 font-semibold tabular-nums">{formatVnd(amountVnd)}</span>
        )}
      </span>
      <span className="text-sm break-words text-muted-foreground">
        Số {proposal.code} · {proposal.senderName} · {momentText(proposal.sentAt)}
        {decidedName ? ` · ${proposal.status === "REJECTED" ? "Từ chối" : "Duyệt"}: ${decidedName}` : ""}
        {paidName ? ` · Chi: ${paidName}` : ""}
      </span>
      <span className="flex flex-wrap gap-1.5">
        <Badge className={STATUS_TONE[proposal.status]}>{STATUS_LABEL[proposal.status]}</Badge>
        {flagsOf(proposal).map((flag) => (
          <Badge key={flag} className="bg-st-late-tint text-st-late-ink">
            {flag}
          </Badge>
        ))}
      </span>
    </span>
  )
}

export function ProposalDetailView({ data, canEditAmount }: { data: ProposalDetail; canEditAmount: boolean }) {
  const { proposal, events, receipts } = data
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm break-words whitespace-pre-wrap">{proposal.content}</p>
      {canEditAmount ? <AmountForm key={proposal.amountVnd} proposal={proposal} /> : null}
      {receipts.length ? (
        <section className="grid gap-2" aria-label="Ảnh chuyển khoản">
          <h4 className="text-sm font-semibold">Ảnh chuyển khoản</h4>
          <ul className="flex flex-wrap gap-3">
            {receipts.map((receipt, index) => (
              <li key={receipt.id} className="grid max-w-full gap-1 text-xs text-muted-foreground">
                {receipt.hasImage ? (
                  <ReceiptImage
                    proposalId={proposal.id}
                    receiptId={receipt.id}
                    label={`Ảnh chuyển khoản ${index + 1}`}
                  />
                ) : (
                  <MissingImage receipt={receipt} />
                )}
                <span className="break-words">
                  {receipt.sentName}, {momentText(receipt.sentAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="grid gap-2" aria-label="Lịch sử">
        <h4 className="text-sm font-semibold">Lịch sử</h4>
        <ol className="grid gap-2 border-l-2 border-border pl-3">
          {events.map((event) => {
            const { title, note } = eventText(event)
            return (
              <li key={event.id} className="grid min-w-0 text-sm">
                <span className="font-medium">{title}</span>
                {note ? <span className="break-words whitespace-pre-wrap">{note}</span> : null}
                <span className="text-xs break-words text-muted-foreground">
                  {event.actorName}, {momentText(event.occurredAt)}
                </span>
              </li>
            )
          })}
        </ol>
      </section>
    </div>
  )
}

function AmountForm({ proposal }: { proposal: Proposal }) {
  const [draft, setDraft] = useState<number | null>(proposal.amountVnd)
  const save = useSetAmount()
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!draft || draft > MAX_AMOUNT_VND || draft === proposal.amountVnd || save.isPending) return
        save.mutate(
          { id: proposal.id, amountVnd: draft, expectedVersion: proposal.version },
          { onSuccess: () => toast.success(`Đã lưu số tiền ${formatVnd(draft)}.`) },
        )
      }}
    >
      <div className="min-w-0 flex-1 basis-40 sm:max-w-60">
        <TextField
          id={`amount-${proposal.id}`}
          label={proposal.amountVnd === null ? `Sửa số tiền (${UNKNOWN_AMOUNT.toLowerCase()})` : "Sửa số tiền"}
          inputMode="numeric"
          maxLength={20}
          value={draft === null ? "" : formatNumberVnd(draft)}
          onChange={(raw) => setDraft(parseAmountDigits(raw))}
        />
      </div>
      <Button
        type="submit"
        className="h-11"
        disabled={save.isPending || !draft || draft > MAX_AMOUNT_VND || draft === proposal.amountVnd}
      >
        Lưu
      </Button>
    </form>
  )
}

function MissingImage({ receipt }: { receipt: SpendingReceipt }) {
  return (
    <span className="max-w-60 rounded-lg bg-st-upcoming-tint p-3 text-sm text-st-upcoming-ink">
      {receipt.willRetry ? "Chưa tải được ảnh, bot đang thử lại." : "Không tải được ảnh. Xem ảnh trong nhóm Telegram."}
    </span>
  )
}

/** Chạm để phóng to ngay tại chỗ; không có địa chỉ ảnh nào để gửi đi. */
function ReceiptImage({ proposalId, receiptId, label }: { proposalId: number; receiptId: number; label: string }) {
  const [large, setLarge] = useState(false)
  const image = useReceiptImage(proposalId, receiptId)
  if (image.isError) return <span className="text-sm text-destructive">Không mở được ảnh.</span>
  if (!image.data) return <span className="h-32 w-24 animate-pulse rounded-lg bg-secondary" aria-label="Đang tải ảnh" />
  return (
    <button
      type="button"
      className="w-fit max-w-full overflow-hidden rounded-lg border border-border focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none"
      aria-label={large ? `Thu nhỏ ${label}` : `Phóng to ${label}`}
      onClick={() => setLarge((value) => !value)}
    >
      <img src={image.data} alt={label} className={large ? "max-w-full" : "h-32 w-auto"} />
    </button>
  )
}
