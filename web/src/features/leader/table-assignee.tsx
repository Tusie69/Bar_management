/** Đợt 4 — phục vụ phụ trách bàn: ai cũng thấy tên, leader giữ khu và quản lý đổi được ngay trong cửa sổ bàn. */
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { UserRound } from "lucide-react"
import { toast } from "sonner"
import type { FloorTableState, TableView } from "@/domain/models"
import { isApiError } from "@/services"
import { refreshAll } from "@/services/live-refresh"
import { assignTable, type ServicePerson } from "./pending-order-api"
import { useMyService } from "./use-leader"

type Assignee = NonNullable<FloorTableState["assignee"]>

export function TableAssigneeView({
  assignee,
  me,
  people,
  busy,
  onAssign,
}: {
  assignee: Assignee | null
  me: number | null
  /** `null`: người này không giao bàn được, chỉ xem. */
  people: readonly ServicePerson[] | null
  busy: boolean
  onAssign: (membershipId: number | null) => void
}) {
  if (!people) {
    if (!assignee) return null
    return (
      <p className="flex items-center gap-1.5 text-sm">
        <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-medium">
          {assignee.membershipId === me ? "Bàn của bạn" : `Phụ trách: ${assignee.name}`}
        </span>
      </p>
    )
  }
  // Người đang phụ trách có thể vừa bị khoá tài khoản: vẫn phải hiện đúng tên, không nhảy sang người khác.
  const listed = !assignee || people.some((person) => person.membershipId === assignee.membershipId)
  return (
    <label className="grid grid-cols-[auto_1fr] items-center gap-2 text-sm font-medium">
      Phụ trách bàn
      <select
        className="h-11 min-w-0 rounded-lg border bg-background px-3 text-base font-normal"
        value={assignee?.membershipId ?? ""}
        disabled={busy}
        onChange={(event) => onAssign(event.target.value ? Number(event.target.value) : null)}
      >
        <option value="">Chưa giao ai</option>
        {listed ? null : <option value={assignee.membershipId}>{assignee.name}</option>}
        {people.map((person) => (
          <option key={person.membershipId} value={person.membershipId}>
            {person.displayName}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Giao cả cụm một lần. Bàn của cụm nằm ở khu khác thì để leader khu đó giao. */
export function TableAssignee({ tables, assignee }: { tables: readonly TableView[]; assignee: Assignee | null }) {
  const queryClient = useQueryClient()
  const { data: mine } = useMyService()
  const own = mine ? tables.filter((table) => mine.isManager || mine.zones.includes(table.zoneCode)) : []
  const assign = useMutation({
    mutationFn: (membershipId: number | null) => Promise.all(own.map((table) => assignTable(table.id, membershipId))),
    onError: (error: unknown) =>
      void toast.error(isApiError(error) ? error.message : "Chưa giao được bàn. Thử lại sau."),
    onSettled: () => refreshAll(queryClient),
  })
  return (
    <TableAssigneeView
      assignee={assignee}
      me={mine?.membershipId ?? null}
      people={own.length ? mine!.people : null}
      busy={assign.isPending}
      onAssign={(membershipId) => assign.mutate(membershipId)}
    />
  )
}
