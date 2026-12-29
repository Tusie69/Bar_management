/**
 * Đợt 4 · Admin · Nhóm và khu (`/admin/service-teams`).
 *
 * Ba việc: ai giữ khu nào hôm nay (và giao thay khi leader nghỉ), lịch bốn tuần, và nhóm gồm những ai. Khu xoay tự động
 * mỗi thứ Hai lúc 05:00; sửa một tuần thì các tuần sau xoay tiếp từ tuần đó.
 */
import { AlertTriangle, LoaderCircle, Plus, Save } from "lucide-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useId, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { reportError } from "@/hooks/use-action"
import { useVenueSettings } from "@/hooks/use-data"
import { fmtBusinessDate } from "@/lib/time"
import { ReportProblem } from "./reports-page"
import {
  fetchServiceSchedule,
  saveServiceChange,
  type ServiceChange,
  type ServiceSchedule,
  type ServiceTeam,
  type ServiceWeek,
  type ZoneTeams,
} from "./service-teams-api"
import {
  coverOf,
  personChoices,
  TEAM_NAME_MAX,
  teamFormOf,
  teamIssue,
  teamPayload,
  weekLabel,
  weekSaved,
  zonesWithoutLeader,
} from "./service-teams-model"
import { FieldIssue, Group } from "./settings-group"

const QUERY_KEY = ["admin", "service-teams"] as const
const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 text-base sm:text-sm"

type Save = (change: ServiceChange, done: string, after?: () => void) => void

interface SectionProps {
  schedule: ServiceSchedule
  busy: boolean
  save: Save
}

export default function ServiceTeamsPage() {
  const queryClient = useQueryClient()
  const leaderOrdersOn = useVenueSettings().data?.leaderOrders?.enabled ?? false
  const schedule = useQuery({ queryKey: QUERY_KEY, queryFn: fetchServiceSchedule, retry: false })
  const change = useMutation({
    mutationFn: ({ change }: { change: ServiceChange; done: string; after?: () => void }) => saveServiceChange(change),
    onSuccess: (next, { done, after }) => {
      queryClient.setQueryData(QUERY_KEY, next)
      after?.()
      toast.success(done)
    },
    onError: (error) => {
      reportError(error)
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    },
  })
  if (schedule.isPending)
    return (
      <div className="grid gap-4">
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    )
  if (schedule.isError) return <ReportProblem error={schedule.error} onRetry={() => void schedule.refetch()} />

  const section: SectionProps = {
    schedule: schedule.data,
    busy: change.isPending,
    save: (next, done, after) => change.mutate({ change: next, done, after }),
  }
  return (
    <div className="grid min-w-0 gap-4">
      <ZoneAlert zones={zonesWithoutLeader(schedule.data)} leaderOrdersOn={leaderOrdersOn} />
      <TodaySection {...section} />
      <WeeksSection {...section} />
      <TeamsSection {...section} />
    </div>
  )
}

export function ZoneAlert({ zones, leaderOrdersOn }: { zones: readonly string[]; leaderOrdersOn: boolean }) {
  if (!zones.length) return null
  return (
    <section
      role="alert"
      className="adm-card flex min-w-0 items-start gap-3 border-[var(--adm-state-late)]/35 bg-[var(--adm-tint-red)] p-4 sm:p-5"
    >
      <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[var(--adm-state-late)]" aria-hidden />
      <div className="grid gap-1">
        {zones.map((zone) => (
          <p key={zone} className="adm-h3">{`${zone} chưa có leader`}</p>
        ))}
        <p className="adm-body">
          {leaderOrdersOn
            ? "Đơn ở đây vẫn nhận nhưng nằm chờ, chưa ai duyệt được. Giao người giữ khu ngay bên dưới."
            : "Khai đủ leader cho mọi khu rồi mới bật được Leader duyệt đơn ở trang Cấu hình."}
        </p>
      </div>
    </section>
  )
}

function TodaySection({ schedule, busy, save }: SectionProps) {
  const id = useId()
  const thisWeek = schedule.weeks[0]
  return (
    <Group
      title={`Giữ khu hôm nay, ${fmtBusinessDate(schedule.businessDate)}`}
      description="Leader nghỉ thì giao khu cho người khác. Chỉ có hiệu lực tới 05:00 sáng mai, rồi khu về lại leader theo lịch."
    >
      <ul className="grid gap-3 sm:grid-cols-2">
        {schedule.zones.map((zone) => {
          const holder = schedule.leaders.find((entry) => entry.zoneCode === zone.code)?.leader ?? null
          const team = schedule.teams.find((entry) => entry.id === thisWeek?.teams[zone.code])
          const planned = schedule.people.find((person) => person.membershipId === team?.leaderMembershipId)
          return (
            <li key={zone.code} className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-${zone.code}`} className="adm-label">
                {zone.name}
              </Label>
              <select
                id={`${id}-${zone.code}`}
                className={SELECT_CLASS}
                disabled={busy}
                value={coverOf(schedule, zone.code) ?? ""}
                onChange={(event) =>
                  save(
                    {
                      kind: "cover",
                      businessDate: schedule.businessDate,
                      zoneCode: zone.code,
                      membershipId: event.target.value ? Number(event.target.value) : null,
                    },
                    event.target.value
                      ? `Đã giao ${zone.name} cho người thay.`
                      : `${zone.name} về lại leader theo lịch.`,
                  )
                }
              >
                <option value="">{`Theo lịch: ${planned?.displayName ?? "chưa có ai"}`}</option>
                {schedule.people.map((person) => (
                  <option key={person.membershipId} value={person.membershipId}>
                    {`Giao thay: ${person.displayName}`}
                  </option>
                ))}
              </select>
              <p className={holder ? "adm-supporting" : "adm-error"}>
                {holder ? `Đang giữ: ${holder.displayName}` : "Chưa có leader"}
              </p>
            </li>
          )
        })}
      </ul>
    </Group>
  )
}

function WeeksSection(props: SectionProps) {
  return (
    <Group
      title="Lịch khu bốn tuần"
      description="Khu tự xoay mỗi thứ Hai lúc 05:00. Sửa một tuần thì các tuần sau xoay tiếp từ tuần đó."
    >
      <ul className="grid gap-3 lg:grid-cols-2">
        {props.schedule.weeks.map((week, index) => (
          // Khoá theo lịch đang lưu: máy khác vừa đổi thì bản nháp dựng lại.
          <WeekForm
            key={`${week.weekStart}:${JSON.stringify(week.teams)}`}
            week={week}
            current={index === 0}
            {...props}
          />
        ))}
      </ul>
    </Group>
  )
}

function WeekForm({ week, current, schedule, busy, save }: SectionProps & { week: ServiceWeek; current: boolean }) {
  const id = useId()
  const [draft, setDraft] = useState<ZoneTeams>(() =>
    Object.fromEntries(schedule.zones.map((zone) => [zone.code, week.teams[zone.code] ?? null])),
  )
  const unchanged = weekSaved(week, draft)
  return (
    <li className="grid min-w-0 content-start gap-3 rounded-xl border border-[var(--adm-border)] p-3">
      <p className="adm-h3">
        {weekLabel(week.weekStart)}
        <span className="adm-caption ml-2 font-normal">
          {[current ? "tuần này" : null, week.isManual ? "đã sửa tay" : "tự xoay"].filter(Boolean).join(", ")}
        </span>
      </p>
      <div className="grid grid-cols-2 gap-2">
        {schedule.zones.map((zone) => (
          <div key={zone.code} className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-${zone.code}`} className="adm-caption">
              {zone.name}
            </Label>
            <select
              id={`${id}-${zone.code}`}
              className={SELECT_CLASS}
              disabled={busy}
              value={draft[zone.code] ?? ""}
              onChange={(event) =>
                setDraft({ ...draft, [zone.code]: event.target.value ? Number(event.target.value) : null })
              }
            >
              <option value="">Chưa có nhóm</option>
              {schedule.teams
                .filter((team) => team.isActive || team.id === draft[zone.code])
                .map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.isActive ? team.name : `${team.name} (ngưng)`}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
      {unchanged ? null : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              save(
                { kind: "week", weekStart: week.weekStart, teams: draft },
                `Đã lưu lịch tuần ${weekLabel(week.weekStart)}.`,
              )
            }
          >
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Lưu tuần này
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              setDraft(Object.fromEntries(schedule.zones.map((zone) => [zone.code, week.teams[zone.code] ?? null])))
            }
          >
            Bỏ sửa
          </Button>
        </div>
      )}
    </li>
  )
}

function TeamsSection(props: SectionProps) {
  const [adding, setAdding] = useState(false)
  return (
    <Group title="Nhóm" description="Mỗi nhóm một leader. Một người chỉ ở một nhóm.">
      <ul className="grid gap-3 lg:grid-cols-2">
        {props.schedule.teams.map((team) => (
          <TeamForm key={`${team.id}:${team.version}`} team={team} {...props} />
        ))}
        {adding ? <TeamForm key="new" team={null} onClose={() => setAdding(false)} {...props} /> : null}
      </ul>
      {adding ? null : (
        <div>
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-4" aria-hidden /> Thêm nhóm
          </Button>
        </div>
      )}
    </Group>
  )
}

function TeamForm({
  team,
  schedule,
  busy,
  save,
  onClose,
}: SectionProps & { team: ServiceTeam | null; onClose?: () => void }) {
  const id = useId()
  const stored = teamFormOf(team, schedule.teams, schedule.people)
  const [form, setForm] = useState(stored)
  const choices = personChoices(schedule, team?.id ?? null)
  const issue = teamIssue(form)
  const changed = JSON.stringify(teamPayload(form)) !== JSON.stringify(teamPayload(stored))
  const members = new Set(teamPayload(form).memberIds)
  return (
    <li className="grid min-w-0 content-start gap-3 rounded-xl border border-[var(--adm-border)] p-3">
      <div className="flex min-w-0 items-end gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <Label htmlFor={`${id}-name`} className="adm-label">
            Tên nhóm
          </Label>
          <Input
            id={`${id}-name`}
            className="h-11 bg-[var(--adm-surface)]"
            value={form.name}
            maxLength={TEAM_NAME_MAX}
            placeholder="Nhóm 1"
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </div>
        <div className="flex h-11 items-center gap-2">
          <Label htmlFor={`${id}-active`} className="adm-caption">
            {form.isActive ? "Đang dùng" : "Ngưng"}
          </Label>
          <Switch
            id={`${id}-active`}
            checked={form.isActive}
            onCheckedChange={(isActive) => setForm({ ...form, isActive })}
          />
        </div>
      </div>
      <FieldIssue id={`${id}-name`} message={changed ? (issue ?? undefined) : undefined} />
      <div className="grid gap-1">
        <Label htmlFor={`${id}-leader`} className="adm-label">
          Leader
        </Label>
        <select
          id={`${id}-leader`}
          className={SELECT_CLASS}
          value={form.leaderMembershipId ?? ""}
          onChange={(event) =>
            setForm({ ...form, leaderMembershipId: event.target.value ? Number(event.target.value) : null })
          }
        >
          <option value="">Chưa có leader</option>
          {choices.map((person) => (
            <option key={person.membershipId} value={person.membershipId} disabled={person.otherTeam !== null}>
              {person.otherTeam ? `${person.displayName} (${person.otherTeam})` : person.displayName}
            </option>
          ))}
        </select>
      </div>
      <details open={team === null}>
        <summary className="adm-label flex min-h-11 cursor-pointer items-center">{`Người trong nhóm: ${members.size}`}</summary>
        <ul className="grid max-h-64 grid-cols-1 overflow-y-auto sm:grid-cols-2">
          {choices.map((person) => {
            const leads = person.membershipId === form.leaderMembershipId
            return (
              <li key={person.membershipId}>
                <label className="adm-body flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={members.has(person.membershipId)}
                    disabled={leads || person.otherTeam !== null}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        memberIds: event.target.checked
                          ? [...form.memberIds, person.membershipId]
                          : form.memberIds.filter((member) => member !== person.membershipId),
                      })
                    }
                  />
                  <span className="min-w-0 break-words">
                    {person.displayName}
                    {leads || person.otherTeam ? (
                      <span className="adm-caption">{leads ? " (leader)" : ` (${person.otherTeam})`}</span>
                    ) : null}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      </details>
      {changed || !team ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={busy || issue !== null}
            onClick={() =>
              save({ kind: "team", team, input: teamPayload(form) }, `Đã lưu ${form.name.trim()}.`, onClose)
            }
          >
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Lưu nhóm
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => (onClose ? onClose() : setForm(stored))}
          >
            Bỏ
          </Button>
        </div>
      ) : null}
    </li>
  )
}
