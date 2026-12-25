/**
 * Q25, Q54 — khai mức VAT cho món bán và hàng trong kho. Dùng chung ở /kho, /ketoan và Tổng kho của Admin.
 *
 * Màn này không tự gọi API: nơi dùng nó đưa vào cách đọc và ghi, vì Tổng kho phải ghi đúng quán đang chọn chứ không phải
 * quán đang mở trên thanh địa chỉ.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useId, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { httpClient, isApiError } from "@/services"
import { useCan, useSession } from "@/state/session"
import { CARD } from "./keeper-format"
import { LoadGate, Notice, SearchBox, TextField } from "./keeper-ui"
import {
  buildVatEntries,
  filterVatRows,
  formatVat,
  parseVat,
  vatRows,
  type VatCatalog,
  type VatChange,
  type VatEntry,
  type VatTab,
} from "./vat-model"

export interface VatSource {
  venueId: number
  read: () => Promise<{ catalog: VatCatalog; canEdit: boolean }>
  save: (entries: VatEntry[]) => Promise<unknown>
}

const TABS: readonly [VatTab, string][] = [
  ["MENU", "Món bán"],
  ["ITEM", "Hàng trong kho"],
]
/** Khớp giới hạn một lần lưu của máy chủ. */
const MAX_SELECTED = 500

/** Quán đang đăng nhập. */
export function CurrentVenueVat() {
  const venueId = useSession((state) => state.principal?.venueId ?? 0)
  const canEdit = useCan("stock.vat.manage")
  const client = () => {
    if (!httpClient) throw new Error("Kho cần kết nối máy chủ.")
    return httpClient
  }
  return (
    <VatPanel
      source={{
        venueId,
        read: async () => ({ catalog: await client().get<VatCatalog>("/inventory/vat"), canEdit }),
        save: (entries) => client().request("PUT", "/inventory/vat", { entries }),
      }}
    />
  )
}

export function VatPanel({ source }: { source: VatSource }) {
  const query = useQuery({
    // Cùng gốc khoá với `inventory-data.ts`: sửa mặt hàng xong thì bảng này cũng mới.
    queryKey: ["inventory", source.venueId, "vat"],
    queryFn: source.read,
    staleTime: 10_000,
  })
  return (
    <LoadGate query={query}>
      {({ catalog, canEdit }) => (
        <VatEditor catalog={catalog} canEdit={canEdit} save={source.save} reload={() => query.refetch()} />
      )}
    </LoadGate>
  )
}

function VatEditor({
  catalog,
  canEdit,
  save,
  reload,
}: {
  catalog: VatCatalog
  canEdit: boolean
  save: VatSource["save"]
  reload: () => Promise<unknown>
}) {
  const [tab, setTab] = useState<VatTab>("MENU")
  const [query, setQuery] = useState("")
  const [onlyMissing, setOnlyMissing] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const rows = vatRows(catalog, tab)
  const shown = filterVatRows(rows, query, onlyMissing)
  const missing = rows.filter((row) => row.missing).length
  // Chỉ áp cho dòng đang nhìn thấy: dòng đã chọn mà bị bộ lọc giấu đi thì không bị đổi ngầm.
  const targets = new Set(shown.filter((row) => selected.has(row.id)).map((row) => row.id))
  const allShown = shown.length > 0 && targets.size === shown.length
  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <div className="grid min-w-0 gap-3 pb-4">
      {catalog.usedByBills ? null : (
        <Notice>
          <strong>Bill chưa dùng các mức này.</strong> Mọi món vẫn tính theo mức chung của quán, hiện là{" "}
          {formatVat(catalog.venueVatRateBasisPoints)}.
        </Notice>
      )}
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Loại">
        {TABS.map(([value, label]) => (
          <Button
            key={value}
            type="button"
            variant={tab === value ? "default" : "outline"}
            aria-pressed={tab === value}
            onClick={() => {
              setTab(value)
              setSelected(new Set())
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <SearchBox value={query} onChange={setQuery} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant={onlyMissing ? "default" : "outline"}
          aria-pressed={onlyMissing}
          onClick={() => setOnlyMissing((value) => !value)}
        >
          Chưa có mức ({missing})
        </Button>
        {canEdit && shown.length ? (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setSelected(allShown ? new Set() : new Set(shown.slice(0, MAX_SELECTED).map((row) => row.id)))
            }
          >
            {allShown ? "Bỏ chọn" : `Chọn cả ${Math.min(shown.length, MAX_SELECTED)} dòng`}
          </Button>
        ) : null}
      </div>
      {targets.size ? (
        <ChangeForm
          // Đổi loại dòng thì bỏ nội dung đang gõ.
          key={tab}
          tab={tab}
          count={targets.size}
          items={catalog.items.filter((item) => item.isActive)}
          onSave={async (change) => {
            await save(buildVatEntries(catalog, tab, targets, change))
            setSelected(new Set())
          }}
          reload={reload}
        />
      ) : null}
      {shown.length ? (
        <ul className={`${CARD} divide-y divide-border-subtle overflow-hidden`}>
          {shown.map((row) => (
            <li key={row.id}>
              <label className="flex min-h-14 items-center gap-3 px-3 py-2">
                {canEdit ? <Checkbox checked={selected.has(row.id)} onCheckedChange={() => toggle(row.id)} /> : null}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-words">{row.title}</span>
                  <span className="block text-xs break-words text-muted-foreground">
                    {row.subtitle} · {row.sourceText}
                  </span>
                </span>
                <span className={`tnum shrink-0 ${row.missing ? "text-muted-foreground" : "font-semibold"}`}>
                  {row.rateText}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className={`${CARD} p-6 text-center text-sm text-muted-foreground`}>
          {rows.length
            ? "Không có dòng nào khớp."
            : tab === "MENU"
              ? "Thực đơn của quán chưa có món."
              : "Kho chưa có mặt hàng nào."}
        </p>
      )}
    </div>
  )
}

function ChangeForm({
  tab,
  count,
  items,
  onSave,
  reload,
}: {
  tab: VatTab
  count: number
  items: VatCatalog["items"]
  onSave: (change: VatChange) => Promise<void>
  reload: () => Promise<unknown>
}) {
  const selectId = useId()
  const queryClient = useQueryClient()
  const [rate, setRate] = useState("")
  const [stockItemId, setStockItemId] = useState("")
  const [error, setError] = useState<string>()
  const mutation = useMutation({
    mutationFn: onSave,
    onSuccess: async () => {
      toast.success(`Đã lưu mức VAT cho ${count} dòng`)
      await queryClient.invalidateQueries({ queryKey: ["inventory"] })
    },
    // Bị từ chối thường vì máy khác vừa sửa, nên lấy lại số mới.
    onError: () => reload(),
  })
  const linking = stockItemId !== ""

  const submit = () => {
    if (linking) return mutation.mutate({ stockItemId: Number(stockItemId), rate: null })
    const parsed = parseVat(rate)
    if (!parsed.ok || parsed.value === null) return setError(parsed.ok ? "Ghi mức VAT." : parsed.error)
    mutation.mutate({ stockItemId: null, rate: parsed.value })
  }

  return (
    <form
      className={`${CARD} sticky top-0 z-10 grid gap-3 p-3 shadow-sm`}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <p className="text-sm font-semibold">Đổi mức cho {count} dòng đang chọn</p>
      <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {tab === "MENU" ? (
          <div className="grid min-w-0 content-start gap-1.5">
            <label htmlFor={selectId} className="text-sm font-medium">
              Lấy mức của hàng trong kho
            </label>
            <select
              id={selectId}
              value={stockItemId}
              onChange={(event) => setStockItemId(event.target.value)}
              className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base"
            >
              <option value="">Không, khai mức riêng</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.vatRateBasisPoints === null ? "chưa khai" : formatVat(item.vatRateBasisPoints)})
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">Dùng cho chai, lon bán nguyên.</p>
          </div>
        ) : null}
        {linking ? null : (
          <TextField
            label="Mức VAT (%)"
            placeholder="8"
            inputMode="decimal"
            maxLength={5}
            value={rate}
            error={error}
            onChange={(event) => {
              setError(undefined)
              setRate(event.target.value)
            }}
          />
        )}
      </fieldset>
      {mutation.isError ? (
        <Notice tone="error">
          {isApiError(mutation.error) || mutation.error instanceof Error
            ? mutation.error.message
            : "Chưa lưu được. Hãy thử lại."}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Đang lưu…" : "Lưu mức VAT"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={mutation.isPending}
          onClick={() => mutation.mutate({ stockItemId: null, rate: null })}
        >
          Về mức chung của quán
        </Button>
      </div>
    </form>
  )
}
