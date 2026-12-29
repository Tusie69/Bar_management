/**
 * Đợt 4 — "Đề xuất chi": xem đề xuất gửi trong nhóm Telegram của quán. Chủ quán, Admin mở ở Trang Quản trị; Kế toán mở ở
 * khu Kế toán. Duyệt và ghi đã chi chỉ làm trong nhóm Telegram.
 */
import type { UseQueryResult } from "@tanstack/react-query"
import { ChevronDown, Download } from "lucide-react"
import { useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { PERIODS, periodRange } from "@/features/accounting/period"
import { downloadXlsx } from "@/features/accounting/xlsx"
import { Loaded, Notice, Panel, TextField } from "@/features/cashier-tools/parts"
import { venueDateString } from "@/lib/time"
import { httpClient } from "@/services"
import { formatNumberVnd, formatVnd } from "@/services/payment"
import { useCan } from "@/state/session"
import {
  filterProblem,
  usePeople,
  useProposal,
  useProposals,
  useSetPerson,
  type Filter,
  type Proposal,
  type ProposalList,
  type TelegramPerson,
} from "./spending-data"
import { parseAmountDigits, spendingSheets, STATUS_LABEL, UNKNOWN_AMOUNT } from "./spending-format"
import { BotLine, ProposalDetailView, ProposalSummary } from "./spending-parts"

/** Vẽ từng phần để máy yếu không đứng hình. File Excel luôn đủ. */
const PAGE = 50

export default function SpendingPage() {
  const canManagePeople = useCan("spending.people.manage")
  if (httpClient === null) return <Notice>Trang này cần kết nối máy chủ.</Notice>
  return (
    <div className="grid min-w-0 gap-4">
      <Proposals />
      {canManagePeople ? <People /> : null}
    </div>
  )
}

/** Tải lại hỏng thì giữ số cũ nhưng phải nói ra. */
function Fresh<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  return (
    <>
      {query.isError && query.data !== undefined ? (
        <Notice alert>Không tải lại được. Đang xem dữ liệu cũ.</Notice>
      ) : null}
      <Loaded query={query}>{children}</Loaded>
    </>
  )
}

function Proposals() {
  // Ngày lịch, không phải ngày kinh doanh: khớp ngày thấy trong Telegram.
  const [today] = useState(() => venueDateString(new Date()))
  const [filter, setFilter] = useState<Filter>(() => ({
    ...periodRange("month", today),
    sender: "",
    status: "",
    minVnd: null,
    maxVnd: null,
    unknown: false,
  }))
  const change = (part: Partial<Filter>) => setFilter((now) => ({ ...now, ...part }))
  const query = useProposals(filter)
  const problem = filterProblem(filter)
  return (
    <Panel
      title="Đề xuất chi"
      description="Đề xuất gửi trong nhóm Telegram của quán. Số này chỉ để theo dõi, không cộng vào doanh thu và két."
      actions={<ExportButton query={query} filter={filter} disabled={problem !== null} />}
    >
      {query.data ? <BotLine bot={query.data.bot} /> : null}
      <Filters filter={filter} change={change} today={today} senders={query.data?.senders ?? []} />
      {problem ? (
        <Notice alert>{problem}</Notice>
      ) : (
        <Fresh query={query}>
          {(data) => (
            <>
              <Totals data={data} filter={filter} change={change} />
              <List key={JSON.stringify(filter)} items={data.items} />
            </>
          )}
        </Fresh>
      )}
    </Panel>
  )
}

/** Số đang hiện là số cũ thì không cho xuất: file ra ngoài rồi không ai biết nó cũ. */
function ExportButton({
  query,
  filter: { from, to },
  disabled,
}: {
  query: UseQueryResult<ProposalList>
  filter: Filter
  disabled: boolean
}) {
  const { data } = query
  return (
    <Button
      type="button"
      className="h-11"
      disabled={disabled || !data?.items.length || query.isError || query.isPlaceholderData}
      onClick={() => {
        try {
          downloadXlsx(
            `de-xuat-chi-${from === to ? from : `${from}-den-${to}`}.xlsx`,
            spendingSheets(data!.items, data!.totals),
          )
        } catch {
          toast.error("Chưa tạo được file. Hãy thử lại.")
        }
      }}
    >
      <Download aria-hidden /> Tải Excel
    </Button>
  )
}

function Filters({
  filter,
  change,
  today,
  senders,
}: {
  filter: Filter
  change: (part: Partial<Filter>) => void
  today: string
  senders: ProposalList["senders"]
}) {
  const money = (key: "minVnd" | "maxVnd", label: string) => (
    <TextField
      id={`spending-${key}`}
      label={label}
      inputMode="numeric"
      maxLength={20}
      value={filter[key] === null ? "" : formatNumberVnd(filter[key])}
      onChange={(raw) => change({ [key]: parseAmountDigits(raw) })}
    />
  )
  return (
    <section className="grid gap-3" aria-label="Bộ lọc">
      <div className="flex flex-wrap gap-2">
        {PERIODS.map(({ key, label }) => {
          const range = periodRange(key, today)
          const active = range.from === filter.from && range.to === filter.to
          return (
            <Button
              key={key}
              type="button"
              className="h-11"
              variant={active ? "default" : "outline"}
              aria-pressed={active}
              onClick={() => change(range)}
            >
              {label}
            </Button>
          )
        })}
      </div>
      <div className="grid gap-3 min-[400px]:grid-cols-2 lg:grid-cols-5">
        <TextField
          id="spending-from"
          label="Từ ngày"
          type="date"
          value={filter.from}
          onChange={(from) => change({ from })}
        />
        <TextField id="spending-to" label="Đến ngày" type="date" value={filter.to} onChange={(to) => change({ to })} />
        <div className="grid min-w-0 content-start gap-1.5 max-lg:col-span-full">
          <Label htmlFor="spending-sender">Người gửi</Label>
          <select
            id="spending-sender"
            value={filter.sender}
            className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground"
            onChange={(event) => change({ sender: event.target.value })}
          >
            <option value="">Mọi người</option>
            {senders.map(({ key, name }) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </div>
        {filter.unknown ? null : (
          <div className="grid grid-cols-2 gap-3 max-lg:col-span-full lg:col-span-2">
            {money("minVnd", "Số tiền từ")}
            {money("maxVnd", "Số tiền đến")}
          </div>
        )}
      </div>
      <Label className="min-h-11 w-fit gap-2 text-sm">
        <Checkbox checked={filter.unknown} onCheckedChange={(checked) => change({ unknown: checked === true })} />
        Chỉ xem đề xuất {UNKNOWN_AMOUNT.toLowerCase()}
      </Label>
    </section>
  )
}

/** Bốn ô tổng cũng là bộ lọc trạng thái: chạm để lọc, chạm lại để bỏ. */
function Totals({
  data,
  filter,
  change,
}: {
  data: ProposalList
  filter: Filter
  change: (part: Partial<Filter>) => void
}) {
  return (
    <div role="group" aria-label="Tổng theo trạng thái, chạm để lọc" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {data.totals.map(({ status, count, amountVnd, unknownCount }) => {
        const active = filter.status === status
        return (
          <button
            key={status}
            type="button"
            aria-pressed={active}
            className={`grid min-w-0 content-start gap-0.5 rounded-xl border p-3 text-left focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none ${active ? "border-primary bg-accent" : "border-border bg-background"}`}
            onClick={() => change({ status: active ? "" : status })}
          >
            <span className="text-sm text-muted-foreground">
              {STATUS_LABEL[status]} ({count})
            </span>
            <span className="font-semibold break-words tabular-nums">{formatVnd(amountVnd)}</span>
            {unknownCount ? (
              <span className="text-xs text-destructive">
                {unknownCount} đề xuất {UNKNOWN_AMOUNT.toLowerCase()}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

function List({ items }: { items: readonly Proposal[] }) {
  const [shown, setShown] = useState(PAGE)
  const [openId, setOpenId] = useState<number | null>(null)
  if (!items.length) return <Notice>Không có đề xuất nào khớp bộ lọc.</Notice>
  return (
    <>
      <ul className="grid min-w-0 gap-2">
        {items.slice(0, shown).map((proposal) => {
          const open = openId === proposal.id
          return (
            <li key={proposal.id} className="min-w-0 rounded-xl border border-border bg-background">
              <button
                type="button"
                aria-expanded={open}
                className="flex w-full min-w-0 items-start gap-2 rounded-xl p-3 text-left focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none"
                onClick={() => setOpenId(open ? null : proposal.id)}
              >
                <span className="min-w-0 flex-1">
                  <ProposalSummary proposal={proposal} />
                </span>
                <ChevronDown className={`mt-0.5 size-5 shrink-0 ${open ? "rotate-180" : ""}`} aria-hidden />
              </button>
              {open ? (
                <div className="border-t border-border p-3">
                  <Detail id={proposal.id} />
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
      {items.length > shown ? (
        <Button type="button" variant="outline" className="h-11" onClick={() => setShown((count) => count + PAGE)}>
          Xem thêm ({items.length - shown})
        </Button>
      ) : null}
    </>
  )
}

function Detail({ id }: { id: number }) {
  const canEditAmount = useCan("spending.amount.edit")
  return (
    <Fresh query={useProposal(id)}>{(data) => <ProposalDetailView data={data} canEditAmount={canEditAmount} />}</Fresh>
  )
}

function People() {
  const query = usePeople()
  const save = useSetPerson()
  const set = (person: TelegramPerson, part: Partial<TelegramPerson>) => save.mutate({ ...person, ...part })
  return (
    <Panel
      title="Người duyệt và Kế toán"
      description="Chỉ áp cho nhóm Telegram của quán này. Chưa thấy ai thì nhờ người đó nhắn một tin trong nhóm rồi tải lại trang."
    >
      <Fresh query={query}>
        {({ people }) =>
          people.length ? (
            <ul className="grid gap-2">
              {people.map((person) => (
                <li
                  key={person.telegramUserId}
                  className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-border p-3"
                >
                  <span className="min-w-0 flex-1 basis-40 break-words">
                    <span className="font-medium">{person.displayName}</span>{" "}
                    <span className="text-xs text-muted-foreground">Mã {person.telegramUserId}</span>
                  </span>
                  <Label className="min-h-11 gap-2 text-sm">
                    <Switch
                      checked={person.canApprove}
                      disabled={save.isPending}
                      onCheckedChange={(canApprove) => set(person, { canApprove })}
                    />
                    Được duyệt
                  </Label>
                  <Label className="min-h-11 gap-2 text-sm">
                    <Switch
                      checked={person.canPay}
                      disabled={save.isPending}
                      onCheckedChange={(canPay) => set(person, { canPay })}
                    />
                    Được ghi đã chi
                  </Label>
                </li>
              ))}
            </ul>
          ) : (
            <Notice>Bot chưa thấy ai trong nhóm của quán này.</Notice>
          )
        }
      </Fresh>
    </Panel>
  )
}
