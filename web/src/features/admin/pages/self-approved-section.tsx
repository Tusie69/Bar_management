/** Đợt 4 — Đối soát: đơn leader tự lên trong khu của mình, không ai duyệt trước. Quản lý xem lại sau ca. */
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { fmtTime } from "@/lib/time"
import type { ReconciliationView } from "@/services/contracts"
import { count, money, placeLabel } from "./reports-model"

export function SelfApprovedSection({ orders }: { orders: NonNullable<ReconciliationView["selfApproved"]> }) {
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-recon-self">
      <div className="grid gap-1">
        <h3 id="adm-recon-self" className="adm-h3">
          Leader tự duyệt
        </h3>
        <p className="adm-supporting">
          {orders.length
            ? `${count(orders.length)} đơn leader tự lên trong khu của mình, tổng ${money(orders.reduce((sum, order) => sum + order.amountVnd, 0))} chưa gồm VAT.`
            : "Không có đơn nào leader tự lên trong ngày này."}
        </p>
      </div>
      {orders.length ? (
        <div className="min-w-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Giờ</TableHead>
                <TableHead>Leader</TableHead>
                <TableHead>Bàn / nhóm</TableHead>
                <TableHead>Món</TableHead>
                <TableHead className="text-right">Tiền món</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <TableRow key={order.orderId} className="align-top">
                  <TableCell className="tabular-nums">{fmtTime(new Date(order.submittedAt))}</TableCell>
                  <TableCell className="font-medium">{order.approvedBy}</TableCell>
                  <TableCell>{placeLabel({ ...order, visitClosed: false })}</TableCell>
                  <TableCell className="whitespace-normal">
                    <ul>
                      {order.lines.map((line, index) => (
                        <li key={index}>
                          {`${line.quantity}× ${line.itemName} (${line.variantDisplayName})`}
                          {line.cancelledQuantity ? `, đã trả ${line.cancelledQuantity}` : ""}
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{money(order.amountVnd)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </section>
  )
}
