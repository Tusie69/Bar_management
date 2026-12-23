import { afterEach, describe, expect, it, vi } from "vitest"
import { emptyGuestMix } from "@/domain/guest-mix"
import { createHttpApi } from "./http-api"
import { HttpClient } from "./http-client"

const httpApi = () => createHttpApi(new HttpClient("http://api.test"), 1)

afterEach(() => vi.unstubAllGlobals())

function stub(body: unknown) {
  const calls: { path: string; method?: string; body: unknown; key: string | null }[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        path: new URL(String(input), "http://api.test").pathname,
        method: init?.method,
        body: JSON.parse(init?.body?.toString() ?? "null"),
        key: new Headers(init?.headers).get("Idempotency-Key"),
      })
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    }),
  )
  return calls
}

describe("khu Social qua máy chủ", () => {
  it("thêm nhóm gửi mã chống trùng và bỏ ô trống", async () => {
    const calls = stub({ visitId: 9 })
    const created = await httpApi().createSocialGroup({
      partySize: 1,
      guestMix: emptyGuestMix(1),
      idempotencyKey: "0123456789abcdef",
    })
    expect(created.visitId).toBe(9)
    expect(calls[0]).toMatchObject({ method: "POST", key: "0123456789abcdef" })
    expect(calls[0]!.path).toMatch(/\/social\/groups$/)
    expect(calls[0]!.body).toEqual({ partySize: 1, guestMix: emptyGuestMix(1) })
  })

  it("sửa nhóm luôn gửi tệp khách, kể cả khi chưa phân loại", async () => {
    const calls = stub({ visitId: 9, version: 3 })
    await httpApi().updateSocialGroup({ visitId: 9, version: 2, guestName: "Nam", partySize: 2, guestMix: null })
    expect(calls[0]).toMatchObject({
      method: "PATCH",
      body: { version: 2, guestName: "Nam", partySize: 2, guestMix: null },
    })
    expect(calls[0]!.path).toMatch(/\/social\/groups\/9$/)
  })

  it("xếp vào bàn đi thẳng tới lượt khách, không tìm bàn cũ trên sơ đồ", async () => {
    const calls = stub({ visit: {} })
    await httpApi().seatSocialGroup({ visitId: 9, version: 2, tableIds: [4] })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toMatch(/\/visits\/9\/move$/)
    expect(calls[0]!.body).toEqual({ version: 2, tableIds: [4] })
  })

  it("bật khu Social", async () => {
    const calls = stub({ socialEnabled: true })
    expect((await httpApi().setSocialEnabled(true)).socialEnabled).toBe(true)
    expect(calls[0]).toMatchObject({ method: "PUT", body: { enabled: true } })
    expect(calls[0]!.path).toMatch(/\/settings\/social$/)
  })
})
