/**
 * Q47, Q48 — khu Kế toán (/ketoan): xem và xuất doanh thu, bill, đối soát, phiếu nhập kho của quán mình.
 *
 * Chỉ có nút ghi ở thẻ VAT và thẻ Đối chiếu iPOS, khi Admin đã tích quyền tương ứng cho đúng người này.
 */
import { Calculator, LogOut } from "lucide-react"
import { useState } from "react"
import { useSearchParams } from "react-router"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { venues } from "@/config/admin-hub"
import { CARD } from "@/features/inventory/keeper-format"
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
  type LeftOut,
} from "./accounting-data"
import { DataTable, DateField, dateText, fileName, money, Part, Report } from "./accounting-ui"
import {
  billColumns,
  CASHIER_COLUMNS,
  METHOD_COLUMNS,
  MISMATCH_COLUMNS,
  OPEN_BILL_COLUMNS,
  RECEIPT_COLUMNS,
  RECONCILIATION_SUMMARY,
  REFUND_COLUMNS,
  reconciliationSheets,
  hasIposRows,
  leftOutText,
  revenueColumns,
  toSheet,
  totalRow,
} from "./columns"
import { useIposStatus } from "./ipos-data"
import { IposTab } from "./ipos-tab"
import { PeriodPicker } from "./period-picker"
import { periodRange, rangeProblem } from "./period"

const TABS = [
  { key: "doanh-thu", label: "Doanh thu" },
  { key: "bill", label: "Bill" },
  { key: "doi-soat", label: "Đối soát" },
  { key: "nhap-kho", label: "Phiếu nhập" },
  { key: "ipos", label: "Đối chiếu iPOS" },
  { key: "vat", label: "Mức VAT" },
  { key: "de-xuat-chi", label: "Đề xuất chi" },
] as const
type TabKey = (typeof TABS)[number]["key"]

export default function AccountingPage() {
  const [params, setParams] = useSearchParams()
  const canSeeStock = useCan("stock.read")
  const canSeeSpending = useCan("spending.read")
  // Chỉ quán đã khai cửa hàng iPOS mới có thẻ này.
  const hasIpos = useIposStatus().data?.enabled ?? false
  const hidden: Partial<Record<TabKey, boolean>> = { vat: !canSeeStock, "de-xuat-chi": !canSeeSpending, ipos: !hasIpos }
  const tabs = TABS.filter(({ key }) => !hidden[key])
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
      <PeriodPicker range={range} today={today} onChange={setRange} />
      {problem ? (
        <Notice>{problem}</Notice>
      ) : tab === "bill" ? (
        <Bills range={range} />
      ) : tab === "nhap-kho" ? (
        <Receipts range={range} />
      ) : tab === "ipos" ? (
        <IposTab range={range} />
      ) : (
        <Revenue range={range} />
      )}
    </>
  )
}

function Revenue({ range }: { range: DateRange }) {
  const query = useRevenue(range)
  return (
    <LoadGate query={query}>
      {(data) => {
        const columns = revenueColumns(data.methods, hasIposRows(data.days))
        const total = totalRow(columns, data.days)
        return (
          <>
            <LeftOutNotice data={data} />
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
          </>
        )
      }}
    </LoadGate>
  )
}

/** Đứng ngoài khung báo cáo, vì kỳ chưa có số nào chính là lúc cần câu này nhất. */
function LeftOutNotice({ data }: { data: LeftOut }) {
  const text = leftOutText(data)
  return text ? <Notice>{text}</Notice> : null
}

function Bills({ range }: { range: DateRange }) {
  const query = useBills(range)
  return (
    <LoadGate query={query}>
      {(data) => {
        const { bills } = data
        const columns = billColumns(hasIposRows(bills))
        const paid = bills.filter((bill) => bill.status === "PAID")
        return (
          <>
            <LeftOutNotice data={data} />
            <Report
              title="Danh sách bill"
              summary={`${bills.length} bill, đã thu ${paid.length} bill: ${money(paid.reduce((sum, bill) => sum + bill.totalVnd, 0))} đ. ${hasIposRows(bills) ? "Đêm lấy số iPOS chỉ hiện bill iPOS. Ở đêm lấy số app, bill" : "Bill"} chưa thu và đã hủy vẫn nằm trong danh sách, không cộng vào số này.`}
              query={query}
              empty={!bills.length}
              fileName={fileName("bill", range)}
              sheets={() => [toSheet("Bill", columns, bills)]}
            >
              <DataTable
                // Đổi kỳ thì về trang đầu và đóng bill đang mở.
                key={`${range.from}-${range.to}`}
                columns={columns}
                rows={bills}
                rowKey={(row) => row.billId ?? `ipos-${row.billCode}`}
                // Bill iPOS chưa có danh sách món.
                canOpen={(row) => row.billId !== null}
                openLabel={(row) => `Xem món của bill ${row.billCode}`}
                renderDetail={(row) => (row.billId === null ? null : <BillLines billId={row.billId} />)}
              />
            </Report>
          </>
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
