/**
 * Admin · 03 Đối soát cuối ngày (`/admin/reconciliation`).
 *
 * Màn này trả lời đúng một câu: tiền đã thu có khớp với tiền phải thu không.
 *
 * Phải thu = tổng bill ở trạng thái đã thu của ngày.
 * Đã thu   = tổng giao dịch đã xác nhận của ngày.
 *
 * Hai con số đó lấy từ hai bảng khác nhau (`bills` và `bill_payments`) và
 * KHÔNG được suy ra từ nhau. Nếu tính "đã thu" bằng cách cộng lại chính những
 * bill đã đánh dấu thu, con số lệch luôn bằng 0 và màn hình này vô dụng — nó
 * sẽ không bao giờ phát hiện được một bill bị đánh dấu thu mà không có đồng
 * nào vào quầy.
 */
import { AlertTriangle, CheckCircle2, Clock3, Receipt } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useBusinessDate } from "@/hooks/use-data"
import { addDays, fmtBusinessDate, fmtTime } from "@/lib/time"
import { api } from "@/services"
import type { ReconciliationView } from "@/services/contracts"
import { itemRefundMethodText, refundedItemsText } from "@/features/cashier-tools/refund-model"
import { METHOD_TEXT, REFUND_TEXT, type CashShift, type RefundMethod } from "@/services/payment/cashier-http"
import type { PaymentMethod } from "@/services/payment/bills-http-client"
import { Kpi, ReportProblem } from "./reports-page"
import { SelfApprovedSection } from "./self-approved-section"
import {
  count,
  MISMATCH_REASON_TEXT,
  money,
  PAYMENT_METHOD_LABEL,
  placeLabel,
  RECONCILIATION_HEALTH_TEXT,
  reconciliationHealth,
  signedMoney,
} from "./reports-model"

export default function AdminReconciliationPage() {
  const today = useBusinessDate()
  const [date, setDate] = useState<string | null>(null)
  const businessDate = date ?? today

  const result = useQuery({
    queryKey: ["admin", "reconciliation", businessDate],
    queryFn: () => api.getDailyReconciliation(businessDate),
    retry: false,
  })

  return (
    <div className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-0.5">
          <h2 className="adm-h2">{fmtBusinessDate(businessDate)}</h2>
          <p className="adm-supporting">Một ca vận hành, tính theo ngày kinh doanh.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="adm-recon-date" className="adm-label">
              Ngày kinh doanh
            </Label>
            <Input
              id="adm-recon-date"
              type="date"
              value={businessDate}
              max={today}
              onChange={(event) => setDate(event.target.value || null)}
              className="h-11 w-[11rem] bg-[var(--adm-surface)] tabular-nums"
            />
          </div>
          <Button type="button" variant="outline" onClick={() => setDate(addDays(today, -1))}>
            Ca hôm qua
          </Button>
          <Button type="button" variant="outline" onClick={() => setDate(null)}>
            Ca hôm nay
          </Button>
        </div>
      </header>

      {result.isPending ? (
        <ReconciliationSkeleton />
      ) : result.isError ? (
        <ReportProblem error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <ReconciliationBody data={result.data} onSelectDate={setDate} />
      )}
    </div>
  )
}

/** Đợt 3 — bill đã thu rồi huỷ. Doanh thu trừ ở ngày của bill; tiền hoàn ra khỏi két của ca đã hoàn. */
function VoidsSection({ data, voids }: { data: ReconciliationView; voids: NonNullable<ReconciliationView["voids"]> }) {
  const otherDate = (date: string, text: string) =>
    date === data.businessDate ? "" : ` (${text} ${fmtBusinessDate(date)})`
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-voids">
      <div className="grid gap-1">
        <h3 id="adm-recon-voids" className="adm-h3">
          Bill đã thu rồi huỷ
        </h3>
        <p className="adm-supporting">Các bill này không còn nằm trong "đã thu" và doanh thu.</p>
      </div>
      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Mã bill</TableHead>
              <TableHead>Bàn / nhóm</TableHead>
              <TableHead>Đã thu bằng</TableHead>
              <TableHead>Hoàn</TableHead>
              <TableHead>Người hoàn, lý do</TableHead>
              <TableHead className="text-right">Số tiền</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {voids.items.map((item) => (
              <TableRow key={item.billId}>
                <TableCell className="font-mono text-sm font-medium">
                  {item.billCode}
                  {otherDate(item.billBusinessDate, "bill ngày")}
                </TableCell>
                <TableCell>{item.tableLabel}</TableCell>
                <TableCell>{METHOD_TEXT[item.paymentMethod as PaymentMethod]}</TableCell>
                <TableCell>
                  {REFUND_TEXT[item.refundMethod as RefundMethod]}
                  {otherDate(item.refundBusinessDate, "ca")}
                </TableCell>
                <TableCell className="whitespace-normal">{`${item.voidedBy}. ${item.reason}`}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{money(item.amountVnd)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {voids.cashEffectVnd !== 0 ? (
        <p className="adm-body">
          Vì các bill này, tiền mặt trong két của ca {voids.cashEffectVnd > 0 ? "nhiều hơn" : "ít hơn"} dòng tiền mặt
          "đã thu" {money(Math.abs(voids.cashEffectVnd))}.
        </p>
      ) : null}
    </section>
  )
}

/** Đợt 4 — hoàn tiền từng món. Cùng luật với huỷ bill: doanh thu trừ ở ngày của bill, tiền ra khỏi két của ca đã hoàn. */
function RefundsSection({
  data,
  refunds,
}: {
  data: ReconciliationView
  refunds: NonNullable<ReconciliationView["refunds"]>
}) {
  const otherDate = (date: string, text: string) =>
    date === data.businessDate ? "" : ` (${text} ${fmtBusinessDate(date)})`
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-refunds">
      <div className="grid gap-1">
        <h3 id="adm-recon-refunds" className="adm-h3">
          Hoàn tiền từng món
        </h3>
        <p className="adm-supporting">
          Bill vẫn là đã thu. "Đã thu" và doanh thu đã trừ các khoản này ở ngày của bill.
        </p>
      </div>
      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Mã bill</TableHead>
              <TableHead>Bàn / nhóm</TableHead>
              <TableHead>Món</TableHead>
              <TableHead>Đã thu bằng</TableHead>
              <TableHead>Hoàn</TableHead>
              <TableHead>Người hoàn, lý do</TableHead>
              <TableHead className="text-right">Số tiền</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {refunds.items.map((item) => (
              <TableRow key={item.refundId}>
                <TableCell className="font-mono text-sm font-medium">
                  {item.billCode}
                  {otherDate(item.billBusinessDate, "bill ngày")}
                </TableCell>
                <TableCell>{item.tableLabel}</TableCell>
                <TableCell className="whitespace-normal">{refundedItemsText(item.items)}</TableCell>
                <TableCell>{METHOD_TEXT[item.paymentMethod as PaymentMethod]}</TableCell>
                <TableCell>
                  {itemRefundMethodText(item.refundMethod as RefundMethod)}
                  {otherDate(item.refundBusinessDate, "ca")}
                </TableCell>
                <TableCell className="whitespace-normal">{`${item.refundedBy}. ${item.reason}`}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{money(item.amountVnd)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {refunds.cashEffectVnd !== 0 ? (
        <p className="adm-body">
          Vì các lần hoàn này, tiền mặt trong két của ca {refunds.cashEffectVnd > 0 ? "nhiều hơn" : "ít hơn"} dòng tiền
          mặt "đã thu" {money(Math.abs(refunds.cashEffectVnd))}.
        </p>
      ) : null}
    </section>
  )
}

/** Đợt 3 — két của ca này: phải có bao nhiêu, đếm được bao nhiêu, vì sao lệch. */
function CashShiftsSection({ shifts }: { shifts: CashShift[] }) {
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-drawer">
      <h3 id="adm-recon-drawer" className="adm-h3">
        Két tiền mặt
      </h3>
      <div className="min-w-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Mở két</TableHead>
              <TableHead className="text-right">Đầu ca</TableHead>
              <TableHead className="text-right">Chi từ két</TableHead>
              <TableHead className="text-right">Phải có</TableHead>
              <TableHead className="text-right">Đếm được</TableHead>
              <TableHead className="text-right">Lệch</TableHead>
              <TableHead>Bàn giao</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shifts.map((shift) => (
              <TableRow key={shift.id}>
                <TableCell>{`${fmtTime(new Date(shift.openedAt))} · ${shift.openedBy}`}</TableCell>
                <TableCell className="text-right tabular-nums">{money(shift.openingVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(shift.expenseVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(shift.expectedVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {shift.countedVnd === null ? "Chưa đếm" : money(shift.countedVnd)}
                </TableCell>
                <TableCell className="text-right font-semibold tabular-nums">
                  {shift.differenceVnd === null ? "—" : signedMoney(shift.differenceVnd)}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {[
                    shift.countedBy ? `${shift.countedBy} đếm` : null,
                    shift.receivedBy ? `${shift.receivedBy} nhận` : shift.countedBy ? "chưa ai nhận" : null,
                    shift.differenceReason,
                  ]
                    .filter(Boolean)
                    .join(". ") || "Két đang mở"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

function ReconciliationBody({
  data,
  onSelectDate,
}: {
  data: ReconciliationView
  onSelectDate: (businessDate: string) => void
}) {
  const health = reconciliationHealth(data.differenceVnd, data.mismatchCount)
  const balanced = health === "balanced"

  return (
    <>
      <section
        data-adm-reveal
        className={`adm-card grid min-w-0 gap-3 p-4 sm:p-5 ${
          balanced ? "" : "border-[var(--adm-state-late)]/35 bg-[var(--adm-tint-red)]"
        }`}
        aria-labelledby="adm-recon-verdict"
      >
        <div className="flex items-start gap-3">
          {balanced ? (
            <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-[var(--adm-state-ok,var(--adm-action))]" aria-hidden />
          ) : (
            <AlertTriangle className="mt-0.5 size-6 shrink-0 text-[var(--adm-state-late)]" aria-hidden />
          )}
          <div className="grid min-w-0 gap-1">
            <h3 id="adm-recon-verdict" className="adm-h2">
              {RECONCILIATION_HEALTH_TEXT[health]}
            </h3>
            <p className="adm-body text-[var(--adm-text-muted)]">
              {balanced
                ? "Mọi bill đã thu đều có giao dịch tương ứng trong ngày."
                : health === "short"
                  ? "Tiền thu được ít hơn số tiền trên các bill đã thu. Kiểm từng bill bên dưới trước khi đóng ca."
                  : health === "over"
                    ? "Có giao dịch nhiều hơn số bill đã thu của ngày. Thường là giao dịch gắn nhầm ngày kinh doanh."
                    : "Tổng bằng 0 vì các bill lệch ngược chiều nhau. Kiểm từng bill bên dưới trước khi đóng ca."}
            </p>
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-3">
          <Kpi label="Phải thu (bill)" value={money(data.expectedVnd)} sub={`${count(data.paidBills)} bill đã thu`} />
          <Kpi label="Đã thu (giao dịch)" value={money(data.collectedVnd)} sub="giao dịch đã xác nhận" />
          <Kpi label="Lệch" value={signedMoney(data.differenceVnd)} sub="đã thu − phải thu" alert={!balanced} />
        </dl>
        {data.mismatches.length > 0 ? (
          <div className="grid min-w-0 gap-2">
            <h4 className="adm-h3">{count(data.mismatchCount)} bill lệch</h4>
            <div className="min-w-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Mã bill</TableHead>
                    <TableHead>Lý do</TableHead>
                    <TableHead className="text-right">Phải thu</TableHead>
                    <TableHead className="text-right">Đã thu</TableHead>
                    <TableHead className="text-right">Lệch</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.mismatches.map((row) => (
                    <TableRow key={row.billId}>
                      <TableCell className="font-mono text-sm font-medium">{row.billCode}</TableCell>
                      <TableCell>
                        {MISMATCH_REASON_TEXT[row.reason]}
                        {row.billBusinessDate === data.businessDate
                          ? null
                          : ` (bill ngày ${fmtBusinessDate(row.billBusinessDate)})`}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.expectedVnd)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.collectedVnd)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {signedMoney(row.differenceVnd)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        ) : null}
      </section>

      <section
        data-adm-reveal
        className="adm-card grid min-w-0 gap-3 p-4 sm:p-5"
        aria-labelledby="adm-recon-receivable"
      >
        <div className="grid gap-1">
          <h3 id="adm-recon-receivable" className="adm-h3">
            Toàn bộ tiền của ca
          </h3>
          <p className="adm-supporting">Món chưa lên bill là số ước tính, đã gồm VAT và làm tròn.</p>
        </div>
        <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Tổng phải thu cả ca" value={money(data.receivableVnd)} sub="đã thu + chưa thu + chưa lên bill" />
          <Kpi label="Bill đã thu" value={money(data.expectedVnd)} sub={`${count(data.paidBills)} bill`} />
          <Kpi
            label="Bill chưa thu"
            value={money(data.outstandingVnd)}
            sub={`${count(data.openBillCount)} bill`}
            alert={data.openBillCount > 0}
          />
          <Kpi
            label="Món chưa lên bill"
            value={money(data.unbilledVnd)}
            sub={`${count(data.unbilledVisits.length)} lượt khách`}
            alert={data.unbilledVisits.length > 0}
          />
        </dl>
      </section>

      <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-methods">
        <h3 id="adm-recon-methods" className="adm-h3">
          Theo hình thức thanh toán
        </h3>
        <div className="min-w-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Hình thức</TableHead>
                <TableHead className="text-right">Giao dịch</TableHead>
                <TableHead className="text-right">Đã thu</TableHead>
                <TableHead className="text-right">Khách đưa</TableHead>
                <TableHead className="text-right">Thối lại</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.byMethod.map((row) => (
                <TableRow key={row.method}>
                  <TableCell className="font-medium">{PAYMENT_METHOD_LABEL[row.method]}</TableCell>
                  <TableCell className="text-right tabular-nums">{count(row.capturedCount)}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{money(row.capturedVnd)}</TableCell>
                  <TableCell className="text-right text-[var(--adm-text-muted)] tabular-nums">
                    {row.method === "CASH" ? money(row.tenderedVnd) : "—"}
                  </TableCell>
                  <TableCell className="text-right text-[var(--adm-text-muted)] tabular-nums">
                    {row.method === "CASH" ? money(row.changeVnd) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <p className="adm-caption">
          {data.cashShifts && data.cashShifts.length > 0
            ? 'Tiền phải có trong két xem ở bảng "Két tiền mặt", đã tính tiền đầu ca, khoản chi và tiền hoàn. "Khách đưa" trừ "thối lại" bằng "đã thu" của dòng tiền mặt.'
            : 'Tiền mặt trong két phải bằng "đã thu" của dòng tiền mặt. "Khách đưa" trừ "thối lại" cũng ra đúng con số đó — hai cột này để dò khi két lệch.'}
        </p>
        {data.lateCaptured.count > 0 ? (
          <p className="adm-body">
            {count(data.lateCaptured.count)} giao dịch, {money(data.lateCaptured.amountVnd)} của ca này được thu sau giờ
            cắt ca (tiền mặt {money(data.lateCaptured.cashVnd)}). Tiền mặt đó nằm ở két ca sau.
          </p>
        ) : null}
        {data.collectedForEarlierShifts.count > 0 ? (
          <p className="adm-body">
            Trong giờ ca này còn thu {count(data.collectedForEarlierShifts.count)} giao dịch,{" "}
            {money(data.collectedForEarlierShifts.amountVnd)} cho ca trước (tiền mặt{" "}
            {money(data.collectedForEarlierShifts.cashVnd)}). Khoản này tính vào doanh thu ca trước, không cộng ở đây.
          </p>
        ) : null}
      </section>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <section
          data-adm-reveal
          className="adm-card grid min-w-0 content-start gap-3 p-4 sm:p-5"
          aria-labelledby="adm-recon-cashiers"
        >
          <h3 id="adm-recon-cashiers" className="adm-h3">
            Theo người thu
          </h3>
          {data.byCashier.length === 0 ? (
            <p className="adm-body text-[var(--adm-text-muted)]">Chưa có giao dịch nào trong ca này.</p>
          ) : (
            <div className="min-w-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Người thu</TableHead>
                    <TableHead>Hình thức</TableHead>
                    <TableHead className="text-right">Số lần</TableHead>
                    <TableHead className="text-right">Số tiền</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.byCashier.map((row) => (
                    <TableRow key={`${row.userId}-${row.method}`}>
                      <TableCell className="font-medium">{row.displayName}</TableCell>
                      <TableCell className="text-[var(--adm-text-muted)]">{PAYMENT_METHOD_LABEL[row.method]}</TableCell>
                      <TableCell className="text-right tabular-nums">{count(row.capturedCount)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{money(row.capturedVnd)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>

        <section
          data-adm-reveal
          className="adm-card grid min-w-0 content-start gap-3 p-4 sm:p-5"
          aria-labelledby="adm-recon-exceptions"
        >
          <h3 id="adm-recon-exceptions" className="adm-h3 flex items-center gap-2">
            <Clock3 className="size-4 text-[var(--adm-text-muted)]" aria-hidden />
            Việc còn treo
          </h3>
          <dl className="grid gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-2">
            <Kpi
              label="Giao dịch chờ xác nhận"
              value={count(data.pendingCount)}
              sub={money(data.pendingVnd)}
              alert={data.pendingCount > 0}
            />
            <Kpi
              label="Bill chưa thu"
              value={count(data.openBillCount)}
              sub={money(data.outstandingVnd)}
              alert={data.openBillCount > 0}
            />
            <Kpi
              label="Giao dịch hỏng / hủy"
              value={count(data.failedCount + data.cancelledCount)}
              sub="không tính vào tiền đã thu"
            />
            <Kpi label="Bill đã bỏ" value={count(data.voidedBills)} sub={money(data.voidedVnd)} />
          </dl>
        </section>
      </div>

      <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-open">
        <div className="grid gap-1">
          <h3 id="adm-recon-open" className="adm-h3 flex items-center gap-2">
            <Receipt className="size-4 text-[var(--adm-text-muted)]" aria-hidden />
            Bill đã chốt nhưng chưa thu
          </h3>
          <p className="adm-supporting">Liệt kê tối đa 50 bill, cũ nhất trước, để có người đi đòi đúng bàn.</p>
        </div>
        {data.openBills.length === 0 ? (
          <p className="adm-body text-[var(--adm-text-muted)]">Không còn bill nào chưa thu trong ca này.</p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Mã bill</TableHead>
                  <TableHead>Bàn / nhóm</TableHead>
                  <TableHead>Chốt lúc</TableHead>
                  <TableHead className="text-right">Số tiền</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.openBills.map((bill) => (
                  <TableRow key={bill.billId}>
                    <TableCell className="font-mono text-sm font-medium">{bill.billCode}</TableCell>
                    <TableCell>{placeLabel(bill)}</TableCell>
                    <TableCell className="text-[var(--adm-text-muted)] tabular-nums">
                      {bill.closedAt.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{money(bill.totalVnd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {data.voids && data.voids.items.length > 0 ? <VoidsSection data={data} voids={data.voids} /> : null}

      {data.refunds && data.refunds.items.length > 0 ? <RefundsSection data={data} refunds={data.refunds} /> : null}

      {data.debtRepayments && data.debtRepayments.length > 0 ? (
        <p className="adm-card adm-body p-4 sm:p-5">
          {`Khách trả nợ cũ trong ca này: ${data.debtRepayments.map((row) => `${METHOD_TEXT[row.method].toLowerCase()} ${money(row.amountVnd)}`).join(", ")}. Khoản này không nằm trong "đã thu" vì doanh thu đã tính ở ngày của bill.`}
        </p>
      ) : null}

      {data.cashShifts && data.cashShifts.length > 0 ? <CashShiftsSection shifts={data.cashShifts} /> : null}

      {data.selfApproved ? <SelfApprovedSection orders={data.selfApproved} /> : null}

      {data.unbilledVisits.length > 0 ? (
        <section
          data-adm-reveal
          className="adm-card grid min-w-0 gap-3 p-4 sm:p-5"
          aria-labelledby="adm-recon-unbilled"
        >
          <h3 id="adm-recon-unbilled" className="adm-h3">
            Món đã gọi nhưng chưa lên bill
          </h3>
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Bàn / nhóm</TableHead>
                  <TableHead className="text-right">Số món</TableHead>
                  <TableHead className="text-right">Tiền món</TableHead>
                  <TableHead className="text-right">Ước tính phải thu</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.unbilledVisits.map((visit) => (
                  <TableRow key={visit.visitId}>
                    <TableCell className="font-medium">{placeLabel(visit)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(visit.itemCount)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(visit.subtotalVnd)}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {money(visit.estimatedTotalVnd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      ) : null}

      {data.earlierOpen.length > 0 ? (
        <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-earlier">
          <div className="grid gap-1">
            <h3 id="adm-recon-earlier" className="adm-h3">
              Ca trước còn chưa thu
            </h3>
            <p className="adm-supporting">Chọn ngày để xem từng bàn. Khoản này không cộng vào ca đang xem.</p>
          </div>
          <div className="min-w-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Ngày</TableHead>
                  <TableHead className="text-right">Bill chưa thu</TableHead>
                  <TableHead className="text-right">Món chưa lên bill</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.earlierOpen.map((row) => (
                  <TableRow key={row.businessDate}>
                    <TableCell>
                      <Button type="button" variant="outline" onClick={() => onSelectDate(row.businessDate)}>
                        {fmtBusinessDate(row.businessDate)}
                      </Button>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.billVnd)} · {count(row.billCount)} bill
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.unbilledVnd)} · {count(row.unbilledVisitCount)} lượt
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      ) : null}
    </>
  )
}

function ReconciliationSkeleton() {
  return (
    <div className="grid gap-4" role="status" aria-label="Đang tải đối soát cuối ngày">
      <Skeleton className="h-44" />
      <Skeleton className="h-48" />
      <Skeleton className="h-56" />
    </div>
  )
}
