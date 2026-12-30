/** Đợt 4 — hai nút Tách bill và Gộp bill, chỉ hiện khi bàn còn món chưa thu và chưa ở bill gộp nào. */
import { Link2, Scissors } from "lucide-react"
import type { SessionBills } from "@/services/payment"
import { billToolsFor } from "./split-merge-model"

export function BillTools({
  session,
  busy,
  onTool,
}: {
  session: SessionBills | undefined
  busy: boolean
  onTool: (tool: "split" | "merge") => void
}) {
  if (!billToolsFor(session)) return null
  return (
    <div className="sm-tools">
      <button type="button" className="pay-btn pay-btn-s" disabled={busy} onClick={() => onTool("split")}>
        <Scissors className="pay-i sm" aria-hidden />
        Tách bill
      </button>
      <button type="button" className="pay-btn pay-btn-s" disabled={busy} onClick={() => onTool("merge")}>
        <Link2 className="pay-i sm" aria-hidden />
        Gộp bill
      </button>
    </div>
  )
}
