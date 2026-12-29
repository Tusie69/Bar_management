/** Đợt 4 — hộp "Bàn còn 1 đơn chờ leader" trước khi xuất bill hoặc thu tiền. Một hộp cho mọi màn thu tiền. */
import { useEffect, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { setPendingOrdersAsker, type WaitingTable } from "@/services/payment/pending-acknowledgement"

export function pendingWarningTitle(tables: readonly WaitingTable[]): string {
  const orders = tables.reduce((total, table) => total + table.pendingOrders.length, 0)
  return `${tables.length > 1 ? `${tables.length} bàn` : "Bàn"} còn ${orders} đơn chờ leader`
}

export function PendingWarningList({ tables }: { tables: readonly WaitingTable[] }) {
  return (
    <ul className="grid max-h-60 gap-2 overflow-y-auto text-sm">
      {tables.map((table) => (
        <li key={table.visitId} className="rounded-xl border border-border px-3 py-2">
          <p className="font-semibold">{table.tableCodes.join(" + ") || `Phiên #${table.visitId}`}</p>
          <ul>
            {table.pendingOrders.flatMap((order) =>
              order.items.map((item, index) => (
                <li key={`${order.id}:${index}`}>
                  {`${item.quantity}× ${item.itemName} (${item.variantDisplayName})`}
                </li>
              )),
            )}
          </ul>
        </li>
      ))}
    </ul>
  )
}

export function PendingOrdersWarning() {
  const [asking, setAsking] = useState<{ tables: WaitingTable[]; answer: (goOn: boolean) => void } | null>(null)
  useEffect(() => {
    setPendingOrdersAsker(
      (tables) =>
        new Promise((resolve) =>
          setAsking({
            tables,
            answer: (goOn) => {
              setAsking(null)
              resolve(goOn)
            },
          }),
        ),
    )
    return () => setPendingOrdersAsker(null)
  }, [])
  if (!asking) return null
  return (
    <AlertDialog open onOpenChange={(open) => !open && asking.answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pendingWarningTitle(asking.tables)}</AlertDialogTitle>
          <AlertDialogDescription>
            Các món dưới đây chưa có trong bill. Thu tiền xong bàn đóng thì đơn chờ tự huỷ, quầy không làm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <PendingWarningList tables={asking.tables} />
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11">Quay lại</AlertDialogCancel>
          <AlertDialogAction className="min-h-11" onClick={() => asking.answer(true)}>
            Vẫn tiếp tục
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
