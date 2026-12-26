/**
 * Bàn chưa đủ chai vào ngày sự kiện: cảnh báo, và ô lý do để vẫn xem tạm tính hoặc báo tính tiền. Không thêm tiền vào
 * bill.
 */
import { Wine } from "lucide-react"
import { useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { reportError } from "@/hooks/use-action"
import { newIdempotencyKey } from "@/services"
import { useWaiveBottles, WAIVER_REASON_MAX, type VisitBottleStatus } from "./bottle-event-api"

const PURPOSE = {
  preview: { body: "xem tạm tính", submit: "Ghi lý do và xem tạm tính" },
  request: { body: "báo tính tiền", submit: "Ghi lý do và báo tính tiền" },
} as const

export function BottleWaiverForm({
  status,
  purpose = "preview",
  onSaved,
}: {
  status: VisitBottleStatus
  /** Việc đang bị giữ lại vì thiếu chai; chữ trên nút phải nói đúng việc đó. */
  purpose?: keyof typeof PURPOSE
  /** Gọi sau khi lý do đã được lưu. */
  onSaved?: () => void
}) {
  const id = useId()
  const [reason, setReason] = useState("")
  // Một khóa cho mỗi nội dung: bấm hai lần chỉ ghi một lý do, sửa lý do thì là lần gửi khác.
  const sent = useRef<{ reason: string; key: string } | null>(null)
  const waive = useWaiveBottles(status.visitId)
  const text = reason.trim()
  return (
    <form
      className="grid gap-3 rounded-xl border border-border bg-surface-2 p-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        if (!text || waive.isPending) return
        if (sent.current?.reason !== text) sent.current = { reason: text, key: newIdempotencyKey() }
        waive.mutate(sent.current, { onError: reportError, onSuccess: () => onSaved?.() })
      }}
    >
      <p role="alert" className="flex items-start gap-2">
        <Wine className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0 break-words">
          <strong className="block">
            Chưa đủ rượu chai: {status.orderedBottles}/{status.requiredBottles} chai
          </strong>
          {`Hôm nay có sự kiện “${status.eventName}”. Mời khách gọi thêm, hoặc ghi lý do để ${PURPOSE[purpose].body}. Bill không cộng thêm tiền.`}
        </span>
      </p>
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Lý do cho qua</Label>
        <Textarea
          id={id}
          value={reason}
          maxLength={WAIVER_REASON_MAX}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <Button type="submit" className="h-11" disabled={!text || waive.isPending}>
        {waive.isPending ? "Đang lưu…" : PURPOSE[purpose].submit}
      </Button>
    </form>
  )
}
