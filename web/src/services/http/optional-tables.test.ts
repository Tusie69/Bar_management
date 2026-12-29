import { afterEach, describe, expect, it, vi } from "vitest"
import { getVenueLayout } from "@/domain/venue-layout"
import { createHttpApi } from "./http-api"
import { HttpClient } from "./http-client"

afterEach(() => vi.unstubAllGlobals())

const view = (visible: boolean) => ({ available: true, visible, codes: ["A7", "C3"] })

/** Máy chủ giả: `tables` là bàn đang hiện; máy khác bật bàn thì chỉ đổi mảng này. */
function serve(tables: number[]) {
  const server = { tables, seq: 1, catalogReads: 0, body: null as unknown, method: "" }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), "http://api.test").pathname
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
      if (path.endsWith("/settings/optional-tables")) {
        if (init?.method === "PUT") {
          server.method = "PUT"
          server.body = JSON.parse(String(init.body))
        }
        return json(view(init?.method === "PUT"))
      }
      if (path.endsWith("/tables/catalog")) {
        server.catalogReads += 1
        return json(catalogOf(server.tables, server.seq))
      }
      if (path.endsWith("/bookings/sources")) return json({ sources: [] })
      return json({
        businessDate: "2026-12-29",
        serverNow: "2026-12-29T13:00:00.000Z",
        changeSeq: String(server.seq),
        groups: [],
        tables: server.tables.map((tableId) => ({
          tableId,
          code: codeOf(tableId),
          catalogStatus: "ACTIVE",
          isSpare: false,
          displayState: "EMPTY",
          claim: null,
          staleFromPreviousDay: false,
        })),
      })
    }),
  )
  return server
}

const codeOf = (id: number) => getVenueLayout(1).tables[id - 1]!.code

function catalogOf(ids: number[], changeSeq: number) {
  return {
    venue: {
      id: 1,
      organizationId: 1,
      code: "21GAM",
      name: "21GAM",
      timezone: "Asia/Ho_Chi_Minh",
      businessDayStartLocal: "17:00",
      businessDayCutoffLocal: "05:00",
      upcomingWarningMinutes: 10,
      noShowWarningMinutes: 30,
      version: 1,
      changeSeq,
    },
    zones: [{ id: 1, code: "C", name: "Khu C", isBookable: true, isWaitingArea: false, sortOrder: 0, version: 1 }],
    tables: ids.map((id) => ({
      id,
      version: 1,
      zoneId: 1,
      zoneCode: "C",
      code: codeOf(id),
      displayName: `Bàn ${codeOf(id)}`,
      kind: "TABLE",
      capacity: 4,
      seqNo: null,
      isSpare: false,
      status: "ACTIVE",
      x: 100,
      y: 100,
      width: 58,
      height: 40,
    })),
    combinations: [],
  }
}

const httpApi = () => createHttpApi(new HttpClient("http://api.test"), 1)

describe("bàn C3, A7 qua máy chủ", () => {
  it("đọc và đổi cài đặt đúng đường dẫn", async () => {
    const server = serve([23])
    const api = httpApi()
    expect(await api.getOptionalTables()).toEqual(view(false))
    expect(await api.setOptionalTablesVisible(true)).toEqual(view(true))
    expect(server).toMatchObject({ method: "PUT", body: { visible: true } })
  })

  it("đổi xong thì danh mục bàn được đọc lại ngay, không chờ hết hạn 60 giây", async () => {
    const server = serve([23])
    const api = httpApi()
    await api.getCatalog()
    server.tables = [23, 24]
    await api.setOptionalTablesVisible(true)
    expect((await api.getCatalog()).tables.map((t) => t.code)).toEqual(["C2", "C3"])
  })

  it.each([
    ["hiện", [23], [23, 24]],
    ["ẩn", [23, 24], [23]],
  ])("máy khác vừa %s bàn thì sơ đồ tự đọc lại danh mục, không báo lỗi bàn lạ", async (_label, before, after) => {
    const server = serve(before)
    const api = httpApi()
    const date = "2026-12-29" as never
    await api.getFloorState(new Date("2026-12-29T13:00:00Z"), date)
    server.tables = after
    server.seq = 2
    const floor = await api.getFloorState(new Date("2026-12-29T13:00:00Z"), date)
    expect(floor.tables.map((t) => t.tableId)).toEqual(after)
    expect((await api.getCatalog()).tables.map((t) => t.id)).toEqual(after)
    const waiter = await api.getWaiterFloor(date)
    expect(waiter.catalog.tables.map((t) => t.id)).toEqual(after)
    expect(server.catalogReads).toBe(2)
  })
})
