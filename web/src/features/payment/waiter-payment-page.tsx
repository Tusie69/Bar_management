import { useQuery } from "@tanstack/react-query"
import { useCallback } from "react"
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router"
import { isPaymentAvailable, paymentApi } from "@/services/payment"
import { useSession } from "@/state/session"
import { useWorkAreas } from "@/features/work-areas/use-work-areas"
import { WaiterInvoiceWorkspace } from "@/features/waiter/waiter-invoice-views"
import {
  isMoneyViewParam,
  isWaiterBillRole,
  parseWaiterBillView,
  type WaiterBillView,
} from "@/features/waiter/waiter-invoice-model"
import { MergedNote } from "./merge-bill"
import { openMergeOf } from "./split-merge-model"
import "./css/waiter.css"

/**
 * Waiter & Bartender entry to session bill / Xem tạm tính / Xuất hóa đơn.
 * Never exposes S4-S7 money collection screens (method, cash, QR confirm, success).
 */
export default function WaiterPaymentPage() {
  const { visitId } = useParams<{ visitId: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const role = useSession((s) => s.user.role)
  const covering = useWorkAreas().extra.includes("waiter")

  // Cùng khoá với màn bill bên dưới nên chỉ tải một lần.
  const session = useQuery({
    queryKey: ["payment-session-bills", visitId],
    queryFn: () => paymentApi.getSessionBills(visitId!),
    enabled: isPaymentAvailable && Boolean(visitId),
  })
  const merge = openMergeOf(session.data)

  const rawView = searchParams.get("view") ?? searchParams.get("step")
  const billCode = searchParams.get("bill")

  const handleNavigateView = useCallback(
    (nextView: WaiterBillView, nextBillCode?: string) => {
      if (!visitId) return
      const params = new URLSearchParams()
      if (nextView !== "detail") params.set("view", nextView)
      if (nextBillCode) params.set("bill", nextBillCode)
      const qs = params.toString()
      navigate(`/phucvu/phien/${visitId}/thanh-toan${qs ? `?${qs}` : ""}`)
    },
    [navigate, visitId],
  )

  if (!isPaymentAvailable || !visitId || !(covering || isWaiterBillRole(role))) {
    return <Navigate to="/phucvu" replace />
  }

  if (isMoneyViewParam(rawView)) {
    return <Navigate to="/phucvu" replace />
  }

  const view = parseWaiterBillView(rawView)

  return (
    <div className="flex h-full min-h-0 flex-col">
      {merge ? (
        <div className="pay-root shrink-0 px-3 pt-3" style={{ background: "transparent", minHeight: 0 }}>
          <MergedNote merge={merge} visitId={visitId} />
        </div>
      ) : null}
      {/* Màn bill cuộn trong khung của nó, nên dòng báo phải có chỗ riêng ở trên. */}
      <div className="min-h-0 flex-1">
        <WaiterInvoiceWorkspace
          visitId={visitId}
          view={view}
          billCode={billCode}
          backLabel="Sơ đồ bàn"
          onBack={() => navigate("/phucvu")}
          onNavigateView={handleNavigateView}
          barOnly={role === "BAR" && !covering}
        />
      </div>
    </div>
  )
}
