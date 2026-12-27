/**
 * NA-53 — màn Tra cứu khách của Lễ tân, giao diện cho hai endpoint NA-52.
 *
 * Ba điều màn này cố ý KHÔNG làm, và cả ba đều là quyết định nghiệp vụ chứ
 * không phải việc chưa kịp làm:
 *
 * 1. Không hiện phân hạng khách, doanh thu, ghi chú CRM hay số liệu phân tích.
 *    Backend NA-52 không trả chúng. Màn hồ sơ khách đầy đủ của Quản trị
 *    (`guests-page.tsx`) mới là nơi có những thứ đó.
 * 2. Không tự nạp lại. Mỗi lần nạp mà kết quả có SĐT đầy đủ là một dòng nhật
 *    ký "ai đã xem số của ai" ở server. Một màn tự làm mới mỗi 30 giây sẽ biến
 *    nhật ký đó thành nhiễu và vô hiệu hoá chính cơ chế bảo vệ. Xem
 *    `useCustomerLookup`.
 * 3. Không tra khi chưa có từ khoá hoặc ngày. Backend trả 422 khi thiếu cả
 *    hai — cố ý, để không có đường xuất toàn bộ danh bạ — nên màn này hiện
 *    hướng dẫn thay vì gọi API.
 *
 * Yêu cầu 11/12/2026: tra được theo NGÀY khách tới/đặt, và lịch sử hiện cả giờ
 * VÀO lẫn giờ RA quán của từng lượt đến.
 *
 * Yêu cầu 21/12/2026: ô số điện thoại riêng dưới ô tên, dùng cùng lúc: khách phải khớp cả tên lẫn số. Số đang gõ dở
 * (chưa đủ 3 số cuối hoặc 10 số) thì chưa tra.
 *
 * SĐT hiện ở đây là SỐ ĐẦY ĐỦ và mỗi lần tra cứu đều được máy chủ ghi nhật ký. Yêu cầu 21/12/2026: bỏ dòng nhắc
 * việc đó trên màn, ô SĐT và ô ngày nằm cùng một dòng, chữ hướng dẫn rút gọn.
 */
import {
  ArrowLeft,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock3,
  History,
  LogOut,
  Pencil,
  Phone,
  Repeat2,
  Search,
  ShieldAlert,
  Users,
  X,
} from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { EmptyState, GuestAvatar, SectionTitle, TableCodes } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { PERMISSION_LABEL } from "@/domain/access"
import type { LookupCustomer, LookupHistoryEntry } from "@/domain/models"
import { formatNationalPhone, isPhoneLookupReady, phoneLookupDigits } from "@/domain/phone-shape"
import {
  useBusinessShift,
  useCustomerLookup,
  useCustomerLookupHistory,
  useNow,
  useUnlinkedEntries,
  useUpdateCustomerProfile,
} from "@/hooks/use-data"
import { useMediaQuery } from "@/hooks/use-media"
import { type BusinessDate, businessDateOf, shiftHour, fmtBusinessDate, fmtDayMonth, fmtTime, venueDateString } from "@/lib/time"
import { cn } from "@/lib/utils"
import { ApiError } from "@/services/contracts"
import { foldVietnamese } from "@/lib/text"
import { UnlinkedEntries } from "./unlinked-entries"
import { useCan } from "@/state/session"

/** Giữ bằng `LOOKUP_PAGE_SIZE` của backend. Chỉ dùng cho khung chờ. */
const PAGE_SIZE = 20

/**
 * Hoãn 350 ms trước khi gọi.
 *
 * Mọi màn tìm kiếm khác trong app gọi theo từng ký tự vì nó rẻ. Ở đây không
 * rẻ: mỗi lần gọi ghi một dòng nhật ký cho mỗi khách có số trong kết quả, nên
 * gõ "tung" mà không hoãn sẽ sinh bốn lần ghi cho cùng một người xem.
 */
function useDebounced(value: string, delayMs = 350): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), delayMs)
    return () => clearTimeout(id)
  }, [value, delayMs])
  return settled
}

/**
 * Lỗi tra cứu, nói đúng việc người dùng phải làm.
 *
 * 422 là lỗi từ khoá, không phải lỗi hệ thống, nên hiện nguyên văn thông báo
 * của server (server mới biết 3 số cuối khác 10 số ở đâu). 403 là ranh giới
 * phân quyền và phải nói rõ, nếu không người dùng sẽ gõ lại mãi.
 */
function lookupErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "Tài khoản không có quyền tra cứu khách."
    if (error.status === 404) return "Không tìm thấy khách."
    if (error.status === 422) return error.message
    return error.message
  }
  return "Không gọi được máy chủ. Kiểm tra kết nối rồi thử lại."
}

/**
 * `initialQuery` chỉ để dựng màn với một từ khoá có sẵn (test, và sau này là
 * link sâu từ màn khác). Mặc định rỗng: màn không tự tra khi chưa ai gõ gì.
 */
export default function CustomerLookupPage({
  initialQuery = "",
  initialPhone = "",
}: {
  initialQuery?: string
  initialPhone?: string
}) {
  const allowed = useCan("customer.directory.lookup")
  if (!allowed) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <EmptyState icon={<ShieldAlert />} title="Tài khoản không được tra cứu khách">
          Chức năng này chỉ dành cho Lễ tân và Quản trị. Cần quyền: {PERMISSION_LABEL["customer.directory.lookup"]}.
        </EmptyState>
      </div>
    )
  }
  return <LookupContent initialQuery={initialQuery} initialPhone={initialPhone} />
}

function LookupContent({ initialQuery, initialPhone }: { initialQuery: string; initialPhone: string }) {
  const [typed, setTyped] = useState(initialQuery)
  const [typedPhone, setTypedPhone] = useState(initialPhone)
  const [date, setDate] = useState<BusinessDate | null>(null)
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<number | null>(null)
  const query = useDebounced(typed)
  const wide = useMediaQuery("(min-width: 1024px)")
  // Lấy theo số đang gõ chứ không theo số đã hoãn, để câu nhắc dưới ô hiện và tắt ngay.
  const phoneIncomplete = typedPhone.trim() !== "" && !isPhoneLookupReady(phoneLookupDigits(typedPhone))
  const phone = useDebounced(phoneLookupDigits(typedPhone))
  const phoneReady = phone === "" || isPhoneLookupReady(phone)
  const active = !phoneIncomplete && phoneReady && (query.trim() !== "" || phone !== "" || date !== null)
  const list = useCustomerLookup(query, page, date, phone, active)
  // 27/12/2026: booking và lượt chưa gắn khách là mục riêng, cùng ô tên và ô ngày. Chưa nhập gì thì là ngày kinh doanh này.
  const [section, setSection] = useState<"customers" | "unlinked">("customers")
  const cutoff = shiftHour(useBusinessShift().cutoffLocal)
  const today = businessDateOf(useNow(60_000), cutoff)
  const name = foldVietnamese(query.trim()).length >= 2 ? query.trim() : ""
  const unlinked = useUnlinkedEntries(date ?? (name ? null : today), name)
  const showUnlinked = section === "unlinked"

  // Đổi từ khoá hoặc ngày thì về trang 1 và bỏ khách đang chọn: giữ lại sẽ hiện
  // lịch sử của một người không còn trong danh sách bên cạnh. Chỉnh trong lúc
  // render thay vì trong một effect, nên không có một lần vẽ trung gian.
  const filterKey = `${query}|${phone}|${date ?? ""}`
  const [appliedFilter, setAppliedFilter] = useState(filterKey)
  if (appliedFilter !== filterKey) {
    setAppliedFilter(filterKey)
    setPage(1)
    setPicked(null)
  }

  // Chưa đủ điều kiện tra thì không giữ kết quả của lần tra trước trên màn.
  const data = active ? list.data : undefined
  const items = data?.items ?? []
  const selected = showUnlinked ? null : (picked ?? (wide ? (items[0]?.id ?? null) : null))
  const showList = wide || selected === null
  const showDetail = wide || selected !== null

  return (
    <div className="flex h-full min-h-0">
      {showList ? (
        <aside
          className="flex w-full min-w-0 flex-col border-r lg:w-[400px] lg:shrink-0"
          aria-label="Kết quả tra cứu khách"
        >
          <div className="grid gap-2 border-b p-4">
            {/* Màn này mở từ menu 3 gạch của Lễ tân, nơi không có thanh điều
                hướng nào khác: thiếu nút này thì chỉ còn nút Back của trình
                duyệt để về sơ đồ bàn. */}
            <BackToFloor />
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
                aria-hidden
              />
              <Input
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="Tên khách"
                className="h-11 pr-10 pl-9"
                aria-label="Tra cứu khách theo tên"
                autoComplete="off"
              />
              {typed ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  aria-label="Xoá từ khoá"
                  onClick={() => setTyped("")}
                >
                  <X />
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="relative min-w-0">
                <Phone
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
                  aria-hidden
                />
                <Input
                  type="tel"
                  inputMode="tel"
                  value={typedPhone}
                  onChange={(event) => setTypedPhone(event.target.value)}
                  placeholder="SĐT"
                  className="tnum h-11 pr-9 pl-9"
                  aria-label="Tra cứu khách theo số điện thoại"
                  aria-describedby={phoneIncomplete ? "lookup-phone-hint" : undefined}
                  autoComplete="off"
                />
                {typedPhone ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                    aria-label="Xoá số điện thoại"
                    onClick={() => setTypedPhone("")}
                  >
                    <X />
                  </Button>
                ) : null}
              </div>
              <div className="relative min-w-0">
                <Input
                  type="date"
                  value={date ?? ""}
                  onChange={(event) => setDate(event.target.value ? (event.target.value as BusinessDate) : null)}
                  // Nút xoá nằm đúng chỗ biểu tượng lịch của trình duyệt, nên bấm vào ô là mở lịch.
                  onClick={(event) => {
                    try {
                      event.currentTarget.showPicker()
                    } catch {
                      // Trình duyệt không hỗ trợ: vẫn gõ ngày được.
                    }
                  }}
                  className={cn(
                    "h-11 w-full min-w-0 px-2.5",
                    date && "pr-9 [&::-webkit-calendar-picker-indicator]:hidden",
                  )}
                  aria-label="Lọc khách theo ngày tới hoặc đặt bàn"
                />
                {date ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                    aria-label="Bỏ lọc ngày"
                    onClick={() => setDate(null)}
                  >
                    <X />
                  </Button>
                ) : null}
              </div>
            </div>
            <div role="tablist" aria-label="Mục tra cứu" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
              {(
                [
                  ["customers", "Hồ sơ khách"],
                  ["unlinked", `Chưa gắn khách${unlinked.data ? ` (${unlinked.data.length})` : ""}`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={section === id}
                  onClick={() => setSection(id)}
                  className={cn(
                    "tnum min-h-10 rounded-lg px-2 text-sm font-medium text-tx-2",
                    section === id && "bg-surface-1 text-tx-strong shadow-2xs",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {showUnlinked ? (
              <p className="text-xs text-muted-foreground">
                {date
                  ? `Ngày ${fmtBusinessDate(date, "short")}`
                  : name
                    ? "Mọi ngày, theo tên"
                    : `Ngày kinh doanh ${fmtBusinessDate(today, "short")}`}
              </p>
            ) : phoneIncomplete ? (
              <p id="lookup-phone-hint" role="status" className="text-xs font-medium text-muted-foreground">
                Nhập 3 số cuối hoặc đủ 10 số.
              </p>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 scrollbar-thin overflow-y-auto">
            {showUnlinked ? (
              <UnlinkedEntries
                entries={unlinked.data ?? []}
                loading={unlinked.isPending}
                error={unlinked.error ? lookupErrorMessage(unlinked.error) : null}
              />
            ) : (
            <ResultList
              active={active}
              phoneIncomplete={phoneIncomplete}
              hasPhone={phone !== ""}
              query={query}
              typed={typed}
              list={list}
              items={items}
              selected={selected}
              onPick={setPicked}
            />
            )}
          </div>

          {!showUnlinked && data && data.total > 0 ? (
            <Pager page={data.page} total={data.total} hasMore={data.hasMore} onPage={setPage} />
          ) : null}
        </aside>
      ) : null}

      {showDetail ? (
        <section className="min-w-0 flex-1 scrollbar-thin overflow-y-auto" aria-label="Lịch sử khách">
          {selected === null ? (
            <EmptyState title={showUnlinked ? "Gắn khách ngay tại từng dòng" : "Chọn một khách để xem lịch sử"} icon={<History />} />
          ) : (
            <CustomerHistory id={selected} onBack={wide ? undefined : () => setPicked(null)} />
          )}
        </section>
      ) : null}
    </div>
  )
}

function BackToFloor() {
  const navigate = useNavigate()
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2 h-9 w-fit gap-1.5 px-2 text-muted-foreground"
      onClick={() => navigate("/floor")}
    >
      <ArrowLeft className="size-4" aria-hidden /> Sơ đồ bàn
    </Button>
  )
}

function ResultList({
  active,
  phoneIncomplete,
  hasPhone,
  query,
  typed,
  list,
  items,
  selected,
  onPick,
}: {
  /** Đã đủ điều kiện để tra (có tên, số hợp lệ hoặc ngày). */
  active: boolean
  phoneIncomplete: boolean
  hasPhone: boolean
  query: string
  typed: string
  list: ReturnType<typeof useCustomerLookup>
  items: LookupCustomer[]
  selected: number | null
  onPick: (id: number) => void
}) {
  // Câu nhắc đã hiện ngay dưới ô số, không lặp lại ở đây.
  if (phoneIncomplete) return null
  if (!active) return <EmptyState icon={<Search />} title="Nhập tên, SĐT hoặc chọn ngày" />
  // Từ khoá đã gõ nhưng chưa tới lượt gọi: giữ danh sách cũ, chỉ hiện khung chờ
  // khi thật sự chưa có gì.
  if (list.isLoading || (typed !== query && list.isFetching && items.length === 0)) {
    return (
      <div className="grid gap-2 p-4">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-16" />
        ))}
      </div>
    )
  }
  if (list.error) {
    return (
      <EmptyState icon={<ShieldAlert />} title="Không tra cứu được">
        {lookupErrorMessage(list.error)}
      </EmptyState>
    )
  }
  if (items.length === 0) {
    return (
      <EmptyState icon={<Users />} title="Không tìm thấy khách">
        {query.trim() !== "" && hasPhone ? "Thử xoá bớt một ô." : null}
      </EmptyState>
    )
  }
  return (
    <ul className="divide-y divide-border/70" aria-busy={list.isFetching}>
      {items.map((customer) => (
        <li key={customer.id}>
          <button
            type="button"
            onClick={() => onPick(customer.id)}
            aria-current={selected === customer.id}
            className={cn(
              "relative flex min-h-[72px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-2/70",
              selected === customer.id &&
                "bg-primary-tint before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary",
            )}
          >
            <GuestAvatar name={customer.name} seed={customer.id} size={38} />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[15px] font-medium">{customer.name}</span>
                {customer.isShareholder ? <ShareholderBadge /> : null}
              </span>
              <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <FullPhone value={customer.phoneNumber} />
                {customer.lastVisitAt ? (
                  <span className="tnum inline-flex items-center gap-1 text-subtle">
                    <Clock3 className="size-3" aria-hidden />
                    {fmtDayMonth(venueDateString(customer.lastVisitAt))}
                  </span>
                ) : null}
              </span>
            </span>
            <span
              className="tnum inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted-foreground"
              aria-label={`${customer.visitCount} lượt đến`}
            >
              <Repeat2 className="size-3" aria-hidden />
              <span className="font-medium text-foreground">{customer.visitCount}</span> lượt
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * Số đầy đủ, viết thành dạng dễ đọc tại quầy.
 *
 * Server trả E.164 (`+84901234678`). Lễ tân đọc số cho khách theo dạng nội địa
 * `0901 234 678`, nên hiển thị dạng đó, nhưng `aria-label` và thuộc tính href
 * giữ nguyên số gốc để đọc máy và bấm gọi không bị sai.
 */
function FullPhone({ value }: { value: string | null }) {
  if (!value) {
    return <span className="inline-flex items-center gap-1 text-subtle">Chưa có số</span>
  }
  return (
    <a
      href={`tel:${value}`}
      onClick={(event) => event.stopPropagation()}
      className="tnum inline-flex items-center gap-1 font-medium text-foreground hover:underline"
      aria-label={`Số điện thoại ${value}`}
    >
      <Phone className="size-3 text-subtle" aria-hidden />
      {formatNationalPhone(value)}
    </a>
  )
}

function Pager({
  page,
  total,
  hasMore,
  onPage,
}: {
  page: number
  total: number
  hasMore: boolean
  onPage: (page: number) => void
}) {
  const from = (page - 1) * PAGE_SIZE + 1
  const to = Math.min(page * PAGE_SIZE, total)
  return (
    <div className="flex items-center justify-between gap-2 border-t px-4 py-2.5">
      <p className="tnum text-xs text-muted-foreground">
        {from}–{to} trên {total}
        {total >= 500 ? "+" : ""}
      </p>
      <div className="flex gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          disabled={page <= 1}
          aria-label="Trang trước"
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          disabled={!hasMore}
          aria-label="Trang sau"
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}

function CustomerHistory({ id, onBack }: { id: number; onBack?: () => void }) {
  const detail = useCustomerLookupHistory(id)
  if (detail.error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState icon={<ShieldAlert />} title="Không mở được lịch sử khách">
          {lookupErrorMessage(detail.error)}
        </EmptyState>
      </div>
    )
  }
  if (!detail.data) {
    return (
      <div className="grid gap-3 p-6">
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-40" />
      </div>
    )
  }
  const { customer, history } = detail.data
  return <CustomerHistoryView customer={customer} history={history} onBack={onBack} />
}

function CustomerHistoryView({
  customer,
  history,
  onBack,
}: {
  customer: LookupCustomer
  history: LookupHistoryEntry[]
  onBack?: (() => void) | undefined
}) {
  const canEdit = useCan("customer.profile.update")
  const [editing, setEditing] = useState(false)
  const reservations = history.filter((entry) => entry.kind === "RESERVATION").length
  const visits = history.filter((entry) => entry.kind === "VISIT").length
  return (
    <div className="mx-auto grid max-w-3xl gap-6 p-4 md:p-6">
      {onBack ? (
        <Button variant="ghost" size="sm" className="-ml-2 w-fit" onClick={onBack}>
          <ArrowLeft /> Kết quả tra cứu
        </Button>
      ) : null}

      <header className="flex flex-wrap items-center gap-4">
        <GuestAvatar name={customer.name} seed={customer.id} size={56} />
        <div className="grid min-w-0 flex-1 gap-1.5">
          <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-2xl leading-tight font-bold">
            <span className="truncate">{customer.name}</span>
            {customer.isShareholder ? <ShareholderBadge /> : null}
          </h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <FullPhone value={customer.phoneNumber} />
            <span className="tnum inline-flex items-center gap-1.5">
              <Repeat2 className="size-3.5 text-subtle" aria-hidden /> {customer.visitCount} lượt đến
            </span>
            <span className="text-subtle">#{customer.id}</span>
          </div>
        </div>
        {canEdit && !editing ? (
          <Button variant="outline" size="sm" className="shrink-0 gap-1.5" onClick={() => setEditing(true)}>
            <Pencil className="size-3.5" aria-hidden /> Sửa thông tin
          </Button>
        ) : null}
      </header>

      {editing ? <ProfileEditor key={customer.version} customer={customer} onDone={() => setEditing(false)} /> : null}

      <section className="grid gap-2.5">
        <SectionTitle
          aside={
            <span className="tnum text-xs text-subtle">
              {reservations} đặt · {visits} đến
            </span>
          }
        >
          Lịch sử đặt bàn và đến quán
        </SectionTitle>
        <p className="text-xs text-subtle">
          Mọi ngày trước đó, mới nhất trước. Lượt đặt và lượt đến là hai dòng riêng — một lượt đặt chưa nhận bàn không
          được tính là đã đến.
        </p>
        {history.length === 0 ? (
          <p className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-sm text-subtle">
            <History className="size-4" aria-hidden /> Khách chưa có lượt đặt hay lượt đến nào
          </p>
        ) : (
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border bg-surface-1 shadow-xs">
            {history.map((entry) => (
              <HistoryRow key={`${entry.kind}:${entry.id}`} entry={entry} />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function HistoryRow({ entry }: { entry: LookupHistoryEntry }) {
  const booking = entry.kind === "RESERVATION"
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <DateBlock businessDate={entry.businessDate} />
      <span className="min-w-0 flex-1">
        <span className="tnum flex flex-wrap items-center gap-x-3 text-sm">
          <span>
            {booking ? "Hẹn " : "Vào "}
            {fmtTime(entry.occurredAt)}
          </span>
          {booking ? null : <LeftTime entry={entry} />}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {entry.tables.length > 0 ? (
            <TableCodes codes={entry.tables.map((table) => table.code)} className="[&>span]:text-xs" />
          ) : (
            <span className="text-subtle">Chưa ghi bàn</span>
          )}
        </span>
      </span>
      <KindChip booking={booking} />
    </li>
  )
}

/**
 * Giờ RA quán của một lượt đến. Lượt hệ thống tự đóng lúc hết ca được ghi rõ,
 * vì giờ đó là giờ đóng ca chứ không phải giờ khách thật sự về.
 */
function LeftTime({ entry }: { entry: LookupHistoryEntry }) {
  if (!entry.leftAt) {
    return <span className="text-xs font-medium text-primary">Đang ngồi</span>
  }
  const leftDay = venueDateString(entry.leftAt)
  const sameDay = leftDay === venueDateString(entry.occurredAt)
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      <LogOut className="size-3.5 text-subtle" aria-hidden />
      Ra {fmtTime(entry.leftAt)}
      {sameDay ? null : <span className="text-xs text-subtle">({fmtDayMonth(leftDay)})</span>}
      {entry.leftReason === "BUSINESS_DAY_END" ? <span className="text-xs text-subtle">· tự đóng cuối ca</span> : null}
    </span>
  )
}

/**
 * Hai loại dòng phải phân biệt được chỉ bằng một cái nhìn, và không chỉ bằng
 * màu: chữ "Đặt bàn" / "Đến quán" nằm ngay trong chip.
 */
function KindChip({ booking }: { booking: boolean }) {
  const Icon = booking ? CalendarClock : Users
  return (
    <span
      className="tone inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium"
      style={{ ["--h" as string]: booking ? 265 : 150 }}
    >
      <Icon className="size-3.5" aria-hidden />
      {booking ? "Đặt bàn" : "Đến quán"}
    </span>
  )
}

/** "22/10" trên thứ viết ngắn, để quét theo ngày mà không cần một bảng. */
function DateBlock({ businessDate }: { businessDate: string }) {
  const weekday = fmtBusinessDate(businessDate, "short").split(",")[0]
  return (
    <span className="grid w-11 shrink-0 text-center leading-tight">
      <span className="tnum text-sm font-semibold">{fmtDayMonth(businessDate)}</span>
      <span className="text-[11px] text-subtle">{weekday}</span>
    </span>
  )
}

/** 12/12/2026: nhãn khách cổ đông, cùng ký hiệu 💎 với ô bàn và Xuất text. */
function ShareholderBadge() {
  return (
    <span
      data-testid="shareholder-badge"
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 text-xs font-semibold text-sky-800 dark:text-sky-200"
    >
      <span aria-hidden>💎</span> Cổ đông
    </span>
  )
}

/** SĐT E.164 của server -> dạng Lễ tân gõ (`0901234678`). */
function nationalDigits(e164: string | null): string {
  if (!e164) return ""
  return e164.startsWith("+84") ? `0${e164.slice(3)}` : e164
}

function profileErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "Tài khoản không có quyền sửa hồ sơ khách."
    if (error.code === "CUSTOMER_VERSION_CONFLICT")
      return "Hồ sơ vừa được sửa trên máy khác. Mở lại khách để lấy bản mới."
    return error.message
  }
  return "Không gọi được máy chủ. Kiểm tra kết nối rồi thử lại."
}

/**
 * Yêu cầu 12/12/2026: Lễ tân sửa thông tin khách cũ — tên, SĐT, khách cổ đông. Chỉ sửa HỒ SƠ;
 * tên/SĐT đã ghi trên các booking cũ giữ nguyên như lúc nhập.
 */
function ProfileEditor({ customer, onDone }: { customer: LookupCustomer; onDone: () => void }) {
  const update = useUpdateCustomerProfile()
  // Bật/tắt 💎 là sửa danh sách cổ đông của quán (22/12/2026).
  const canManageShareholders = useCan("booking.shareholder.manage")
  const initialPhone = nationalDigits(customer.phoneNumber)
  const [name, setName] = useState(customer.name === "Khách ẩn danh" ? "" : customer.name)
  const [phone, setPhone] = useState(initialPhone)
  const [shareholder, setShareholder] = useState(customer.isShareholder)
  const [error, setError] = useState<string | null>(null)
  const phoneDigits = phone.replace(/[\s().-]/g, "")
  const phoneChanged = phoneDigits !== initialPhone
  const phoneInvalid = phoneDigits !== "" && !/^0\d{9}$/.test(phoneDigits)
  const empty = name.trim() === "" && phoneDigits === ""

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (phoneInvalid || empty) return
    setError(null)
    try {
      await update.mutateAsync({
        id: customer.id,
        version: customer.version,
        name: name.trim() || null,
        isShareholder: shareholder,
        // Chỉ gửi SĐT khi Lễ tân thật sự đổi số: không đổi thì máy chủ giữ nguyên số cũ.
        ...(phoneChanged ? { phoneNumber: phoneDigits || null } : {}),
      })
      toast.success("Đã lưu thông tin khách")
      onDone()
    } catch (caught) {
      setError(profileErrorMessage(caught))
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-testid="customer-profile-editor"
      className="grid gap-3 rounded-xl border border-border bg-surface-1 p-4 shadow-xs"
      aria-label="Sửa thông tin khách"
    >
      <div className="grid gap-1.5">
        <Label htmlFor="customer-edit-name">Tên khách</Label>
        <Input
          id="customer-edit-name"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          className="h-11"
          autoComplete="off"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="customer-edit-phone">Số điện thoại</Label>
        <Input
          id="customer-edit-phone"
          value={phone}
          inputMode="tel"
          onChange={(event) => setPhone(event.target.value)}
          placeholder="10 số, bắt đầu bằng 0"
          className="tnum h-11"
          autoComplete="off"
          aria-invalid={phoneInvalid}
        />
        {phoneInvalid ? (
          <span role="alert" className="text-xs text-destructive">
            Số điện thoại phải gồm 10 số và bắt đầu bằng 0.
          </span>
        ) : null}
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3">
        <input
          type="checkbox"
          checked={shareholder}
          disabled={!canManageShareholders}
          onChange={(event) => setShareholder(event.target.checked)}
          className="size-4 accent-sky-600"
        />
        <span className="text-sm font-medium">
          <span aria-hidden>💎 </span>Khách cổ đông
        </span>
      </label>
      {empty ? <p className="text-xs text-destructive">Cần ít nhất tên hoặc số điện thoại.</p> : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-subtle">
        Chỉ sửa hồ sơ khách. Tên và số trên các lần đặt bàn cũ giữ nguyên như lúc nhập.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" onClick={onDone} disabled={update.isPending}>
          Hủy
        </Button>
        <Button type="submit" disabled={update.isPending || phoneInvalid || empty}>
          Lưu
        </Button>
      </div>
    </form>
  )
}
