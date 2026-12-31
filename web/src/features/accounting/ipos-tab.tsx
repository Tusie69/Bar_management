/** Mã 406 — thẻ Đối chiếu iPOS: từng đêm khớp hay lệch, bill nào gây lệch, và các lần nhập file. */
import { Button } from "@/components/ui/button"
import { CARD, momentText } from "@/features/inventory/keeper-format"
import { LoadGate } from "@/features/inventory/keeper-ui"
import { useCan } from "@/state/session"
import { useUi } from "@/state/ui"
import type { DateRange } from "./accounting-data"
import { DataTable, dateText, fileName, Part, Report } from "./accounting-ui"
import { totalRow } from "./columns"
import {
  AMOUNT_DIFF_COLUMNS,
  iposSheets,
  iposTotalText,
  MATCHED_COLUMNS,
  methodRows,
  moneyColumns,
  moneyRows,
  NIGHT_COLUMNS,
  nightsSummary,
  SINGLE_COLUMNS,
} from "./ipos-columns"
import {
  loadDifferences,
  useIposImports,
  useIposNight,
  useIposNights,
  useUndoImport,
  type ImportEntry,
  type IposNight,
  type IposNightDetail,
} from "./ipos-data"
import { ImportDialog } from "./ipos-import-dialog"

export function IposTab({ range }: { range: DateRange }) {
  const canImport = useCan("ipos.import")
  const query = useIposNights(range)
  return (
    <>
      {canImport ? (
        <div className="flex flex-wrap gap-2">
          <ImportDialog kind="D07" />
          <ImportDialog kind="ITEMS" />
        </div>
      ) : null}
      <LoadGate query={query}>
        {({ nights }) => (
          <Report
            title="Đối chiếu iPOS theo đêm"
            summary={`${iposTotalText(nights)} ${nightsSummary(nights)} So tiền món trước giảm giá, phí và VAT. Bill 0 đồng để riêng, không tính.`}
            query={query}
            empty={!nights.length}
            fileName={fileName("doi-chieu-ipos", range)}
            sheets={async () => iposSheets(nights, await loadDifferences(range))}
          >
            <NightTable key={`${range.from}-${range.to}`} nights={nights} />
          </Report>
        )}
      </LoadGate>
      <Imports canImport={canImport} />
    </>
  )
}

export function NightTable({ nights }: { nights: readonly IposNight[] }) {
  return (
    <DataTable
      columns={NIGHT_COLUMNS}
      rows={nights}
      rowKey={(row) => row.night}
      total={totalRow(NIGHT_COLUMNS, nights)}
      detailHeader="Bill"
      openLabel={(row) => `Xem bill đêm ${dateText(row.night)}`}
      renderDetail={(row) => <Night night={row.night} />}
    />
  )
}

function Night({ night }: { night: string }) {
  return <LoadGate query={useIposNight(night)}>{(data) => <NightDetailView data={data} />}</LoadGate>
}

export function NightDetailView({ data }: { data: IposNightDetail }) {
  return (
    <div className="grid min-w-0 gap-4 py-2">
      <div className="flex flex-wrap gap-6">
        <DataTable columns={moneyColumns("Khoản")} rows={moneyRows(data)} rowKey={(row) => row.label} />
        <DataTable columns={moneyColumns("Hình thức trả")} rows={methodRows(data)} rowKey={(row) => row.label} />
      </div>
      <p className="whitespace-normal text-muted-foreground">
        Cặp bill do app gợi ý theo bàn, tiền và giờ, không phải mã chung.
      </p>
      <Part title="Lệch tiền" columns={AMOUNT_DIFF_COLUMNS} rows={data.amountDiff} />
      <Part title="Chỉ có trên iPOS" columns={SINGLE_COLUMNS} rows={data.iposOnly} />
      <Part title="Chỉ có trên app" columns={SINGLE_COLUMNS} rows={data.appOnly} />
      <Part title="Bill 0 đồng trên iPOS" columns={SINGLE_COLUMNS} rows={data.zero.ipos} />
      <Part title="Bill 0 đồng trên app" columns={SINGLE_COLUMNS} rows={data.zero.app} />
      {data.matched.length ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
            Khớp ({data.matched.length})
          </summary>
          <DataTable columns={MATCHED_COLUMNS} rows={data.matched} rowKey={(row) => row.ipos.id} />
        </details>
      ) : null}
    </div>
  )
}

function Imports({ canImport }: { canImport: boolean }) {
  const undo = useUndoImport()
  const askConfirm = useUi((state) => state.askConfirm)
  const askThenUndo = async (entry: ImportEntry) => {
    const accepted = await askConfirm({
      title: "Gỡ lần nhập này?",
      message: `Số iPOS từ ${dateText(entry.from)} đến ${dateText(entry.to)} trở lại như trước khi nhập. Doanh thu của app không đổi.`,
      confirmLabel: "Gỡ",
    })
    if (accepted) undo.mutate(entry.importId)
  }
  return (
    <LoadGate query={useIposImports()}>
      {({ imports }) => (
        <ImportHistory
          imports={imports}
          canImport={canImport}
          isUndoing={undo.isPending}
          onUndo={(entry) => void askThenUndo(entry)}
        />
      )}
    </LoadGate>
  )
}

export function ImportHistory({
  imports,
  canImport,
  isUndoing,
  onUndo,
}: {
  imports: readonly ImportEntry[]
  canImport: boolean
  isUndoing: boolean
  onUndo: (entry: ImportEntry) => void
}) {
  return (
    <section className={`${CARD} grid min-w-0 gap-2 p-3`} aria-label="Các lần nhập gần đây">
      <h2 className="text-base font-semibold">Các lần nhập gần đây</h2>
      {imports.length ? null : <p className="text-sm text-muted-foreground">Chưa nhập file iPOS nào.</p>}
      <ul className="grid divide-y divide-border">
        {imports.map((entry) => (
          <li key={entry.importId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium">
                {dateText(entry.from)} đến {dateText(entry.to)}: {entry.bills} bill
                {entry.undoneAt ? " (Đã gỡ)" : ""}
              </p>
              <p className="text-muted-foreground">
                {entry.added} mới, {entry.changed} thay đổi, {entry.removed} không còn. {entry.importedBy},{" "}
                {momentText(entry.importedAt)}
              </p>
            </div>
            {canImport && entry.canUndo ? (
              <Button type="button" variant="outline" disabled={isUndoing} onClick={() => onUndo(entry)}>
                Gỡ
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
