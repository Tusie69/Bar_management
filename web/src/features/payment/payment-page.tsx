import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  Clock,
  CreditCard,
  Info,
  Link2,
  Lock,
  NotebookPen,
  Send,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router"
import type { RoleCode } from "@/domain/enums"
import { fmtDayMonth } from "@/lib/time"
import { cn } from "@/lib/utils"
import { ApiError, isApiError, newIdempotencyKey } from "@/services"
import {
  type BillGroup,
  formatVnd,
  isCollectionLocked,
  isMerged,
  isPaymentAvailable,
  paymentApi,
  type CancelRequest,
  type ClosedUnpaidList,
  type PayBill,
  type PayBillSummary,
  type PaymentApi,
  type PaymentMethod,
  type PreviewBill,
  type Receipt,
  type SessionBills,
  type TransferOptions,
} from "@/services/payment"
import { CardDialog } from "@/features/cashier-tools/card-dialog"
import { CreditDialog } from "@/features/cashier-tools/credit-dialog"
import { useCan, useSession } from "@/state/session"
import { billRequestLine, requestedMs } from "@/features/cashier/bill-request-alert"
import { usePaymentShell } from "@/features/cashier/payment-shell-context"
import { TABLES } from "@/domain/venue-layout"
import { useWaiterCatalogQuery } from "@/features/waiter/use-waiter-floor"
import { useNow } from "@/hooks/use-data"
import { paymentCancelFlowConnected } from "@/services/connected"
import { BillRoundsCard, DetailActionPane, ProvisionalPreviewView } from "./bill-pane"
import {
  CashActionPane,
  MethodActionPane,
  QrActionPane,
  SuccessView,
  lateCollectionText,
  type ExtraMethod,
  type PaymentErrorState,
} from "./pay-actions"
import { GroupReceipt } from "@/features/cashier-tools/group-collect"
import { CashierFloor } from "@/features/quick-collect/cashier-floor"
import { GroupCollectScreen, SelectionBar } from "@/features/quick-collect/group-collect-screen"
import { collectedMessage, placeName } from "@/features/quick-collect/quick-collect-model"
import { QuickCollectScreen } from "@/features/quick-collect/quick-collect-screen"
import { useCollectSelection } from "@/features/quick-collect/use-collect-selection"
import { BillFacts } from "./bill-facts"
import { BillTools } from "./bill-tools"
import { MergeBillScreen, MergedBillScreen, MergedTableNote } from "./merge-bill"
import { RecalculateBanner } from "./recalculate-banner"
import { BillSeating } from "./seated-choice"
import { SplitBillScreen } from "./split-bill"
import { keepSeatedFor, openMergeOf, recalculatedText, seatingOf, tableText } from "./split-merge-model"
import { usePaymentFeatures } from "./use-payment-features"
import { SettledPaymentNote } from "./transfer-proofs"
import { PaymentFloorMap } from "./payment-floor-map"
import { isOutcomeUnknown, submitPaymentConfirm, type IdempotencySlot } from "./payment-submit"

export { RecalculateBanner }

/** Đợt 4: `split` tách bill, `merge` chọn bàn để gộp, `merged` tờ bill gộp. */
type BillTool = "split" | "merge" | "merged"
export type PaymentStep = "list" | "detail" | "preview" | "method" | "cash" | "qr" | "success" | BillTool

const isBillTool = (step: string | undefined): step is BillTool =>
  step === "split" || step === "merge" || step === "merged"

const STEPS_META = ["Chi tiết", "Phương thức", "Thu tiền", "Hoàn tất"]

function parseStep(raw: string | undefined, hasVisit: boolean, canCollect: boolean, splitMerge: boolean): PaymentStep {
  if (!hasVisit) return "list"
  if (!raw || raw === "detail") return "detail"
  if (raw === "preview") return "preview"
  if (!canCollect) return "detail"
  // Tờ bill gộp đã thu vẫn xem lại được sau khi quán tắt công tắc.
  if (isBillTool(raw)) return splitMerge || raw === "merged" ? raw : "detail"
  if (raw === "method" || raw === "cash" || raw === "qr" || raw === "success") return raw
  return "detail"
}

function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true))
  useEffect(() => {
    const onOnline = () => setOnline(true)
    const onOffline = () => setOnline(false)
    window.addEventListener("online", onOnline)
    window.addEventListener("offline", onOffline)
    return () => {
      window.removeEventListener("online", onOnline)
      window.removeEventListener("offline", onOffline)
    }
  }, [])
  return online
}

function isUnimplemented501(err: unknown): boolean {
  return isApiError(err) && (err.status === 501 || err.code === "NOT_IMPLEMENTED_YET")
}

function isBillPaid(bill: Pick<PayBill, "status" | "billStatus">): boolean {
  return bill.billStatus ? bill.billStatus === "PAID" : bill.status === "PAID"
}

export function isSessionConfirmedClosed(sessionBills: SessionBills | undefined): boolean {
  if (!sessionBills) return false
  return (
    sessionBills.status === "PAID" &&
    sessionBills.unbilledLineCount === 0 &&
    sessionBills.bills.length > 0 &&
    sessionBills.bills.every((b) => isBillPaid(b))
  )
}

export function buildSuccessFeedbackText(rc: Receipt, sessionBills: SessionBills | undefined): string {
  if (rc.lateCollection) return lateCollectionText(rc, !isSessionConfirmedClosed(sessionBills))
  if (isSessionConfirmedClosed(sessionBills)) {
    return `Đã ghi nhận thanh toán. ${rc.social ? `${rc.code} đã trả xong.` : `${rc.tables.join(", ")} về Trống.`}`
  }
  return `Đã thu bill ${rc.billCode}. Phiên ${rc.sessionCode} vẫn đang mở.`
}

async function fetchSessionBills(api: PaymentApi, visitId: string): Promise<SessionBills> {
  try {
    return await api.getSessionBills(visitId)
  } catch (err) {
    if (isUnimplemented501(err)) {
      const b = await api.getBill(visitId)
      return {
        visitId: b.visitId,
        sessionCode: b.sessionCode,
        code: b.code,
        tables: b.tables,
        clusterCode: b.clusterCode,
        social: b.social,
        status: b.status,
        unbilledLineCount: b.status === "SERVING" && b.lines.length > 0 ? b.lines.length : 0,
        bills: b.status === "SERVING" ? [] : [b],
        version: b.version,
      }
    }
    throw err
  }
}

export function previewToPayBill(
  preview: PreviewBill,
  status: PayBill["status"],
  meta?: Partial<Pick<PayBill, "openedAt" | "waiterName" | "guests" | "requestedAt">>,
  lateCollection?: true,
): PayBill {
  const roundCount = new Set(preview.lines.filter((l) => l.state !== "CANCELLED").map((l) => l.orderRound)).size
  return {
    billCode: "",
    venueName: preview.venueName,
    venueAddress: preview.venueAddress,
    vatLabel: preview.vatLabel,
    ...(lateCollection ? { lateCollection } : {}),
    visitId: preview.visitId,
    sessionCode: preview.sessionCode,
    code: preview.code,
    tables: preview.tables,
    clusterCode: preview.clusterCode,
    social: preview.social,
    status,
    lines: preview.lines,
    subtotalVnd: preview.subtotalVnd,
    vatVnd: preview.vatVnd,
    preRoundVnd: preview.preRoundVnd,
    roundingVnd: preview.roundingVnd,
    dueVnd: preview.dueVnd,
    version: preview.version,
    openedAt: meta?.openedAt ?? "—",
    waiterName: meta?.waiterName ?? "—",
    guests: meta?.guests ?? 0,
    ...(meta?.requestedAt ? { requestedAt: meta.requestedAt } : {}),
    roundCount,
  }
}

/** Khoản chưa thu của ca trước hoặc của lượt đã đóng. Danh sách của ca đang chạy không có những lượt này. */
export function ClosedUnpaidSection({ list, onOpen }: { list: ClosedUnpaidList; onOpen: (visitId: string) => void }) {
  if (list.totalCount === 0) return null
  return (
    <>
      <h2 className="pay-grp-title hot">
        Ca trước và đã đóng, chưa thu <span className="pay-grp-n">{list.totalCount}</span>
      </h2>
      <section aria-label="Ca trước và đã đóng, chưa thu" className="pay-sess-list">
        {list.items.map((s) => (
          <button key={s.visitId} type="button" onClick={() => onOpen(s.visitId)} className="pay-sess">
            <span className="pay-sess-main">
              <span className="pay-sess-code">
                <b>{s.code}</b>
              </span>
              <span className="pay-sess-meta">
                {s.note ? <span className="block">{s.note}</span> : null}
                {`${s.sessionCode} · ca ${fmtDayMonth(s.businessDate)} · mở ${s.openedAt} · ${s.closedAt ? `đóng ${s.closedAt}` : "còn giữ bàn"}`}
              </span>
            </span>
            <span className="pay-sess-amt">
              <small>Còn nợ</small>
              <b>{formatVnd(s.dueVnd)}</b>
            </span>
          </button>
        ))}
      </section>
      {list.totalCount > list.items.length ? (
        <p className="pay-grp-empty">{`Đang hiện ${list.items.length} khoản mới nhất.`}</p>
      ) : null}
    </>
  )
}

/** Cần thu: bàn đã báo tính tiền đứng trước, chờ lâu nhất trên cùng; rồi tới bàn đã xuất hóa đơn. */
export function partitionOpenSessions<T extends Pick<PayBillSummary, "status" | "unpaidBillCount" | "billRequest">>(
  sessions: readonly T[],
): { pending: T[]; serving: T[] } {
  const asking = sessions.filter((s) => s.billRequest).sort((a, b) => requestedMs(a) - requestedMs(b))
  const pending: T[] = [...asking]
  const serving: T[] = []
  for (const s of sessions) {
    if (s.billRequest) continue
    if (s.status === "AWAITING_PAYMENT") {
      pending.push(s)
    } else {
      serving.push(s)
    }
  }
  return { pending, serving }
}

export interface PaymentAccessOverride {
  role: RoleCode
  canCollect: boolean
  canAuditRead?: boolean
  canReadOrders?: boolean
}

export function PaymentFlowWorkspace({
  visitIdParam,
  stepParam,
  homePath = "/payment",
  backHomeLabel = "Phiên đang mở",
  api,
  isOfflineOverride,
  accessOverride,
}: {
  visitIdParam?: string
  stepParam?: string
  homePath?: string
  backHomeLabel?: string
  api?: PaymentApi
  isOfflineOverride?: boolean
  accessOverride?: PaymentAccessOverride
}) {
  const activeApi = api ?? paymentApi
  const online = useOnlineStatus()
  const isOffline = isOfflineOverride ?? !online

  const now = useNow(30_000)
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const features = usePaymentFeatures()
  const payShell = usePaymentShell()
  const sessionUser = useSession((s) => s.user)
  const sessionCanCollect = useCan("payment.collect")
  const sessionCanAuditRead = useCan("audit.read")
  const sessionCanReadOrders = useCan("order.read")
  const userRole = accessOverride?.role ?? sessionUser.role
  const canCollect = accessOverride?.canCollect ?? sessionCanCollect
  const canAuditRead = accessOverride?.canAuditRead ?? sessionCanAuditRead
  const canReadOrders = accessOverride?.canReadOrders ?? sessionCanReadOrders
  const isCashier = userRole === "CASHIER"
  const isWaiter = userRole === "WAITER" && canReadOrders
  const canViewAny = canCollect || isWaiter
  const moneyStepRequested =
    stepParam === "method" ||
    stepParam === "cash" ||
    stepParam === "qr" ||
    stepParam === "success" ||
    isBillTool(stepParam)

  const step = parseStep(stepParam, Boolean(visitIdParam), canCollect, features.splitMerge)

  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null)
  const selectedId = payShell ? payShell.selectedId : localSelectedId
  const setSelectedId = payShell ? payShell.setSelectedId : setLocalSelectedId

  const [billExpanded, setBillExpanded] = useState(false)
  const [previewViewMode, setPreviewViewMode] = useState<"screen" | "print">("screen")
  const [lastMethod, setLastMethod] = useState<PaymentMethod | null>(null)
  const [busy, setBusy] = useState(false)
  const [payError, setPayError] = useState<PaymentErrorState | null>(null)
  const [extraOpen, setExtraOpen] = useState<"credit" | "card" | null>(null)
  /** Khách còn ngồi hay trả bàn, chọn cho đúng tờ đang thu. */
  const [stay, setStay] = useState<{ billCode: string; keep: boolean } | null>(null)
  const [ownReceipt, setReceipt] = useState<Receipt | null>(null)
  // Biên nhận mở từ dòng báo của màn thu nhanh đi theo địa chỉ, vì màn thu lúc đó đã đóng.
  const receipt = (location.state as { receipt?: Receipt } | null)?.receipt ?? ownReceipt
  const [feedback, setFeedback] = useState<{
    navKey: string
    kind: "success" | "info" | "error"
    text: string
  } | null>(null)
  const prebillNotice = (location.state as { prebillNotice?: string } | null)?.prebillNotice ?? null

  const requestedBillCode = searchParams.get("bill")
  const previewKind = searchParams.get("kind") === "invoice" ? "invoice" : "provisional"

  // Synchronous in-flight guard: React state updates on next render, so double-clicks
  // or fast taps within the same frame must be blocked synchronously here.
  const inFlightRef = useRef(false)
  const idempotencyKeyRef = useRef<IdempotencySlot | null>(null)
  /** Khoá của lần xuất hoặc tính lại bill gần nhất; giữ lại khi chưa rõ máy chủ đã ghi chưa. */
  const billKeyRef = useRef<IdempotencySlot | null>(null)
  const pendingMapScrollRef = useRef<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const setShellPendingPayment = payShell?.setPendingPayment
  const scrollToTop = payShell?.scrollToTop

  const navKey = `${visitIdParam ?? ""}:${step}`
  const visibleFeedback = feedback && feedback.navKey === navKey ? feedback : null

  const showFeedback = useCallback(
    (kind: "success" | "info" | "error", text: string, targetKey = navKey) => {
      setFeedback({ navKey: targetKey, kind, text })
    },
    [navKey],
  )

  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(null), 3000)
    return () => window.clearTimeout(timer)
  }, [feedback])

  useEffect(() => {
    if (!setShellPendingPayment) return
    setShellPendingPayment(busy)
    return () => setShellPendingPayment(false)
  }, [busy, setShellPendingPayment])

  const openQuery = useQuery({
    queryKey: ["payment-open"],
    queryFn: () => activeApi.listOpen(),
    enabled: isPaymentAvailable && canViewAny && step === "list",
  })

  const closedUnpaidQuery = useQuery({
    queryKey: ["payment-closed-unpaid"],
    queryFn: () => activeApi.listClosedUnpaid!(),
    enabled: isPaymentAvailable && canCollect && Boolean(activeApi.listClosedUnpaid) && step === "list",
  })

  const sessionBillsQuery = useQuery({
    queryKey: ["payment-session-bills", visitIdParam],
    queryFn: () => fetchSessionBills(activeApi, visitIdParam!),
    enabled: isPaymentAvailable && canViewAny && Boolean(visitIdParam) && step !== "list",
  })

  // 29/12/2026: C3, A7 chỉ vẽ khi quán đang hiện hai bàn đó. Quán không có bàn tuỳ chọn thì không gọi.
  const floorCatalog = useWaiterCatalogQuery(
    isPaymentAvailable && canViewAny && step === "list" && TABLES.some((table) => table.optional),
  ).data
  const tableCodes = useMemo(() => new Set(floorCatalog?.tables.map((table) => table.code)), [floorCatalog])

  const sessionBills = sessionBillsQuery.data
  const isProvisionalPreviewStep = step === "preview" && previewKind !== "invoice"
  const needsPreviewFetch = isProvisionalPreviewStep || Boolean(sessionBills && sessionBills.bills.length === 0)

  const previewQuery = useQuery({
    queryKey: ["payment-preview", visitIdParam],
    queryFn: async (): Promise<PreviewBill> => {
      try {
        return await activeApi.previewBill(visitIdParam!)
      } catch (err) {
        if (isUnimplemented501(err)) {
          const b = await activeApi.getBill(visitIdParam!)
          return {
            venueName: b.venueName,
            venueAddress: b.venueAddress,
            vatLabel: b.vatLabel,
            visitId: b.visitId,
            sessionCode: b.sessionCode,
            code: b.code,
            tables: b.tables,
            clusterCode: b.clusterCode,
            social: b.social,
            lines: b.lines,
            subtotalVnd: b.subtotalVnd,
            vatVnd: b.vatVnd,
            preRoundVnd: b.preRoundVnd,
            roundingVnd: b.roundingVnd,
            dueVnd: b.dueVnd,
            version: b.version,
          }
        }
        throw err
      }
    },
    enabled: isPaymentAvailable && canViewAny && Boolean(visitIdParam) && needsPreviewFetch,
  })

  const cachedOpenSummary = useMemo(() => {
    if (!visitIdParam) return undefined
    const list = queryClient.getQueryData<PayBillSummary[]>(["payment-open"])
    return list?.find((s) => s.visitId === visitIdParam)
  }, [openQuery.dataUpdatedAt, queryClient, visitIdParam])

  const firstIssuedBill = sessionBills?.bills[0]
  const hasKnownMeta = Boolean(firstIssuedBill || cachedOpenSummary)
  const visitMetaQuery = useQuery({
    queryKey: ["payment-visit-meta", visitIdParam],
    queryFn: () => activeApi.getBill(visitIdParam!),
    enabled:
      isPaymentAvailable &&
      canViewAny &&
      Boolean(visitIdParam) &&
      step !== "list" &&
      !hasKnownMeta &&
      Boolean(sessionBills && sessionBills.bills.length === 0),
  })
  const sessionMeta = firstIssuedBill ?? cachedOpenSummary ?? visitMetaQuery.data

  const [prevNavKey, setPrevNavKey] = useState(navKey)
  if (prevNavKey !== navKey) {
    setPrevNavKey(navKey)
    setPayError(null)
    setBillExpanded(false)
    if (step === "preview") setPreviewViewMode("screen")
  }

  useLayoutEffect(() => {
    if (scrollToTop) {
      scrollToTop()
      return
    }
    const el = rootRef.current
    if (!el) return
    el.scrollTop = 0
    if (el.parentElement && el.parentElement.scrollTop > 0) {
      el.parentElement.scrollTop = 0
    }
  }, [scrollToTop, visitIdParam, step])

  useEffect(() => {
    if (step !== "list" || !selectedId || pendingMapScrollRef.current !== selectedId) return
    pendingMapScrollRef.current = null
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        try {
          const mapEl = document.getElementById("floor-map")
          if (!mapEl) return
          const r = mapEl.getBoundingClientRect()
          const scrollParent = mapEl.closest(".pay-root") as HTMLElement | null
          const viewRect = scrollParent ? scrollParent.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
          const headerH = scrollParent?.querySelector(".pay-hdr")?.getBoundingClientRect().height ?? 0
          const visibleTop = Math.max(0, viewRect.top) + headerH
          const visibleBottom = Math.min(window.innerHeight, viewRect.bottom)
          if (r.top >= visibleTop + 4 && r.bottom <= visibleBottom - 4) return
          const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
          if (scrollParent) {
            const targetTop = Math.max(0, scrollParent.scrollTop + (r.top - viewRect.top) - headerH - 12)
            scrollParent.scrollTo({ top: targetTop, behavior: reduced ? "auto" : "smooth" })
          } else {
            mapEl.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" })
          }
        } catch {
          /* scrollTo optional in non-DOM envs */
        }
      })
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
    }
  }, [selectedId, step])

  const openList = openQuery.data ?? []
  const { pending: pendingSessions, serving: servingSessions } = useMemo(
    () => partitionOpenSessions(openList),
    [openList],
  )

  const previewBillModel: PayBill | undefined = useMemo(() => {
    if (!previewQuery.data) return undefined
    if (visitIdParam && previewQuery.data.visitId !== visitIdParam) return undefined
    return previewToPayBill(
      previewQuery.data,
      sessionBills?.status ?? "SERVING",
      sessionMeta,
      sessionBills?.lateCollection,
    )
  }, [previewQuery.data, sessionBills?.status, sessionBills?.lateCollection, sessionMeta, visitIdParam])

  const selectedBill: PayBill | undefined = useMemo(() => {
    if (!sessionBills) return undefined
    const bills = sessionBills.bills
    if (bills.length > 0) {
      if (requestedBillCode) {
        const match = bills.find((b) => b.billCode === requestedBillCode)
        if (match) return match
      }
      return bills.find((b) => !isBillPaid(b) && !isMerged(b)) ?? bills.find((b) => !isBillPaid(b)) ?? bills[0]
    }
    return previewBillModel
  }, [previewBillModel, requestedBillCode, sessionBills])

  const cancelRequestsQuery = useQuery({
    queryKey: ["payment-cancel-requests", userRole, selectedBill?.billCode ?? ""],
    queryFn: async (): Promise<CancelRequest[]> => {
      try {
        if (isCashier) {
          return (await activeApi.listMyCancelRequests?.(selectedBill?.billCode)) ?? []
        }
        if (canAuditRead) {
          return await activeApi.listCancelRequests()
        }
        return []
      } catch (err) {
        if (isUnimplemented501(err)) return []
        throw err
      }
    },
    enabled: isPaymentAvailable && step === "detail" && (isCashier ? Boolean(selectedBill?.billCode) : canAuditRead),
  })

  const invalidatePaymentQueries = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["payment-open"] }),
      queryClient.invalidateQueries({ queryKey: ["payment-closed-unpaid"] }),
      queryClient.invalidateQueries({ queryKey: ["payment-notifications"] }),
      ...(visitIdParam
        ? [
            queryClient.invalidateQueries({ queryKey: ["payment-session-bills", visitIdParam] }),
            queryClient.invalidateQueries({ queryKey: ["payment-preview", visitIdParam] }),
            queryClient.invalidateQueries({ queryKey: ["payment-bill", visitIdParam] }),
          ]
        : []),
      queryClient.invalidateQueries({ queryKey: ["payment-cancel-requests"] }),
      queryClient.invalidateQueries({ queryKey: ["floor"] }),
      queryClient.invalidateQueries({ queryKey: ["waiter-floor"] }),
    ])
  }, [queryClient, visitIdParam])

  const goToStep = useCallback(
    (
      nextVisitId: string,
      nextStep: PaymentStep,
      options?: {
        prebillNotice?: string
        replace?: boolean
        billCode?: string | null
        kind?: "invoice" | "provisional"
        mergeId?: number
      },
    ) => {
      idempotencyKeyRef.current = null
      const navOpts =
        options?.prebillNotice || options?.replace
          ? {
              ...(options.prebillNotice ? { state: { prebillNotice: options.prebillNotice } } : {}),
              ...(options.replace ? { replace: true } : {}),
            }
          : undefined
      if (nextStep === "list") {
        navigate(homePath)
        return
      }
      const qp = new URLSearchParams()
      if (options?.billCode) qp.set("bill", options.billCode)
      if (options?.kind === "invoice") qp.set("kind", "invoice")
      if (options?.mergeId !== undefined) qp.set("merge", String(options.mergeId))
      const billSuffix = qp.toString() ? `?${qp.toString()}` : ""
      if (homePath === "/phucvu") {
        navigate(`/phucvu/phien/${nextVisitId}/thanh-toan${nextStep === "preview" ? "?view=preview" : ""}`, navOpts)
        return
      }
      if (nextStep === "detail") navigate(`${homePath}/${nextVisitId}${billSuffix}`, navOpts)
      else navigate(`${homePath}/${nextVisitId}/${nextStep}${billSuffix}`, navOpts)
    },
    [homePath, navigate],
  )

  // Thu chung: chọn bàn trên sơ đồ hoặc trong danh sách, rồi thu một lần.
  const quickList = features.quickCollect && canCollect
  const selection = useCollectSelection(openList)
  const selectedSessions = selection.visitIds.flatMap((id) => openList.find((s) => s.visitId === id) ?? [])
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupReceipt, setGroupReceipt] = useState<BillGroup | null>(null)
  const finishGroup = (group: BillGroup) => {
    const place = selectedSessions.map(placeName).join(", ")
    setGroupOpen(false)
    selection.stop()
    void invalidatePaymentQueries()
    toast.success(
      collectedMessage({
        dueVnd: group.totalVnd,
        place: place || `${group.bills.length} bill`,
        changeVnd: group.changeVnd || group.overpaidVnd,
      }),
      { duration: 10_000, action: { label: "Xem biên nhận", onClick: () => setGroupReceipt(group) } },
    )
  }

  const handleSessionPick = (session: PayBillSummary | string) => {
    const id = typeof session === "string" ? session : session.visitId
    if (selection.active) return selection.toggle(id)
    if (features.quickCollect || selectedId === id) {
      pendingMapScrollRef.current = null
      goToStep(id, "detail")
      return
    }
    pendingMapScrollRef.current = id
    setSelectedId(id)
  }

  const handleSelectBill = (billCode: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (billCode) next.set("bill", billCode)
    else next.delete("bill")
    setSearchParams(next, { replace: true })
  }

  // VM-04 / TN-02-K3: Xem tạm tính stays strictly state-free via previewBill.
  const handlePreview = () => {
    if (!visitIdParam) return
    void queryClient.invalidateQueries({ queryKey: ["payment-preview", visitIdParam] })
    goToStep(visitIdParam, "preview")
  }

  const billKey = (signature: string): string => {
    if (billKeyRef.current?.signature !== signature) billKeyRef.current = { key: newIdempotencyKey(), signature }
    return billKeyRef.current.key
  }

  const handleIssueInvoice = async (): Promise<PayBill | null> => {
    if (!sessionBills || inFlightRef.current || !canCollect) return null
    // Chỉ gửi tổng khi người bấm đã thật sự thấy nó trên màn hình này.
    const expectedTotalVnd = needsPreviewFetch ? previewBillModel?.dueVnd : undefined
    inFlightRef.current = true
    setBusy(true)
    try {
      let issued: PayBill
      try {
        issued = await activeApi.issueInvoice(
          sessionBills.visitId,
          sessionBills.version,
          billKey(`issue:${sessionBills.visitId}:${sessionBills.version}:${expectedTotalVnd ?? ""}`),
          expectedTotalVnd,
        )
      } catch (err) {
        if (isUnimplemented501(err)) {
          issued = await activeApi.createPrebill(sessionBills.visitId, sessionBills.version)
        } else {
          throw err
        }
      }
      billKeyRef.current = null
      await invalidatePaymentQueries()
      handleSelectBill(issued.billCode)
      showFeedback("success", `Đã xuất hóa đơn ${issued.billCode}. Phiên chuyển sang Chờ thanh toán.`)
      return issued
    } catch (err) {
      showFeedback("error", err instanceof Error ? err.message : "Không xuất được hóa đơn.")
      if (!isOutcomeUnknown(err)) {
        // Món vừa đổi hoặc máy khác vừa xuất: tải lại để người bấm thấy số mới.
        billKeyRef.current = null
        await invalidatePaymentQueries()
      }
      return null
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  const handleRecalculate = async () => {
    const billId = selectedBill?.billId
    if (!sessionBills || !selectedBill || billId === undefined || !activeApi.recalculateBill) return
    if (inFlightRef.current || !canCollect) return
    inFlightRef.current = true
    setBusy(true)
    try {
      const next = await activeApi.recalculateBill(billId, billKey(`recalculate:${billId}`))
      billKeyRef.current = null
      await invalidatePaymentQueries()
      if (!next && sessionBills.lateCollection) {
        navigate(homePath)
        return
      }
      showFeedback("success", recalculatedText(selectedBill.billCode, next), `${sessionBills.visitId}:detail`)
      goToStep(sessionBills.visitId, "detail", { billCode: next?.billCode ?? null, replace: true })
    } catch (err) {
      showFeedback("error", err instanceof Error ? err.message : "Không tính lại được bill.")
      if (!isOutcomeUnknown(err)) {
        billKeyRef.current = null
        await invalidatePaymentQueries()
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  const handleCollect = async () => {
    if (!sessionBills || !selectedBill || !canCollect || inFlightRef.current) return
    if (isCollectionLocked(selectedBill) || selectedBill.needsRecalculation) return
    if (selectedBill.billCode) {
      goToStep(sessionBills.visitId, "method", { billCode: selectedBill.billCode })
      return
    }
    const issued = await handleIssueInvoice()
    if (issued) {
      goToStep(sessionBills.visitId, "method", { billCode: issued.billCode })
    }
  }

  const handleRequestPayment = async () => {
    const targetBill = selectedBill
    if (!targetBill || inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    try {
      await activeApi.requestPayment(targetBill.visitId)
      await invalidatePaymentQueries()
      showFeedback("success", `Đã gửi yêu cầu thanh toán ${targetBill.code} cho Thu ngân.`)
    } catch (err) {
      showFeedback("error", err instanceof Error ? err.message : "Không gửi được yêu cầu thanh toán.")
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  const handleRequestCancel = async (billCode: string, reason: string) => {
    await activeApi.requestCancel(billCode, reason)
    await invalidatePaymentQueries()
    showFeedback("success", `Đã gửi yêu cầu huỷ thanh toán cho bill ${billCode}.`)
  }

  const seating = selectedBill && sessionBills ? seatingOf(selectedBill, sessionBills) : null
  const chosenStay = stay && stay.billCode === selectedBill?.billCode ? stay.keep : null
  const keepSeated = keepSeatedFor(seating, chosenStay)
  const openMerge = openMergeOf(sessionBills)
  const openTool = (tool: BillTool) => {
    if (visitIdParam) goToStep(visitIdParam, tool, tool === "merged" ? { mergeId: openMerge?.id } : undefined)
  }

  const handleConfirm = async (method: PaymentMethod, givenVnd = 0, transfer?: TransferOptions) => {
    await submitPaymentConfirm({
      api: activeApi,
      bill: selectedBill,
      canCollect,
      method,
      givenVnd,
      transfer,
      keepSeated,
      busy,
      inFlightRef,
      idempotencyKeyRef,
      setBusy,
      setPayError,
      setReceipt,
      invalidate: invalidatePaymentQueries,
      onSuccess: async (rc) => {
        const latestSession =
          queryClient.getQueryData<SessionBills>(["payment-session-bills", rc.visitId]) ??
          (await queryClient
            .fetchQuery({
              queryKey: ["payment-session-bills", rc.visitId],
              queryFn: () => fetchSessionBills(activeApi, rc.visitId),
            })
            .catch(() => undefined))
        showFeedback("success", buildSuccessFeedbackText(rc, latestSession), `${rc.visitId}:success`)
        goToStep(rc.visitId, "success", { billCode: rc.billCode })
      },
    })
  }

  const ExtraDialog = extraOpen === "card" ? CardDialog : CreditDialog
  const extraMethods: ExtraMethod[] = [
    ...(features.card
      ? [
          {
            label: "Thẻ" as const,
            hint: "Quẹt trên máy của ngân hàng rồi ghi mã giao dịch.",
            icon: CreditCard,
            onSelect: () => setExtraOpen("card"),
          },
        ]
      : []),
    ...(features.credit
      ? [
          {
            label: "Ghi nợ" as const,
            hint: "Có một nhân viên đứng ra, trong định mức.",
            icon: NotebookPen,
            onSelect: () => setExtraOpen("credit"),
          },
        ]
      : []),
  ]

  /** Cách trả một bước (ghi nợ, thẻ): xong thì về bill, nói rõ đã ghi gì. */
  const handleExtraPaid = async (bill: PayBill, text: string) => {
    setExtraOpen(null)
    await invalidatePaymentQueries()
    showFeedback("success", text)
    goToStep(bill.visitId, "detail", { billCode: bill.billCode })
  }

  const handleBack = () => {
    if (busy || !visitIdParam) return
    if (step === "detail" || step === "success") {
      navigate(homePath)
    } else if (step === "preview" || step === "method" || isBillTool(step)) {
      goToStep(visitIdParam, "detail", { billCode: selectedBill?.billCode || null })
    } else if (step === "cash" || step === "qr") {
      goToStep(visitIdParam, "method", { billCode: selectedBill?.billCode || null })
    }
  }

  /*
   * Thu nhanh một màn thay bốn bước Chi tiết, Phương thức, Tiền mặt, Chuyển khoản. Phiên đã thu xong, hay một tờ đã thu
   * được mở lại, vẫn dùng màn cũ. Đang ghi nhận dở thì không đổi màn dù máy chủ vừa báo đã thu.
   */
  const askedBill = sessionBills?.bills.find((bill) => bill.billCode === requestedBillCode)
  const quickCollect =
    features.quickCollect &&
    canCollect &&
    homePath !== "/phucvu" &&
    (step === "detail" || step === "method" || step === "cash" || step === "qr") &&
    (busy || !(isSessionConfirmedClosed(sessionBills) || (askedBill && isBillPaid(askedBill))))

  const requiresIssuedBillStep = !quickCollect && (step === "method" || step === "cash" || step === "qr")
  const needsPrebillRedirect = Boolean(
    sessionBills &&
    requiresIssuedBillStep &&
    (!selectedBill || !selectedBill.billCode || (sessionBills.status === "SERVING" && sessionBills.bills.length === 0)),
  )

  useEffect(() => {
    if (!needsPrebillRedirect || !sessionBills) return
    goToStep(sessionBills.visitId, "detail", {
      prebillNotice: "Phiên đang phục vụ, chưa xuất hóa đơn. Hãy bấm Xuất hóa đơn trước khi thu tiền.",
      replace: true,
    })
  }, [goToStep, needsPrebillRedirect, sessionBills])

  if (!isPaymentAvailable) {
    return <Navigate to={homePath === "/phucvu" ? "/phucvu" : "/floor"} replace />
  }

  if (!canViewAny || (moneyStepRequested && !canCollect)) {
    const deniedContent = (
      <div className="mx-auto max-w-md rounded-2xl border border-border bg-surface-1 p-6 text-center shadow-xs">
        <Lock className="mx-auto mb-3 size-8 text-[var(--text-muted)]" aria-hidden />
        <h1 className="text-lg font-bold">
          {moneyStepRequested && !canCollect ? "Chỉ Thu ngân mới thu tiền" : "Không có quyền truy cập thanh toán"}
        </h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          {moneyStepRequested && !canCollect
            ? "Mọi thao tác thu tiền (chọn phương thức, tiền mặt, chuyển khoản QR) chỉ dành cho Thu ngân, Chủ sở hữu hoặc Quản trị."
            : "Chỉ Thu ngân, Chủ sở hữu, Quản trị hoặc Phục vụ (từ chi tiết phiên) mới xem được màn hình này."}
        </p>
      </div>
    )
    return payShell ? deniedContent : <div className="pay-root p-6">{deniedContent}</div>
  }

  const stepIdx = step === "method" ? 2 : step === "cash" || step === "qr" ? 3 : step === "success" ? 4 : 1
  const pageTitleMap: Record<PaymentStep, string> = {
    list: "Phiên đang mở",
    detail: "Chi tiết Phiên",
    preview: "",
    method: "Chọn phương thức thanh toán",
    cash: "Thanh toán tiền mặt",
    qr: "Chuyển khoản QR",
    success: "Hoàn tất",
    split: "",
    merge: "",
    merged: "",
  }
  const backLabelMap: Record<PaymentStep, string> = {
    list: "",
    detail: backHomeLabel,
    preview: "Chi tiết Phiên",
    method: "Chi tiết Phiên",
    cash: "Chọn phương thức",
    qr: "Chọn phương thức",
    success: backHomeLabel,
    split: "",
    merge: "",
    merged: "",
  }

  const renderSessionRow = (s: PayBillSummary) => {
    const isSel = quickList ? selection.visitIds.includes(s.visitId) : selectedId === s.visitId
    const isPend = s.status === "AWAITING_PAYMENT"
    const unpaidCount = s.unpaidBillCount ?? 0
    const isCluster = Boolean(s.clusterCode && s.tables.length > 1)
    const hasLines = s.hasOrderLines !== false
    const hasIssuedInfo = Boolean(s.issuedAt || s.issuedBy || s.requestedAt)
    const issuer = s.issuedBy ?? s.waiterName
    const issuedTime = s.issuedAt ?? s.requestedAt ?? s.pendingAt
    return (
      <button
        key={s.visitId}
        type="button"
        aria-pressed={selection.active ? isSel : undefined}
        onClick={() => handleSessionPick(s)}
        className={cn("pay-sess", isSel && "sel")}
      >
        <span className="pay-sess-main">
          <span className="pay-sess-code">
            <b>{s.code}</b>
            {isCluster ? (
              <span className="pay-chip-cl">
                <Link2 className="pay-i sm" aria-hidden />
                {`Cụm ${s.tables.length} bàn · 1 phiên`}
              </span>
            ) : null}
            {isPend ? (
              <span className="pay-pill pay-p-pend">
                <Clock className="pay-i sm" aria-hidden />
                Chờ thanh toán
              </span>
            ) : unpaidCount > 0 ? (
              <span className="pay-pill pay-p-pend">
                <Clock className="pay-i sm" aria-hidden />
                {`${unpaidCount} bill chờ thu`}
              </span>
            ) : null}
            {s.merge ? (
              <span className="pay-pill pay-p-req">
                <Link2 className="pay-i sm" aria-hidden />
                {String(s.merge.payerVisitId) === s.visitId
                  ? "Trả bill gộp"
                  : `Gộp vào ${tableText(s.merge.payerTableLabel)}`}
              </span>
            ) : null}
            {hasIssuedInfo ? (
              <span className="pay-pill pay-p-req">
                <Send className="pay-i sm" aria-hidden />
                {`Đã đưa hóa đơn · ${issuer}${issuedTime ? ` · ${issuedTime}` : ""}`}
              </span>
            ) : null}
          </span>
          {s.billRequest ? <span className="pay-sess-ask">{billRequestLine(s.billRequest, now)}</span> : null}
          <span className="pay-sess-meta">{`mở ${s.openedAt} · PV ${s.waiterName}`}</span>
          {isSel && !quickList ? <span className="pay-sess-hint">Chạm lần nữa để mở chi tiết</span> : null}
        </span>
        <span className="pay-sess-amt">
          <small>{!hasLines ? "Dữ liệu món" : isPend ? "Phải trả" : "Tạm tính"}</small>
          <b className={cn(!hasLines && "!text-sm !font-semibold !text-[var(--text-muted)]")}>
            {hasLines ? formatVnd(s.dueVnd) : "Chưa có dữ liệu"}
          </b>
        </span>
      </button>
    )
  }

  const sessionRemainingOpen = !isSessionConfirmedClosed(sessionBills)
  const isPreviewBlockingPending = isProvisionalPreviewStep
    ? previewQuery.isPending
    : Boolean(sessionBills && sessionBills.bills.length === 0 && previewQuery.isPending)
  const isPreviewBlockingError = isProvisionalPreviewStep
    ? previewQuery.isError
    : Boolean(sessionBills && sessionBills.bills.length === 0 && previewQuery.isError)

  const place = sessionBills ? placeName(sessionBills) : ""
  const mergeParam = Number(searchParams.get("merge")) || openMerge?.id
  const toolBody = !isBillTool(step) ? null : !sessionBills ? (
    <section aria-label="Bill" className="qc pay-card">
      {sessionBillsQuery.isError ? (
        <div role="alert" className="pay-bn pay-bn-err">
          <span>
            <b>Không tải được dữ liệu bill.</b>
            <span className="pay-bn-act">
              <button type="button" className="pay-btn pay-btn-s" onClick={() => void sessionBillsQuery.refetch()}>
                Thử lại
              </button>
              <button type="button" className="pay-btn pay-btn-s" onClick={handleBack}>
                Quay lại
              </button>
            </span>
          </span>
        </div>
      ) : (
        <span className="pay-sk" style={{ height: 160 }} aria-label="Đang tải bill" />
      )}
    </section>
  ) : step === "split" ? (
    <SplitBillScreen
      key={visitIdParam}
      visitId={visitIdParam!}
      place={place}
      onBack={handleBack}
      onSplit={({ now: split }) => {
        toast.success(`Đã tách ${formatVnd(split.totalVnd)} của ${place}.`)
        goToStep(visitIdParam!, features.quickCollect ? "detail" : "method", {
          billCode: split.billCode,
          replace: true,
        })
      }}
    />
  ) : step === "merge" ? (
    <MergeBillScreen
      key={`${visitIdParam}:${mergeParam ?? ""}`}
      payerVisitId={visitIdParam!}
      payerPlace={place}
      mergeId={mergeParam}
      api={activeApi}
      onBack={() =>
        mergeParam === undefined ? handleBack() : goToStep(visitIdParam!, "merged", { mergeId: mergeParam })
      }
      onMerged={(merge) => goToStep(visitIdParam!, "merged", { mergeId: merge.id, replace: true })}
    />
  ) : mergeParam === undefined ? (
    <Navigate to={`${homePath}/${visitIdParam}`} replace />
  ) : (
    <MergedBillScreen
      key={mergeParam}
      mergeId={mergeParam}
      api={activeApi}
      features={features}
      offline={isOffline}
      onBack={handleBack}
      // Gộp thêm bàn luôn đứng ở bàn trả, để danh sách không có chính bàn đó.
      onAddTable={(merge) => goToStep(String(merge.payer.visitId), "merge", { mergeId: merge.id })}
    />
  )

  const quickBody =
    groupReceipt && step === "list" ? (
      <section aria-label="Biên nhận thu chung" className="qc pay-card">
        <header className="qc-head">
          <button type="button" className="pay-back" onClick={() => setGroupReceipt(null)}>
            <ChevronLeft className="pay-i" aria-hidden />
            Phiên đang mở
          </button>
          <h1>{`Đã thu chung ${groupReceipt.bills.length} bill`}</h1>
        </header>
        <GroupReceipt group={groupReceipt} />
      </section>
    ) : groupOpen && step === "list" ? (
      <GroupCollectScreen
        sessions={selectedSessions}
        api={activeApi}
        features={features}
        offline={isOffline}
        onRefresh={invalidatePaymentQueries}
        onExit={() => {
          setGroupOpen(false)
          void invalidatePaymentQueries()
        }}
        onCollected={finishGroup}
      />
    ) : quickCollect ? (
      <QuickCollectScreen
        key={visitIdParam}
        visitId={visitIdParam!}
        api={activeApi}
        features={features}
        offline={isOffline}
        onRefresh={invalidatePaymentQueries}
        onBusy={setBusy}
        onExit={() => navigate(homePath)}
        onPreview={(billCode) =>
          goToStep(visitIdParam!, "preview", billCode ? { billCode, kind: "invoice" } : undefined)
        }
        onReceipt={(rc) => navigate(`${homePath}/${rc.visitId}/success`, { state: { receipt: rc } })}
        billCode={requestedBillCode}
        onSelectBill={handleSelectBill}
        onTool={openTool}
      />
    ) : null

  const workspaceBody = toolBody ?? quickBody ?? (
    <>
      {/* S1: Home (Cần thu + Đang phục vụ + floor map) */}
      {step === "list" ? (
        openQuery.isPending ? (
          <div className="pay-lg" aria-busy="true">
            <div className="pay-card pay-sk-stack">
              <div className="pay-sk" style={{ height: 64 }} />
              <div className="pay-sk" style={{ height: 64 }} />
              <div className="pay-sk" style={{ height: 64 }} />
            </div>
            <div className="pay-card pay-sk-stack">
              <div className="pay-sk" style={{ height: 420 }} />
            </div>
          </div>
        ) : openQuery.isError ? (
          <div role="alert" className="pay-bn pay-bn-err">
            <span>
              <b>Không tải được danh sách phiên đang mở</b>
              <span className="pay-bn-act">
                <button type="button" onClick={() => void openQuery.refetch()} className="pay-btn pay-btn-s">
                  Thử lại
                </button>
              </span>
            </span>
          </div>
        ) : (
          <div className="pay-lg pay-lg-m">
            <div className="pay-sess-col">
              {openList.length === 0 ? (
                <section aria-label="Danh sách phiên" className="pay-sess-list">
                  <div className="pay-empty">
                    <b>Không còn phiên nào đang mở</b>
                    Bàn đã thanh toán tự về Trống trên sơ đồ.
                  </div>
                </section>
              ) : (
                <>
                  <h2 className="pay-grp-title hot">
                    Cần thu <span className="pay-grp-n">{pendingSessions.length}</span>
                  </h2>
                  {pendingSessions.length > 0 ? (
                    <section aria-label="Cần thu" className="pay-sess-list">
                      {pendingSessions.map(renderSessionRow)}
                    </section>
                  ) : (
                    <p className="pay-grp-empty">Chưa có phiên nào chờ thu tiền.</p>
                  )}

                  {servingSessions.length > 0 ? (
                    <>
                      <h2 className="pay-grp-title">
                        Đang phục vụ <span className="pay-grp-n">{servingSessions.length}</span>
                      </h2>
                      <section aria-label="Danh sách phiên" className="pay-sess-list">
                        {servingSessions.map(renderSessionRow)}
                      </section>
                    </>
                  ) : null}
                </>
              )}
              {closedUnpaidQuery.isError ? (
                <div role="alert" className="pay-bn pay-bn-err">
                  <span>
                    <b>Không tải được khoản chưa thu của phiên đã đóng</b>
                    <span className="pay-bn-act">
                      <button
                        type="button"
                        onClick={() => void closedUnpaidQuery.refetch()}
                        className="pay-btn pay-btn-s"
                      >
                        Thử lại
                      </button>
                    </span>
                  </span>
                </div>
              ) : closedUnpaidQuery.data ? (
                <ClosedUnpaidSection list={closedUnpaidQuery.data} onOpen={(id) => goToStep(id, "detail")} />
              ) : null}
            </div>

            {quickList ? (
              <CashierFloor
                sessions={openList}
                onOpen={handleSessionPick}
                selection={features.groupCollect ? selection : undefined}
              />
            ) : (
              <PaymentFloorMap
                sessions={openList}
                selectedId={selectedId}
                onSelectSession={handleSessionPick}
                onClearSelection={() => setSelectedId(null)}
                tableCodes={tableCodes}
              />
            )}
            {selection.active ? (
              <SelectionBar sessions={selectedSessions} onStop={selection.stop} onCollect={() => setGroupOpen(true)} />
            ) : null}
          </div>
        )
      ) : null}

      {/* S2, S3, S4, S5, S6, S7 */}
      {step !== "list" ? (
        <>
          {step !== "success" ? (
            <div className="pay-ph">
              <button type="button" disabled={busy} onClick={handleBack} className="pay-back">
                <ChevronLeft className="pay-i" aria-hidden />
                {backLabelMap[step]}
              </button>
              {step !== "preview" && pageTitleMap[step] ? (
                <div className="pay-ph-grow">
                  <h1>{pageTitleMap[step]}</h1>
                </div>
              ) : null}
              {step === "preview" ? (
                <div role="group" aria-label="Cách xem" className="pay-seg ml-auto">
                  <button
                    type="button"
                    aria-pressed={previewViewMode === "screen"}
                    onClick={() => setPreviewViewMode("screen")}
                  >
                    Trên màn hình
                  </button>
                  <button
                    type="button"
                    aria-pressed={previewViewMode === "print"}
                    onClick={() => setPreviewViewMode("print")}
                  >
                    Bản in 80mm
                  </button>
                </div>
              ) : null}
              {step !== "preview" && canCollect ? (
                <ol aria-label="Các bước thanh toán" className="pay-steps">
                  {STEPS_META.map((label, idx) => {
                    const n = idx + 1
                    const isDone = n < stepIdx
                    const isCur = n === stepIdx
                    return (
                      <li key={label} className={cn(isCur && "cur", isDone && "done")}>
                        <b>{n}</b>
                        {label}
                      </li>
                    )
                  })}
                </ol>
              ) : null}
            </div>
          ) : null}

          {visibleFeedback ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="pay-feedback"
              className={cn(
                "pay-fb",
                visibleFeedback.kind === "error"
                  ? "pay-fb-err"
                  : visibleFeedback.kind === "success"
                    ? "pay-fb-ok"
                    : "pay-fb-info",
                step === "success" && "pay-fb-narrow",
              )}
            >
              {visibleFeedback.kind === "error" ? (
                <AlertTriangle className="pay-i sm" aria-hidden />
              ) : visibleFeedback.kind === "success" ? (
                <Check className="pay-i sm" aria-hidden />
              ) : (
                <Info className="pay-i sm" aria-hidden />
              )}
              <span>{visibleFeedback.text}</span>
              <button
                type="button"
                aria-label="Đóng thông báo"
                data-testid="pay-feedback-dismiss"
                onClick={() => setFeedback(null)}
                className="pay-fb-x"
              >
                <X className="pay-i sm" aria-hidden />
              </button>
            </div>
          ) : null}

          {step === "detail" && prebillNotice && sessionBills?.status === "SERVING" ? (
            <div role="status" className="pay-bn pay-bn-warn mb-4">
              <Info className="pay-i" aria-hidden />
              <span>{prebillNotice}</span>
            </div>
          ) : null}

          {isWaiter && !canCollect && step !== "success" ? (
            <div role="note" className="pay-rb">
              <AlertTriangle className="pay-i" aria-hidden />
              <span className="pay-rb-t">
                <b>PHƯƠNG ÁN A · QUYỀN PHỤC VỤ</b>
                <span>Phục vụ xem tạm tính và xuất hóa đơn. Thu ngân là người thu tiền.</span>
              </span>
            </div>
          ) : null}

          {step !== "success" && (sessionBillsQuery.isPending || isPreviewBlockingPending) ? (
            <div className="pay-split" aria-busy="true">
              <div className="pay-card">
                <div className="pay-sk-stack">
                  <div className="pay-sk" style={{ height: 28, width: "40%" }} />
                  <div className="pay-sk" style={{ height: 16, width: "60%" }} />
                  <div className="pay-sk" style={{ height: 56 }} />
                  <div className="pay-sk" style={{ height: 56 }} />
                  <div className="pay-sk" style={{ height: 96 }} />
                </div>
              </div>
              <div className="pay-card">
                <div className="pay-sk-stack">
                  <div className="pay-sk" style={{ height: 16, width: "35%" }} />
                  <div className="pay-sk" style={{ height: 48, width: "70%" }} />
                  <div className="pay-sk" style={{ height: 52 }} />
                  <div className="pay-sk" style={{ height: 60 }} />
                  <span className="pay-hint">
                    <span className="pay-spin" aria-hidden />
                    Đang tải dữ liệu bill… Nút thanh toán khóa tới khi tải xong.
                  </span>
                </div>
              </div>
            </div>
          ) : step !== "success" && sessionBillsQuery.isError ? (
            <div role="alert" className="pay-bn pay-bn-err">
              <span>
                <b>
                  {sessionBillsQuery.error instanceof ApiError
                    ? sessionBillsQuery.error.message
                    : "Không tải được dữ liệu bill."}
                </b>
                <span className="pay-bn-act">
                  <button type="button" onClick={() => void sessionBillsQuery.refetch()} className="pay-btn pay-btn-s">
                    Thử lại
                  </button>
                  <button type="button" onClick={() => navigate(homePath)} className="pay-btn pay-btn-s">
                    {backHomeLabel}
                  </button>
                </span>
              </span>
            </div>
          ) : step !== "success" && isPreviewBlockingError ? (
            <div role="alert" className="pay-bn pay-bn-err">
              <span>
                <b>
                  {previewQuery.error instanceof Error
                    ? previewQuery.error.message
                    : "Không tải được dữ liệu tạm tính."}
                </b>
                <span className="pay-bn-act">
                  <button type="button" onClick={() => void previewQuery.refetch()} className="pay-btn pay-btn-s">
                    Thử lại
                  </button>
                  {step === "preview" && visitIdParam ? (
                    <button type="button" onClick={handleBack} className="pay-btn pay-btn-s">
                      Chi tiết Phiên
                    </button>
                  ) : null}
                  <button type="button" onClick={() => navigate(homePath)} className="pay-btn pay-btn-s">
                    {backHomeLabel}
                  </button>
                </span>
              </span>
            </div>
          ) : step === "success" ? (
            receipt ? (
              <SuccessView
                receipt={receipt}
                sessionRemainingOpen={sessionRemainingOpen}
                onToList={() => navigate(homePath)}
                onBackToSession={() =>
                  goToStep(visitIdParam!, "detail", sessionRemainingOpen ? undefined : { billCode: receipt.billCode })
                }
              />
            ) : (
              <div className="pay-card p-6 text-center">
                <p className="font-semibold">
                  {selectedBill && isBillPaid(selectedBill)
                    ? "Bill này đã được thanh toán."
                    : selectedBill?.status === "CLOSED_UNPAID"
                      ? "Phiên đã trả bàn nhưng chưa ghi nhận thu tiền."
                      : "Không có biên nhận trong phiên này."}
                </p>
                <button type="button" onClick={() => navigate(homePath)} className="pay-btn pay-btn-p mt-4">
                  {backHomeLabel}
                </button>
              </div>
            )
          ) : needsPrebillRedirect ? null : step === "preview" ? (
            previewKind === "invoice" ? (
              selectedBill && selectedBill.billCode ? (
                <ProvisionalPreviewView
                  bill={selectedBill}
                  isProvisional={false}
                  canCollect={canCollect}
                  isWaiter={isWaiter}
                  busy={busy}
                  viewMode={previewViewMode}
                  onChangeViewMode={setPreviewViewMode}
                  onCollect={() => void handleCollect()}
                  onRequestPayment={() => void handleRequestPayment()}
                  onSimulatedPrint={(n) =>
                    showFeedback("info", `Mô phỏng: chưa nối máy in thật. Ghi nhận lần in #${n}.`)
                  }
                />
              ) : (
                <div role="alert" className="pay-bn pay-bn-err">
                  <span>
                    <b>Không tìm thấy hóa đơn đã xuất.</b>
                    <span className="pay-bn-act">
                      <button type="button" onClick={handleBack} className="pay-btn pay-btn-s">
                        Chi tiết Phiên
                      </button>
                    </span>
                  </span>
                </div>
              )
            ) : previewBillModel ? (
              <ProvisionalPreviewView
                bill={previewBillModel}
                isProvisional
                canCollect={canCollect}
                isWaiter={isWaiter}
                busy={busy}
                viewMode={previewViewMode}
                onChangeViewMode={setPreviewViewMode}
                onIssueInvoice={async () => {
                  const issued = await handleIssueInvoice()
                  if (issued) goToStep(issued.visitId, "detail", { billCode: issued.billCode })
                }}
                onCollect={() => void handleCollect()}
                onRequestPayment={() => void handleRequestPayment()}
                onSimulatedPrint={(n) => showFeedback("info", `Mô phỏng: chưa nối máy in thật. Ghi nhận lần in #${n}.`)}
              />
            ) : null
          ) : selectedBill ? (
            <>
              {canCollect && selectedBill.needsRecalculation ? (
                <RecalculateBanner
                  billCode={selectedBill.billCode}
                  busy={busy}
                  onRecalculate={() => void handleRecalculate()}
                />
              ) : null}
              {openMerge && canCollect ? (
                <MergedTableNote
                  merge={openMerge}
                  visitId={selectedBill.visitId}
                  billIds={sessionBills!.bills.flatMap((b) => (b.merge?.id === openMerge.id ? [b.billId!] : []))}
                  onOpen={() => openTool("merged")}
                />
              ) : null}
              {step === "detail" && canCollect && features.splitMerge ? (
                <BillTools session={sessionBills} busy={busy} onTool={openTool} />
              ) : null}
              {step === "detail" ? <SettledPaymentNote bill={selectedBill} /> : null}
              {step === "detail" &&
              sessionBills &&
              (features.splitMerge || selectedBill.merge || selectedBill.isSplit || selectedBill.refunds) ? (
                <BillFacts
                  bill={selectedBill}
                  bills={sessionBills.bills}
                  onOpenMerge={
                    canCollect ? (mergeId) => goToStep(selectedBill.visitId, "merged", { mergeId }) : undefined
                  }
                />
              ) : null}
              {step === "method" || step === "cash" || step === "qr" ? (
                <BillSeating
                  seating={seating}
                  chosen={chosenStay}
                  busy={busy}
                  onChange={(keep) => setStay({ billCode: selectedBill.billCode, keep })}
                />
              ) : null}
              <div
                className={cn(
                  "pay-split",
                  step === "detail" && "detail",
                  step !== "detail" && "pay-first",
                  step !== "detail" && !billExpanded && "pay-collapsed",
                )}
              >
                <BillRoundsCard
                  bill={selectedBill}
                  collapsible={step !== "detail"}
                  expanded={billExpanded}
                  onToggleExpanded={() => setBillExpanded((v) => !v)}
                />

                {step === "detail" ? (
                  <DetailActionPane
                    key={selectedBill.billCode || selectedBill.visitId}
                    bill={selectedBill}
                    bills={sessionBills?.bills}
                    selectedBillCode={selectedBill.billCode}
                    onSelectBill={handleSelectBill}
                    unbilledLineCount={sessionBills?.unbilledLineCount}
                    cancelRequests={cancelRequestsQuery.data}
                    canCollect={canCollect}
                    canRequestCancel={isCashier && canCollect && paymentCancelFlowConnected}
                    isWaiter={isWaiter}
                    busy={busy}
                    onPreview={handlePreview}
                    onViewInvoice={
                      selectedBill.billCode
                        ? () =>
                            goToStep(selectedBill.visitId, "preview", {
                              billCode: selectedBill.billCode,
                              kind: "invoice",
                            })
                        : undefined
                    }
                    onIssueInvoice={() => void handleIssueInvoice()}
                    onCollect={() => void handleCollect()}
                    onRequestPayment={() => void handleRequestPayment()}
                    onRequestCancel={handleRequestCancel}
                  />
                ) : selectedBill.needsRecalculation ? null : step === "method" ? (
                  <MethodActionPane
                    bill={selectedBill}
                    lastMethod={lastMethod}
                    isOffline={isOffline}
                    onSelectMethod={(m) => {
                      setLastMethod(m)
                      goToStep(selectedBill.visitId, m === "CASH" ? "cash" : "qr", {
                        billCode: selectedBill.billCode,
                      })
                    }}
                    onToList={() => navigate(homePath)}
                    extraMethods={selectedBill.billId === undefined ? [] : extraMethods}
                  />
                ) : step === "cash" ? (
                  <CashActionPane
                    bill={selectedBill}
                    busy={busy}
                    error={payError}
                    onClearError={() => setPayError(null)}
                    onConfirm={(givenVnd) => void handleConfirm("CASH", givenVnd)}
                    onToList={() => navigate(homePath)}
                  />
                ) : step === "qr" ? (
                  <QrActionPane
                    features={features}
                    bill={selectedBill}
                    busy={busy}
                    error={payError}
                    isOffline={isOffline}
                    onCheckTransfer={() => activeApi.checkTransfer(selectedBill.visitId)}
                    onConfirmManual={(transfer) => void handleConfirm("TRANSFER", 0, transfer)}
                    onSwitchToCash={() => goToStep(selectedBill.visitId, "cash", { billCode: selectedBill.billCode })}
                    onToList={() => navigate(homePath)}
                  />
                ) : null}
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {extraOpen !== null && step === "method" && selectedBill?.billId !== undefined ? (
        <ExtraDialog
          bill={{ ...selectedBill, billId: selectedBill.billId }}
          keepSeated={keepSeated}
          onClose={() => setExtraOpen(null)}
          onDone={(text) => void handleExtraPaid(selectedBill, text)}
        />
      ) : null}
    </>
  )

  if (payShell) return workspaceBody

  return (
    <div ref={rootRef} className="pay-root h-full overflow-y-auto">
      <div className="pay-pg">{workspaceBody}</div>
    </div>
  )
}

export default function PaymentPage() {
  const { visitId, step } = useParams<{ visitId?: string; step?: string }>()
  return (
    <PaymentFlowWorkspace visitIdParam={visitId} stepParam={step} homePath="/payment" backHomeLabel="Phiên đang mở" />
  )
}
