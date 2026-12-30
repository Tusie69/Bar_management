import { describe, expect, it } from "vitest"
import type { ServiceSchedule } from "./service-teams-api"
import {
  coverOf,
  personChoices,
  teamFormOf,
  teamIssue,
  teamPayload,
  weekLabel,
  weekSaved,
  zonesWithoutLeader,
} from "./service-teams-model"

const person = (membershipId: number, displayName: string) => ({ membershipId, displayName })
export const schedule: ServiceSchedule = {
  businessDate: "2027-01-05",
  zones: [
    { code: "A", name: "Khu A" },
    { code: "B", name: "Khu B" },
    { code: "BAR", name: "Quầy Bar" },
  ],
  teams: [
    { id: 1, name: "Nhóm 1", leaderMembershipId: 11, memberIds: [11, 12], sortOrder: 0, isActive: true, version: 3 },
    { id: 2, name: "Nhóm 2", leaderMembershipId: null, memberIds: [13], sortOrder: 1, isActive: true, version: 1 },
  ],
  weeks: [
    { weekStart: "2027-01-04", isManual: true, teams: { A: 1, B: 2, BAR: null } },
    { weekStart: "2027-01-11", isManual: false, teams: { A: null, B: 1, BAR: 2 } },
  ],
  covers: [{ businessDate: "2027-01-05", zoneCode: "BAR", membershipId: 14, displayName: "Dũng" }],
  leaders: [
    { zoneCode: "A", leader: { ...person(11, "An"), isCover: false } },
    { zoneCode: "B", leader: null },
    { zoneCode: "BAR", leader: { ...person(14, "Dũng"), isCover: true } },
  ],
  people: [person(11, "An"), person(12, "Bình"), person(13, "Chi"), person(14, "Dũng")],
}

describe("trang Nhóm và khu", () => {
  it("khu thiếu leader hôm nay, theo tên khu", () => {
    expect(zonesWithoutLeader(schedule)).toEqual(["Khu B"])
  })

  it("nhãn tuần là thứ Hai tới Chủ nhật, qua năm vẫn đúng", () => {
    expect(weekLabel("2027-01-04")).toBe("04/01 – 10/01")
    expect(weekLabel("2026-12-28")).toBe("28/12 – 03/01")
  })

  it("người giao thay hôm nay của từng khu", () => {
    expect(coverOf(schedule, "BAR")).toBe(14)
    expect(coverOf(schedule, "A")).toBeNull()
  })

  it("người đang ở nhóm khác thì không chọn được và nói rõ đang ở đâu", () => {
    const choices = personChoices(schedule, 2)
    expect(choices.find((choice) => choice.membershipId === 12)).toMatchObject({ otherTeam: "Nhóm 1" })
    expect(choices.find((choice) => choice.membershipId === 13)).toMatchObject({ otherTeam: null })
    expect(personChoices(schedule, null).filter((choice) => choice.otherTeam === null)).toHaveLength(1)
  })

  it("lưu nhóm gửi đủ trường; leader luôn nằm trong nhóm; tên trống thì không lưu", () => {
    const form = teamFormOf(schedule.teams[1]!)
    expect(teamPayload({ ...form, name: "  Nhóm 2 ", leaderMembershipId: 14 })).toEqual({
      name: "Nhóm 2",
      leaderMembershipId: 14,
      memberIds: [13, 14],
      sortOrder: 1,
      isActive: true,
    })
    expect(teamIssue({ ...form, name: " " })).toBe("Nhập tên nhóm.")
    expect(teamIssue(form)).toBeNull()
  })

  it("người đã khoá không còn trong form: leader về trống để chọn lại, số người đếm đúng", () => {
    const people = schedule.people.filter((entry) => entry.membershipId !== 13)
    expect(teamFormOf(schedule.teams[1]!, schedule.teams, people)).toMatchObject({
      leaderMembershipId: null,
      memberIds: [],
    })
  })

  it("nhóm mới đứng sau cùng", () => {
    expect(teamFormOf(null, schedule.teams)).toMatchObject({ name: "", memberIds: [], sortOrder: 2, isActive: true })
  })

  it("biết tuần đang sửa dở hay đã giống bản lưu", () => {
    expect(weekSaved(schedule.weeks[0]!, { A: 1, B: 2, BAR: null })).toBe(true)
    expect(weekSaved(schedule.weeks[0]!, { A: 2, B: 1, BAR: null })).toBe(false)
  })
})
