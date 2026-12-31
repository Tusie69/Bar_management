/**
 * Admin · 02 Báo cáo kinh doanh (`/admin/reports`).
 *
 * Nguồn là `GET /reports/business`, tức bảng `bills` thật. Lý do hoãn màn này
 * trước đây ("đợt 2, chưa có dữ liệu tiền") đã hết hiệu lực từ migration 0048.
 *
 * Doanh thu ở đây CHỈ gồm bill đã thu. Tiền của bill đã chốt mà chưa thu nằm ở
 * ô "Chưa thu" riêng, không cộng vào doanh thu — gộp hai thứ đó là cách một
 * báo cáo nói quán lãi trong khi tiền còn nằm ở bàn khách.
 */
import { ChartColumn, PlugZap, RotateCcw, TriangleAlert } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link } from "react-router"
import { BarChart } from "@/components/bar-chart"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hub, venues } from "@/config/admin-hub"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import {
  ASIAN_COUNTRY_KEYS,
  ASIAN_COUNTRY_LABEL,
  GUEST_MIX_KEYS,
  GUEST_MIX_LABEL,
  type AsianCountries,
  type GuestMixKey,
  type GuestMixTotals,
} from "@/domain/guest-mix"
import { useSession } from "@/state/session"
import { useBusinessDate } from "@/hooks/use-data"
import { fmtDayMonth } from "@/lib/time"
import { api } from "@/services"
import { isNotSupported, type BusinessReportView } from "@/services/contracts"
import { formatCompactVnd } from "@/services/payment"
import { ItemsSoldSection } from "./items-sold-section"
import {
  axisMoney,
  chartLabelEvery,
  count,
  money,
  moneyOrDash,
  percent,
  rangeOf,
  rangeProblem,
  rangeTitle,
  REPORT_RANGES,
  type ReportDateRange,
  type ReportRangeKey,
} from "./reports-model"

export default function AdminReportsPage() {
  const today = useBusinessDate()
  const [rangeKey, setRangeKey] = useState<ReportRangeKey>("7")
  /** Khoảng tự chọn; `null` khi đang dùng một nút có sẵn. */
  const [custom, setCustom] = useState<ReportDateRange | null>(null)
  const range = useMemo(() => custom ?? rangeOf(rangeKey, today), [custom, rangeKey, today])
  const problem = rangeProblem(range, today)

  const venueIds = useSession((state) => state.venueIds)
  const [all, setAll] = useState(false)
  const canCombine = hub && venues.every((venue) => venueIds.includes(venue.id))
  const report = useQuery({
    queryKey: ["admin", "business-report", all, range.from, range.to],
    queryFn: async () => {
      const data = await api.getBusinessReport({ ...range, all })
      if (all && !venues.every((venue) => data.byVenue?.some((row) => row.venueId === venue.id))) {
        throw new Error("Chưa nhận đủ báo cáo của ba quán.")
      }
      return data
    },
    enabled: problem === null,
    retry: false,
  })

  return (
    <div className="grid min-w-0 gap-4">
      {hub && canCombine && (
        <div role="group" aria-label="Phạm vi báo cáo" className="flex gap-2">
          <Button variant={all ? "outline" : "default"} aria-pressed={!all} onClick={() => setAll(false)}>
            {hub.name}
          </Button>
          <Button variant={all ? "default" : "outline"} aria-pressed={all} onClick={() => setAll(true)}>
            Tổng hợp 3 quán
          </Button>
        </div>
      )}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-0.5">
          <h2 className="adm-h2">{problem ? "Chọn khoảng ngày" : rangeTitle(range, today)}</h2>
          <p className="adm-supporting">Tính theo ngày kinh doanh, không theo ngày dương lịch.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Khoảng thời gian">
          <DateField
            id="adm-report-from"
            label="Từ ngày"
            value={range.from}
            max={today}
            invalid={problem !== null}
            onChange={(from) => setCustom({ ...range, from })}
          />
          <DateField
            id="adm-report-to"
            label="Đến ngày"
            value={range.to}
            max={today}
            invalid={problem !== null}
            onChange={(to) => setCustom({ ...range, to })}
          />
          {REPORT_RANGES.map((option) => {
            const selected = custom === null && option.key === rangeKey
            return (
              <Button
                key={option.key}
                type="button"
                variant="outline"
                aria-pressed={selected}
                onClick={() => {
                  setCustom(null)
                  setRangeKey(option.key)
                }}
                className={
                  selected
                    ? "border-[var(--adm-action)] bg-[var(--adm-tint-blue)] text-[var(--adm-action-active)] hover:bg-[var(--adm-tint-blue-hover)]"
                    : "bg-[var(--adm-surface)]"
                }
              >
                {option.label}
              </Button>
            )
          })}
        </div>
      </header>

      {problem ? (
        <p
          id="adm-report-range-problem"
          role="status"
          className="adm-card adm-body p-4 text-[var(--adm-text-muted)] sm:p-5"
        >
          {problem}
        </p>
      ) : report.isPending ? (
        <ReportSkeleton />
      ) : report.isError ? (
        <ReportProblem error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <ReportBody report={report.data} all={all} />
      )}
    </div>
  )
}

/** Chưa có số nào vì đêm lấy số iPOS chưa có file; khác với bán được 0đ. */
const noRevenueYet = ({ revenueVnd, paidBills, ipos }: BusinessReportView["totals"]) =>
  !revenueVnd && !paidBills && Boolean(ipos?.missingNights || ipos?.pendingNights)

/** Doanh thu có phần của iPOS, hoặc còn thiếu: nói ra trước khi người xem đọc con số. */
function IposNotice({ ipos, combined }: { ipos: BusinessReportView["totals"]["ipos"]; combined: boolean }) {
  if (!ipos) return null
  const warnings = [
    ipos.missingNights ? `Còn ${count(ipos.missingNights)} đêm chưa có file iPOS, doanh thu đang thiếu.` : null,
    ipos.ignoredAppBills ? `App có ${count(ipos.ignoredAppBills)} bill, chưa tính vào doanh thu.` : null,
  ].filter((text) => text !== null)
  if (!ipos.bills && !warnings.length && !ipos.pendingNights) return null
  return (
    <section className="adm-card grid gap-1 p-4" aria-label="Số iPOS trong báo cáo">
      {ipos.bills ? (
        <p className="adm-body">{`Gồm ${money(ipos.revenueVnd)} từ iPOS, ${count(ipos.bills)} bill.`}</p>
      ) : null}
      {ipos.pendingNights ? (
        <p className="adm-body">Đêm mới nhất lấy số iPOS, nhập được file từ 15:00 hôm sau.</p>
      ) : null}
      {warnings.map((text) => (
        <p key={text} className="adm-body flex items-start gap-2 font-medium">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--adm-state-late)]" aria-hidden />
          {text}
        </p>
      ))}
      {warnings.length && !combined ? (
        <Link to="/admin/ipos" className="adm-body w-fit font-semibold text-[var(--adm-action)] underline">
          Mở Đối chiếu iPOS
        </Link>
      ) : null}
    </section>
  )
}

function DateField({
  id,
  label,
  value,
  max,
  invalid,
  onChange,
}: {
  id: string
  label: string
  value: string
  max: string
  invalid: boolean
  onChange: (value: string) => void
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="adm-label">
        {label}
      </Label>
      <Input
        id={id}
        type="date"
        value={value}
        max={max}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "adm-report-range-problem" : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-[10rem] bg-[var(--adm-surface)] tabular-nums"
      />
    </div>
  )
}

function ReportBody({ report, all }: { report: BusinessReportView; all: boolean }) {
  const guestMixEnabled = useGuestMixEnabled()
  const { totals, byDate, bySource } = report
  const multiDay = byDate.length > 1

  return (
    <>
      <IposNotice ipos={totals.ipos} combined={report.byVenue !== undefined} />
      {report.byVenue && (
        <section className="adm-card min-w-0 overflow-x-auto p-4">
          <h3 className="adm-h3 mb-2">So sánh 3 quán</h3>
          <Table>
            <TableHeader>
              <TableRow>
                {["Quán", "Đã thu", "Chưa thu", "Bill đã thu", "Khách"].map((label, i) => (
                  <TableHead key={label} className={i ? "text-right" : ""}>
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.byVenue.map(({ venueId, totals: row }) => (
                <TableRow key={venueId}>
                  <TableCell className="font-semibold">{venues.find((venue) => venue.id === venueId)?.name}</TableCell>
                  <TableCell className="text-right">{noRevenueYet(row) ? "—" : money(row.revenueVnd)}</TableCell>
                  <TableCell className="text-right">{money(row.outstandingVnd)}</TableCell>
                  <TableCell className="text-right">{count(row.paidBills)}</TableCell>
                  <TableCell className="text-right">{count(row.guests)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
      <dl
        data-adm-reveal
        className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] md:grid-cols-4"
      >
        <Kpi
          label="Doanh thu đã thu"
          value={noRevenueYet(totals) ? "—" : money(totals.revenueVnd)}
          sub={noRevenueYet(totals) ? "chưa có số iPOS" : `${count(totals.paidBills)} bill`}
        />
        <Kpi label="Bill trung bình" value={moneyOrDash(totals.averageBillVnd)} sub="trên mỗi bill đã thu" />
        <Kpi
          label="Chi tiêu / khách"
          value={moneyOrDash(totals.revenuePerGuestVnd)}
          sub={
            totals.spendBasis && totals.spendBasis.guests !== totals.guests
              ? `tính trên ${count(totals.spendBasis.guests)} khách của đêm có doanh thu`
              : `${count(totals.guests)} khách`
          }
        />
        <Kpi
          label="Chưa thu"
          value={money(totals.outstandingVnd)}
          sub={`${count(totals.outstandingBills)} bill đã chốt`}
          alert={totals.outstandingBills > 0}
        />
        <Kpi label="Lượt ghé" value={count(totals.visits)} sub="đoàn khách đã ngồi" />
        <Kpi label="Tổng khách" value={count(totals.guests)} sub="số khách thực tế" />
        <Kpi label="Lượt sử dụng bàn" value={count(totals.tableTurns)} sub="cặp (lượt ghé, bàn)" />
        <Kpi label="Thuế VAT" value={money(totals.vatVnd)} sub={`chưa thuế ${money(totals.subtotalVnd)}`} />
      </dl>

      {report.byVenue || guestMixEnabled ? <GuestMixSection totals={totals.guestMix} byDate={byDate} /> : null}

      <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-report-chart">
        <div className="grid gap-1">
          <h3 id="adm-report-chart" className="adm-h3 flex items-center gap-2">
            <ChartColumn className="size-4 text-[var(--adm-text-muted)]" aria-hidden />
            Doanh thu theo ngày
          </h3>
          <p className="adm-supporting">Ngày không có bill nào đã thu vẫn hiện một cột 0.</p>
        </div>
        {totals.revenueVnd === 0 ? (
          <p className="adm-body text-[var(--adm-text-muted)]">
            {noRevenueYet(totals) ? "Chưa có số iPOS trong khoảng này." : "Chưa có bill nào được thu trong khoảng này."}
          </p>
        ) : (
          <BarChart
            ariaLabel="Doanh thu đã thu theo ngày kinh doanh"
            series={["Doanh thu"]}
            data={byDate.map((point) => ({
              key: point.businessDate,
              label: `${fmtDayMonth(point.businessDate)}${point.gap ? " thiếu" : point.source === "IPOS" ? " iPOS" : ""}`,
              axisLabel: fmtDayMonth(point.businessDate),
              values: [point.revenueVnd],
            }))}
            labelEvery={chartLabelEvery(byDate.length)}
            height={160}
            unit="đ"
            formatTick={axisMoney}
            axisWidth={46}
          />
        )}
        {multiDay ? (
          <p className="adm-caption">
            Cao nhất {formatCompactVnd(Math.max(...byDate.map((point) => point.revenueVnd)))} · thấp nhất{" "}
            {formatCompactVnd(Math.min(...byDate.map((point) => point.revenueVnd)))}
          </p>
        ) : null}
      </section>

      <ItemsSoldSection range={report.range} all={all} />

      <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-report-sources">
        <div className="grid gap-1">
          <h3 id="adm-report-sources" className="adm-h3">
            Chất lượng từng nguồn đặt
          </h3>
          <p className="adm-supporting">
            Tỷ lệ tới tính trên số booking chưa hủy. Khách tự hủy không nói lên chất lượng của nguồn, nên nó nằm ngoài
            mẫu số.
          </p>
        </div>
        {bySource.length === 0 ? (
          <p className="adm-body text-[var(--adm-text-muted)]">Chưa có booking nào trong khoảng này.</p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nguồn</TableHead>
                  <TableHead className="text-right">Booking</TableHead>
                  <TableHead className="text-right">Đã tới</TableHead>
                  <TableHead className="text-right">Không tới</TableHead>
                  <TableHead className="text-right">Đã hủy</TableHead>
                  <TableHead className="text-right">Tỷ lệ tới</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bySource.map((row) => (
                  <TableRow key={row.code}>
                    <TableCell className="font-medium">{row.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(row.booked)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(row.checkedIn)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(row.noShow)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(row.cancelled)}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{percent(row.arrivalRate)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <p className="adm-supporting">
        Doanh thu chỉ gồm bill ở trạng thái đã thu. Bill bị bỏ và bản cũ của bill đã chốt lại không được cộng vào.
        {totals.ipos?.bills ? " Đêm còn bán trên iPOS lấy đúng số iPOS đã thu, gồm phí dịch vụ." : null}
      </p>
    </>
  )
}

/** "Trung 2, Hàn 1, Chưa tách nước 3"; khách Á luôn cộng đủ. */
const asianText = (countries: AsianCountries): string =>
  ASIAN_COUNTRY_KEYS.filter((key) => countries[key] > 0)
    .map((key) => `${ASIAN_COUNTRY_LABEL[key]} ${count(countries[key])}`)
    .join(", ")

const GUEST_MIX_COLUMNS: readonly { key: GuestMixKey | "unclassified"; label: string }[] = [
  ...GUEST_MIX_KEYS.map((key) => ({ key, label: GUEST_MIX_LABEL[key] })),
  { key: "unclassified", label: "Chưa phân loại" },
]

function GuestMixSection({ totals, byDate }: { totals: GuestMixTotals; byDate: BusinessReportView["byDate"] }) {
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-report-guest-mix">
      <div className="grid gap-1">
        <h3 id="adm-report-guest-mix" className="adm-h3">
          Khách theo quốc tịch
        </h3>
        <p className="adm-supporting">
          NNN Á gồm các nước châu Á và khách Á chưa tách nước. Chưa rõ là khách NNN chưa biết nhóm. Chưa phân loại là
          lượt chỉ có tổng số khách.
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-3 lg:grid-cols-6">
        {GUEST_MIX_COLUMNS.map(({ key, label }) => (
          <Kpi key={key} label={label} value={count(totals[key])} />
        ))}
      </dl>
      {totals.asian > 0 ? (
        <p className="adm-body tabular-nums" data-testid="adm-asian-countries">
          <span className="font-medium">NNN Á theo nước:</span> {asianText(totals.asianCountries)}
        </p>
      ) : null}
      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ngày</TableHead>
              {GUEST_MIX_COLUMNS.map(({ key, label }) => (
                <TableHead key={key} className="text-right">
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {byDate.map((day) => (
              <TableRow key={day.businessDate}>
                <TableCell className="font-medium tabular-nums">{fmtDayMonth(day.businessDate)}</TableCell>
                {GUEST_MIX_COLUMNS.map(({ key }) => (
                  <TableCell key={key} className="text-right tabular-nums">
                    {count(day.guestMix[key])}
                    {key === "asian" && day.guestMix.asian > 0 ? (
                      <span className="adm-supporting block whitespace-nowrap">
                        {asianText(day.guestMix.asianCountries)}
                      </span>
                    ) : null}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ */

export function Kpi({ label, value, sub, alert }: { label: string; value: string; sub?: string; alert?: boolean }) {
  return (
    <div className="@container grid min-w-0 content-start gap-1 bg-[var(--adm-surface)] px-4 py-3.5">
      <dt className="adm-kpi-label">{label}</dt>
      <dd className="grid gap-0.5">
        <span
          className={`adm-kpi-value whitespace-nowrap tabular-nums ${alert ? "text-[var(--admin-state-soon-ink)]" : ""}`}
          // Số dài thì thu chữ theo bề rộng ô (một ký tự rộng tối đa khoảng 0,66em), không để mất chữ số cuối.
          style={{ fontSize: `min(var(--type-kpi-value-size), ${(100 / (value.length * 0.66)).toFixed(2)}cqi)` }}
        >
          {value}
        </span>
        {sub ? <span className="adm-caption">{sub}</span> : null}
      </dd>
    </div>
  )
}

/**
 * Lỗi 501 không phải một sự cố: nó là câu trả lời đúng của chế độ mô phỏng,
 * nơi không có bảng hóa đơn nào. Hiện nó như một sự cố sẽ khiến người xem
 * prototype tưởng hệ thống hỏng.
 */
export function ReportProblem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (isNotSupported(error)) {
    return (
      <section data-adm-reveal className="adm-card grid max-w-2xl gap-4 p-5" aria-labelledby="adm-report-unsupported">
        <span className="grid size-11 place-items-center rounded-xl border border-[var(--adm-action)]/20 bg-[var(--adm-tint-blue)]">
          <PlugZap className="size-5 text-[var(--adm-action)]" aria-hidden />
        </span>
        <div className="grid gap-1.5">
          <h3 id="adm-report-unsupported" className="adm-h2">
            Chế độ mô phỏng không có dữ liệu hóa đơn
          </h3>
          <p className="adm-body text-[var(--adm-text-muted)]">
            Báo cáo và đối soát đọc thẳng từ bảng hóa đơn và giao dịch thanh toán của máy chủ. Bản demo trong trình
            duyệt không giữ tiền, nên màn này chỉ có số liệu khi chạy với API thật.
          </p>
        </div>
      </section>
    )
  }
  return (
    <section data-adm-reveal className="adm-card grid max-w-xl gap-3 p-5" aria-labelledby="adm-report-error">
      <TriangleAlert className="size-8 text-[var(--adm-state-late)]" aria-hidden />
      <h3 id="adm-report-error" className="adm-h2">
        Không đọc được số liệu
      </h3>
      <p className="adm-body text-[var(--adm-text-muted)]">
        {error instanceof Error ? error.message : "Máy chủ không trả về báo cáo."}
      </p>
      <div>
        <Button type="button" variant="outline" onClick={onRetry}>
          <RotateCcw className="size-4" aria-hidden /> Thử lại
        </Button>
      </div>
    </section>
  )
}

function ReportSkeleton() {
  return (
    <div className="grid gap-4" role="status" aria-label="Đang tải báo cáo kinh doanh">
      <Skeleton className="h-36" />
      <Skeleton className="h-56" />
      <Skeleton className="h-48" />
    </div>
  )
}
