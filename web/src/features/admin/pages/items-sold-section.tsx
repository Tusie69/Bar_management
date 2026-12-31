/** Admin · Báo cáo — phần Món đã bán. Gọi API riêng nên lỗi ở đây không che phần doanh thu. */
import { useQuery } from "@tanstack/react-query"
import { Download, RotateCcw, TriangleAlert } from "lucide-react"
import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { downloadXlsx } from "@/features/accounting/xlsx"
import { api } from "@/services"
import type { ItemsSoldView } from "@/services/contracts"
import { itemsSheet, sourcesText, visibleItems, type ItemSort } from "./items-sold-model"
import { count, money, type ReportDateRange } from "./reports-model"

const PAGE = 50
const SORTS: readonly { key: ItemSort; label: string }[] = [
  { key: "amountVnd", label: "Theo tiền" },
  { key: "quantity", label: "Theo số lượng" },
]

export function ItemsSoldSection({ range, all }: { range: ReportDateRange; all: boolean }) {
  const query = useQuery({
    queryKey: ["admin", "items-sold", all, range.from, range.to],
    queryFn: () => api.getItemsSold({ ...range, all }),
    retry: false,
  })
  return (
    <section data-adm-reveal className="adm-card grid min-w-0 gap-3 p-4 sm:p-5" aria-labelledby="adm-report-items">
      <div className="grid gap-1">
        <h3 id="adm-report-items" className="adm-h3">
          Món đã bán
        </h3>
        <p className="adm-supporting">Tiền món là trước giảm giá cả bill và phí dịch vụ, nên không bằng doanh thu.</p>
      </div>
      {query.isPending ? (
        <Skeleton className="h-48" />
      ) : query.isError ? (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="adm-body text-[var(--adm-text-muted)]">
            {query.error instanceof Error ? query.error.message : "Không đọc được món đã bán."}
          </p>
          <Button type="button" variant="outline" onClick={() => void query.refetch()}>
            <RotateCcw className="size-4" aria-hidden /> Thử lại
          </Button>
        </div>
      ) : (
        <ItemsSoldReport key={`${all}-${range.from}-${range.to}`} report={query.data} />
      )}
    </section>
  )
}

export function ItemsSoldReport({ report: { items, missingItemNights, range } }: { report: ItemsSoldView }) {
  const [sort, setSort] = useState<ItemSort>("amountVnd")
  const [search, setSearch] = useState("")
  const [limit, setLimit] = useState(PAGE)
  const rows = useMemo(() => visibleItems(items, sort, search), [items, sort, search])
  return (
    <>
      {missingItemNights ? (
        <p className="adm-body flex items-start gap-2 font-medium">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--adm-state-late)]" aria-hidden />
          {`${count(missingItemNights)} đêm iPOS chưa có món, số dưới đây đang thiếu.`}
        </p>
      ) : null}
      {items.length ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid min-w-0 flex-1 basis-48 gap-1.5">
              <Label htmlFor="adm-items-search" className="adm-label">
                Tìm món hoặc nhóm
              </Label>
              <Input
                id="adm-items-search"
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setLimit(PAGE)
                }}
                className="h-11 bg-[var(--adm-surface)]"
              />
            </div>
            <div role="group" aria-label="Sắp xếp món" className="flex gap-2">
              {SORTS.map(({ key, label }) => (
                <Button
                  key={key}
                  type="button"
                  variant={sort === key ? "default" : "outline"}
                  aria-pressed={sort === key}
                  onClick={() => setSort(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => downloadXlsx(`mon-da-ban-${range.from}-den-${range.to}.xlsx`, [itemsSheet(items)])}
            >
              <Download className="size-4" aria-hidden /> Xuất Excel
            </Button>
          </div>
          {rows.length ? (
            <div className="min-w-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tên món</TableHead>
                    <TableHead className="text-right">Số lượng</TableHead>
                    <TableHead className="text-right">Tiền món</TableHead>
                    <TableHead>Nhóm</TableHead>
                    <TableHead>Nguồn</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.slice(0, limit).map((row) => (
                    <TableRow key={row.name}>
                      <TableCell className="min-w-40 font-medium whitespace-normal">{row.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{count(row.quantity)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(row.amountVnd)}</TableCell>
                      <TableCell>{row.groupName ?? "—"}</TableCell>
                      <TableCell>{sourcesText(row)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="adm-body text-[var(--adm-text-muted)]">Không có món nào khớp.</p>
          )}
          {rows.length > limit ? (
            <Button type="button" variant="outline" className="w-fit" onClick={() => setLimit(limit + PAGE)}>
              Xem thêm ({count(rows.length - limit)})
            </Button>
          ) : null}
        </>
      ) : (
        <p className="adm-body text-[var(--adm-text-muted)]">Chưa có món nào trong khoảng này.</p>
      )}
    </>
  )
}
