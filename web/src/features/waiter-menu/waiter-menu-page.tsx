import { useQuery } from "@tanstack/react-query"
import { AlertCircle, ArrowLeft, Clock3, RefreshCw, Search, Users } from "lucide-react"
import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { useNavigate, useParams } from "react-router"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useNow, useVenueSettings } from "@/hooks/use-data"
import { fmtElapsed } from "@/lib/time"
import { isApiError } from "@/services"
import { useCan, useSession } from "@/state/session"
import { CartBar, CartSheet } from "./cart-sheet"
import { MAX_CART_LINES, type PriceChangeView } from "./cart-model"
import { useVisitItems } from "@/features/waiter/use-visit-items"
import { WAITER_PHASE_TONE } from "@/features/waiter/waiter-phase"
import { alreadyOrdered } from "./already-ordered"
import { MenuCategoryTabs } from "./menu-category-tabs"
import { MenuFilterSheet, MenuFilterSummary } from "./menu-filter-sheet"
import { unitCartLine } from "./menu-card-model"
import { OrderedChoiceCard, type MenuItemActions } from "./menu-item-card"
import { MenuItemList } from "./menu-item-list"
import { MenuItemSheet } from "./menu-item-sheet"
import {
  EMPTY_MENU_QUERY,
  activeFilterCount,
  resolveMenuCategory,
  queryMenuItems,
  type MenuQuery,
  type WaiterMenuItem,
} from "./menu-model"
import { PriceChangeDialog } from "./price-change-dialog"
import { useWaiterCart } from "./use-waiter-cart"
import { fetchWaiterMenu } from "./waiter-menu-api"
import { orderOutbox, useOrderOutbox } from "./order-outbox-store"
import { listLines } from "./order-outbox-text"
import { readRefusal } from "./order-refusal"
import { clearVisitOrdering, markVisitOrdering, type WaiterVisitItem } from "./waiter-order-api"
import { visitPlaceText } from "@/domain/social"

/**
 * Module Phục vụ 3 — màn gọi món: danh mục, giỏ và gửi đơn.
 *
 * Bốn luật của màn này, theo đúng thứ tự quan trọng:
 *
 * 1. Bấm Gửi là món rời giỏ sang đơn chờ gửi và về sơ đồ. Máy chủ từ chối thì món về lại đây.
 * 2. Không có cú gửi nào xảy ra mà nhân viên không bấm: xác nhận giá mới chỉ
 *    cập nhật giỏ, rồi họ bấm "Gửi đơn" lần nữa.
 * 3. Một lần bấm = một đơn. `cart.take()` trả rỗng ở lần bấm thứ hai, và mã chống trùng lo phần còn lại ở máy chủ.
 * 4. Món bị bỏ khỏi giỏ luôn được NÓI RA. Một dòng tự biến mất là một món mà
 *    khách đã gọi và sẽ không bao giờ tới.
 */

function describeDropped(names: readonly string[]): string {
  return `Đã bỏ khỏi giỏ: ${names.join(", ")}. Món vừa hết hoặc không còn được bán — đơn chưa được gửi.`
}

export default function WaiterMenuPage() {
  const params = useParams<{ visitId: string }>()
  const visitId = Number(params.visitId)
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  const userId = useSession((state) => state.principal?.id ?? null)
  return <VisitMenu key={`${venueId}:${userId}:${visitId}`} visitId={visitId} venueId={venueId} userId={userId} />
}

function VisitMenu({ visitId, venueId, userId }: { visitId: number; venueId: number | null; userId: number | null }) {
  const navigate = useNavigate()
  const canOrder = useCan("order.create")
  const now = useNow(1_000)
  const [filters, setQuery] = useState<MenuQuery>(EMPTY_MENU_QUERY)
  const [filterOpen, setFilterOpen] = useState(false)
  const [category, setCategory] = useState<number | null>()
  const [selectedItem, setSelectedItem] = useState<WaiterMenuItem | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [cartError, setCartError] = useState<string | null>(null)
  const [priceChanges, setPriceChanges] = useState<PriceChangeView[] | null>(null)
  const validVisitId = Number.isSafeInteger(visitId) && visitId > 0

  const menu = useQuery({
    queryKey: ["waiter-menu", venueId, visitId],
    queryFn: () => fetchWaiterMenu(visitId),
    enabled: validVisitId && venueId !== null,
    staleTime: 5 * 60_000,
  })
  const ordering = useVenueSettings().data?.ordering
  const cart = useWaiterCart({ visitId, userId, venueId, items: menu.data?.items })
  const notice = cart.dropped.length
    ? describeDropped(cart.dropped.map((line) => `${line.itemName} (${line.variantDisplayName})`))
    : null
  const query = useMemo(
    () => ({
      ...filters,
      categoryId: resolveMenuCategory(menu.data?.categories ?? [], category, ordering?.defaultCategoryCode),
    }),
    [filters, category, menu.data?.categories, ordering?.defaultCategoryCode],
  )
  const items = useMemo(
    () => queryMenuItems(menu.data?.items ?? [], menu.data?.categories ?? [], query),
    [menu.data?.categories, menu.data?.items, query],
  )
  const selectedCategory = useMemo(
    () => menu.data?.categories.find((category) => category.id === query.categoryId) ?? null,
    [menu.data?.categories, query.categoryId],
  )

  /**
   * Module Phục vụ 1 (v1.1) — báo cho các máy khác rằng bàn này đang được lên đơn.
   *
   * Nhịp đập 60 giây, hạn sống ở máy chủ là 3 phút: đủ để một lần mất sóng
   * ngắn không làm ô bàn nhấp nháy. Dọn dẹp khi rời màn là thứ quan trọng
   * nhất ở đây — thiếu nó, bàn ở màu cam cho tới khi dấu hết hạn, và sơ đồ nói
   * rằng có người đang đứng ở bàn đó trong khi không có ai.
   *
   * `canOrder` là điều kiện: một tài khoản chỉ xem được danh mục thì không
   * phải là "đang gọi món" cho bàn nào cả.
   */
  useEffect(() => {
    if (!validVisitId || !canOrder) return
    void markVisitOrdering(visitId)
    const timer = window.setInterval(() => void markVisitOrdering(visitId), 60_000)
    return () => {
      window.clearInterval(timer)
      // Đơn của bàn đang chờ gửi thì vẫn là "đang gọi món"; máy chủ tự gỡ dấu khi nhận đơn.
      if (
        !orderOutbox()
          ?.getSnapshot()
          .some((entry) => entry.visitId === visitId)
      )
        void clearVisitOrdering(visitId)
    }
  }, [canOrder, validVisitId, visitId])

  /*
   * "Bàn này đã gọi" chốt một lần lúc mở màn. Danh sách đến sau, hay đổi thứ tự vì người khác vừa gọi cho bàn này, sẽ
   * đẩy cả danh mục xuống đúng lúc ngón tay đang chạm. Mạng chậm thì bỏ qua mục này chứ không bắt chờ.
   */
  const ordered = useVisitItems(validVisitId ? visitId : null)
  const [past, setPast] = useState<readonly WaiterVisitItem[] | null>(null)
  if (past === null && !ordered.isPending && !ordered.isFetching) setPast(ordered.data?.items ?? [])
  const stopWaiting = useEffectEvent(() => setPast((current) => current ?? ordered.data?.items ?? []))
  useEffect(() => {
    const timer = window.setTimeout(() => stopWaiting(), 1_500)
    return () => window.clearTimeout(timer)
  }, [])
  const narrowed = query.search.trim() !== "" || activeFilterCount(query) > 0
  const repeat = useMemo(
    () => (narrowed || !canOrder ? [] : alreadyOrdered(past ?? [], menu.data?.items ?? [])),
    [narrowed, canOrder, past, menu.data?.items],
  )

  const itemActions: MenuItemActions = {
    onOpen: setSelectedItem,
    onAdd: (item, variant, quantity) => {
      if (!canOrder) return
      if (cart.isFull && !unitCartLine(cart.cart, variant.variantId))
        return void toast.info(`Giỏ đã đủ ${MAX_CART_LINES} dòng món. Gửi đơn này trước rồi gọi tiếp.`)
      cart.add({ item, variant, quantity })
      setCartError(null)
    },
    onRemove: (cartLineId) => {
      const line = cart.cart.lines.find((candidate) => candidate.cartLineId === cartLineId)
      if (!line) return
      // Phần cuối cùng thì "−" là bỏ món khỏi giỏ, không phải về 0.
      if (line.quantity <= 1) cart.remove(cartLineId)
      else cart.setQuantity(cartLineId, line.quantity - 1)
    },
  }

  // Vào Gọi món của bàn nào thì đơn đang chờ của bàn đó gửi luôn: hết đường Hoàn tác về một giỏ đang mở.
  useEffect(() => {
    if (validVisitId) void orderOutbox()?.flush({ visitId })
  }, [validVisitId, visitId])

  const refused = useOrderOutbox().some(
    (entry) => entry.visitId === visitId && entry.status === "refused" && entry.refusal?.orderable,
  )
  const takeBack = useEffectEvent(() => {
    const entry = orderOutbox()?.takeRefused(visitId)
    if (!entry?.refusal) return
    const overflow = cart.restore(entry.lines)
    const { dropVariantIds, dropped, changes } = readRefusal(entry.refusal, entry.lines)
    const messages: string[] = []
    if (dropVariantIds.length) {
      cart.dropVariants(dropVariantIds)
      messages.push(describeDropped(dropped))
      void menu.refetch()
    }
    if (changes.length) {
      setPriceChanges(changes)
      messages.push("Giá vừa thay đổi. Đơn chưa được gửi.")
    }
    if (overflow.length) messages.push(`Giỏ đã đầy, chưa nhận lại được: ${listLines(overflow)}.`)
    setCartError(messages.join(" ") || entry.refusal.message)
    // Hai lớp phủ mở cùng lúc thì trình đọc màn hình không thấy lớp nào: hỏi giá trước, giỏ mở sau.
    setCartOpen(changes.length === 0)
  })
  useEffect(() => {
    if (refused && canOrder) takeBack()
  }, [refused, canOrder])

  function submit() {
    const box = orderOutbox()
    if (!box) return
    const lines = cart.take()
    if (!lines.length) return
    setCartOpen(false)
    box.add({ visitId, place: tableLabel, lines })
    void navigate("/phucvu")
  }

  if (!validVisitId) return <MenuFailure message="Mã Phiên bàn không hợp lệ." onBack={() => navigate("/phucvu")} />
  if (menu.isError) {
    const message = isApiError(menu.error) ? menu.error.message : "Không thể tải danh mục món."
    return <MenuFailure message={message} onBack={() => navigate("/phucvu")} onRetry={() => void menu.refetch()} />
  }

  const visit = menu.data?.visit
  const tableLabel = visit ? visitPlaceText(visit) : `Phiên #${visitId}`
  const phaseTone = WAITER_PHASE_TONE.ORDERING
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-3 py-3 sm:px-5">
          <Button
            variant="outline"
            size="icon"
            className="size-11 shrink-0"
            onClick={() => navigate("/phucvu")}
            aria-label="Quay lại sơ đồ bàn"
          >
            <ArrowLeft />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold">Gọi món</h1>
              {/*
                Khối màu trạng thái bàn (mockup P7/P9), cùng bảng màu với ô bàn
                trên sơ đồ. Trạng thái được suy TỪ CHÍNH MÀN NÀY: mở màn là bàn
                "Đang gọi món" — đó đúng là điều vừa báo cho máy chủ. Không đi
                hỏi lại máy chủ một sự thật mà màn hình này là nguồn.
              */}
              {visit ? (
                <span
                  className="rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                  style={{ borderColor: phaseTone.color, background: phaseTone.tint, color: phaseTone.ink }}
                >
                  {`${visitPlaceText(visit)} · ${phaseTone.label}`}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="size-3" aria-hidden />
                {`${visit?.guestCount ?? "—"} khách`}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock3 className="size-3" aria-hidden />
                {visit ? fmtElapsed(now.getTime() - new Date(visit.startedAt).getTime()) : "—"}
              </span>
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto grid min-h-0 w-full max-w-7xl flex-1 content-start gap-4 overflow-y-auto px-4 py-4 sm:px-5 sm:py-5">
        {notice ? (
          <p
            role="status"
            className="flex items-start gap-2 rounded-xl border border-border-strong bg-surface-2 px-4 py-3 text-sm"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{notice}</span>
          </p>
        ) : null}
        {!canOrder ? (
          <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted-foreground">
            Tài khoản này chỉ xem được danh mục, không gửi đơn.
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              value={query.search}
              onChange={(event) => setQuery((current) => ({ ...current, search: event.target.value }))}
              className="h-11 rounded-xl pl-10"
              placeholder={selectedCategory ? `Tìm trong ${selectedCategory.name}…` : "Tìm tên món…"}
              aria-label="Tìm món"
            />
          </div>
          <MenuFilterSheet query={query} onChange={setQuery} open={filterOpen} onOpenChange={setFilterOpen} />
        </div>
        <MenuFilterSummary
          query={query}
          onClear={() => setQuery((current) => ({ ...current, minVnd: null, maxVnd: null, sort: "default" }))}
        />
        {menu.data ? (
          <MenuCategoryTabs categories={menu.data.categories} selected={query.categoryId} onSelect={setCategory} />
        ) : null}
        {menu.isPending || past === null ? (
          <MenuSkeleton />
        ) : (
          <>
            {repeat.length ? (
              <section className="grid gap-2" aria-labelledby="ban-nay-da-goi">
                <h2 id="ban-nay-da-goi" className="text-xs font-semibold text-muted-foreground">
                  Bàn này đã gọi
                </h2>
                {repeat.map((choice) => (
                  <OrderedChoiceCard key={choice.variant.variantId} choice={choice} cart={cart.cart} {...itemActions} />
                ))}
              </section>
            ) : null}
            <MenuItemList items={items} cart={cart.cart} {...itemActions} />
          </>
        )}
      </div>

      {canOrder ? (
        <CartBar
          itemCount={cart.itemCount}
          totalVnd={cart.totalVnd}
          sendDisabled={cart.exceedsMoneyLimit}
          onOpen={() => setCartOpen(true)}
          onSend={submit}
        />
      ) : null}

      <MenuItemSheet
        item={selectedItem}
        quickNotes={ordering?.quickNotes ?? undefined}
        addDisabledReason={cart.isFull ? `Giỏ đã đủ ${MAX_CART_LINES} dòng món. Gửi đơn này trước rồi gọi tiếp.` : null}
        onClose={() => setSelectedItem(null)}
        onAdd={(input) => {
          if (!canOrder) return
          cart.add(input)
          setCartError(null)
        }}
      />
      <CartSheet
        open={cartOpen}
        onOpenChange={setCartOpen}
        cart={cart.cart}
        itemCount={cart.itemCount}
        totalVnd={cart.totalVnd}
        errorMessage={cartError}
        tableLabel={tableLabel}
        exceedsMoneyLimit={cart.exceedsMoneyLimit}
        onQuantityChange={cart.setQuantity}
        onNoteChange={cart.setNote}
        onRemove={cart.remove}
        onSubmit={submit}
      />
      <PriceChangeDialog
        changes={priceChanges}
        onCancel={() => {
          setPriceChanges(null)
          setCartOpen(true)
        }}
        onAccept={() => {
          if (priceChanges) cart.applyPrices(priceChanges)
          setPriceChanges(null)
          setCartError("Giỏ đã cập nhật giá mới. Bấm Gửi đơn để gửi.")
          setCartOpen(true)
        }}
      />
    </section>
  )
}

function MenuSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Đang tải danh mục món">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="grid min-h-32 gap-3 rounded-2xl border border-border bg-surface-1 p-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ))}
    </div>
  )
}

function MenuFailure({ message, onBack, onRetry }: { message: string; onBack: () => void; onRetry?: () => void }) {
  return (
    <section className="grid min-h-0 flex-1 place-items-center bg-background p-4">
      <section className="w-full max-w-md rounded-2xl border border-border bg-surface-1 p-6 text-center shadow-md">
        <AlertCircle className="mx-auto size-9 text-destructive" aria-hidden />
        <h1 className="mt-3 text-lg font-semibold">Không thể mở danh mục món</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{message}</p>
        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft /> Về sơ đồ bàn
          </Button>
          {onRetry ? (
            <Button onClick={onRetry}>
              <RefreshCw /> Thử lại
            </Button>
          ) : null}
        </div>
      </section>
    </section>
  )
}
