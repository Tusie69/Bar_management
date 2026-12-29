/** 29/12/2026 — cửa sổ đọc ghi chú của một bàn, mở từ bong bóng trên sơ đồ hoặc dòng Khách quầy bar. */
import { useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { FloorTableState } from "@/domain/models"
import { fmtTime } from "@/lib/time"
import { useBackLayer } from "@/lib/use-back-layer"
import { hasNote } from "./floor-visual-rules"

export interface NoteDialogContent {
  title: string
  time: string
  note: string
}

/** Nội dung cửa sổ; `null` khi bàn không còn ghi chú (khách đã về, ghi chú vừa bị xoá). */
export function noteDialogContent(
  tableId: number | null,
  states: ReadonlyMap<number, FloorTableState>,
  label: (tableId: number) => string,
): NoteDialogContent | null {
  const state = tableId === null ? undefined : states.get(tableId)
  const claim = state?.claim
  if (tableId === null || !claim || !hasNote(claim.note)) return null
  const ids = claim.tableIds.length ? claim.tableIds : [tableId]
  const seated = claim.kind === "visit"
  const at = fmtTime(claim.reservedExpectedAt ?? claim.startsAt)
  return {
    title: `Ghi chú bàn ${ids.map(label).join(" + ")}`,
    time: seated && !claim.reservedExpectedAt ? `Vào lúc ${at}` : `Giờ đặt ${at}`,
    note: claim.note!.trim(),
  }
}

export function NoteDialogBody({ note }: { note: string }) {
  return (
    <p
      tabIndex={0}
      className="m-0 max-h-[55dvh] overflow-y-auto overscroll-contain rounded-xl bg-surface-2 px-3.5 py-3 text-[16px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-tx-strong select-text"
    >
      {note}
    </p>
  )
}

export function NoteDialog({
  tableId,
  states,
  label,
  onClose,
}: {
  tableId: number | null
  states: ReadonlyMap<number, FloorTableState>
  label: (tableId: number) => string
  onClose: () => void
}) {
  const content = noteDialogContent(tableId, states, label)
  // Giữ nội dung cuối trong lúc cửa sổ mờ dần, để nó không co lại thành ô trống.
  const [last, setLast] = useState<NoteDialogContent | null>(null)
  if (content && JSON.stringify(content) !== JSON.stringify(last)) setLast(content)
  const shown = content ?? last
  useBackLayer({
    open: content !== null,
    onBack: () => {
      onClose()
      return "close"
    },
  })
  return (
    <Dialog open={content !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="gap-3 sm:max-w-[440px]" data-testid="note-dialog">
        <DialogHeader>
          <DialogTitle>{shown?.title}</DialogTitle>
          <DialogDescription className="tnum">{shown?.time}</DialogDescription>
        </DialogHeader>
        <NoteDialogBody note={shown?.note ?? ""} />
      </DialogContent>
    </Dialog>
  )
}
