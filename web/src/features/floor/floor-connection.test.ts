import React from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Catalog, FloorState } from "@/domain/models"
import { qk, useFloorConnectionLost } from "@/hooks/use-data"
import { ApiError } from "@/services/contracts"
import { FloorPlanState, FloorStaleBanner } from "./floor-connection"
import { useFloorModel, type FloorModel } from "./use-floor-model"

const DATE = "2026-12-26"
const catalog = {
  zones: [{ id: 1, code: "A", isBookable: true }],
  tables: [
    { id: 1, code: "B7", kind: "TABLE", zoneId: 1 },
    { id: 2, code: "B8", kind: "TABLE", zoneId: 1 },
  ],
} as unknown as Catalog
const seated = {
  at: new Date("2026-12-26T21:30:00+07:00"),
  businessDate: DATE,
  tables: [
    { tableId: 1, state: "seated" },
    { tableId: 2, state: "free" },
  ],
  groups: [],
  changeSeq: 1,
} as unknown as FloorState
const offline = new ApiError(0, "NETWORK_ERROR", "Không thể kết nối tới máy chủ.")

let client: QueryClient
beforeEach(() => {
  // Đọc đúng trạng thái đã dựng: không để lần gắn màn tự coi là đang tải lại.
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnMount: false, retryOnMount: false } },
  })
  client.setQueryData(qk.catalog, catalog)
})
afterEach(() => client.clear())

const loaded = (date = DATE) => client.setQueryData(qk.floor(date), seated)
const pollFails = (error: Error, date = DATE) =>
  client.fetchQuery({ queryKey: qk.floor(date), queryFn: () => Promise.reject(error) }).catch(() => {})

function read(date = DATE, options?: { keepLastKnown: boolean }): FloorModel {
  let model: FloorModel | undefined
  function Probe() {
    model = useFloorModel(date, options)
    return null
  }
  renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)))
  return model!
}
const keep = { keepLastKnown: true }

describe("P1-01: mất mạng không được biến bàn có khách thành bàn trống", () => {
  it("một nhịp tải hỏng: giữ trạng thái gần nhất và báo số liệu cũ", async () => {
    loaded()
    await pollFails(offline)
    const model = read(DATE, keep)
    expect(model.states.get(1)?.state).toBe("seated")
    expect(model.health).toBe("stale")
  })

  it("máy báo mất mạng nên nhịp tải bị tạm dừng: vẫn báo số liệu cũ", () => {
    loaded()
    client
      .getQueryCache()
      .find({ queryKey: qk.floor(DATE) })!
      .setState({ fetchStatus: "paused" })
    expect(read(DATE, keep).health).toBe("stale")
  })

  it("chưa từng tải được: là lỗi, không phải bàn trống", async () => {
    await pollFails(offline)
    expect(read(DATE, keep).health).toBe("error")
  })

  it("đang thử lại sau lỗi thì giữ màn báo lỗi, không nháy về khung chờ", async () => {
    await pollFails(offline)
    client
      .getQueryCache()
      .find({ queryKey: qk.floor(DATE) })!
      .setState({ status: "pending", error: null, fetchStatus: "fetching" })
    expect(read(DATE, keep).health).toBe("error")
  })

  it("chưa có dữ liệu lần đầu: đang tải", () => {
    expect(read(DATE, keep).health).toBe("loading")
  })

  it("đổi sang ngày chưa tải được: không mang trạng thái của ngày cũ sang", async () => {
    loaded()
    await pollFails(offline, "2026-12-27")
    const model = read("2026-12-27", keep)
    expect(model.states.size).toBe(0)
    expect(model.health).toBe("error")
  })

  it.each([401, 403])("mất quyền (%i): không giữ lại số liệu", async (status) => {
    loaded()
    await pollFails(new ApiError(status, "FORBIDDEN", "Không có quyền."))
    const model = read(DATE, keep)
    expect(model.states.size).toBe(0)
    expect(model.health).toBe("error")
  })

  it("tải tốt: bình thường", () => {
    loaded()
    expect(read(DATE, keep).health).toBe("ready")
  })

  it("màn không bật giữ số liệu cũ: hành vi như trước", async () => {
    loaded()
    await pollFails(offline)
    const model = read()
    expect(model.states.size).toBe(0)
    expect(model.error).toBe(offline)
  })
})

describe("P2-04: nhãn kết nối trên thanh đầu trang", () => {
  function lost() {
    let value: boolean | undefined
    function Probe() {
      value = useFloorConnectionLost(DATE)
      return null
    }
    renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)))
    return value
  }

  it("tải tốt: còn kết nối", () => {
    loaded()
    expect(lost()).toBe(false)
  })

  it("tải hỏng: mất kết nối", async () => {
    loaded()
    await pollFails(offline)
    expect(lost()).toBe(true)
  })

  it("mất mạng nên tạm dừng: mất kết nối", () => {
    loaded()
    client
      .getQueryCache()
      .find({ queryKey: qk.floor(DATE) })!
      .setState({ fetchStatus: "paused" })
    expect(lost()).toBe(true)
  })

  it("không có quyền xem sơ đồ: không phải mất kết nối", async () => {
    await pollFails(new ApiError(403, "FORBIDDEN", "Không có quyền."))
    expect(lost()).toBe(false)
  })
})

describe("thông báo trên sơ đồ", () => {
  it("dải cảnh báo ghi giờ của số liệu và có nút thử lại", async () => {
    loaded()
    await pollFails(offline)
    const html = renderToStaticMarkup(React.createElement(FloorStaleBanner, { model: read(DATE, keep) }))
    expect(html).toContain("21:30")
    expect(html).toContain("Mất kết nối")
    expect(html).toContain("Thử lại")
  })

  it("tải tốt thì không có dải cảnh báo", () => {
    loaded()
    expect(renderToStaticMarkup(React.createElement(FloorStaleBanner, { model: read(DATE, keep) }))).toBe("")
  })

  it("khung lỗi có lý do và nút thử lại", async () => {
    await pollFails(offline)
    const html = renderToStaticMarkup(React.createElement(FloorPlanState, { model: read(DATE, keep) }))
    expect(html).toContain("Không thể kết nối tới máy chủ.")
    expect(html).toContain("Thử lại")
  })
})
