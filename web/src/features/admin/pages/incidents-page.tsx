/**
 * Nhật ký sự cố — xem lại nhân viên đã bấm gì và máy báo gì, khi họ không mô tả được lỗi.
 *
 * Mặc định chỉ hiện lỗi. Mở một dòng thì thấy các thao tác ngay trước nó trên đúng máy đó. Dữ liệu tự xoá
 * sau 48 giờ và không chứa tên hay số điện thoại khách.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { AlertTriangle, ChevronDown, LoaderCircle, RefreshCw } from "lucide-react"
import { useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { api } from "@/services"
import type { IncidentEntryView } from "@/services/contracts"
import { fmtAuditTime } from "../audit-format"
import { describeIncident } from "../incident-format"

const PAGE_SIZE = 50
const FIELD =
  "h-10 w-full min-w-0 rounded-md border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-sm text-[var(--adm-text)]"

/** Ô giờ là giờ quán, không phải múi giờ của máy đang xem. */
const toInstant = (local: string) => (local ? new Date(`${local}:00+07:00`).toISOString() : undefined)

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Lỗi không xác định."
}

export default function AdminIncidentsPage() {
  const [errorsOnly, setErrorsOnly] = useState(true)
  const [userId, setUserId] = useState("")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [openId, setOpenId] = useState<number | null>(null)

  const staff = useQuery({
    queryKey: ["admin", "incident-staff"],
    queryFn: () => api.listIncidentStaff(),
    retry: false,
  })
  const list = useInfiniteQuery({
    queryKey: ["admin", "incidents", errorsOnly, userId, from, to],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listIncidents({
        errorsOnly,
        limit: PAGE_SIZE,
        userId: userId ? Number(userId) : undefined,
        from: toInstant(from),
        to: toInstant(to),
        before: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  })
  const rows = list.data?.pages.flatMap((page) => page.entries) ?? []
  const filtered = Boolean(userId || from || to)

  return (
    <div className="grid min-w-0 gap-4">
      <div data-adm-reveal className="grid min-w-0 gap-3">
        <div role="group" aria-label="Loại dòng" className="flex flex-wrap gap-2">
          <Choice label="Chỉ lỗi" active={errorsOnly} onClick={() => setErrorsOnly(true)} />
          <Choice label="Mọi thao tác" active={!errorsOnly} onClick={() => setErrorsOnly(false)} />
          <Button
            type="button"
            variant="outline"
            className="ml-auto bg-[var(--adm-surface)]"
            disabled={list.isFetching}
            onClick={() => {
              void list.refetch()
              void staff.refetch()
            }}
          >
            <RefreshCw className={`size-4 ${list.isFetching ? "animate-spin" : ""}`} aria-hidden />
            Tải lại
          </Button>
        </div>
        <div className="grid min-w-0 gap-2.5 sm:grid-cols-3">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="incident-staff">Nhân viên</Label>
            <select
              id="incident-staff"
              className={FIELD}
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
            >
              <option value="">Tất cả nhân viên</option>
              {staff.data?.staff.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="incident-from">Từ lúc</Label>
            <Input
              id="incident-from"
              type="datetime-local"
              className={FIELD}
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="incident-to">Đến lúc</Label>
            <Input
              id="incident-to"
              type="datetime-local"
              className={FIELD}
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
        </div>
      </div>

      <section data-adm-reveal className="adm-card min-w-0 p-4 sm:p-5">
        <h2 className="adm-h2">{errorsOnly ? "Lỗi trên máy nhân viên" : "Thao tác trên máy nhân viên"}</h2>
        <p className="adm-supporting mt-0.5 text-[var(--adm-text-muted)]">
          Chỉ giữ 48 giờ rồi tự xóa. Bấm vào một dòng để xem các thao tác ngay trước đó trên cùng máy.
        </p>

        {list.isPending ? (
          <div className="mt-5 grid gap-3" aria-busy="true">
            <p className="sr-only">Đang tải nhật ký…</p>
            {[1, 2, 3, 4].map((item) => (
              <Skeleton key={item} className="h-14 w-full rounded-xl" />
            ))}
          </div>
        ) : list.isError && rows.length === 0 ? (
          <div
            role="alert"
            className="mt-5 grid gap-2.5 rounded-xl border border-[var(--adm-state-late)]/25 bg-[var(--adm-tint-red)] p-4"
          >
            <p className="adm-h3 flex items-center gap-2 text-[var(--admin-state-late-ink)]">
              <AlertTriangle className="size-4 shrink-0" aria-hidden /> Không tải được nhật ký
            </p>
            <p className="adm-body break-words text-[var(--adm-text-muted)]">{message(list.error)}</p>
          </div>
        ) : rows.length === 0 ? (
          <p className="adm-body mt-5 rounded-xl border border-dashed border-[var(--adm-border)] p-6 text-center text-[var(--adm-text-muted)]">
            {filtered
              ? "Không có dòng nào khớp bộ lọc."
              : errorsOnly
                ? "Không có lỗi nào trong 48 giờ qua."
                : "Chưa có thao tác nào trong 48 giờ qua."}
          </p>
        ) : (
          <>
            <ul className="mt-4 divide-y divide-[var(--adm-border-subtle)]">
              {rows.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-expanded={openId === entry.id}
                    onClick={() => setOpenId((current) => (current === entry.id ? null : entry.id))}
                    className="flex w-full min-w-0 items-start gap-2 rounded-md py-3 text-left hover:bg-[var(--adm-canvas)]"
                  >
                    <EntryLine entry={entry} />
                    <ChevronDown
                      className={`mt-0.5 size-4 shrink-0 text-[var(--adm-text-muted)] ${openId === entry.id ? "rotate-180" : ""}`}
                      aria-hidden
                    />
                  </button>
                  {openId === entry.id ? <IncidentContext id={entry.id} /> : null}
                </li>
              ))}
            </ul>
            {list.hasNextPage ? (
              <Button
                type="button"
                variant="outline"
                className="mt-3 bg-[var(--adm-surface)]"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {list.isFetchingNextPage ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
                Xem thêm
              </Button>
            ) : null}
          </>
        )}
      </section>
    </div>
  )
}

function EntryLine({ entry, showActor = true }: { entry: IncidentEntryView; showActor?: boolean }) {
  const { title, detail } = describeIncident(entry)
  return (
    <span className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[8.5rem_1fr] sm:gap-x-3">
      <span className="adm-caption pt-0.5 text-[var(--adm-text-muted)] tabular-nums">
        {fmtAuditTime(entry.occurredAt)}
      </span>
      <span className="min-w-0">
        <span className="adm-body block break-words text-[var(--adm-text)]">
          {entry.isError ? (
            <Badge
              variant="secondary"
              className="mr-1.5 bg-[var(--adm-tint-red)] align-middle text-[var(--admin-state-late-ink)]"
            >
              Lỗi
            </Badge>
          ) : null}
          {title}
        </span>
        <span className="adm-caption block break-words text-[var(--adm-text-muted)]">
          {showActor ? `${entry.actor ?? "Không rõ người dùng"} · ${entry.device ?? "Không rõ máy"} · ` : ""}
          {detail}
        </span>
      </span>
    </span>
  )
}

function IncidentContext({ id }: { id: number }) {
  const context = useQuery({
    queryKey: ["admin", "incident-context", id],
    queryFn: () => api.getIncidentContext(id),
    retry: false,
  })
  return (
    <div className="mb-3 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-canvas)] p-3 sm:p-4">
      <p className="adm-h3">Các thao tác ngay trước đó</p>
      {context.isPending ? (
        <Skeleton className="mt-2 h-16 w-full rounded-lg" />
      ) : context.isError ? (
        <p role="alert" className="adm-body mt-2 text-[var(--admin-state-late-ink)]">
          {message(context.error)}
        </p>
      ) : (
        <ol className="mt-2 grid gap-2">
          {context.data.entries.map((entry) => (
            <li
              key={entry.id}
              aria-current={entry.id === id ? "true" : undefined}
              className={entry.id === id ? "rounded-md bg-[var(--adm-surface)] p-2 font-medium" : "px-2"}
            >
              <EntryLine entry={entry} showActor={false} />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function Choice({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={active}
      onClick={onClick}
      className={
        active
          ? "border-[var(--adm-action)] bg-[var(--adm-tint-blue)] text-[var(--adm-action-active)] hover:bg-[var(--adm-tint-blue-hover)] hover:text-[var(--adm-action-active)]"
          : "bg-[var(--adm-surface)] text-[var(--adm-text)]"
      }
    >
      {label}
    </Button>
  )
}
