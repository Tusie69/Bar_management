/**
 * Việc 505, đợt 2 — khai công thức món và bật trừ hàng đã bán. Dùng ở Tổng kho và ở /kho cho người được tích quyền.
 *
 * Như màn VAT, nơi dùng đưa vào cách đọc và ghi: Tổng kho phải ghi đúng quán đang chọn.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, X } from "lucide-react"
import { useId, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { httpClient } from "@/services"
import { useCan, useSession } from "@/state/session"
import { CARD } from "./keeper-format"
import { LoadGate, Notice, SearchBox } from "./keeper-ui"
import {
  dishTitle,
  draftOf,
  filterDishes,
  missingDishes,
  parseDraft,
  RECIPE_UNIT,
  recipeText,
  type RecipeCatalog,
  type RecipeDish,
  type RecipeEntry,
  type RecipeItem,
  type RecipeMode,
} from "./recipe-model"

export interface RecipeSource {
  venueId: number
  read: () => Promise<{ catalog: RecipeCatalog; canEdit: boolean }>
  save: (entries: RecipeEntry[]) => Promise<unknown>
  setDeduction: (input: { enabled: boolean; version: number }) => Promise<unknown>
}

/** Quán đang đăng nhập. */
export function CurrentVenueRecipes() {
  const venueId = useSession((state) => state.principal?.venueId ?? 0)
  const canEdit = useCan("stock.recipe.manage")
  const client = () => {
    if (!httpClient) throw new Error("Kho cần kết nối máy chủ.")
    return httpClient
  }
  return (
    <RecipePanel
      source={{
        venueId,
        read: async () => ({ catalog: await client().get<RecipeCatalog>("/inventory/recipes"), canEdit }),
        save: (entries) => client().request("PUT", "/inventory/recipes", { entries }),
        setDeduction: (input) => client().request("PUT", "/inventory/sales-deduction", input),
      }}
    />
  )
}

export function RecipePanel({ source }: { source: RecipeSource }) {
  const query = useQuery({
    queryKey: ["inventory", source.venueId, "recipes"],
    queryFn: source.read,
    staleTime: 10_000,
  })
  return (
    <LoadGate query={query}>
      {({ catalog, canEdit }) => (
        <RecipeEditor catalog={catalog} canEdit={canEdit} source={source} reload={() => query.refetch()} />
      )}
    </LoadGate>
  )
}

const TIME = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  hour: "2-digit",
  minute: "2-digit",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
})

function RecipeEditor({
  catalog,
  canEdit,
  source,
  reload,
}: {
  catalog: RecipeCatalog
  canEdit: boolean
  source: RecipeSource
  reload: () => Promise<unknown>
}) {
  const [query, setQuery] = useState("")
  const [onlyMissing, setOnlyMissing] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const missing = missingDishes(catalog.menu).length
  const shown = filterDishes(catalog.menu, query, onlyMissing)
  return (
    <div className="grid min-w-0 gap-3 pb-4">
      <DeductionCard catalog={catalog} missing={missing} canEdit={canEdit} source={source} reload={reload} />
      <SearchBox value={query} onChange={setQuery} label="Tìm món" />
      <Button
        type="button"
        className="justify-self-start"
        variant={onlyMissing ? "default" : "outline"}
        aria-pressed={onlyMissing}
        onClick={() => setOnlyMissing((value) => !value)}
      >
        Chưa có công thức ({missing})
      </Button>
      {shown.length ? (
        <ul className={`${CARD} divide-y divide-border-subtle overflow-hidden`}>
          {shown.map((dish) => (
            <li key={dish.variantId} className="grid gap-3 px-3 py-2">
              <div className="flex min-h-11 items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-words">{dishTitle(dish)}</span>
                  <span className="block text-xs break-words text-muted-foreground">
                    {recipeText(dish, catalog.items)}
                    {dish.soldQuantity ? ` · bán ${dish.soldQuantity} phần trong 30 ngày` : ""}
                    {dish.isSold ? "" : " · đang ngừng bán"}
                  </span>
                </span>
                {canEdit && editing !== dish.variantId ? (
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`${dish.recipe ? "Sửa" : "Khai"} công thức ${dishTitle(dish)}`}
                    onClick={() => setEditing(dish.variantId)}
                  >
                    {dish.recipe ? "Sửa" : "Khai"}
                  </Button>
                ) : null}
              </div>
              {canEdit && editing === dish.variantId ? (
                <RecipeForm
                  dish={dish}
                  items={catalog.items}
                  save={source.save}
                  reload={reload}
                  onClose={() => setEditing(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className={`${CARD} p-6 text-center text-sm text-muted-foreground`}>
          {catalog.menu.length ? "Không có món nào khớp." : "Thực đơn của quán chưa có món."}
        </p>
      )}
    </div>
  )
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Chưa lưu được. Hãy thử lại.")

function DeductionCard({
  catalog,
  missing,
  canEdit,
  source,
  reload,
}: {
  catalog: RecipeCatalog
  missing: number
  canEdit: boolean
  source: RecipeSource
  reload: () => Promise<unknown>
}) {
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const enabled = catalog.salesFrom !== null
  const change = useMutation({
    mutationFn: () => source.setDeduction({ enabled: !enabled, version: catalog.settingsVersion }),
    onSuccess: async () => {
      setConfirming(false)
      toast.success(enabled ? "Đã ngừng trừ hàng đã bán" : "Đã bắt đầu trừ hàng đã bán")
      await queryClient.invalidateQueries({ queryKey: ["inventory"] })
    },
    onError: () => reload(),
  })
  return (
    <section className={`${CARD} grid gap-2 p-3`} aria-label="Trừ hàng đã bán">
      <p className="font-semibold">
        {catalog.salesFrom === null
          ? "Chưa trừ hàng đã bán"
          : `Đang trừ hàng đã bán, từ ${TIME.format(new Date(catalog.salesFrom))}`}
      </p>
      {missing ? (
        <p className="text-sm">
          Còn {missing} món chưa có công thức. Khi các món này được bán, app chưa kết luận được là thiếu hàng.
        </p>
      ) : null}
      {confirming ? (
        <p className="text-sm">
          {enabled
            ? "Ngừng trừ thì số đáng lẽ còn sẽ không tính món đã bán nữa. Bật lại sau này sẽ tính từ lúc bật lại."
            : "App chỉ trừ món gọi từ lúc này trở đi. Nên đếm hàng ngay sau khi bật để có mốc đúng."}
        </p>
      ) : null}
      {change.isError ? <Notice tone="error">{messageOf(change.error)}</Notice> : null}
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={enabled ? "outline" : "default"}
            disabled={change.isPending}
            onClick={() => (confirming ? change.mutate() : setConfirming(true))}
          >
            {change.isPending
              ? "Đang lưu…"
              : `${confirming ? "Xác nhận " : ""}${enabled ? (confirming ? "ngừng trừ" : "Ngừng trừ") : confirming ? "bắt đầu trừ" : "Bắt đầu trừ"}`}
          </Button>
          {confirming ? (
            <Button type="button" variant="ghost" disabled={change.isPending} onClick={() => setConfirming(false)}>
              Thôi
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function RecipeForm({
  dish,
  items,
  save,
  reload,
  onClose,
}: {
  dish: RecipeDish
  items: RecipeItem[]
  save: RecipeSource["save"]
  reload: () => Promise<unknown>
  onClose: () => void
}) {
  const modeName = useId()
  const queryClient = useQueryClient()
  // Công thức người khai đang nhìn thấy lúc mở. Máy khác sửa trong lúc đó thì máy chủ từ chối thay vì ghi đè ngầm.
  const [opened] = useState(dish.recipe)
  const [draft, setDraft] = useState(() => draftOf(dish))
  const [mode, setMode] = useState<RecipeMode>("NOW")
  const [error, setError] = useState<string>()
  const mutation = useMutation({
    mutationFn: (lines: RecipeEntry["lines"]) =>
      save([{ variantId: dish.variantId, recipeId: opened?.id ?? null, mode, lines }]),
    onSuccess: async () => {
      toast.success(`Đã lưu công thức ${dishTitle(dish)}`)
      onClose()
      await queryClient.invalidateQueries({ queryKey: ["inventory"] })
    },
    onError: () => reload(),
  })
  const change = (index: number, patch: Partial<(typeof draft)[number]>) => {
    setError(undefined)
    setDraft((lines) => lines.map((line, at) => (at === index ? { ...line, ...patch } : line)))
  }
  const submit = () => {
    const parsed = parseDraft(draft)
    if (parsed.ok) mutation.mutate(parsed.lines)
    else setError(parsed.error)
  }

  return (
    <form
      className="grid gap-3 rounded-xl bg-muted p-3"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-3">
        <p className="text-sm font-medium">Một phần bán ra dùng</p>
        {draft.map((line, index) => {
          const item = items.find((candidate) => String(candidate.id) === line.itemId)
          return (
            <div
              key={index}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
            >
              <select
                aria-label={`Mặt hàng ${index + 1}`}
                value={line.itemId}
                onChange={(event) => change(index, { itemId: event.target.value })}
                className="col-span-2 h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base sm:col-span-1"
              >
                <option value="">Chọn mặt hàng</option>
                {items
                  .filter((candidate) => candidate.isActive || String(candidate.id) === line.itemId)
                  .map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                      {candidate.isActive ? "" : " (ngừng dùng)"}
                    </option>
                  ))}
              </select>
              <span className="flex items-center gap-2">
                <Input
                  aria-label={`Lượng dùng ${index + 1}`}
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={10}
                  className="h-11 w-24 bg-background"
                  value={line.quantity}
                  onChange={(event) => change(index, { quantity: event.target.value })}
                />
                <span className="w-8 text-sm">{item ? RECIPE_UNIT[item.baseUnit] : ""}</span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Bỏ dòng ${index + 1}`}
                disabled={draft.length === 1}
                onClick={() => setDraft((lines) => lines.filter((_, at) => at !== index))}
              >
                <X aria-hidden />
              </Button>
            </div>
          )
        })}
        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          onClick={() => setDraft((lines) => [...lines, { itemId: "", quantity: "" }])}
        >
          <Plus aria-hidden /> Thêm hàng
        </Button>
        {opened ? (
          <div role="radiogroup" aria-label="Áp dụng" className="grid gap-1">
            {(
              [
                ["NOW", "Áp dụng từ bây giờ, số cũ giữ nguyên"],
                ["CORRECTION", "Công thức cũ ghi sai, tính lại cả món đã bán"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={modeName}
                  className="size-5 shrink-0"
                  checked={mode === value}
                  onChange={() => setMode(value)}
                />
                {label}
              </label>
            ))}
          </div>
        ) : null}
      </fieldset>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {mutation.isError ? <Notice tone="error">{messageOf(mutation.error)}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Đang lưu…" : "Lưu công thức"}
        </Button>
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => mutation.mutate([])}>
          Không dùng hàng trong kho
        </Button>
        <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={onClose}>
          Thôi
        </Button>
      </div>
    </form>
  )
}
