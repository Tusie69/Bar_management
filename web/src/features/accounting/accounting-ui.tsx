/** Khung báo cáo, bảng và ô ngày dùng chung cho các thẻ của khu Kế toán. */
import type { UseQueryResult } from "@tanstack/react-query"
import { Download } from "lucide-react"
import { Fragment, useId, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatQuantity } from "@/features/inventory/inventory-data"
import { CARD, momentText } from "@/features/inventory/keeper-format"
import type { DateRange } from "./accounting-data"
import type { Column } from "./columns"
import { downloadXlsx, type CellKind, type CellValue, type Sheet } from "./xlsx"

export const money = (value: number) => value.toLocaleString("vi-VN")
export const dateText = (date: string) => date.split("-").reverse().join("/")

export function DateField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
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

export function Part<Row>({
  title,
  columns,
  rows,
}: {
  title: string
  columns: readonly Column<Row>[]
  rows: readonly Row[]
}) {
  if (!rows.length) return null
  return (
    <section className="grid min-w-0 gap-1">
      <h3 className="font-semibold">{title}</h3>
      <DataTable columns={columns} rows={rows} rowKey={(_, index) => index} />
    </section>
  )
}

export const fileName = (name: string, { from, to }: DateRange) =>
  `ke-toan-${name}-${from === to ? from : `${from}-den-${to}`}.xlsx`

export function Report({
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
  /** Trả Promise khi file cần dữ liệu chưa có trên màn hình. */
  sheets: () => Sheet[] | Promise<Sheet[]>
  children: ReactNode
}) {
  const [isExporting, setExporting] = useState(false)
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
          disabled={empty || query.isError || query.isFetching || isExporting}
          onClick={async () => {
            setExporting(true)
            try {
              downloadXlsx(file, await sheets())
            } catch {
              toast.error("Chưa tạo được file. Hãy thử lại.")
            } finally {
              setExporting(false)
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

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  total,
  openLabel,
  detailHeader = "Món",
  canOpen,
  renderDetail,
}: {
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string | number
  total?: readonly CellValue[]
  openLabel?: (row: Row) => string
  detailHeader?: string
  /** Dòng nào mở được chi tiết; bỏ trống là mọi dòng. */
  canOpen?: (row: Row) => boolean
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
            {renderDetail ? <TableHead>{detailHeader}</TableHead> : null}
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
                      {canOpen && !canOpen(row) ? (
                        "—"
                      ) : (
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
                      )}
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
