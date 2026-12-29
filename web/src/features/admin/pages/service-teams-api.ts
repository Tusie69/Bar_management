/** Đợt 4 — API trang "Nhóm và khu". Mọi lần ghi trả lại cả trang, nên không phải tải lại. */
import { ApiError, httpClient } from "@/services"

export interface ServicePerson {
  membershipId: number
  displayName: string
}

export interface ServiceTeam {
  id: number
  name: string
  leaderMembershipId: number | null
  memberIds: number[]
  sortOrder: number
  isActive: boolean
  version: number
}

export type ServiceTeamInput = Omit<ServiceTeam, "id" | "version">

/** Mã khu → mã nhóm; `null` là khu chưa có nhóm. */
export type ZoneTeams = Record<string, number | null>

export interface ServiceWeek {
  weekStart: string
  /** Quản lý đã lưu tuần này; `false` là tuần tự xoay từ tuần trước. */
  isManual: boolean
  teams: ZoneTeams
}

export interface ServiceSchedule {
  businessDate: string
  zones: { code: string; name: string }[]
  teams: ServiceTeam[]
  weeks: ServiceWeek[]
  covers: { businessDate: string; zoneCode: string; membershipId: number; displayName: string }[]
  /** Người đang giữ từng khu hôm nay. */
  leaders: { zoneCode: string; leader: (ServicePerson & { isCover: boolean }) | null }[]
  people: ServicePerson[]
}

export type ServiceChange =
  | { kind: "team"; team: ServiceTeam | null; input: ServiceTeamInput }
  | { kind: "week"; weekStart: string; teams: ZoneTeams }
  | { kind: "cover"; businessDate: string; zoneCode: string; membershipId: number | null }

const PATH = "/service-teams"

function client() {
  if (!httpClient) throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Nhóm và khu cần máy chủ thật.")
  return httpClient
}

export async function fetchServiceSchedule(): Promise<ServiceSchedule> {
  return client().get<ServiceSchedule>(PATH)
}

export async function saveServiceChange(change: ServiceChange): Promise<ServiceSchedule> {
  switch (change.kind) {
    case "team":
      return change.team
        ? client().put(`${PATH}/${change.team.id}`, { ...change.input, expectedVersion: change.team.version })
        : client().post(PATH, change.input)
    case "week":
      return client().put(`${PATH}/weeks/${change.weekStart}`, { teams: change.teams })
    case "cover":
      return client().put(`${PATH}/covers/${change.businessDate}/${encodeURIComponent(change.zoneCode)}`, {
        membershipId: change.membershipId,
      })
  }
}
