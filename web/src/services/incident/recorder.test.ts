import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { customerNames } from "./customer-names"
import { incidents, redact, type IncidentTransport } from "./recorder"

interface Sent {
  ref: string
  label?: string
  path?: string
  message?: string
  own: boolean
}

describe("che thông tin khách", () => {
  it("thay tên nguyên từ, không đụng chữ chứa tên", () => {
    expect(redact("Hủy booking của An ở Bàn B3", ["An"])).toBe("Hủy booking của [khách] ở Bàn B3")
    expect(redact("check-in nguyễn lan anh", ["Lan", "Nguyễn Lan Anh"])).toBe("check-in [khách]")
  })

  it("che số điện thoại nhưng giữ giờ và mã bàn", () => {
    expect(redact("Gọi 0912 345 678 lúc 21:05 bàn B12", [])).toBe("Gọi ••• lúc 21:05 bàn B12")
  })

  it("gom tên khách trong dữ liệu đang có, không nhầm tên món, tên khu hay mã bàn", () => {
    const client = new QueryClient()
    client.setQueryData(["floor"], {
      zones: [{ name: "Khu B" }],
      claims: [
        { displayName: "Chị Hoa" },
        { displayName: "B3" },
        { displayName: "Bàn B3" },
        { guest: { name: "Anh Nam", phoneLast3: "678" } },
      ],
    })
    expect(customerNames(client)?.sort()).toEqual(["Anh Nam", "Chị Hoa"])
  })
})

describe("hàng đợi gửi", () => {
  let sent: Sent[][]
  let result: "sent" | "rejected" | "retry"
  let user: number | null
  let names: string[] | null
  const transport: IncidentTransport = {
    ready: () => true,
    send: async (body) => {
      sent.push(body.events as Sent[])
      return result
    },
  }

  beforeEach(() => {
    vi.useFakeTimers()
    sent = []
    result = "sent"
    user = 1
    names = []
    incidents.start({ transport, names: () => names, currentUser: () => user })
  })
  afterEach(() => {
    incidents.stop()
    vi.useRealTimers()
  })

  it("lỗi được gửi gần như ngay, thao tác thường gom lại", async () => {
    incidents.record({ kind: "TAP", label: "Đổi bàn" })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sent).toHaveLength(0)
    incidents.record({ kind: "NOTICE", isError: true, message: "Bàn đã có khách" })
    await vi.advanceTimersByTimeAsync(1_100)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toHaveLength(1)
  })

  it("mất mạng thì giữ lại và gửi lại đúng mã cũ", async () => {
    result = "retry"
    incidents.record({ kind: "TAP", label: "Lưu" })
    await incidents.flush()
    result = "sent"
    await vi.advanceTimersByTimeAsync(16_000)
    expect(sent).toHaveLength(2)
    expect(sent[1][0].ref).toBe(sent[0][0].ref)
  })

  it("chỉ ghi yêu cầu ghi, yêu cầu lỗi và yêu cầu chậm", async () => {
    incidents.request({ method: "GET", path: "/tables", status: 200, durationMs: 80 })
    incidents.request({ method: "GET", path: "/auth/me", status: 401, durationMs: 80 })
    incidents.request({ method: "GET", path: "/reports", status: 200, durationMs: 5_000 })
    incidents.request({ method: "POST", path: "/bookings?name=Lan", status: 201, durationMs: 80 })
    // Tự hỏi lại mỗi vài giây lúc mất mạng: một dòng là đủ.
    for (const path of ["/tables", "/waitlist", "/tables"])
      incidents.request({ method: "GET", path, status: 0, code: "NETWORK_ERROR", durationMs: 5 })
    await incidents.flush()
    expect(sent[0].map((event) => event.path)).toEqual(["/reports", "/bookings", "/tables"])
  })

  it("thao tác của người trước không gán cho người đăng nhập sau", async () => {
    incidents.record({ kind: "TAP", label: "A" })
    user = null
    incidents.record({ kind: "TAP", label: "Đăng nhập" })
    user = 2
    incidents.record({ kind: "TAP", label: "B" })
    await incidents.flush()
    expect(sent[0].map((event) => event.own)).toEqual([false, true, true])
    expect(sent[0][0]).not.toHaveProperty("user")
  })

  it("che tên trước khi cắt ngắn, và bỏ chữ khi không chắc đã gom đủ tên", async () => {
    names = ["Nguyễn Văn Bình"]
    incidents.record({ kind: "TAP", label: `${"x".repeat(50)} Nguyễn Văn Bình` })
    names = null
    incidents.record({ kind: "TAP", label: "Chị Hoa" })
    await incidents.flush()
    expect(sent[0][0].label).not.toContain("Nguyễn")
    expect(sent[0][1].label).toBe("(đã ẩn)")
  })
})
