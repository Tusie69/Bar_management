/**
 * NA-53 — màn Tra cứu khách của Lễ tân.
 *
 * Bốn điều test này giữ, và cả bốn là ranh giới nghiệp vụ chứ không phải chi
 * tiết trình bày:
 *
 * 1. Không có quyền thì không thấy màn.
 * 2. Từ khoá rỗng KHÔNG gọi API (backend trả 422 và mỗi lần gọi là một dòng
 *    nhật ký, nên gọi vô ích là có hại chứ không chỉ là chậm).
 * 3. Lượt ĐẶT và lượt ĐẾN phải phân biệt được trên màn, bằng chữ chứ không chỉ
 *    bằng màu.
 * 4. Màn chỉ vẽ những gì NA-52 trả: không có chỗ nào hiện phân hạng khách,
 *    doanh thu hay ghi chú.
 */
import { createElement, type ReactElement } from "react"
import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { LookupCustomer, LookupCustomersResult, LookupHistoryResult } from "@/domain/models"
import { ApiError } from "@/services/contracts"

const mockState = vi.hoisted(() => ({
  allowed: true,
  canEdit: true,
  wide: false,
  navigate: (_to: string) => {},
  lookupCalls: [] as { query: string; page: number; phone: string; enabled: boolean }[],
  historyCalls: [] as (number | null)[],
  list: {
    data: undefined as LookupCustomersResult | undefined,
    error: null as unknown,
    isLoading: false,
    isFetching: false,
  },
  history: {
    data: undefined as LookupHistoryResult | undefined,
    error: null as unknown,
  },
}))

vi.mock("@/state/session", () => ({
  useCan: (permission: string) => (permission === "customer.profile.update" ? mockState.canEdit : mockState.allowed),
}))

// Màn có nút "Sơ đồ bàn"; renderToString không có Router bao ngoài.
vi.mock("react-router", () => ({
  useNavigate: () => mockState.navigate,
}))

vi.mock("@/hooks/use-media", () => ({
  useMediaQuery: () => mockState.wide,
}))

vi.mock("@/hooks/use-data", () => ({
  useCustomerLookup: (query: string, page: number, _date: unknown, phone: string, enabled: boolean) => {
    mockState.lookupCalls.push({ query, page, phone, enabled })
    return mockState.list
  },
  useCustomerLookupHistory: (id: number | null) => {
    mockState.historyCalls.push(id)
    return mockState.history
  },
  useBusinessShift: () => ({ cutoffLocal: "05:00:00" }),
  useNow: () => new Date("2026-12-27T14:00:00Z"),
  useUnlinkedEntries: () => ({ data: [], isPending: false, error: null }),
  useUpdateCustomerProfile: () => ({ mutateAsync: async () => tung, isPending: false }),
}))

import CustomerLookupPage from "./customer-lookup-page"

/**
 * Dựng màn ra HTML. `query` là từ khoá có sẵn: cần nó vì renderToString không
 * gõ được vào ô tìm kiếm, mà màn cố ý không tra khi từ khoá rỗng.
 *
 * React SSR chèn `<!-- -->` giữa các đoạn text nối nhau, nên bỏ chúng đi để
 * điều test nói về câu người dùng đọc, không về cách React cắt chuỗi.
 */
function render(query = "", phone = ""): string {
  const html = renderToString(
    createElement(CustomerLookupPage, { initialQuery: query, initialPhone: phone }) as ReactElement,
  )
  return html.replaceAll("<!-- -->", "")
}

const tung: LookupCustomer = {
  id: 22,
  name: "Anh Tùng",
  phoneNumber: "+84901234678",
  visitCount: 2,
  lastReservationAt: new Date("2026-11-28T13:30:00.000Z"),
  lastVisitAt: new Date("2026-11-25T13:30:00.000Z"),
  isShareholder: false,
  version: 1,
}

const page1: LookupCustomersResult = { page: 1, pageSize: 20, total: 1, hasMore: false, items: [tung] }

beforeEach(() => {
  mockState.allowed = true
  mockState.canEdit = true
  mockState.wide = false
  mockState.navigate = () => {}
  mockState.lookupCalls = []
  mockState.historyCalls = []
  mockState.list = { data: undefined, error: null, isLoading: false, isFetching: false }
  mockState.history = { data: undefined, error: null }
})

describe("quyền truy cập", () => {
  it("chặn tài khoản không có customer.directory.lookup và nói rõ lý do", () => {
    mockState.allowed = false
    const html = render()
    expect(html).toContain("Tài khoản không được tra cứu khách")
    expect(html).toContain("Lễ tân và Quản trị")
    // Không gọi API khi đã bị chặn: màn không được dựng.
    expect(mockState.lookupCalls).toHaveLength(0)
  })
})

describe("từ khoá rỗng", () => {
  it("hiện hướng dẫn và không bao giờ gửi một query rỗng tới server", () => {
    const html = render()
    expect(html).toContain("Nhập tên, SĐT hoặc chọn ngày")
    // Yêu cầu 11/12: có ô lọc theo ngày khách tới/đặt.
    expect(html).toContain("Lọc khách theo ngày tới hoặc đặt bàn")
    // Hook vẫn được gọi (nó là hook), nhưng luôn với query rỗng — và chính hook
    // tự tắt `enabled` cho trường hợp đó. Điều test giữ ở đây là màn không tự
    // thay một từ khoá mặc định nào vào.
    expect(mockState.lookupCalls.every((call) => call.query === "")).toBe(true)
    expect(mockState.lookupCalls.every((call) => call.page === 1)).toBe(true)
  })

  it("có nút quay lại sơ đồ bàn, vì màn mở từ menu 3 gạch không có thanh điều hướng", () => {
    const went: string[] = []
    mockState.navigate = (to: string) => went.push(to)
    expect(render()).toContain("Sơ đồ bàn")
    // Nút chỉ điều hướng khi bấm, không tự chạy lúc dựng màn.
    expect(went).toEqual([])
  })

  it("21/12/2026: không còn dòng cảnh báo SĐT đầy đủ; ô SĐT và ô ngày cùng một dòng", () => {
    const html = render("tung")
    expect(html).not.toContain("Hiện số điện thoại đầy đủ")
    expect(html).not.toContain("nhật ký")
    const row = html.slice(html.indexOf("grid grid-cols-2"))
    expect(row.indexOf("Tra cứu khách theo số điện thoại")).toBeGreaterThan(0)
    expect(row.indexOf("Lọc khách theo ngày tới hoặc đặt bàn")).toBeGreaterThan(0)
  })
})

describe("21/12/2026 — ô số điện thoại riêng", () => {
  it("gửi tên và số cùng lúc, số đã bỏ dấu cách và đổi +84 về 0", () => {
    mockState.list = { ...mockState.list, data: page1 }
    const html = render("tung", "+84 901 234 678")
    expect(html).toContain('aria-label="Tra cứu khách theo tên"')
    expect(html).toContain('aria-label="Tra cứu khách theo số điện thoại"')
    expect(html).toContain("0901 234 678")
    expect(mockState.lookupCalls.at(-1)).toEqual({ query: "tung", page: 1, phone: "0901234678", enabled: true })
  })

  it("số gõ dở thì chưa tra, nhắc phải nhập gì, và không giữ kết quả cũ", () => {
    mockState.list = { ...mockState.list, data: page1 }
    for (const phone of ["09", "0901234", "1234567890", "abc"]) {
      const html = render("tung", phone)
      expect(html, phone).toContain("Nhập 3 số cuối hoặc đủ 10 số.")
      expect(html, phone).not.toContain("Anh Tùng")
      expect(mockState.lookupCalls.at(-1)!.enabled, phone).toBe(false)
    }
  })

  it("chỉ có số cũng tra được", () => {
    render("", "678")
    expect(mockState.lookupCalls.at(-1)).toMatchObject({ query: "", phone: "678", enabled: true })
  })
})

describe("kết quả tra cứu", () => {
  it("hiện tên, số đầy đủ dạng nội địa và số lượt đến", () => {
    mockState.list = { data: page1, error: null, isLoading: false, isFetching: false }
    const html = render("tung")
    expect(html).toContain("Anh Tùng")
    // E.164 ở API, dạng nội địa trên màn — Lễ tân đọc số cho khách theo dạng này.
    expect(html).toContain("0901 234 678")
    expect(html).toContain("tel:+84901234678")
    expect(html).toContain("2</span> lượt")
  })

  it("nói rõ khi khách chưa có số, thay vì để trống một dòng", () => {
    mockState.list = {
      data: { ...page1, items: [{ ...tung, phoneNumber: null }] },
      error: null,
      isLoading: false,
      isFetching: false,
    }
    expect(render("tung")).toContain("Chưa có số")
  })

  it("hiện trạng thái rỗng riêng khi không khớp ai", () => {
    mockState.list = {
      data: { page: 1, pageSize: 20, total: 0, hasMore: false, items: [] },
      error: null,
      isLoading: false,
      isFetching: false,
    }
    const html = render("zzz")
    expect(html).toContain("Không tìm thấy khách")
    // Không có thanh phân trang khi không có dòng nào.
    expect(html).not.toContain("Trang sau")
  })

  it("hiện phân trang với khoảng dòng và mở nút Trang sau khi còn trang", () => {
    mockState.list = {
      data: { page: 2, pageSize: 20, total: 45, hasMore: true, items: [tung] },
      error: null,
      isLoading: false,
      isFetching: false,
    }
    const html = render("tung")
    expect(html).toContain("21–40 trên 45")
    expect(html).toContain("Trang sau")
    expect(html).toContain("Trang trước")
  })

  it("dịch 403 và 422 thành câu người dùng làm được việc gì đó với nó", () => {
    mockState.list = {
      data: undefined,
      error: new ApiError(403, "PERMISSION_DENIED", "Tài khoản không có quyền thực hiện thao tác này."),
      isLoading: false,
      isFetching: false,
    }
    expect(render("tung")).toContain("không có quyền tra cứu khách")

    mockState.list = {
      data: undefined,
      error: new ApiError(422, "VALIDATION_FAILED", "Số điện thoại phải là 3 số cuối hoặc đủ 10 số bắt đầu bằng 0."),
      isLoading: false,
      isFetching: false,
    }
    // 422 là lỗi từ khoá: giữ nguyên văn của server, vì server mới biết luật.
    expect(render("090")).toContain("3 số cuối hoặc đủ 10 số")
  })
})

describe("lịch sử một khách", () => {
  beforeEach(() => {
    mockState.wide = true
    mockState.list = { data: page1, error: null, isLoading: false, isFetching: false }
  })

  it("phân biệt lượt ĐẶT và lượt ĐẾN bằng chữ, kèm bàn và ngày kinh doanh đã lưu", () => {
    mockState.history = {
      data: {
        customer: tung,
        history: [
          {
            kind: "RESERVATION",
            id: 1033,
            businessDate: "2026-11-28",
            occurredAt: new Date("2026-11-28T13:30:00.000Z"),
            leftAt: null,
            leftReason: null,
            tables: [],
          },
          {
            kind: "VISIT",
            id: 1050,
            businessDate: "2026-11-25",
            occurredAt: new Date("2026-11-25T13:30:00.000Z"),
            leftAt: new Date("2026-11-25T17:05:00.000Z"),
            leftReason: "GUEST_LEFT",
            tables: [{ id: 2, code: "A6" }],
          },
        ],
      },
      error: null,
    }
    const html = render("tung")
    expect(html).toContain("Đặt bàn")
    expect(html).toContain("Đến quán")
    expect(html).toContain("1 đặt · 1 đến")
    expect(html).toContain("28/11")
    expect(html).toContain("25/11")
    expect(html).toContain("A6")
    // Lượt đặt chưa nhận bàn: nói là chưa ghi bàn, không bịa một bàn nào.
    expect(html).toContain("Chưa ghi bàn")
    // Và nói rõ nghiệp vụ, vì đây là chỗ dễ hiểu sai nhất của màn.
    expect(html).toContain("chưa nhận bàn không được tính là đã đến")
  })

  it("hiện giờ VÀO và giờ RA của lượt đến, kể cả khi khách về sau nửa đêm", () => {
    mockState.history = {
      data: {
        customer: tung,
        history: [
          {
            kind: "VISIT",
            id: 1051,
            businessDate: "2026-11-26",
            occurredAt: new Date("2026-11-26T13:00:00.000Z"),
            leftAt: null,
            leftReason: null,
            tables: [],
          },
          {
            kind: "VISIT",
            id: 1050,
            businessDate: "2026-11-25",
            occurredAt: new Date("2026-11-25T13:30:00.000Z"),
            leftAt: new Date("2026-11-25T17:05:00.000Z"),
            leftReason: "GUEST_LEFT",
            tables: [],
          },
          {
            kind: "VISIT",
            id: 1049,
            businessDate: "2026-11-24",
            occurredAt: new Date("2026-11-24T13:30:00.000Z"),
            leftAt: new Date("2026-11-24T22:00:00.000Z"),
            leftReason: "BUSINESS_DAY_END",
            tables: [],
          },
        ],
      },
      error: null,
    }
    const html = render("tung")
    // 20:30 vào, 00:05 hôm sau ra (giờ Việt Nam).
    expect(html).toContain("20:30")
    expect(html).toContain("00:05")
    expect(html).toContain("(26/11)")
    expect(html).toContain("Đang ngồi")
    expect(html).toContain("tự đóng cuối ca")
  })

  it("mở lịch sử của khách đầu danh sách trên màn rộng, không bắt bấm thêm", () => {
    mockState.history = { data: { customer: tung, history: [] }, error: null }
    const html = render("tung")
    expect(mockState.historyCalls).toContain(22)
    expect(html).toContain("Khách chưa có lượt đặt hay lượt đến nào")
  })

  it("không gọi lịch sử khi chưa chọn ai trên màn hẹp", () => {
    mockState.wide = false
    render("tung")
    expect(mockState.historyCalls.every((id) => id === null)).toBe(true)
  })

  it("báo lỗi lịch sử riêng, không làm trống cả màn", () => {
    mockState.history = { data: undefined, error: new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách.") }
    const html = render("tung")
    expect(html).toContain("Không mở được lịch sử khách")
    expect(html).toContain("Không tìm thấy khách")
    // Danh sách bên cạnh vẫn còn.
    expect(html).toContain("Anh Tùng")
  })
})

describe("12/12/2026 — sửa hồ sơ khách và khách cổ đông", () => {
  it("có nút Sửa thông tin và nhãn 💎 Cổ đông ở danh sách lẫn hồ sơ", () => {
    mockState.wide = true
    const vip = { ...tung, isShareholder: true }
    mockState.list = { data: { ...page1, items: [vip] }, error: null, isLoading: false, isFetching: false }
    mockState.history = { data: { customer: vip, history: [] }, error: null }
    const html = render("tung")
    expect(html).toContain("Sửa thông tin")
    expect(html.match(/data-testid="shareholder-badge"/g)).toHaveLength(2)
    // Form sửa chỉ mở khi bấm nút.
    expect(html).not.toContain('data-testid="customer-profile-editor"')
  })

  it("không có quyền sửa thì không có nút Sửa", () => {
    mockState.wide = true
    mockState.list = { data: page1, error: null, isLoading: false, isFetching: false }
    mockState.history = { data: { customer: tung, history: [] }, error: null }
    mockState.canEdit = false
    const html = render("tung")
    expect(html).not.toContain("Sửa thông tin")
    expect(html).not.toContain("shareholder-badge")
  })
})

describe("phạm vi dữ liệu", () => {
  it("không có chỗ nào hiện phân hạng khách, doanh thu hay ghi chú", () => {
    mockState.wide = true
    mockState.list = { data: page1, error: null, isLoading: false, isFetching: false }
    mockState.history = {
      data: {
        customer: tung,
        history: [
          {
            kind: "VISIT",
            id: 1050,
            businessDate: "2026-11-25",
            occurredAt: new Date("2026-11-25T13:30:00.000Z"),
            leftAt: new Date("2026-11-25T17:05:00.000Z"),
            leftReason: "GUEST_LEFT",
            tables: [{ id: 2, code: "A6" }],
          },
        ],
      },
      error: null,
    }
    const html = render("tung").toLowerCase()
    for (const forbidden of [
      "phân hạng",
      "khách vip",
      "doanh thu",
      "chi tiêu",
      "ghi chú",
      "crm",
      "sinh nhật",
      "bàn boss",
      "trung bình",
    ]) {
      expect([forbidden, html.includes(forbidden)]).toEqual([forbidden, false])
    }
  })
})
