import { useStockItems } from "./inventory-data"

/** Việc 505 — khu vực thủ kho (/kho). */
export default function KeeperPage() {
  const items = useStockItems()
  return <main className="p-4">Kho: {items.data?.items.length ?? 0} mặt hàng</main>
}
