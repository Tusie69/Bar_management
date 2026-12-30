import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react"
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from "react-router"
import { hub, hubBase } from "@/config/admin-hub"
import { ConfirmDialog, ConflictDialog, OverrideDialog } from "@/components/dialogs"
import { Skeleton } from "@/components/ui/skeleton"
import { Toaster } from "@/components/ui/sonner"
import { PendingOrdersWarning } from "@/features/payment/pending-orders-warning"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AuthBoundary } from "@/features/auth/auth-boundary"
import { canEnterAdmin } from "@/features/admin/admin-access"
import { adminRoute } from "@/features/admin/admin-routes"
import { waiterLegacyRoute, waiterRoute } from "@/features/waiter/waiter-routes"
import { useRealtimeSync, useVenueFeatureSync } from "@/hooks/use-data"
import { useIsMobile } from "@/hooks/use-mobile"
import { DevClock } from "@/components/dev-clock"
import { NoticeCapture, startIncidentCapture } from "./incident-capture"
import { InstallIdentitySync } from "./install-identity"
import { REPORTS_PATH } from "./nav"
import { receptionistCanOpen, shouldUseMobileShell } from "./shell-mode"
import { api } from "@/services"
import { incidents } from "@/services/incident/recorder"
import { useCan, useSession } from "@/state/session"
import { CANCELLATION_QUEUE_PATH, useReadyCancelAlert } from "@/features/orders/ready-cancel"
import { WAITER_HOME_PATH } from "@/features/waiter/waiter-access"
import { useWorkAreas } from "@/features/work-areas/use-work-areas"
import { workAreaOfPath } from "@/domain/work-areas"
import { legacyReportsConnected, paymentCancelFlowConnected } from "@/services/connected"
import { isPaymentAvailable } from "@/services/payment"

// P2-09: khung máy tính và trang Sơ đồ máy tính chiếm phần lớn gói đầu, trong khi điện thoại và các khu vực khác không
// dùng tới. Hai phần tải song song, không nối đuôi nhau.
const loadFloorPage = () => import("@/features/floor/floor-page").then((m) => ({ default: m.FloorPage }))
const FloorPage = lazy(loadFloorPage)
const AppShell = lazy(() => {
  void loadFloorPage().catch(() => undefined)
  return import("./shell").then((m) => ({ default: m.AppShell }))
})
const OrderOutboxHost = lazy(() => import("@/features/waiter-menu/order-outbox-host"))
const OverviewPage = lazy(() => import("@/features/overview/overview-page"))
const ReservationsPage = lazy(() => import("@/features/reservations/reservations-page"))
const WaitlistPage = lazy(() => import("@/features/waitlist/waitlist-page"))
const GuestsPage = lazy(() => import("@/features/guests/guests-page"))
const ShareholdersPage = lazy(() => import("@/features/guests/shareholders-page"))
const ReportsPage = lazy(() => import("@/features/reports/reports-page"))
const SettingsPage = lazy(() => import("@/features/settings/settings-page"))
// Phone (< 768px) gets its own app: Mobile V1. Desktop/Tablet keep AppShell.
const MobileApp = lazy(() => import("@/features/mobile/mobile-app"))
const PreparationPage = lazy(() => import("@/features/preparation/preparation-page"))
const KeeperPage = lazy(() => import("@/features/inventory/keeper-page"))
const AccountingPage = lazy(() => import("@/features/accounting/accounting-page"))
const CancellationQueuePage = lazy(() => import("@/features/orders/cancellation-queue-page"))
const CashierShell = lazy(() => import("@/features/cashier/cashier-shell"))
const PaymentPage = lazy(() => import("@/features/payment/payment-page"))
const PaymentDeskPage = lazy(() => import("@/features/cashier-tools/payment-desk-page"))
const PaymentCancelPage = lazy(() => import("@/features/payment-cancel/payment-cancel-page"))

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
})

function PageFallback() {
  return (
    <div className="grid gap-3 p-6">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-24" />
      <Skeleton className="h-64" />
    </div>
  )
}

const page = (el: React.ReactNode) => <Suspense fallback={<PageFallback />}>{el}</Suspense>

function Root() {
  const mobile = useIsMobile()
  const location = useLocation()
  const role = useSession((state) => state.user.role)
  const portal = useSession((state) => state.portal)
  const { extra } = useWorkAreas()
  // Người thay ca: khu vực được mở nhờ quyền tích thêm thì vào thẳng, trước mọi
  // luật chuyển hướng theo vai ở dưới. Chưa tích gì thì `extra` rỗng.
  const area = workAreaOfPath(location.pathname)
  if (area === "payment" && extra.includes(area)) return page(<CashierShell />)
  if (area === "floor" && extra.includes(area)) {
    return shouldUseMobileShell(role, mobile) ? page(<MobileApp />) : page(<AppShell />)
  }
  // Module Phục vụ 1: Phục vụ có khu vực riêng và không dùng màn Điều phối.
  // `waiterRoute` đã bắt mọi URL dưới /phucvu, nên tới được đây nghĩa là tài
  // khoản Phục vụ đang ở một URL của vai khác — đưa họ về đúng khu vực của mình
  // thay vì render một màn hình họ không có dữ liệu để đọc.
  if (role === "WAITER") return <Navigate to={WAITER_HOME_PATH} replace />
  // L9: BAR có hai khu vực và cổng đăng nhập là thứ chọn giữa chúng. Một
  // Bartender đăng nhập ở `/phucvu` phải về khu vực Phục vụ; dòng cũ đẩy mọi
  // phiên BAR về `/chebien`, nên vừa đăng nhập xong là bị bật ra khỏi màn Gọi
  // món. Cổng preparation vẫn về `/chebien` như trước.
  if (role === "BAR" && portal === "waiter") return <Navigate to={WAITER_HOME_PATH} replace />
  if (role === "BAR" || role === "KITCHEN") return <Navigate to="/chebien" replace />
  if (role === "WAREHOUSE") return <Navigate to="/kho" replace />
  if (role === "ACCOUNTANT") return <Navigate to="/ketoan" replace />
  if (role === "CASHIER") return page(<CashierShell />)
  if (role === "RECEPTIONIST" && !receptionistCanOpen(location.pathname)) return <Navigate to="/floor" replace />
  return shouldUseMobileShell(role, mobile) ? page(<MobileApp />) : page(<AppShell />)
}

/**
 * NA45C-05: Cashier's workspace is strictly /payment (S1-S7). Redirect any
 * non-payment standalone entry point (/duyet-huy-mon, /chebien, /phucvu, /admin)
 * above the competing route branches without changing access.ts or other roles.
 */
function CashierRouteGuard() {
  const role = useSession((state) => state.user.role)
  const location = useLocation()
  const { extra } = useWorkAreas()
  const area = workAreaOfPath(location.pathname)
  // Q35: Thu ngân được tích quyền duyệt hủy món đã làm xong thì mở được đúng màn duyệt.
  const approves = useCan("order.cancel.ready") && location.pathname === CANCELLATION_QUEUE_PATH
  if (role === "CASHIER" && !approves && !(area && extra.includes(area))) {
    const onPayment = location.pathname === "/payment" || location.pathname.startsWith("/payment/")
    if (!onPayment) return <Navigate to="/payment" replace />
  }
  return <Outlet />
}

/**
 * Khu Kho (việc 505) và khu Kế toán (Q47): người của khu đó và người được tích quyền làm thay. Admin xem kho, báo cáo
 * và đối soát trong /admin; vai khác về khu vực của mình.
 */
function AreaRoute({ area, children }: { area: "stock" | "accounting"; children: React.ReactNode }) {
  const { home, extra } = useWorkAreas()
  return home === area || extra.includes(area) ? page(children) : <Navigate to="/" replace />
}

// Phone opens the role home (Tiếp đón / Tổng quan). Deep links keep their route.
function HomeIndex() {
  return <Navigate to={useIsMobile() ? "/home" : "/floor"} replace />
}

/** /home exists on phone only. */
function HomeRoute() {
  return useIsMobile() ? null : <Navigate to="/floor" replace />
}

/** Link cũ `/reports`: bản nối máy chủ đưa sang báo cáo thật, ai không vào được trang quản trị thì về sơ đồ. */
function ReportsRoute() {
  const role = useSession((state) => state.user.role)
  const portal = useSession((state) => state.portal)
  if (legacyReportsConnected) return page(<ReportsPage />)
  return <Navigate to={canEnterAdmin(role, portal) ? REPORTS_PATH : "/floor"} replace />
}

/** Màn duyệt huỷ cũ chưa có API. Máy chủ thật huỷ bill ở Sổ thu ngân. */
function PaymentCancelRoute() {
  return paymentCancelFlowConnected ? page(<PaymentCancelPage />) : <Navigate to="/floor" replace />
}

function PaymentRouteElement() {
  const role = useSession((state) => state.user.role)
  if (isPaymentAvailable) return page(<PaymentPage />)
  if (role === "CASHIER") {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-border bg-surface-1 p-6 text-center shadow-xs">
        <h1 className="text-lg font-bold">Thu tiền chưa kết nối máy chủ</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">API thanh toán chưa sẵn sàng ở chế độ hiện tại.</p>
      </div>
    )
  }
  return <Navigate to="/floor" replace />
}

/** Đợt 3 — Sổ thu ngân. Đứng trước `payment/:visitId`; đường dẫn tĩnh luôn thắng đường dẫn có tham số. */
function PaymentDeskRoute() {
  if (!isPaymentAvailable) return <Navigate to="/payment" replace />
  return page(<PaymentDeskPage />)
}

const router = createBrowserRouter(
  hub
    ? [adminRoute, { path: "*", element: <Navigate to="/admin" replace /> }]
    : [
        {
          element: <CashierRouteGuard />,
          children: [
            { path: "/chebien", element: page(<PreparationPage />) },
            {
              path: "/kho",
              element: (
                <AreaRoute area="stock">
                  <KeeperPage />
                </AreaRoute>
              ),
            },
            {
              path: "/ketoan",
              element: (
                <AreaRoute area="accounting">
                  <AccountingPage />
                </AreaRoute>
              ),
            },
            // Module Phục vụ 5: hàng chờ phê duyệt hủy món. Route riêng ở gốc, cùng lý do
            // thứ tự như /chebien: nó không thuộc khung của Lễ tân và cũng không thuộc
            // khu vực Phục vụ — người mở nó là người có quyền phê duyệt.
            { path: CANCELLATION_QUEUE_PATH, element: page(<CancellationQueuePage />) },
            // TU-39: Trang Quản trị có shell, sidebar và registry riêng. Nó đứng trước
            // route "/" vì route đó bắt mọi URL còn lại và sẽ nuốt /admin.
            adminRoute,
            // Module Phục vụ 1: khu vực Phục vụ, cùng lý do thứ tự như adminRoute.
            waiterRoute,
            waiterLegacyRoute,
            {
              path: "/",
              element: <Root />,
              children: [
                { index: true, element: <HomeIndex /> },
                { path: "home", element: <HomeRoute /> },
                { path: "overview", element: page(<OverviewPage />) },
                { path: "floor", element: page(<FloorPage />) },
                { path: "payment", element: <PaymentRouteElement /> },
                { path: "payment/desk", element: <PaymentDeskRoute /> },
                { path: "payment/desk/:tool", element: <PaymentDeskRoute /> },
                { path: "payment/:visitId", element: <PaymentRouteElement /> },
                { path: "payment/:visitId/:step", element: <PaymentRouteElement /> },
                { path: "cancel-payment", element: <PaymentCancelRoute /> },
                { path: "reservations", element: page(<ReservationsPage />) },
                { path: "waitlist", element: page(<WaitlistPage />) },
                { path: "guests", element: page(<GuestsPage />) },
                { path: "shareholders", element: page(<ShareholdersPage />) },
                { path: "reports", element: <ReportsRoute /> },
                { path: "settings", element: page(<SettingsPage />) },
                { path: "*", element: <Navigate to="/floor" replace /> },
              ],
            },
          ],
        },
      ],
  { basename: hubBase || "/" },
)

/** Trang quản trị chung ba quán chỉ có `/admin`, nên người đang ở đó mở bản nằm trong khung quản trị. */
function openPath(path: string, adminPath: string) {
  const inAdmin = Boolean(hub) || router.state.location.pathname.startsWith("/admin")
  void router.navigate(inAdmin ? adminPath : path)
}

function GlobalLayer() {
  useRealtimeSync()
  useVenueFeatureSync()
  useReadyCancelAlert(openPath)
  return (
    <>
      <ConflictDialog />
      <OverrideDialog />
      <ConfirmDialog />
      <PendingOrdersWarning />
    </>
  )
}

const readPath = () => router.state.location.pathname

/** Đơn chờ gửi của người gọi món, sống qua mọi lần đổi màn. */
function OrderOutboxLayer() {
  const canOrder = useCan("order.create")
  const path = useSyncExternalStore(router.subscribe, readPath)
  if (!canOrder || api.mode !== "http" || hub) return null
  return (
    <Suspense fallback={null}>
      <OrderOutboxHost path={path} navigate={(to) => void router.navigate(to)} />
    </Suspense>
  )
}

function AppToaster() {
  const isPhone = useIsMobile()
  const [onPayment, setOnPayment] = useState(() => {
    if (typeof window === "undefined") return false
    const p = window.location.pathname
    return p === "/payment" || p.startsWith("/payment/")
  })

  useEffect(() => {
    const sync = () => {
      const p = router.state.location.pathname
      setOnPayment(p === "/payment" || p.startsWith("/payment/"))
    }
    sync()
    return router.subscribe(sync)
  }, [])

  return (
    <Toaster
      position={onPayment ? "top-right" : "top-center"}
      richColors={false}
      /**
       * a Luân 05/12/2026 — thông báo trên điện thoại:
       * - Nút đóng: sonner mặc định vẽ nó lọt ra ngoài mép thẻ, chỉ 20 px, nên từng bị bỏ. 15/12/2026
       *   người dùng cần cách tắt rõ ràng: nút X nằm trong thẻ (xem `ui/sonner.tsx`), hoặc vuốt lên.
       * - `mobileOffset`: chừa vùng an toàn tai thỏ/Dynamic Island (trước đây top cứng 16 px nên
       *   trên iPhone 16 thông báo chui xuống dưới đảo), và lề hai bên 18 px cho khớp đúng mép sơ
       *   đồ (quy định 3 mm của a Hưng) thay vì 16 px lệch 2 px.
       */
      closeButton
      swipeDirections={isPhone ? ["top", "left", "right"] : undefined}
      mobileOffset={{ top: "calc(env(safe-area-inset-top) + 8px)", left: "18px", right: "18px" }}
      visibleToasts={3}
      duration={3000}
    />
  )
}

export function App() {
  useEffect(() => {
    const stopCapture = startIncidentCapture(queryClient)
    let shown = ""
    const recordScreen = () => {
      const path = router.state.location.pathname
      if (path === shown) return
      shown = path
      incidents.record({ kind: "SCREEN" })
    }
    recordScreen()
    const unsubscribe = router.subscribe(recordScreen)
    return () => {
      unsubscribe()
      stopCapture()
    }
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <InstallIdentitySync />
        <AuthBoundary>
          <GlobalLayer />
          <RouterProvider router={router} />
          <OrderOutboxLayer />
        </AuthBoundary>
        {/* TU-42 (PR #21): chỉ hiện ở bản Dev (APP_ENV=dev + HTTP). Nhánh NA-45
            rẽ trước khi TU-42 vào develop, nên nó không có dòng này — merge mà
            lấy nguyên bản NA-45 là mất đồng hồ giả lập vừa làm xong. */}
        <DevClock />
        <AppToaster />
        <NoticeCapture />
      </TooltipProvider>
    </QueryClientProvider>
  )
}
