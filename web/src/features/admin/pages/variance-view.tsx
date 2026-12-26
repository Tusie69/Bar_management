/**
 * Việc 505, đợt 2 — thẻ Lệch kho: lần đếm khác sổ của các quán, tiền lệch lớn nhất đứng đầu.
 *
 * Đây là danh sách chỗ cần hỏi lại, không kết luận về người. Bấm một dòng thì mở chi tiết mặt hàng, nơi có phiếu, món đã
 * bán và nút đánh dấu đã xem.
 */
import { useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  formatQuantity,
  useStockVariances,
  type StockVariance,
  type StockVarianceList,
  type VarianceStatus,
} from "@/features/inventory/inventory-data"
import { useSession } from "@/state/session"
import { fmtAuditTime } from "../audit-format"
import { InventoryDetailDialog } from "./inventory-detail"
import { absentVenueNames, signedQuantity } from "./inventory-model"
import { money } from "./reports-model"
import { Kpi, ReportProblem } from "./reports-page"
import { amountOf, filterVariances, varianceTotals, type VarianceFocus } from "./variance-model"

const PERIODS = [7, 30, 90] as const
const FOCUS: readonly [VarianceFocus, string][] = [
  ["OPEN", "Cần xem"],
  ["INCONCLUSIVE", "Chưa kết luận được"],
  ["REVIEWED", "Đã xem"],
  ["ALL", "Tất cả"],
]
const STATUS_LABEL: Readonly<Record<VarianceStatus, string>> = {
  OPEN: "Cần xem",
  REVIEWED: "Đã xem",
  INCONCLUSIVE: "Chưa kết luận được",
  SMALL: "Lệch nhỏ",
}
const AMBER = "border-transparent bg-[var(--adm-tint-amber)] text-[var(--admin-state-soon-ink)]"
const PAGE = 50

export function VarianceView() {
  const [days, setDays] = useState<number>(30)
  const query = useStockVariances(days)
  return (
    <div className="grid min-w-0 gap-4">
      <div role="group" aria-label="Khoảng thời gian" className="flex flex-wrap gap-2">
        {PERIODS.map((value) => (
          <Button
            key={value}
            type="button"
            variant={days === value ? "default" : "outline"}
            aria-pressed={days === value}
            onClick={() => setDays(value)}
          >
            {value} ngày
          </Button>
        ))}
      </div>
      {query.isPending ? (
        <div className="grid gap-4" role="status" aria-label="Đang tải số lệch kho">
          <Skeleton className="h-24" />
          <Skeleton className="h-72" />
        </div>
      ) : query.data ? (
        <>
          {query.isError ? (
            <p role="alert" className="adm-body rounded-xl bg-[var(--adm-tint-amber)] p-3">
              Chưa tải lại được. Số đang hiện có thể đã cũ.
            </p>
          ) : null}
          <VarianceBody key={days} data={query.data} />
        </>
      ) : (
        <ReportProblem error={query.error} onRetry={() => void query.refetch()} />
      )}
    </div>
  )
}

function VarianceBody({ data }: { data: StockVarianceList }) {
  const [focus, setFocus] = useState<VarianceFocus>("OPEN")
  const [venueId, setVenueId] = useState<number | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<StockVariance | null>(null)
  const absent = absentVenueNames(
    data,
    useSession((state) => state.venueIds),
  )
  const venues = data.venues.filter((venue) => venueId === null || venue.venueId === venueId)
  const totals = varianceTotals(filterVariances(data.rows, "OPEN", venueId))
  const shown = filterVariances(data.rows, focus, venueId)
  const unpriced = shown.filter((row) => amountOf(row) === null).length
  const older = venues.reduce((sum, venue) => sum + venue.olderOpen, 0)
  const notDeducted = venues.filter((venue) => !venue.salesDeducted).map((venue) => venue.venueName)

  if (data.venues.length === 0) {
    return <p className="adm-card adm-body p-5">Tài khoản này chưa có quyền xem số lệch kho ở quán nào.</p>
  }
  return (
    <>
      {absent.length > 0 ? (
        <p role="alert" className="adm-body rounded-xl bg-[var(--adm-tint-amber)] p-3">
          <strong>Danh sách dưới đây chưa gồm {absent.join(", ")}.</strong> Hãy đăng xuất rồi đăng nhập lại để xem đủ.
        </p>
      ) : null}
      {data.venues.length > 1 ? (
        <div role="group" aria-label="Quán" className="flex flex-wrap gap-2">
          {[{ venueId: null, venueName: "Mọi quán" }, ...data.venues].map((venue) => (
            <Button
              key={venue.venueId ?? "all"}
              type="button"
              variant={venueId === venue.venueId ? "default" : "outline"}
              aria-pressed={venueId === venue.venueId}
              onClick={() => {
                setVenueId(venue.venueId)
                setLimit(PAGE)
              }}
            >
              {venue.venueName}
            </Button>
          ))}
        </div>
      ) : null}
      <dl className="grid gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-2">
        <Kpi
          label="Đếm thiếu, cần xem"
          value={money(totals.shortVnd)}
          sub={`${totals.shortCount} lần đếm`}
          alert={totals.shortCount > 0}
        />
        <Kpi
          label="Đếm thừa, cần xem"
          value={money(totals.overVnd)}
          sub={`${totals.overCount} lần đếm`}
          alert={totals.overCount > 0}
        />
      </dl>
      <p className="adm-supporting">
        Tiền ước theo giá nhập gần nhất, trước VAT.
        {totals.unpriced ? ` ${totals.unpriced} lần cần xem chưa có giá nhập nên chưa cộng vào hai số trên.` : ""}
        {older ? ` Còn ${older} lần cần xem cũ hơn ${data.days} ngày.` : ""}
      </p>
      {notDeducted.length ? (
        <p className="adm-body rounded-xl bg-[var(--adm-tint-blue)] p-3">
          <strong>Chưa trừ đủ hàng đã bán ở {notDeducted.join(", ")}.</strong> Đếm thiếu ở đó có thể chỉ là hàng đã bán,
          nên được xếp vào “Chưa kết luận được”.
        </p>
      ) : null}
      <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-label="Các lần đếm lệch">
        <div role="group" aria-label="Lọc theo tình trạng" className="flex flex-wrap gap-2">
          {FOCUS.map(([value, label]) => (
            <Button
              key={value}
              type="button"
              variant={focus === value ? "default" : "outline"}
              aria-pressed={focus === value}
              onClick={() => {
                setFocus(value)
                setLimit(PAGE)
              }}
            >
              {label} ({filterVariances(data.rows, value, venueId).length})
            </Button>
          ))}
        </div>
        {shown.length === 0 ? (
          <p className="adm-body py-4 text-[var(--adm-text-muted)]">
            {focus === "OPEN"
              ? `Không có lần đếm nào cần xem trong ${data.days} ngày qua.`
              : `Không có lần đếm nào thuộc nhóm này trong ${data.days} ngày qua.`}
          </p>
        ) : (
          <ul className="divide-y divide-[var(--adm-border)]">
            {shown.slice(0, limit).map((row) => (
              <li key={`${row.venueId}-${row.lineId}`}>
                <VarianceRow
                  row={row}
                  venueName={
                    data.venues.length > 1
                      ? data.venues.find((venue) => venue.venueId === row.venueId)?.venueName
                      : undefined
                  }
                  onOpen={() => setSelected(row)}
                />
              </li>
            ))}
          </ul>
        )}
        {unpriced ? (
          <p className="adm-supporting">{unpriced} dòng chưa có giá nhập được xếp cuối, theo số lượng.</p>
        ) : null}
        {shown.length > limit ? (
          <Button
            type="button"
            variant="outline"
            className="justify-self-start"
            onClick={() => setLimit((value) => value + PAGE)}
          >
            Xem thêm {Math.min(PAGE, shown.length - limit)} dòng
          </Button>
        ) : null}
      </section>
      {selected ? (
        <InventoryDetailDialog
          row={{
            code: selected.code,
            name: selected.name,
            category: selected.category,
            unitName: selected.unitName,
            venues: [
              {
                venueId: selected.venueId,
                itemId: selected.itemId,
                estimate: null,
                level: "UNKNOWN",
                openVariances: 0,
              },
            ],
            total: null,
            unitConflict: false,
          }}
          venues={data.venues.filter((venue) => venue.venueId === selected.venueId)}
          venueId={selected.venueId}
          onVenueChange={() => undefined}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  )
}

function VarianceRow({ row, venueName, onOpen }: { row: StockVariance; venueName?: string; onOpen: () => void }) {
  const amount = amountOf(row)
  const unit = row.unitName.toLowerCase()
  return (
    <button
      type="button"
      className="flex min-h-14 w-full min-w-0 items-start justify-between gap-3 rounded px-1 py-3 text-left hover:bg-[var(--adm-surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--adm-action)]"
      onClick={onOpen}
    >
      <span className="grid min-w-0 gap-1">
        <span className="font-semibold break-words text-[var(--adm-action-active)]">
          {row.name}
          {row.isActive ? "" : " (đã ẩn)"}
        </span>
        <span className="adm-caption break-words">
          {venueName ? `${venueName} · ` : ""}đếm {fmtAuditTime(row.countedAt)} · {row.countedBy}
        </span>
        <span className="adm-supporting tabular-nums">
          Đáng lẽ còn {formatQuantity(row.expected)}, đếm được {formatQuantity(row.counted)} {unit}
        </span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-1 tabular-nums">
        <span className="font-semibold">
          {amount === null ? "Chưa có giá" : `${row.variance < 0 ? "−" : "+"}${money(Math.abs(amount))}`}
        </span>
        <span className="adm-supporting">
          {signedQuantity(row.variance)} {unit}
        </span>
        <Badge variant={row.status === "OPEN" ? "default" : "outline"} className={row.status === "OPEN" ? AMBER : ""}>
          {STATUS_LABEL[row.status]}
        </Badge>
      </span>
    </button>
  )
}
