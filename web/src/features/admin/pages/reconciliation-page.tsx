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
import { addDays, fmtBusinessDate } from "@/lib/time"
import { api } from "@/services"
import type { ReconciliationView } from "@/services/contracts"
import { Kpi, ReportProblem } from "./reports-page"
import {
  count,
  money,
  PAYMENT_METHOD_LABEL,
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
        <ReconciliationBody data={result.data} />
      )}
    </div>
  )
}

function ReconciliationBody({ data }: { data: ReconciliationView }) {
  const health = reconciliationHealth(data.differenceVnd)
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
                  ? "Có bill được đánh dấu đã thu nhưng không tìm thấy giao dịch của ngày này. Tìm ra trước khi đóng ca."
                  : "Có giao dịch nhiều hơn số bill đã thu của ngày. Thường là giao dịch gắn nhầm ngày kinh doanh."}
            </p>
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--adm-border)] bg-[var(--adm-border)] sm:grid-cols-3">
          <Kpi label="Phải thu (bill)" value={money(data.expectedVnd)} sub={`${count(data.paidBills)} bill đã thu`} />
          <Kpi label="Đã thu (giao dịch)" value={money(data.collectedVnd)} sub="giao dịch đã xác nhận" />
          <Kpi label="Lệch" value={signedMoney(data.differenceVnd)} sub="đã thu − phải thu" alert={!balanced} />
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
                  <TableCell className="text-right tabular-nums text-[var(--adm-text-muted)]">
                    {row.method === "CASH" ? money(row.tenderedVnd) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-[var(--adm-text-muted)]">
                    {row.method === "CASH" ? money(row.changeVnd) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <p className="adm-caption">
          Tiền mặt trong két phải bằng "đã thu" của dòng tiền mặt. "Khách đưa" trừ "thối lại" cũng ra đúng con số đó —
          hai cột này để dò khi két lệch.
        </p>
      </section>

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <section data-adm-reveal className="adm-card grid min-w-0 content-start gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-cashiers">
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
                      <TableCell className="text-[var(--adm-text-muted)]">
                        {PAYMENT_METHOD_LABEL[row.method]}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{count(row.capturedCount)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{money(row.capturedVnd)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>

        <section data-adm-reveal className="adm-card grid min-w-0 content-start gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-exceptions">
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
              value={count(data.openBills.length)}
              sub={money(data.outstandingVnd)}
              alert={data.openBills.length > 0}
            />
            <Kpi label="Giao dịch hỏng / hủy" value={count(data.failedCount + data.cancelledCount)} sub="không tính vào tiền đã thu" />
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
                  <TableHead>Phiên</TableHead>
                  <TableHead>Chốt lúc</TableHead>
                  <TableHead className="text-right">Số tiền</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.openBills.map((bill) => (
                  <TableRow key={bill.billId}>
                    <TableCell className="font-mono text-sm font-medium">{bill.billCode}</TableCell>
                    <TableCell className="text-[var(--adm-text-muted)]">#{bill.visitId}</TableCell>
                    <TableCell className="tabular-nums text-[var(--adm-text-muted)]">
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
