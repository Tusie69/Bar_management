import { describe, expect, it } from "vitest"
import type { IncidentEntryView } from "@/services/contracts"
import { describeIncident, screenName } from "./incident-format"

const entry = (extra: Partial<IncidentEntryView>): IncidentEntryView => ({
  id: 1,
  occurredAt: "2026-12-19T14:00:00.000Z",
  kind: "TAP",
  isError: false,
  actor: "Lan",
  actorUsername: "lan",
  device: "iPad",
  screen: "/floor",
  label: "",
  method: null,
  path: null,
  status: null,
  code: null,
  message: null,
  durationMs: null,
  ...extra,
})

describe("câu chữ nhật ký sự cố", () => {
  it("nút bấm và màn hình đọc được bằng tiếng Việt", () => {
    expect(describeIncident(entry({ label: "Đổi bàn" }))).toEqual({ title: "Bấm “Đổi bàn”", detail: "Màn: Sơ đồ bàn" })
    expect(describeIncident(entry({ kind: "SCREEN", screen: "/payment/12" })).title).toBe("Mở màn Thanh toán")
    expect(screenName("/paymentx")).toBe("/paymentx")
  })

  it("yêu cầu lỗi nói câu báo lỗi trước, chi tiết kỹ thuật để riêng", () => {
    expect(
      describeIncident(
        entry({
          kind: "REQUEST",
          isError: true,
          method: "POST",
          path: "/tables/groups",
          status: 409,
          code: "TABLE_CONFLICT",
          message: "Bàn vừa có khách.",
          durationMs: 1240,
        }),
      ),
    ).toEqual({
      title: "Gửi ghép / tách bàn: bị lỗi — Bàn vừa có khách.",
      detail: "POST /tables/groups · 409 · TABLE_CONFLICT · 1,2 giây",
    })
  })

  it("mất mạng không có mã trạng thái thì không hiện số 0", () => {
    const { detail } = describeIncident(
      entry({ kind: "REQUEST", isError: true, method: "GET", path: "/tables", status: 0, code: "NETWORK_ERROR" }),
    )
    expect(detail).toBe("GET /tables · NETWORK_ERROR")
  })
})
