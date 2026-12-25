import { ChevronRight, Plus } from "lucide-react"
import { useId, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { newIdempotencyKey } from "@/services"
import { useCan } from "@/state/session"
import { useStockItems, type BaseUnit, type CountCycle, type StockItem } from "./inventory-data"
import { buildItem, createKeyKeeper, emptyItemDraft, itemDraftOf, searchItems, type ItemDraft } from "./keeper-model"
import { CARD, focusFirstError, itemSubtitle } from "./keeper-format"
import { BottomBar, LoadGate, Notice, ScreenHeader, SearchBox, TextField } from "./keeper-ui"
import { useKeeperWrite } from "./use-keeper-write"

export function KeeperCatalog({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  const items = useStockItems()
  // Bản chụp lúc mở: danh sách tự tải lại không được ghi đè lên phần đang sửa.
  const [editing, setEditing] = useState<StockItem | "new" | null>(null)
  const [query, setQuery] = useState("")
  const [hidden, setHidden] = useState(false)

  return (
    <LoadGate query={items} header={<ScreenHeader title="Danh mục hàng" onBack={onClose} />}>
      {(data) =>
        editing ? (
          <ItemForm
            key={editing === "new" ? "new" : `${editing.id}-${editing.version}`}
            item={editing === "new" ? null : editing}
            categories={[...new Set(data.items.map((item) => item.category))]}
            onReload={() =>
              setEditing((current) =>
                current === "new" ? current : (data.items.find((item) => item.id === current?.id) ?? null),
              )
            }
            onClose={() => setEditing(null)}
          />
        ) : (
          <div className="pb-[max(1rem,env(safe-area-inset-bottom))]">
            <ScreenHeader title="Danh mục hàng" onBack={onClose}>
              {canManage ? (
                <Button type="button" onClick={() => setEditing("new")}>
                  <Plus aria-hidden /> Thêm
                </Button>
              ) : null}
            </ScreenHeader>
            <div className="grid gap-3">
              <SearchBox value={query} onChange={setQuery} />
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Lọc mặt hàng">
                <Button
                  type="button"
                  variant={hidden ? "outline" : "default"}
                  aria-pressed={!hidden}
                  onClick={() => setHidden(false)}
                >
                  Đang dùng ({data.items.filter((item) => item.isActive).length})
                </Button>
                <Button
                  type="button"
                  variant={hidden ? "default" : "outline"}
                  aria-pressed={hidden}
                  onClick={() => setHidden(true)}
                >
                  Đã ẩn ({data.items.filter((item) => !item.isActive).length})
                </Button>
              </div>
              <CatalogList
                items={searchItems(data.items, query, { hidden })}
                emptyText={
                  query.trim() ? "Không thấy mặt hàng này." : hidden ? "Chưa ẩn mặt hàng nào." : "Chưa có mặt hàng nào."
                }
                onOpen={canManage ? setEditing : undefined}
              />
            </div>
          </div>
        )
      }
    </LoadGate>
  )
}

function CatalogList({
  items,
  emptyText,
  onOpen,
}: {
  items: StockItem[]
  emptyText: string
  onOpen?: (item: StockItem) => void
}) {
  if (!items.length) return <p className={`${CARD} p-6 text-center text-sm text-muted-foreground`}>{emptyText}</p>
  return (
    <ul className={`${CARD} divide-y divide-border-subtle overflow-hidden`}>
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            disabled={!onOpen}
            className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:ring-inset"
            onClick={() => onOpen?.(item)}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium break-words">{item.name}</span>
              <span className="block text-xs text-muted-foreground">{itemSubtitle(item)}</span>
            </span>
            <Badge variant="outline">{item.countCycle === "SHIFT" ? "Mỗi ca" : "Mỗi tuần"}</Badge>
            {onOpen ? <ChevronRight className="size-4 text-muted-foreground" aria-hidden /> : null}
          </button>
        </li>
      ))}
    </ul>
  )
}

const BASE_UNITS: readonly [BaseUnit, string][] = [
  ["ML", "ml"],
  ["G", "gam"],
  ["PIECE", "cái"],
]
const CYCLES: readonly [CountCycle, string][] = [
  ["SHIFT", "Mỗi ca"],
  ["WEEK", "Mỗi tuần"],
]

function ItemForm({
  item,
  categories,
  onReload,
  onClose,
}: {
  item: StockItem | null
  categories: string[]
  onReload: () => void
  onClose: () => void
}) {
  const [keys] = useState(() => createKeyKeeper(newIdempotencyKey))
  const { send, sending } = useKeeperWrite(keys)
  const [draft, setDraft] = useState<ItemDraft>(() => (item ? itemDraftOf(item) : emptyItemDraft()))
  const [isActive, setIsActive] = useState(item?.isActive ?? true)
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<{ message: string; conflict: boolean } | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const canSetVat = useCan("stock.vat.manage")
  const built = buildItem(draft)
  const errors = checked && !built.ok ? built.errors : {}
  const edit = (change: Partial<ItemDraft>) => setDraft((current) => ({ ...current, ...change }))
  const text = (key: "code" | "name" | "category" | "unitName" | "unitContent" | "minQuantity" | "vat") => ({
    value: draft[key],
    error: errors[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit({ [key]: event.target.value }),
  })

  const save = async () => {
    setChecked(true)
    setFailure(null)
    if (!built.ok) return focusFirstError(form.current)
    const { body } = built
    const result = await send(
      item
        ? {
            type: "item.update",
            id: item.id,
            body: { ...body, code: body.code ?? item.code, version: item.version, isActive },
          }
        : { type: "item.create", body },
    )
    if (!result) return
    if (!result.ok) return setFailure({ message: result.message, conflict: result.error?.code === "VERSION_CONFLICT" })
    toast.success(item ? `Đã lưu ${body.name}` : `Đã thêm ${body.name}`)
    onClose()
  }

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <ScreenHeader title={item ? "Sửa mặt hàng" : "Thêm mặt hàng"} onBack={onClose} disabled={sending} />
      <fieldset disabled={sending} className={`${CARD} grid min-w-0 gap-4 p-3`}>
        <TextField label="Tên hàng" placeholder="Gin Bombay 700ml" maxLength={160} {...text("name")} />
        <TextField label="Nhóm hàng" placeholder="Rượu" maxLength={80} suggestions={categories} {...text("category")} />
        <Choice
          label="Tính theo"
          options={BASE_UNITS}
          value={draft.baseUnit}
          onChange={(baseUnit) =>
            // Hàng theo cái (lon, gói) thường một lon là một, và không ước phần mười.
            edit(
              baseUnit === "PIECE"
                ? { baseUnit, countsTenths: false, unitContent: draft.unitContent || "1" }
                : { baseUnit },
            )
          }
        />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Đơn vị đếm" placeholder="Chai" maxLength={30} {...text("unitName")} />
          <TextField
            label={`Một ${draft.unitName.trim().toLowerCase() || "đơn vị"} có (${BASE_UNITS.find(([unit]) => unit === draft.baseUnit)?.[1]})`}
            placeholder="700"
            inputMode="numeric"
            {...text("unitContent")}
          />
        </div>
        <Choice label="Đếm" options={CYCLES} value={draft.countCycle} onChange={(countCycle) => edit({ countCycle })} />
        <Toggle
          label={`Đếm cả ${draft.unitName.trim().toLowerCase() || "chai"} mở (0,1 đến 0,9)`}
          checked={draft.countsTenths}
          onChange={(countsTenths) => edit({ countsTenths })}
        />
        <TextField
          label="Báo sắp hết khi còn"
          inputMode="decimal"
          hint="Để trống thì chỉ báo khi hết."
          {...text("minQuantity")}
        />
        <TextField
          label="Mức VAT (%)"
          inputMode="decimal"
          maxLength={5}
          disabled={!canSetVat}
          hint={`Để trống thì theo mức chung của quán.${canSetVat ? "" : " Chỉ người được cấp quyền khai VAT mới sửa được."}`}
          {...text("vat")}
        />
        <TextField
          label="Mã hàng"
          maxLength={40}
          autoCapitalize="characters"
          hint={`Ba quán dùng cùng mã thì Tổng kho gộp chung.${item ? "" : " Để trống thì máy tự đặt theo tên."}`}
          {...text("code")}
        />
        {item ? <Toggle label="Đang dùng (tắt để ẩn)" checked={isActive} onChange={setIsActive} /> : null}
      </fieldset>
      <BottomBar>
        {failure || Object.keys(errors).length ? (
          <Notice
            tone="error"
            action={
              failure?.conflict ? (
                <Button type="button" variant="outline" onClick={onReload}>
                  Tải bản mới
                </Button>
              ) : undefined
            }
          >
            {failure?.message ?? "Còn chỗ chưa đúng, xem dòng chữ đỏ."}
          </Notice>
        ) : null}
        <Button type="submit" size="lg" disabled={sending}>
          {sending ? "Đang lưu…" : item ? "Lưu thay đổi" : "Thêm mặt hàng"}
        </Button>
      </BottomBar>
    </form>
  )
}

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly [T, string][]
  value: T
  onChange: (value: T) => void
}) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="grid gap-1.5">
      <span id={id} className="text-sm font-medium">
        {label}
      </span>
      <div className="flex gap-2">
        {options.map(([option, text]) => (
          <Button
            key={option}
            type="button"
            className="flex-1"
            variant={option === value ? "default" : "outline"}
            aria-pressed={option === value}
            onClick={() => onChange(option)}
          >
            {text}
          </Button>
        ))}
      </div>
    </div>
  )
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <FieldLabel htmlFor={id} className="min-h-11 flex-1 items-center">
        {label}
      </FieldLabel>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}
