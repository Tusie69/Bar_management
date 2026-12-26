import {
  BookOpen,
  Boxes,
  ClipboardCheck,
  List,
  LogOut,
  PackageMinus,
  PackagePlus,
  Percent,
  RefreshCw,
  Trash2,
} from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { venues } from "@/config/admin-hub"
import { newIdempotencyKey } from "@/services"
import { WorkAreaButton } from "@/features/work-areas/work-area-menu"
import { useCan, useSession } from "@/state/session"
import {
  DOCUMENT_KIND_LABEL,
  STOCK_LEVEL_LABEL,
  useStockHistory,
  useStockItems,
  type DocumentKind,
  type StockItemList,
} from "./inventory-data"
import { KeeperCatalog } from "./keeper-catalog"
import { KeeperCount, type CountWork } from "./keeper-count"
import { KeeperDocument } from "./keeper-document"
import { KeeperHistory } from "./keeper-history"
import {
  createKeyKeeper,
  documentIsBlank,
  emptyDocument,
  shortages,
  type DocumentDraft,
  type KeyKeeper,
} from "./keeper-model"
import { CARD, itemSubtitle } from "./keeper-format"
import { LoadGate, Notice, ScreenHeader } from "./keeper-ui"
import { CurrentVenueRecipes } from "./recipe-panel"
import { CurrentVenueVat } from "./vat-panel"

const DOCUMENT_VIEWS: Readonly<Record<string, DocumentKind>> = { nhap: "RECEIPT", hao: "WASTE", xuat: "OTHER_OUT" }

function perKind<T>(make: () => T): Record<DocumentKind, T> {
  return { RECEIPT: make(), WASTE: make(), OTHER_OUT: make() }
}

/**
 * Việc 505 — khu vực thủ kho (/kho). Nháp và mã chống trùng nằm ở đây chứ không ở từng màn con, nên lỡ bấm quay lại
 * giữa lúc đang đếm thì mở lên vẫn còn.
 */
export default function KeeperPage() {
  const [params, setParams] = useSearchParams()
  const view = params.get("viec") ?? ""
  const [documents, setDocuments] = useState(() => perKind(emptyDocument))
  const [count, setCount] = useState<CountWork>({ draft: {}, note: "" })
  const [keys] = useState(() => {
    const make = (): KeyKeeper => createKeyKeeper(newIdempotencyKey)
    return { documents: perKind(make), count: make() }
  })
  const canWrite = useCan("stock.write")
  const canManage = useCan("stock.item.manage")
  const canSetRecipes = useCan("stock.recipe.manage")

  const counting = Object.keys(count.draft).length > 0 || count.note.trim() !== ""
  const unsaved = counting || Object.values(documents).some((draft) => !documentIsBlank(draft))

  useEffect(() => {
    if (!unsaved) return
    // Kéo xuống để tải lại là mất nháp. Đăng xuất và hết phiên thì không chặn.
    const warn = (event: BeforeUnloadEvent) => {
      if (useSession.getState().authStatus === "authenticated") event.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsaved])

  const goHome = () => setParams({}, { replace: true })
  const open = (next: string) => setParams({ viec: next })
  const kind = canWrite && Object.hasOwn(DOCUMENT_VIEWS, view) ? DOCUMENT_VIEWS[view] : undefined

  let screen: ReactNode
  if (kind) {
    screen = (
      <KeeperDocument
        key={kind}
        kind={kind}
        draft={documents[kind]}
        setDraft={(change: (draft: DocumentDraft) => DocumentDraft) =>
          setDocuments((all) => ({ ...all, [kind]: change(all[kind]) }))
        }
        keys={keys.documents[kind]}
        onClose={goHome}
      />
    )
  } else if (view === "dem" && canWrite) {
    screen = <KeeperCount work={count} setWork={setCount} keys={keys.count} onClose={goHome} />
  } else if (view === "danh-muc") {
    screen = <KeeperCatalog canManage={canManage} onClose={goHome} />
  } else if (view === "vat") {
    screen = (
      <>
        <ScreenHeader title="Mức VAT" onBack={goHome} />
        <CurrentVenueVat />
      </>
    )
  } else if (view === "cong-thuc" && canSetRecipes) {
    screen = (
      <>
        <ScreenHeader title="Công thức món" onBack={goHome} />
        <CurrentVenueRecipes />
      </>
    )
  } else {
    screen = (
      <KeeperHome
        canWrite={canWrite}
        unsaved={unsaved}
        started={{
          nhap: !documentIsBlank(documents.RECEIPT),
          hao: !documentIsBlank(documents.WASTE),
          xuat: !documentIsBlank(documents.OTHER_OUT),
          dem: counting,
        }}
        onOpen={open}
      />
    )
  }
  return (
    // Tự cuộn trong khung này: html và body đều đặt overflow-x nên thanh nút dính đáy không bám theo cửa sổ được.
    // `key` để mỗi màn mở ra từ đầu trang.
    <main
      key={view}
      className="h-dvh overflow-y-auto overscroll-y-contain bg-background px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-4"
    >
      <div className="mx-auto w-full max-w-2xl">{screen}</div>
    </main>
  )
}

const ACTIONS = [
  { view: "nhap", label: DOCUMENT_KIND_LABEL.RECEIPT, icon: PackagePlus },
  { view: "dem", label: "Đếm hàng", icon: ClipboardCheck },
  { view: "hao", label: DOCUMENT_KIND_LABEL.WASTE, icon: Trash2 },
  { view: "xuat", label: DOCUMENT_KIND_LABEL.OTHER_OUT, icon: PackageMinus },
] as const

function KeeperHome({
  canWrite,
  unsaved,
  started,
  onOpen,
}: {
  canWrite: boolean
  unsaved: boolean
  started: Record<(typeof ACTIONS)[number]["view"], boolean>
  onOpen: (view: string) => void
}) {
  const items = useStockItems()
  const history = useStockHistory()
  const venueId = useSession((state) => state.principal?.venueId)
  const person = useSession((state) => state.user.displayName)
  const logout = useSession((state) => state.logout)
  const [leaving, setLeaving] = useState(false)
  const venueName = venues.find((venue) => venue.id === venueId)?.name
  const signOut = () =>
    logout().catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : "Chưa đăng xuất được. Hãy thử lại."),
    )

  return (
    <div className="pb-[max(1rem,env(safe-area-inset-bottom))]">
      <header className={`${CARD} mb-3 flex min-w-0 items-center gap-2 p-3`}>
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
          <Boxes className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold">Kho{venueName ? ` · ${venueName}` : ""}</h1>
          <p className="truncate text-xs text-muted-foreground">{person}</p>
        </div>
        <WorkAreaButton />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Tải lại"
          disabled={items.isFetching || history.isFetching}
          onClick={() => {
            void items.refetch()
            void history.refetch()
          }}
        >
          <RefreshCw aria-hidden />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Đăng xuất"
          onClick={() => (unsaved ? setLeaving(true) : void signOut())}
        >
          <LogOut aria-hidden />
        </Button>
      </header>

      {canWrite ? (
        <nav aria-label="Việc kho" className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ACTIONS.map(({ view, label, icon: Icon }) => (
            <Button
              key={view}
              type="button"
              variant={view === "nhap" || view === "dem" ? "default" : "outline"}
              className="h-auto min-h-16 flex-col gap-1 rounded-xl text-base"
              onClick={() => onOpen(view)}
            >
              <span className="flex items-center gap-2">
                <Icon className="size-5" aria-hidden />
                {label}
              </span>
              {started[view] ? <span className="text-xs font-normal">Đang ghi dở</span> : null}
            </Button>
          ))}
        </nav>
      ) : null}

      <LoadGate query={items}>{(data) => <StockSummary data={data} canWrite={canWrite} onOpen={onOpen} />}</LoadGate>

      <h2 className="mt-5 mb-2 text-base font-semibold">Gần đây</h2>
      <LoadGate query={history}>{(data) => <KeeperHistory history={data} canWrite={canWrite} />}</LoadGate>

      <AlertDialog open={leaving} onOpenChange={setLeaving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Còn số chưa lưu</AlertDialogTitle>
            <AlertDialogDescription>Đăng xuất bây giờ thì phần đang ghi dở sẽ mất.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Ở lại</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void signOut()}>
              Đăng xuất
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function StockSummary({
  data,
  canWrite,
  onOpen,
}: {
  data: StockItemList
  canWrite: boolean
  onOpen: (view: string) => void
}) {
  const due = data.items.filter((item) => item.due).length
  const short = shortages(data.items)
  const canSetRecipes = useCan("stock.recipe.manage")
  const catalog = (
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" variant="outline" onClick={() => onOpen("danh-muc")}>
        <List aria-hidden /> Danh mục hàng
      </Button>
      <Button type="button" variant="outline" onClick={() => onOpen("vat")}>
        <Percent aria-hidden /> Mức VAT
      </Button>
      {canSetRecipes ? (
        <Button type="button" variant="outline" onClick={() => onOpen("cong-thuc")}>
          <BookOpen aria-hidden /> Công thức món
        </Button>
      ) : null}
    </div>
  )
  if (!data.items.length) {
    return (
      <div className={`${CARD} grid gap-3 p-4 text-center text-sm`}>
        <p>Kho chưa có mặt hàng nào. Thêm mặt hàng trước khi nhập hoặc đếm.</p>
        {catalog}
      </div>
    )
  }
  return (
    <div className="grid gap-3">
      <section className={`${CARD} flex items-center justify-between gap-3 p-3`}>
        <p>
          {due ? (
            <>
              Cần đếm <strong className="tnum text-xl">{due}</strong> mặt hàng
            </>
          ) : (
            "Đã đếm đủ, chưa có hàng đến hạn."
          )}
        </p>
        {due && canWrite ? (
          <Button type="button" variant="outline" onClick={() => onOpen("dem")}>
            Đếm
          </Button>
        ) : null}
      </section>
      {data.salesDeducted ? null : (
        <Notice>
          <strong>Chưa trừ đủ hàng đã bán.</strong> Hàng thật có thể ít hơn, nhìn kệ trước khi đặt thêm.
        </Notice>
      )}
      <section className={`${CARD} p-3`}>
        <h2 className="mb-1 text-base font-semibold">Sắp hết và hết</h2>
        {short.length ? (
          <ul className="divide-y divide-border-subtle">
            {short.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block font-medium break-words">{item.name}</span>
                  <span className="block text-xs text-muted-foreground">{itemSubtitle(item)}</span>
                </span>
                <Badge
                  className={
                    item.level === "OUT"
                      ? "bg-st-late-tint text-st-late-ink"
                      : "bg-st-upcoming-tint text-st-upcoming-ink"
                  }
                >
                  {STOCK_LEVEL_LABEL[item.level]}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Chưa có hàng nào sắp hết.</p>
        )}
      </section>
      {catalog}
    </div>
  )
}
