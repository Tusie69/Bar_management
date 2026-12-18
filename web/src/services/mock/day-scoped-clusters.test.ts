/**
 * 13/12/2026 — mỗi ngày một sơ đồ cụm (như API, docs/superpowers/specs/2026-12-13-day-scoped-table-clusters-design.md):
 * sửa cụm trên sơ đồ ngày nào chỉ áp dụng cho ngày đó; các ngày khác vẫn là cụm mặc định.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { addDays, atBusinessTime, businessDateOf } from "@/lib/time"
import { clock } from "../clock"
import { ApiError } from "../contracts"
import type { MockDb } from "./db"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

const receptionist = DEMO_USERS.find((u) => u.role === "RECEPTIONIST")!
const sorted = (ids: number[] | undefined) => [...(ids ?? [])].sort((a, b) => a - b)

describe("sơ đồ cụm theo từng ngày (mock)", () => {
  let api: MockGamApi
  let today: string
  let tomorrow: string
  let dayAfter: string
  let id: (code: string) => number

  beforeEach(async () => {
    clock.resetToScenario()
    api = new MockGamApi()
    api.setSession(receptionist)
    today = businessDateOf(clock.now())
    tomorrow = addDays(today, 1)
    dayAfter = addDays(today, 2)
    const cat = await api.getCatalog()
    id = (code) => cat.tables.find((t) => t.code === code)!.id
  })

  const groupOn = async (bd: string, tableId: number) =>
    (await api.getFloorState(clock.now(), bd)).groups.find((g) => g.tableIds.includes(tableId))

  /** Cụm mặc định C1+C2 (như G11 = B8+B5 ở quán): ghép rồi đánh dấu là cụm mặc định. */
  const defaultCluster = async () => {
    await api.createTableGroup({ tableIds: [id("C1"), id("C2")] })
    const db = (api as unknown as { db: MockDb }).db
    for (const g of db.groups.values()) delete g.layoutDay
    return (await groupOn(today, id("C1")))!
  }

  it("tách trên sơ đồ ngày mai: hôm nay và ngày kia vẫn giữ cụm", async () => {
    const group = await defaultCluster()
    expect((await groupOn(tomorrow, id("C1")))?.id).toBe(group.id)
    await api.dissolveTableGroup({ groupId: group.id, version: group.version!, businessDate: tomorrow })
    expect((await groupOn(today, id("C1")))?.tableIds).toEqual([id("C1"), id("C2")])
    expect(await groupOn(tomorrow, id("C1"))).toBeUndefined()
    expect((await groupOn(dayAfter, id("C1")))?.tableIds).toEqual([id("C1"), id("C2")])
  })

  it("ghép tự do trên sơ đồ ngày mai, không đụng hôm nay", async () => {
    const group = await defaultCluster()
    await api.dissolveTableGroup({ groupId: group.id, version: group.version!, businessDate: tomorrow })
    await api.createTableGroup({ tableIds: [id("C1"), id("C4")], businessDate: tomorrow })
    expect(await groupOn(tomorrow, id("C2"))).toBeUndefined()
    expect(sorted((await groupOn(tomorrow, id("C1")))?.tableIds)).toEqual(sorted([id("C1"), id("C4")]))
    expect((await groupOn(today, id("C1")))?.tableIds).toEqual([id("C1"), id("C2")])
    expect(await groupOn(today, id("C4"))).toBeUndefined()
  })

  it("Sửa cụm hai bước trên ngày mai dùng đúng phiên bản của bản chép", async () => {
    const group = await defaultCluster()
    await api.removeTableGroupMembers({
      groupId: group.id, version: group.version!, tableIds: [id("C2")], businessDate: tomorrow,
    })
    // Cụm còn một bàn nên giải tán; ghép lại trên ngày mai.
    expect(await groupOn(tomorrow, id("C1"))).toBeUndefined()
    await api.createTableGroup({ tableIds: [id("C1"), id("C2"), id("C4")], businessDate: tomorrow })
    expect(sorted((await groupOn(tomorrow, id("C1")))?.tableIds)).toEqual(sorted([id("C1"), id("C2"), id("C4")]))
    expect((await groupOn(today, id("C1")))?.tableIds).toEqual([id("C1"), id("C2")])
  })

  it("cập nhật cụm mặc định trả đúng id và phiên bản của bản chép", async () => {
    const group = await defaultCluster()
    const result = await api.addTableGroupMembers({ groupId: group.id, version: group.version!,
      tableIds: [id("C4")], removeTableIds: [id("C2")], businessDate: tomorrow })
    const edited = await groupOn(tomorrow, id("C1"))
    expect(result.group).toEqual({ groupId: edited!.id, version: group.version! + 2, tableIds: [id("C1"), id("C4")] })
    expect(result.group?.groupId).not.toBe(group.id)
    expect(await groupOn(today, id("C1"))).toMatchObject({ id: group.id, tableIds: [id("C1"), id("C2")] })
  })

  it.each([true, false])("giữ cụm mặc định khi tách hôm nay (legacy=%s)", async (legacy) => {
    const group = await defaultCluster()
    const visit = await api.seatWalkIn({ tableIds: [id("C1")], guestCount: 2 })
    if (legacy) {
      const db = (api as unknown as { db: MockDb }).db
      db.groups.set(99999, { ...db.groups.get(group.id)!, id: 99999, layoutDay: today, layoutSourceId: group.id })
    } else {
      await api.createReservation({ contactName: "Tomorrow", partySize: 2, sourceCode: "HOTLINE",
        expectedAt: atBusinessTime(tomorrow, "21:30"), tableIds: [id("C1"), id("C2")] })
    }
    await api.splitGroup({ groupId: group.id, keepTableIds: [id("C1")], owner: { kind: "VISIT", id: visit.visitId } })
    expect((await groupOn(tomorrow, id("C1")))?.id).toBe(group.id)
    if (!legacy) expect(await groupOn(today, id("C1"))).toBeUndefined()
  })

  it("tách một phiên trên cụm chung giữ nguyên allocation của phiên kia", async () => {
    const group = await defaultCluster()
    await api.createReservation({ contactName: "Phiên 2", partySize: 2, sourceCode: "HOTLINE",
      expectedAt: atBusinessTime(today, "23:50"), sessionNo: 2, tableIds: [id("C1"), id("C2")] })
    const visit = await api.seatWalkIn({ tableIds: [id("C1")], guestCount: 2 })
    const db = (api as unknown as { db: MockDb }).db
    const before = structuredClone([...db.allocations.values()].filter((a) => a.groupId === group.id && !a.releasedAt))
    const hold = before.find((a) => a.sessionNo === 2)!
    await expect(api.splitGroup({ groupId: group.id, keepTableIds: [id("C1")] })).rejects.toMatchObject({ code: "GROUP_STATE_INCONSISTENT" })
    await api.splitGroup({ groupId: group.id, keepTableIds: [id("C1")], owner: { kind: "HOLD", id: hold.holdId! } })
    const after = [...db.allocations.values()].filter((a) => !a.releasedAt)
    expect(after.filter((a) => a.visitId === visit.visitId)).toEqual(before.filter((a) => a.visitId === visit.visitId))
    expect(after.filter((a) => a.holdId === hold.holdId)).toMatchObject([{ tableId: id("C1"), sessionNo: 2, groupId: null }])
    expect(await groupOn(today, id("C1"))).toMatchObject({ id: group.id, tableIds: [id("C1"), id("C2")] })
  })

  it("ngày đó có booking giữ cụm thì từ chối tách", async () => {
    const group = await defaultCluster()
    await api.createReservation({
      contactName: "Mai", partySize: 4, sourceCode: "HOTLINE", expectedAt: atBusinessTime(tomorrow, "21:00"), tableIds: [id("C1")],
    })
    const error = await api
      .dissolveTableGroup({ groupId: group.id, version: group.version!, businessDate: tomorrow })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe("TABLE_GROUP_IN_USE")
  })

  it("booking ngày mai kéo theo cụm của sơ đồ ngày mai", async () => {
    const group = await defaultCluster()
    await api.dissolveTableGroup({ groupId: group.id, version: group.version!, businessDate: tomorrow })
    await api.createReservation({
      contactName: "Lan", partySize: 2, sourceCode: "HOTLINE", expectedAt: atBusinessTime(tomorrow, "21:00"), tableIds: [id("C1")],
    })
    await api.createReservation({
      contactName: "Hoa", partySize: 2, sourceCode: "HOTLINE", expectedAt: atBusinessTime(dayAfter, "21:00"), tableIds: [id("C1")],
    })
    const heldOn = async (bd: string) =>
      sorted((await api.getFloorState(clock.now(), bd)).tables.find((t) => t.tableId === id("C1"))?.claim?.tableIds)
    expect(await heldOn(tomorrow)).toEqual([id("C1")])
    expect(await heldOn(dayAfter)).toEqual(sorted([id("C1"), id("C2")]))
  })
})
