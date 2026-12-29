/** Đợt 4 — luật của trang "Nhóm và khu". Hàm thuần. */
import { addDays } from "@/lib/time"
import type {
  ServicePerson,
  ServiceSchedule,
  ServiceTeam,
  ServiceTeamInput,
  ServiceWeek,
  ZoneTeams,
} from "./service-teams-api"

export const TEAM_NAME_MAX = 60

export function zonesWithoutLeader({ zones, leaders }: ServiceSchedule): string[] {
  const missing = new Set(leaders.filter((entry) => !entry.leader).map((entry) => entry.zoneCode))
  return zones.filter((zone) => missing.has(zone.code)).map((zone) => zone.name)
}

const shortDate = (date: string) => date.slice(5).split("-").reverse().join("/")

export const weekLabel = (weekStart: string): string => `${shortDate(weekStart)} – ${shortDate(addDays(weekStart, 6))}`

/** Người được giao thay khu này hôm nay. */
export function coverOf({ covers, businessDate }: ServiceSchedule, zoneCode: string): number | null {
  return (
    covers.find((cover) => cover.businessDate === businessDate && cover.zoneCode === zoneCode)?.membershipId ?? null
  )
}

export const weekSaved = (week: ServiceWeek, draft: ZoneTeams): boolean =>
  Object.keys(draft).every((zone) => (week.teams[zone] ?? null) === draft[zone])

/** Một người chỉ ở một nhóm: ai đang ở nhóm khác thì nói tên nhóm đó. */
export function personChoices(
  { people, teams }: Pick<ServiceSchedule, "people" | "teams">,
  teamId: number | null,
): (ServicePerson & { otherTeam: string | null })[] {
  return people.map((person) => ({
    ...person,
    otherTeam: teams.find((team) => team.id !== teamId && team.memberIds.includes(person.membershipId))?.name ?? null,
  }))
}

/** Người đã khoá hoặc đổi vai không còn trong `people`: bỏ khỏi form, vì không có dòng nào để bỏ tích. */
export function teamFormOf(
  team: ServiceTeam | null,
  teams: readonly ServiceTeam[] = [],
  people?: readonly ServicePerson[],
): ServiceTeamInput {
  if (!team) {
    const sortOrder = teams.reduce((last, entry) => Math.max(last, entry.sortOrder + 1), 0)
    return { name: "", leaderMembershipId: null, memberIds: [], sortOrder, isActive: true }
  }
  const { id: _id, version: _version, ...form } = team
  if (!people) return form
  const here = new Set(people.map((person) => person.membershipId))
  return {
    ...form,
    leaderMembershipId: here.has(form.leaderMembershipId ?? 0) ? form.leaderMembershipId : null,
    memberIds: form.memberIds.filter((member) => here.has(member)),
  }
}

export function teamIssue(form: ServiceTeamInput): string | null {
  return form.name.trim() ? null : "Nhập tên nhóm."
}

export function teamPayload(form: ServiceTeamInput): ServiceTeamInput {
  const members = new Set(form.memberIds)
  if (form.leaderMembershipId !== null) members.add(form.leaderMembershipId)
  return { ...form, name: form.name.trim(), memberIds: [...members] }
}
