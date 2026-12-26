/**
 * Nút Báo tính tiền, dùng ở cửa sổ bàn và ở màn xem tạm tính của Phục vụ.
 *
 * Bấm là báo ngay, không hỏi lại: có Hoàn tác 6 giây, và sau đó còn nút Bỏ báo.
 */
import { useQueryClient } from "@tanstack/react-query"
import { BellRing, HandCoins } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { BillRequestView } from "@/domain/models"
import type { VisitBottleStatus } from "@/features/bottle-events/bottle-event-api"
import { BottleWaiverForm } from "@/features/bottle-events/bottle-waiver-form"
import { showFloorUndo } from "@/features/floor/floor-undo-toast"
import { orderOutbox } from "@/features/waiter-menu/order-outbox-store"
import { fmtTime } from "@/lib/time"
import {
  requestVisitBill,
  sendBillRequest,
  undoBillRequest,
  withdrawVisitBill,
  type BillRequestDeps,
} from "./bill-request-api"
import { BILL_REQUEST_TONE } from "./waiter-phase"
import type { WaiterSheetView } from "./waiter-table-sheet"

export type BillRequestStep = "ask" | "reason" | "done"

/** Đang hiện gì: đã báo, ô lý do thiếu chai, hay nút báo. Chỉ hỏi lý do SAU khi nhân viên đã bấm báo. */
export function billRequestStep(input: {
  request: BillRequestView | null
  shortage: VisitBottleStatus | null
  asking: boolean
}): BillRequestStep {
  if (input.request) return "done"
  return input.asking && input.shortage ? "reason" : "ask"
}

/** Cửa sổ bàn có chỗ báo tính tiền không: đang phục vụ, đã có món, và người này gọi món được cho bàn. */
export function canRequestBill(view: Pick<WaiterSheetView, "capability" | "billRequest">, hasOrders: boolean): boolean {
  return view.capability.visitId !== null && view.capability.canOrder && (hasOrders || view.billRequest !== null)
}

export function useBillRequestDeps(visitId: number): BillRequestDeps {
  const client = useQueryClient()
  return useMemo(
    () => ({
      settled: async (id) => (await orderOutbox()?.settled(id)) ?? true,
      request: requestVisitBill,
      withdraw: withdrawVisitBill,
      refresh: () =>
        Promise.all(
          [["waiter-floor"], ["payment-session-bills", String(visitId)], ["visit-bottles"]].map((queryKey) =>
            client.invalidateQueries({ queryKey }),
          ),
        ),
      showUndo: showFloorUndo,
      showError: (title, description) => void toast.error(title, { description }),
    }),
    [client, visitId],
  )
}

export interface BillRequestControlProps {
  visitId: number
  /** "A1 + A2" hoặc "Social · Nam": chữ trong dòng báo. */
  place: string
  request: BillRequestView | null
  /** Ngày sự kiện mà bàn còn thiếu chai, chưa ai ghi lý do. */
  shortage: VisitBottleStatus | null
  disabled?: boolean
  /** Gọi ngay khi máy chủ đã nhận. Cửa sổ bàn dùng nó để đóng lại: lớp phủ còn đó thì không bấm được Hoàn tác. */
  onRequested?: () => void
}

export function BillRequestControl({
  visitId,
  place,
  request,
  shortage,
  disabled = false,
  onRequested,
}: BillRequestControlProps) {
  const deps = useBillRequestDeps(visitId)
  const [asking, setAsking] = useState(false)
  // Máy chủ biết thiếu chai trước khi máy này tải xong danh sách chai.
  const [reported, setReported] = useState<VisitBottleStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  const once = async (work: () => Promise<unknown>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await work()
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  const send = () =>
    once(async () => {
      const result = await sendBillRequest(deps, { visitId, place, onAccepted: onRequested })
      if (result.kind === "short") {
        setReported(result.status)
        setAsking(true)
        return
      }
      setReported(null)
      setAsking(false)
    })

  const missing = shortage ?? reported
  const step = billRequestStep({ request, shortage: missing, asking })

  if (step === "done" && request) {
    return (
      <div
        className="flex min-h-11 items-center gap-2 rounded-lg border py-1 pr-1 pl-3 text-sm"
        style={{
          borderColor: BILL_REQUEST_TONE.color,
          background: BILL_REQUEST_TONE.tint,
          color: BILL_REQUEST_TONE.ink,
        }}
      >
        <BellRing className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">
          {`Đã báo lúc ${fmtTime(request.requestedAt)} · ${request.byName}`}
        </span>
        <Button
          type="button"
          variant="ghost"
          className="h-11 shrink-0 px-3"
          disabled={disabled || busy}
          onClick={() => void once(() => undoBillRequest(deps, visitId))}
        >
          Bỏ báo
        </Button>
      </div>
    )
  }
  if (step === "reason" && missing) {
    return <BottleWaiverForm status={missing} purpose="request" onSaved={() => void send()} />
  }
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 w-full justify-center"
      disabled={disabled || busy}
      onClick={() => (missing ? setAsking(true) : void send())}
    >
      <HandCoins className="size-4" aria-hidden />
      {busy ? "Đang báo…" : "Báo tính tiền"}
    </Button>
  )
}
