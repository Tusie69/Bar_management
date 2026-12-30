/**
 * Q47, Q48 — khu Kế toán (/ketoan): xem và xuất doanh thu, bill, đối soát, phiếu nhập kho của quán mình.
 *
 * Không có nút ghi nào, trừ thẻ VAT khi Admin đã tích quyền khai VAT cho đúng người này.
 */
import type { UseQueryResult } from "@tanstack/react-query"
import { Calculator, Download, LogOut } from "lucide-react"
import { Fragment, useId, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { venues } from "@/config/admin-hub"
import { formatQuantity } from "@/features/inventory/inventory-data"
import { CARD, momentText } from "@/features/inventory/keeper-format"
import { LoadGate, Notice } from "@/features/inventory/keeper-ui"
import { CurrentVenueVat } from "@/features/inventory/vat-panel"
import SpendingPage from "@/features/spending/spending-page"
import { WorkAreaButton } from "@/features/work-areas/work-area-menu"
import { useCan, useSession } from "@/state/session"
import {
  useAccountingToday,
  useBillLines,
  useBills,
  useReceipts,
  useReconciliation,
  useRevenue,
  type DateRange,
} from "./accounting-data"
import {
  BILL_COLUMNS,
  CASHIER_COLUMNS,
  METHOD_COLUMNS,
  MISMATCH_COLUMNS,
  OPEN_BILL_COLUMNS,
  RECEIPT_COLUMNS,
  RECONCILIATION_SUMMARY,
  REFUND_COLUMNS,
  reconciliationSheets,
  revenueColumns,
  toSheet,
  totalRow,
  type Column,
} from "./columns"
import { PERIODS, periodRange, rangeProblem } from "./period"
import { downloadXlsx, type CellKind, type CellValue, type Sheet } from "./xlsx"

const TABS = [
  { key: "doanh-thu", label: "Doanh thu" },
  { key: "bill", label: "Bill" },
  { key: "doi-soat", label: "Đối soát" },
  { key: "nhap-kho", label: "Phiếu nhập" },
  { key: "vat", label: "Mức VAT" },
  { key: "de-xuat-chi", label: "Đề xuất chi" },
] as const
type TabKey = (typeof TABS)[number]["key"]

const money = (value: number) => value.toLocaleString("vi-VN")
const dateText = (date: string) => date.split("-").reverse().join("/")

export default function AccountingPage() {
  const [params, setParams] = useSearchParams()
  const canSeeStock = useCan("stock.read")
  const canSeeSpending = useCan("spending.read")
  const tabs = TABS.filter(({ key }) => (key === "vat" ? canSeeStock : key === "de-xuat-chi" ? canSeeSpending : true))
  const tab: TabKey = tabs.find((item) => item.key === params.get("xem"))?.key ?? "doanh-thu"
  const today = useAccountingToday()

  return (
    <main className="h-dvh overflow-y-auto bg-background px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-4">
      <div className="mx-auto grid w-full max-w-6xl min-w-0 gap-3">
        <PageHeader />
        <nav aria-label="Khu Kế toán" className="flex flex-wrap gap-2">
          {tabs.map(({ key, label }) => (
            <Button
              key={key}
              type="button"
              variant={tab === key ? "default" : "outline"}
              aria-current={tab === key ? "page" : undefined}
              onClick={() => setParams({ xem: key }, { replace: true })}
            >
              {label}
            </Button>
          ))}
        </nav>
        {tab === "vat" ? (
          <CurrentVenueVat />
        ) : tab === "de-xuat-chi" ? (
          <SpendingPage />
        ) : (
          <LoadGate query={today}>{({ businessDate }) => <Reports tab={tab} today={businessDate} />}</LoadGate>
        )}
      </div>
    </main>
  )
}

function PageHeader() {
  const venueId = useSession((state) => state.principal?.venueId)
  const person = useSession((state) => state.user.displayName)
  const logout = useSession((state) => state.logout)
  const venueName = venues.find((venue) => venue.id === venueId)?.name
  return (
    <header className={`${CARD} flex min-w-0 items-center gap-2 p-3`}>
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
        <Calculator className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-bold">Kế toán{venueName ? ` · ${venueName}` : ""}</h1>
        <p className="truncate text-xs text-muted-foreground">{person}</p>
      </div>
      <WorkAreaButton />
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label="Đăng xuất"
        onClick={() =>
          logout().catch((error: unknown) =>
            toast.error(error instanceof Error ? error.message : "Chưa đăng xuất được. Hãy thử lại."),
          )
        }
      >
        <LogOut aria-hidden />
      </Button>
    </header>
  )
}

/** Khoảng ngày nằm ở đây nên đổi thẻ vẫn giữ nguyên kỳ đang xem. */
function Reports({ tab, today }: { tab: Exclude<TabKey, "vat" | "de-xuat-chi">; today: string }) {
  const [range, setRange] = useState<DateRange>(() => periodRange("month", today))
  const [date, setDate] = useState(today)
  if (tab === "doi-soat") {
    return (
      <>
        <section className={`${CARD} flex flex-wrap items-end gap-2 p-3`} aria-label="Chọn ngày">
          <DateField label="Ngày kinh doanh" value={date} onChange={setDate} />
          <Button type="button" variant="outline" onClick={() => setDate(today)}>
            Hôm nay
          </Button>
        </section>
        {date >= "2000" ? <Reconciliation date={date} /> : <Notice>Chọn ngày cần xem.</Notice>}
      </>
    )
  }
  const problem = rangeProblem(range)
  return (
    <>
      <section className={`${CARD} flex flex-wrap items-end gap-2 p-3`} aria-label="Chọn kỳ">
        <DateField label="Từ ngày" value={range.from} onChange={(from) => setRange((now) => ({ ...now, from }))} />
        <DateField label="Đến ngày" value={range.to} onChange={(to) => setRange((now) => ({ ...now, to }))} />
        {PERIODS.map(({ key, label }) => {
          const target = periodRange(key, today)
          const active = target.from === range.from && target.to === range.to
          return (
            <Button
              key={key}
              type="button"
              variant={active ? "default" : "outline"}
              aria-pressed={active}
              onClick={() => setRange(target)}
            >
              {label}
            </Button>
          )
        })}
      </section>
      {problem ? (
        <Notice>{problem}</Notice>
      ) : tab === "bill" ? (
        <Bills range={range} />
      ) : tab === "nhap-kho" ? (
        <Receipts range={range} />
      ) : (
        <Revenue range={range} />
      )}
    </>
  )
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId()
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        type="date"
        className="h-11 w-40"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

function Revenue({ range }: { range: DateRange }) {
  const query = useRevenue(range)
  return (
    <LoadGate query={query}>
      {(data) => {
        const columns = revenueColumns(data.methods)
        const total = totalRow(columns, data.days)
        return (
          <Report
            title="Doanh thu theo ngày"
            summary="Chỉ tính bill đã thu. Ngày không có bill nào thì không có dòng."
            query={query}
            empty={!data.days.length}
            fileName={fileName("doanh-thu", range)}
            sheets={() => [toSheet("Doanh thu", columns, data.days, total)]}
          >
            <DataTable columns={columns} rows={data.days} rowKey={(row) => row.businessDate} total={total} />
          </Report>
        )
      }}
    </LoadGate>
  )
}

function Bills({ range }: { range: DateRange }) {
  const query = useBills(range)
  return (
    <LoadGate query={query}>
      {({ bills }) => {
        const paid = bills.filter((bill) => bill.status === "PAID")
        return (
          <Report
            title="Danh sách bill"
            summary={`${bills.length} bill, đã thu ${paid.length} bill: ${money(paid.reduce((sum, bill) => sum + bill.totalVnd, 0))} đ. Bill chưa thu và đã hủy vẫn nằm trong danh sách, không cộng vào số này.`}
            query={query}
            empty={!bills.length}
            fileName={fileName("bill", range)}
            sheets={() => [toSheet("Bill", BILL_COLUMNS, bills)]}
          >
            <DataTable
              // Đổi kỳ thì về trang đầu và đóng bill đang mở.
              key={`${range.from}-${range.to}`}
              columns={BILL_COLUMNS}
              rows={bills}
              rowKey={(row) => row.billId}
              openLabel={(row) => `Xem món của bill ${row.billCode}`}
              renderDetail={(row) => <BillLines billId={row.billId} />}
            />
          </Report>
        )
      }}
    </LoadGate>
  )
}

function BillLines({ billId }: { billId: number }) {
  return (
    <LoadGate query={useBillLines(billId)}>
      {({ lines }) => (
        <ul className="grid max-w-xl gap-1 py-1">
          {lines.length ? null : <li>Bill này không có dòng món nào.</li>}
          {lines.map((line, index) => (
            <li key={index} className="flex justify-between gap-4">
              <span className="min-w-0 break-words whitespace-normal">
                {line.quantity} × {line.itemName} ({line.variantName})
                {line.refundedQuantity ? `, đã hoàn ${line.refundedQuantity}` : ""}
              </span>
              <span className="tnum">{money(line.amountVnd)}</span>
            </li>
          ))}
        </ul>
      )}
    </LoadGate>
  )
}

function Receipts({ range }: { range: DateRange }) {
  const query = useReceipts(range)
  return (
    <LoadGate query={query}>
      {({ lines }) => {
        const valid = lines.filter((line) => !line.isVoided)
        return (
          <Report
            title="Phiếu nhập kho"
            summary={`Tổng ${money(valid.reduce((sum, line) => sum + line.amountVnd, 0))} đ trước VAT, không tính phiếu đã hủy.`}
            query={query}
            empty={!lines.length}
            fileName={fileName("phieu-nhap", range)}
            sheets={() => [toSheet("Phiếu nhập", RECEIPT_COLUMNS, lines)]}
          >
            <DataTable
              key={`${range.from}-${range.to}`}
              columns={RECEIPT_COLUMNS}
              rows={lines}
              rowKey={(row) => `${row.documentId}-${row.lineNo}`}
            />
          </Report>
        )
      }}
    </LoadGate>
  )
}

function Reconciliation({ date }: { date: string }) {
  const query = useReconciliation(date)
  return (
    <LoadGate query={query}>
      {(data) => (
        <Report
          title={`Đối soát ngày ${dateText(date)}`}
          summary={
            data.mismatchCount
              ? `Có ${data.mismatchCount} bill lệch cần tìm.`
              : data.differenceVnd === 0
                ? "Tiền đã thu khớp với bill."
                : "Tiền đã thu không khớp với bill."
          }
          query={query}
          fileName={`ke-toan-doi-soat-${date}.xlsx`}
          sheets={() => reconciliationSheets(data)}
        >
          <dl className="grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-3">
            {RECONCILIATION_SUMMARY.map(({ label, value }) => (
              <div key={label} className="bg-surface-1 p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="tnum text-lg font-semibold">{money(value(data))}</dd>
              </div>
            ))}
          </dl>
          <Part title="Theo hình thức" columns={METHOD_COLUMNS} rows={data.byMethod} />
          <Part title="Theo thu ngân" columns={CASHIER_COLUMNS} rows={data.byCashier} />
          <Part title="Bill lệch" columns={MISMATCH_COLUMNS} rows={data.mismatches} />
          <Part title="Bill chưa thu" columns={OPEN_BILL_COLUMNS} rows={data.openBills} />
          <Part title="Hoàn tiền từng món" columns={REFUND_COLUMNS} rows={data.refunds?.items ?? []} />
          {data.openBillCount > data.openBills.length ? (
            <Notice>
              Chỉ liệt kê {data.openBills.length} trong {data.openBillCount} bill chưa thu, cả ở đây và trong file. Xem
              đủ ở thẻ Bill.
            </Notice>
          ) : null}
        </Report>
      )}
    </LoadGate>
  )
}

function Part<Row>({ title, columns, rows }: { title: string; columns: readonly Column<Row>[]; rows: readonly Row[] }) {
  if (!rows.length) return null
  return (
    <section className="grid min-w-0 gap-1">
      <h3 className="font-semibold">{title}</h3>
      <DataTable columns={columns} rows={rows} rowKey={(_, index) => index} />
    </section>
  )
}

const fileName = (name: string, { from, to }: DateRange) =>
  `ke-toan-${name}-${from === to ? from : `${from}-den-${to}`}.xlsx`

function Report({
  title,
  summary,
  query,
  empty = false,
  fileName: file,
  sheets,
  children,
}: {
  title: string
  summary: string
  query: UseQueryResult<unknown>
  empty?: boolean
  fileName: string
  sheets: () => Sheet[]
  children: ReactNode
}) {
  return (
    <section className={`${CARD} grid min-w-0 gap-3 p-3`} aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{empty ? "Không có dữ liệu trong kỳ này." : summary}</p>
        </div>
        {/* Số đang hiện là số cũ thì không cho xuất: file ra ngoài rồi không ai biết nó cũ. */}
        <Button
          type="button"
          disabled={empty || query.isError || query.isFetching}
          onClick={() => {
            try {
              downloadXlsx(file, sheets())
            } catch {
              toast.error("Chưa tạo được file. Hãy thử lại.")
            }
          }}
        >
          <Download aria-hidden /> Xuất Excel
        </Button>
      </div>
      {empty ? null : children}
    </section>
  )
}

function cellText(value: CellValue, kind: CellKind): string {
  if (value === null || value === "") return "—"
  if (typeof value === "number") return kind === "money" ? money(value) : formatQuantity(value)
  return kind === "date" ? dateText(value) : kind === "datetime" ? momentText(value) : value
}
const isNumeric = (kind: CellKind) => kind === "money" || kind === "number"
/** Một quý có thể hơn chục nghìn bill; vẽ hết một lần thì máy yếu đứng hình. File Excel luôn đủ. */
const PAGE = 200

function DataTable<Row>({
  columns,
  rows,
  rowKey,
  total,
  openLabel,
  renderDetail,
}: {
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string | number
  total?: readonly CellValue[]
  openLabel?: (row: Row) => string
  renderDetail?: (row: Row) => ReactNode
}) {
  const [shown, setShown] = useState(PAGE)
  const [open, setOpen] = useState<string | number | null>(null)
  return (
    <div className="min-w-0">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map(({ header, kind }) => (
              <TableHead key={header} className={isNumeric(kind) ? "text-right" : undefined}>
                {header}
              </TableHead>
            ))}
            {renderDetail ? <TableHead>Món</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.slice(0, shown).map((row, index) => {
            const key = rowKey(row, index)
            return (
              <Fragment key={key}>
                <TableRow>
                  {columns.map(({ header, kind, value }) => (
                    <TableCell key={header} className={isNumeric(kind) ? "tnum text-right" : undefined}>
                      {cellText(value(row), kind)}
                    </TableCell>
                  ))}
                  {renderDetail ? (
                    <TableCell>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-expanded={open === key}
                        aria-label={openLabel?.(row)}
                        onClick={() => setOpen(open === key ? null : key)}
                      >
                        {open === key ? "Đóng" : "Xem"}
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
                {renderDetail && open === key ? (
                  <TableRow>
                    <TableCell colSpan={columns.length + 1}>{renderDetail(row)}</TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            )
          })}
        </TableBody>
        {total ? (
          <TableFooter>
            <TableRow>
              {total.map((value, index) => (
                <TableCell key={index} className={isNumeric(columns[index].kind) ? "tnum text-right" : undefined}>
                  {index === 0 ? value : cellText(value, columns[index].kind)}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        ) : null}
      </Table>
      {rows.length > shown ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          <span>
            Đang hiện {shown} trong {rows.length} dòng. File Excel có đủ.
          </span>
          <Button type="button" variant="outline" onClick={() => setShown(shown + PAGE)}>
            Xem thêm
          </Button>
        </div>
      ) : null}
    </div>
  )
}
