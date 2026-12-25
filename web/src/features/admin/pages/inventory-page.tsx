/**
 * Việc 505 — Tổng kho (`/admin/inventory`): xem gộp tồn của các quán mà tài khoản có quyền.
 *
 * Bảng gộp theo mã hàng do máy chủ tính. Web không tự cộng tổng và không tự ghép hai mã trùng tên. Chi tiết và phần ghi
 * của từng quán nằm ở `inventory-detail.tsx`.
 */
import { RotateCcw, Search, TriangleAlert } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  formatQuantity,
  STOCK_LEVEL_LABEL,
  useInventoryOverview,
  type CombinedInventory,
  type CombinedInventoryRow,
} from "@/features/inventory/inventory-data"
import { RecipePanel } from "@/features/inventory/recipe-panel"
import { VatPanel } from "@/features/inventory/vat-panel"
import { httpClient } from "@/services"
import { useSession } from "@/state/session"
import { InventoryDetailDialog } from "./inventory-detail"
import {
  absentVenueNames,
  categoriesOf,
  filterRows,
  missingTotalReason,
  sameNameGroups,
  venueNameOf,
  type StockFilter,
} from "./inventory-model"
import { useVenueContext } from "./inventory-queries"
import {
  readVenueRecipes,
  readVenueVat,
  saveVenueRecipes,
  saveVenueVat,
  setVenueDeduction,
  type VenueContext,
} from "./inventory-venue-api"
import { Kpi, ReportProblem } from "./reports-page"
import { VarianceView } from "./variance-view"

const NO_FILTER: StockFilter = { search: "", category: "", only: "ALL" }
const FOCUS_OPTIONS: readonly { value: StockFilter["only"]; label: string }[] = [
  { value: "ALL", label: "Tất cả" },
  { value: "LOW", label: "Sắp hết" },
  { value: "VARIANCE", label: "Lệch cần xem" },
  { value: "UNCOUNTED", label: "Chưa đếm" },
]
const AMBER = "border-transparent bg-[var(--adm-tint-amber)] text-[var(--admin-state-soon-ink)]"
const RED = "border-transparent bg-[var(--adm-tint-red)] text-[var(--admin-state-late-ink)]"

const VIEWS = [
  ["STOCK", "Tồn kho"],
  ["VARIANCES", "Lệch kho"],
  ["RECIPES", "Công thức món"],
  ["VAT", "Mức VAT"],
] as const

export default function InventoryPage() {
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("STOCK")
  if (!httpClient) {
    return (
      <section className="adm-card grid max-w-2xl gap-1.5 p-5">
        <h2 className="adm-h2">Chế độ mô phỏng không có dữ liệu kho</h2>
        <p className="adm-body text-[var(--adm-text-muted)]">Tổng kho đọc sổ kho trên máy chủ thật của từng quán.</p>
      </section>
    )
  }
  return (
    <div className="grid min-w-0 gap-4">
      <div role="group" aria-label="Xem" className="flex flex-wrap gap-2">
        {VIEWS.map(([value, label]) => (
          <Button
            key={value}
            type="button"
            variant={view === value ? "default" : "outline"}
            aria-pressed={view === value}
            onClick={() => setView(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      {view === "STOCK" ? <StockOverview /> : null}
      {view === "VARIANCES" ? <VarianceView /> : null}
      {view === "RECIPES" ? (
        <VenueSection key="RECIPES" label="Công thức món">
          {(context, venueId) => (
            <RecipePanel
              key={venueId}
              source={{
                venueId,
                read: () => readVenueRecipes(context, venueId),
                save: (entries) => saveVenueRecipes(context, venueId, entries),
                setDeduction: (input) => setVenueDeduction(context, venueId, input),
              }}
            />
          )}
        </VenueSection>
      ) : null}
      {view === "VAT" ? (
        <VenueSection key="VAT" label="Mức VAT">
          {(context, venueId) => (
            <VatPanel
              // Đổi quán thì bỏ hết dòng đang chọn và số đang gõ.
              key={venueId}
              source={{
                venueId,
                read: () => readVenueVat(context, venueId),
                save: (entries) => saveVenueVat(context, venueId, entries),
              }}
            />
          )}
        </VenueSection>
      ) : null}
    </div>
  )
}

/** Mỗi quán khai riêng, nên phải chọn quán trước; ghi luôn đi vào đúng quán đang chọn. */
function VenueSection({
  label,
  children,
}: {
  label: string
  children: (context: VenueContext, venueId: number) => ReactNode
}) {
  const context = useVenueContext()
  const [chosen, setChosen] = useState<number | null>(null)
  if (!context) return null
  const venueIds = context.hub?.venueIds ?? [context.current.venueId]
  const venueId = chosen ?? context.current.venueId
  return (
    <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-label={`${label} tại ${venueNameOf(venueId)}`}>
      {venueIds.length > 1 ? (
        <div role="group" aria-label="Quán" className="flex flex-wrap gap-2">
          {venueIds.map((id) => (
            <Button
              key={id}
              type="button"
              variant={id === venueId ? "default" : "outline"}
              aria-pressed={id === venueId}
              onClick={() => setChosen(id)}
            >
              {venueNameOf(id)}
            </Button>
          ))}
        </div>
      ) : null}
      {children(context, venueId)}
    </section>
  )
}

function StockOverview() {
  const overview = useInventoryOverview()
  if (overview.isPending) {
    return (
      <div className="grid gap-4" role="status" aria-label="Đang tải Tổng kho">
        <Skeleton className="h-24" />
        <Skeleton className="h-96" />
      </div>
    )
  }
  if (!overview.data) return <ReportProblem error={overview.error} onRetry={() => void overview.refetch()} />
  return (
    <div className="grid min-w-0 gap-4">
      {overview.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-[var(--adm-tint-amber)] p-3">
          <p className="adm-body">Chưa tải lại được. Số đang hiện có thể đã cũ.</p>
          <Button type="button" variant="outline" onClick={() => void overview.refetch()}>
            <RotateCcw aria-hidden /> Thử lại
          </Button>
        </div>
      ) : null}
      <InventoryBody data={overview.data} />
    </div>
  )
}

function InventoryBody({ data }: { data: CombinedInventory }) {
  const [filter, setFilter] = useState<StockFilter>(NO_FILTER)
  const [selected, setSelected] = useState<{ code: string; venueId: number } | null>(null)
  const absent = absentVenueNames(
    data,
    useSession((state) => state.venueIds),
  )
  const categories = useMemo(() => categoriesOf(data.rows), [data.rows])
  const rows = useMemo(() => filterRows(data.rows, filter), [data.rows, filter])
  const selectedRow = selected ? data.rows.find((row) => row.code === selected.code) : undefined
  const change = (patch: Partial<StockFilter>) => setFilter((current) => ({ ...current, ...patch }))

  if (data.venues.length === 0) {
    return <p className="adm-card adm-body p-5">Tài khoản này chưa có quyền xem số lệch kho ở quán nào.</p>
  }
  return (
    <>
      {absent.length > 0 ? (
        <p role="alert" className="adm-body rounded-xl bg-[var(--adm-tint-amber)] p-3">
          <strong>Số dưới đây chưa gồm {absent.join(", ")}.</strong> Phiên đăng nhập ở đó đã hết hoặc tài khoản không có
          quyền xem kho. Hãy đăng xuất rồi đăng nhập lại để xem đủ.
        </p>
      ) : null}
      <dl className="grid gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-3">
        <Kpi
          label="Sắp hết hoặc hết"
          value={String(data.lowCount)}
          sub="cộng theo từng quán"
          alert={data.lowCount > 0}
        />
        <Kpi
          label="Chưa đếm đầu kỳ"
          value={String(data.uncountedCount)}
          sub="chưa có mốc để tính tồn"
          alert={data.uncountedCount > 0}
        />
        <Kpi
          label="Lệch cần xem"
          value={String(data.openVariances)}
          sub="lần đếm khác sổ"
          alert={data.openVariances > 0}
        />
      </dl>
      {data.salesDeducted ? null : (
        <p className="adm-body rounded-xl bg-[var(--adm-tint-blue)] p-3">
          <strong>
            Chưa trừ đủ hàng đã bán ở{" "}
            {data.venues
              .filter((venue) => !venue.salesDeducted)
              .map((venue) => venue.venueName)
              .join(", ")}
            .
          </strong>{" "}
          Số tồn ở đó có thể cao hơn thực tế. Xem thẻ Công thức món.
        </p>
      )}
      <CatalogIssues data={data} />

      {data.rows.length === 0 ? (
        <section className="adm-card grid gap-1.5 p-5">
          <h2 className="adm-h2">Kho chưa có mặt hàng nào</h2>
          <p className="adm-body text-[var(--adm-text-muted)]">Khi thủ kho thêm mặt hàng, chúng sẽ hiện ở đây.</p>
        </section>
      ) : (
        <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-label="Tồn kho theo quán">
          <div className="flex min-w-0 flex-wrap gap-2">
            <div className="relative min-w-0 flex-1 basis-56">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--adm-text-muted)]"
                aria-hidden
              />
              <Input
                type="search"
                aria-label="Tìm theo tên hoặc mã hàng"
                placeholder="Tìm tên hoặc mã hàng"
                value={filter.search}
                onChange={(event) => change({ search: event.target.value })}
                className="h-11 bg-[var(--adm-surface)] pl-9"
              />
            </div>
            <select
              aria-label="Nhóm hàng"
              value={filter.category}
              onChange={(event) => change({ category: event.target.value })}
              className="h-11 max-w-full min-w-0 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm"
            >
              <option value="">Mọi nhóm</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </div>
          <div role="group" aria-label="Lọc theo tình trạng" className="flex flex-wrap gap-2">
            {FOCUS_OPTIONS.map((option) => (
              <Button
                key={option.value}
                type="button"
                variant={filter.only === option.value ? "default" : "outline"}
                aria-pressed={filter.only === option.value}
                onClick={() => change({ only: option.value })}
              >
                {option.label}
              </Button>
            ))}
          </div>
          {rows.length === 0 ? (
            <div className="grid justify-items-start gap-3 py-4">
              <p className="adm-body">Không có mặt hàng nào khớp bộ lọc.</p>
              <Button type="button" variant="outline" onClick={() => setFilter(NO_FILTER)}>
                Bỏ bộ lọc
              </Button>
            </div>
          ) : (
            <StockTable rows={rows} venues={data.venues} onOpen={(code, venueId) => setSelected({ code, venueId })} />
          )}
        </section>
      )}
      {selected && selectedRow ? (
        <InventoryDetailDialog
          row={selectedRow}
          venues={data.venues}
          venueId={selected.venueId}
          onVenueChange={(venueId) => setSelected({ code: selected.code, venueId })}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  )
}

/** Hai loại khai báo lệch nhau giữa các quán. App chỉ nêu ra, không tự gộp. */
function CatalogIssues({ data }: { data: CombinedInventory }) {
  const conflicts = data.rows.filter((row) => row.unitConflict)
  const groups = sameNameGroups(data)
  if (conflicts.length === 0 && groups.length === 0) return null
  return (
    <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-stock-issues">
      <h2 id="adm-stock-issues" className="adm-h3 flex items-center gap-2">
        <TriangleAlert className="size-4 shrink-0 text-[var(--adm-state-soon)]" aria-hidden />
        Danh mục cần sửa cho khớp
      </h2>
      {conflicts.length > 0 ? (
        <div className="grid gap-1">
          <p className="adm-label">Cùng mã nhưng khác dung tích</p>
          <p className="adm-supporting">Chưa cộng tổng các mặt hàng này. Mở từng quán để so dung tích.</p>
          <ul className="adm-body list-disc pl-5 break-words">
            {conflicts.map((row) => (
              <li key={row.code}>
                {row.name} ({row.code})
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {groups.length > 0 ? (
        <div className="grid gap-1">
          <p className="adm-label">Trùng tên nhưng khác mã</p>
          <p className="adm-supporting">Nếu là cùng một mặt hàng, hãy sửa về một mã để được cộng chung.</p>
          <ul className="adm-body list-disc pl-5 break-words">
            {groups.map((group) => (
              <li key={group.codes.map((item) => item.code).join("|")}>
                {group.name}: {group.codes.map((item) => `${item.code} (${item.venueNames.join(", ")})`).join(" · ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

function StockTable({
  rows,
  venues,
  onOpen,
}: {
  rows: CombinedInventoryRow[]
  venues: CombinedInventory["venues"]
  onOpen: (code: string, venueId: number) => void
}) {
  return (
    // Bảng tự cuộn ngang trong khung này, nên trang không bị tràn trên điện thoại. Cột tên đứng yên khi cuộn.
    <div className="min-w-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="sticky left-0 z-10 bg-[var(--adm-surface-sunken)]">Mặt hàng</TableHead>
            {venues.map((venue) => (
              <TableHead key={venue.venueId} className="text-right">
                {venue.venueName}
              </TableHead>
            ))}
            <TableHead className="text-right">Tổng</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const missing = missingTotalReason(row)
            return (
              <TableRow key={row.code}>
                <TableCell className="sticky left-0 z-10 w-36 max-w-36 bg-[var(--adm-surface)] whitespace-normal sm:w-64 sm:max-w-64">
                  <button
                    type="button"
                    className="min-h-11 w-full rounded text-left font-semibold break-words text-[var(--adm-action-active)] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--adm-action)]"
                    onClick={() => onOpen(row.code, row.venues[0].venueId)}
                  >
                    {row.name}
                  </button>
                  <span className="adm-caption block break-words">
                    {row.code} · {row.category}
                  </span>
                </TableCell>
                {venues.map((venue) => (
                  <TableCell key={venue.venueId} className="text-right">
                    <StockCell row={row} venue={venue} onOpen={onOpen} />
                  </TableCell>
                ))}
                <TableCell className="text-right font-semibold tabular-nums">
                  {row.total === null ? (
                    <span className="adm-caption">{missing}</span>
                  ) : (
                    `${formatQuantity(row.total)} ${row.unitName.toLowerCase()}`
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function StockCell({
  row,
  venue,
  onOpen,
}: {
  row: CombinedInventoryRow
  venue: CombinedInventory["venues"][number]
  onOpen: (code: string, venueId: number) => void
}) {
  const cell = row.venues.find((candidate) => candidate.venueId === venue.venueId)
  if (!cell) return <span aria-label={`${venue.venueName} không có mặt hàng này`}>—</span>
  return (
    <button
      type="button"
      className="inline-grid min-h-11 min-w-11 content-center justify-items-end gap-1 rounded px-1 tabular-nums hover:bg-[var(--adm-surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--adm-action)]"
      onClick={() => onOpen(row.code, venue.venueId)}
    >
      <span className="sr-only">
        Xem {row.name} tại {venue.venueName}:
      </span>
      {cell.estimate === null ? (
        <span className="adm-caption">{STOCK_LEVEL_LABEL.UNKNOWN}</span>
      ) : (
        <span className="font-medium">{formatQuantity(cell.estimate)}</span>
      )}
      {cell.level === "LOW" || cell.level === "OUT" ? (
        <Badge className={cell.level === "OUT" ? RED : AMBER}>{STOCK_LEVEL_LABEL[cell.level]}</Badge>
      ) : null}
      {cell.openVariances > 0 ? <Badge className={AMBER}>{cell.openVariances} lệch cần xem</Badge> : null}
    </button>
  )
}
