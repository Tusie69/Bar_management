import { createElement, type ReactElement } from "react"
import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { VenueSettingsView } from "@/domain/models"

const VIEW: VenueSettingsView = {
  quickTimes: ["21:00", "21:30", "22:00", "22:30"],
  upcomingMinutes: 10,
  noShowMinutes: 30,
  businessDayStartLocal: "17:00:00",
  businessDayCutoffLocal: "05:00:00",
}

const mockState = vi.hoisted(() => ({
  principal: { venueId: 1 },
  readOnly: false,
  account: undefined as unknown,
  paymentFeatures: {} as Record<string, boolean>,
  backupAccount: null as unknown,
  canConfigure: true,
  canManage: true,
  printers: undefined as unknown,
  settingsResult: {
    data: undefined as unknown,
    isPending: false,
    isError: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  catalogResult: { data: undefined as unknown },
}))

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined })
})

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useQuery: ({ queryKey }: { queryKey: readonly string[] }) => ({
    isPending: false,
    isError: false,
    data: queryKey[0] === "payment-features" ? mockState.paymentFeatures : mockState.backupAccount,
  }),
}))
vi.mock("@/hooks/use-data", () => ({
  qk: { settings: ["settings"], catalog: ["catalog"] },
  useVenueSettings: () => mockState.settingsResult,
  useCatalog: () => mockState.catalogResult,
  useUpdateAutoCounts: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useOrderingCategories: () => ({ data: [{ code: "BEER", name: "Bia" }] }),
  usePaymentAccount: (enabled: boolean) => ({ data: enabled ? mockState.account : undefined, isError: false }),
  useUpdateVenueSection: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useSetSocialEnabled: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}))
vi.mock("@/features/bottle-events/bottle-event-api", () => ({
  useBottleEvents: () => ({
    data: [{ id: 1, version: 1, businessDate: "2026-12-31", name: "Đêm nhạc", minBottles: 2, categoryCodes: ["BEER"] }],
  }),
  useBottleWaivers: () => ({ data: [] }),
  useChangeBottleEvent: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock("./printers-api", () => {
  const mutation = () => ({ mutate: vi.fn(), isPending: false })
  return {
    usePrinterSettings: (allowed: boolean) => ({ data: allowed ? mockState.printers : undefined }),
    useSavePrinter: mutation,
    useTestPrinter: mutation,
    useRevokeAgent: mutation,
    useCreateAgent: mutation,
  }
})
vi.mock("@/hooks/use-action", () => ({ reportError: vi.fn() }))
vi.mock("@/services", () => ({ api: { mode: "http", updateVenueSettings: vi.fn() } }))
vi.mock("@/state/session", () => ({
  useSession: (select: (state: typeof mockState) => unknown) => select(mockState),
}))
vi.mock("../use-admin-session", () => ({
  useAdminSession: () => ({
    can: (permission: string) =>
      permission === "venue.configure"
        ? mockState.canConfigure
        : permission === "venue.settings.manage"
          ? mockState.canManage
          : true,
    readOnly: mockState.readOnly,
  }),
}))

import { AutoCountSwitches } from "@/components/auto-count-switches"
import { allAutoCounts } from "@/domain/auto-counts"
import AdminSettingsPage from "./settings-page"

const html = (element: ReactElement = createElement(AdminSettingsPage)) => renderToString(element)

beforeEach(() => {
  mockState.principal.venueId = 1
  mockState.account = undefined
  mockState.printers = undefined
  mockState.paymentFeatures = { transferProof: false }
  mockState.backupAccount = null
  mockState.readOnly = false
  mockState.canConfigure = true
  mockState.canManage = true
  mockState.settingsResult = { data: VIEW, isPending: false, isError: false, error: null, refetch: vi.fn() }
  mockState.catalogResult = { data: { venue: { lateWarningMinutes: 15 } } }
})

describe("trạng thái tải", () => {
  it("đang tải thì hiện khung chờ, không hiện biểu mẫu", () => {
    mockState.settingsResult = { ...mockState.settingsResult, data: undefined, isPending: true }
    const output = html()
    expect(output).toContain("Đang tải cấu hình vận hành")
    expect(output).not.toContain("Lưu cấu hình")
  })

  it("lỗi đọc cấu hình thì nói lý do và cho thử lại", () => {
    mockState.settingsResult = {
      ...mockState.settingsResult,
      data: undefined,
      isError: true,
      error: new Error("Máy chủ từ chối."),
    }
    const output = html()
    expect(output).toContain("Không đọc được cấu hình quán")
    expect(output).toContain("Máy chủ từ chối.")
    expect(output).toContain("Thử lại")
  })
})

describe("biểu mẫu", () => {
  it("chỉ hiện cấu hình Khách đứng tại MID9 kể cả khi cờ cũ còn bật", () => {
    mockState.settingsResult.data = { ...VIEW, socialEnabled: true }
    mockState.principal.venueId = 11
    expect(html()).toContain("Khách đứng")
    for (const venueId of [12, 1]) {
      mockState.principal.venueId = venueId
      expect(html()).not.toContain("Khách đứng")
    }
  })

  it("đổ đúng giá trị đang lưu, giờ ca rút về HH:mm", () => {
    const output = html()
    expect(output).toContain('value="21:00, 21:30, 22:00, 22:30"')
    expect(output).toContain('value="17:00"')
    expect(output).toContain('value="05:00"')
    // SSR chèn một comment giữa số và chữ, nên khớp theo regex thay vì chuỗi liền.
    expect(output).toMatch(/>4<!-- --> mốc giờ\./)
  })

  it("21/12/2026: mỗi số có một công tắc tự đếm riêng, theo giá trị đang lưu", () => {
    const list = () => html(createElement(AutoCountSwitches, { canEdit: true, defaultOpen: true }))
    expect(list().match(/role="switch"[^>]*aria-checked="true"/g)).toHaveLength(9)
    const autoCounts = { ...allAutoCounts(), newGuests: false }
    mockState.settingsResult = { ...mockState.settingsResult, data: { ...VIEW, autoCounts } }
    expect(list().match(/role="switch"[^>]*aria-checked="false"/g)).toHaveLength(1)
    expect(list()).toContain("Tự đếm Chưa từng đặt bàn (N)")
  })

  it("21/12/2026: phần tự động đếm thu gọn sẵn, dòng tiêu đề vẫn báo có mấy số tự điền", () => {
    const autoCounts = { ...allAutoCounts(), newGuests: false }
    mockState.settingsResult = { ...mockState.settingsResult, data: { ...VIEW, autoCounts } }
    const output = html()
    expect(output).toContain('aria-expanded="false"')
    expect(output).toContain("1 số tự điền")
    expect(output).not.toContain("Tự đếm Chưa từng đặt bàn (N)")
  })

  it("nói rõ giới hạn dưới thật của mốc không tới thay vì để người dùng đoán", () => {
    expect(html()).toContain("Phải lớn hơn mốc đến muộn (15 phút)")
  })

  it("chưa tải được danh mục thì không bịa ra một con số", () => {
    mockState.catalogResult = { data: undefined }
    const output = html()
    expect(output).not.toContain("(15 phút)")
    expect(output).toContain("Phải lớn hơn mốc đến muộn của quán")
  })

  it("mở màn chưa có gì đổi nên nút Lưu bị tắt", () => {
    const output = html()
    expect(output).toContain("Đã khớp với máy chủ.")
    expect(output).toContain("Lưu cấu hình")
  })

  it("liệt kê đúng những mục chưa có endpoint để lưu", () => {
    const output = html()
    expect(output).toContain("Danh mục nguồn đặt bàn")
    expect(output).toContain("Mẫu text Zalo")
  })
})

describe("Đợt 4 — máy in Bar, Bếp", () => {
  const agent = { id: 3, name: "Máy Thu ngân", lastSeenAt: "2027-01-05T14:34:00.000Z", isOnline: true }
  const bar = {
    station: "BAR",
    agentId: 3,
    isEnabled: true,
    paperMm: 58,
    addressKind: "NETWORK",
    address: "192.0.2.10",
    lastError: null,
    lastTest: null,
  }
  const section = () => {
    const output = html().replace(/<!-- -->/g, "")
    const start = output.indexOf("Máy in phiếu Bar, Bếp")
    return start < 0 ? "" : output.slice(start, output.indexOf("</section>", start))
  }

  it("máy chủ chưa có phần in, hoặc người không có quyền, thì không hiện mục này", () => {
    expect(section()).toBe("")
    mockState.printers = { agents: [], printers: [] }
    mockState.canManage = false
    expect(section()).toBe("")
  })

  it("quán chưa khai gì vẫn thấy đủ hai trạm và chỗ tạo mã", () => {
    mockState.printers = { agents: [], printers: [] }
    const output = section()
    for (const part of ["Chưa có máy nào.", "Tạo mã", "Máy in Bar", "Máy in Bếp"]) expect(output).toContain(part)
    expect(output.match(/role="switch"[^>]*aria-checked="false"/g)).toHaveLength(2)
  })

  it("trạm đã khai: hiện địa chỉ đang lưu và bấm In thử được; trạm chưa bật thì chưa", () => {
    mockState.printers = { agents: [agent], printers: [bar] }
    const output = section()
    expect(output).toContain("Đang kết nối")
    expect(output).toContain('value="192.0.2.10"')
    const button = (name: string) => output.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`))![0]
    expect(button("In thử ở Bar")).not.toContain('disabled=""')
    expect(button("In thử ở Bếp")).toContain('disabled=""')
    expect(button("Thu hồi mã của Máy Thu ngân")).toContain("h-11")
  })

  it("lỗi in và lỗi In thử hiện thành câu; đang in thử thì khoá nút", () => {
    const lastTest = { status: "FAILED", requestedAt: "2027-01-05T14:34:00.000Z", errorCode: "PRINTER_UNREACHABLE" }
    mockState.printers = { agents: [agent], printers: [{ ...bar, lastError: "PRINTER_OUT_OF_PAPER" }] }
    expect(section()).toContain("Lần in gần nhất: Hết giấy.")
    mockState.printers = { agents: [agent], printers: [{ ...bar, lastTest }] }
    expect(section()).toContain("In thử lúc 21:34: Không gọi được máy in.")
    mockState.printers = { agents: [agent], printers: [{ ...bar, lastTest: { ...lastTest, status: "PENDING" } }] }
    expect(section()).toMatch(/<button[^>]*disabled=""[^>]*aria-label="In thử ở Bar"|<button[^>]*aria-label="In thử ở Bar"[^>]*disabled=""/)
  })

  it("Admin chỉ xem thì thấy cấu hình nhưng không có nút nào", () => {
    mockState.readOnly = true
    mockState.printers = { agents: [agent], printers: [bar] }
    const output = section()
    expect(output).toContain('value="192.0.2.10"')
    for (const label of ["Tạo mã", "Thu hồi", "In thử ở"]) expect(output).not.toContain(label)
  })
})

describe("404 — VAT", () => {
  it("hiện mức đang lưu kèm ví dụ trên món 100.000đ", () => {
    mockState.settingsResult.data = { ...VIEW, vatRateBasisPoints: 800 }
    const output = html()
    expect(output).toMatch(/id="adm-vat"[^>]*value="8"/)
    expect(output).toContain("Món 100.000đ: VAT 8% là 8.000đ, khách trả 108.000đ.")
  })
  it("máy chủ chưa trả mức VAT thì không hiện ô nhập với một con số đoán", () => {
    expect(html()).not.toContain('id="adm-vat"')
  })
  it("chỉ xem thì không có nút lưu VAT", () => {
    mockState.settingsResult.data = { ...VIEW, vatRateBasisPoints: 1000 }
    mockState.canManage = false
    expect(html()).not.toContain("Lưu VAT")
  })
})

describe("Q27 — ngày sự kiện gọi rượu chai", () => {
  it("hiện ngày đã khai; chỉ người sửa được cấu hình mới có nút thêm, sửa, xoá", () => {
    expect(html()).toContain("Đêm nhạc")
    expect(html()).toContain("Thêm ngày sự kiện")
    mockState.readOnly = true
    expect(html()).toContain("Đêm nhạc")
    expect(html()).not.toContain("Thêm ngày sự kiện")
    mockState.readOnly = false
    mockState.canManage = false
    expect(html()).not.toContain("Đêm nhạc")
  })
})

describe("001 — form nhóm khách", () => {
  it("công tắc theo giá trị máy chủ, không theo mã quán; máy chủ cũ thì không hiện", () => {
    mockState.settingsResult.data = { ...VIEW, features: { guestMix: true } }
    expect(html()).toMatch(/aria-checked="true"[^>]*id="adm-guest-mix"|id="adm-guest-mix"[^>]*aria-checked="true"/)
    mockState.settingsResult.data = VIEW
    expect(html()).not.toContain("adm-guest-mix")
  })
})

describe("207 — màn gọi món", () => {
  it("hiện ghi chú đang dùng của từng quầy", () => {
    mockState.settingsResult.data = {
      ...VIEW,
      ordering: { defaultCategoryCode: "BEER", quickNotes: { BAR: ["Ly lạnh"], KITCHEN: [] } },
    }
    expect(html()).toMatch(/id="adm-notes-bar"[^>]*>Ly lạnh</)
    expect(html()).toMatch(/id="adm-notes-kitchen"[^>]*><\/textarea>/)
  })
})

describe("403 — địa chỉ trên bill", () => {
  it("hiện địa chỉ đang lưu; máy chủ cũ không trả thì ẩn mục này", () => {
    expect(html()).not.toContain("Địa chỉ quán")
    mockState.settingsResult.data = { ...VIEW, invoice: { address: "Số 1 Đường Thử" } }
    expect(html()).toMatch(/id="adm-invoice-address"[^>]*value="Số 1 Đường Thử"/)
  })
})

describe("402 — tài khoản nhận tiền", () => {
  const account = {
    bankBin: "970407",
    accountNumberMasked: "•••2223",
    accountName: "CONG TY THU",
    venueShortName: null,
    defaultShortName: "MID9",
    isDemo: true,
  }
  it("số tài khoản chỉ hiện dạng che ở chỗ gợi ý, ô nhập để trống", () => {
    mockState.account = account
    const output = html()
    expect(output).toMatch(/id="adm-account-accountNumber"[^>]*placeholder="•••2223"[^>]*value=""/)
    expect(output).toContain("Ví dụ: MID9 B261126-0412")
  })
  it("thiếu quyền thì không hiện mục này", () => {
    mockState.account = account
    mockState.canManage = false
    expect(html()).not.toContain("Tài khoản nhận tiền")
  })
})

describe("Đợt 3 — thu tiền", () => {
  it("công tắc mặc định tắt và theo giá trị máy chủ", () => {
    const toggle = () => html().match(/<button[^>]*id="adm-payment-transferProof"[^>]*>/)?.[0]
    expect(toggle()).toContain('aria-checked="false"')
    mockState.paymentFeatures = { transferProof: true }
    expect(toggle()).toContain('aria-checked="true"')
  })
  it("tài khoản dự phòng: số chỉ hiện dạng che; chưa khai thì không có nút bỏ", () => {
    expect(html()).not.toContain("Bỏ tài khoản dự phòng")
    mockState.backupAccount = {
      bankBin: "970407",
      accountNumberMasked: "•••7777",
      accountName: "DU PHONG",
      isDemo: false,
    }
    const output = html()
    expect(output).toMatch(/id="adm-backup-accountNumber"[^>]*placeholder="•••7777"[^>]*value=""/)
    expect(output).toContain("Bỏ tài khoản dự phòng")
  })
  it("thiếu quyền thì không hiện hai mục này", () => {
    mockState.canManage = false
    expect(html()).not.toContain("Tài khoản dự phòng")
    expect(html()).not.toContain("Tính năng thu tiền")
  })
})

describe("quyền", () => {
  it("Admin: mục cũ chỉ đọc, mục đợt 2 sửa được", () => {
    mockState.canConfigure = false
    mockState.settingsResult.data = { ...VIEW, vatRateBasisPoints: 800, invoice: { address: "" } }
    const output = html()
    expect(output).toContain("chỉ Chủ sở hữu đổi được")
    expect(output).not.toContain("Lưu cấu hình")
    expect(output).toMatch(/<input[^>]*id="adm-quick-times"[^>]*disabled/)
    expect(output).not.toMatch(/<input[^>]*id="adm-vat"[^>]*disabled/)
    expect(output).toContain("Lưu VAT")
    expect(output).toContain("Lưu địa chỉ")
  })

  it("thiếu cả hai quyền thì chỉ xem, không có nút lưu", () => {
    mockState.canConfigure = false
    mockState.canManage = false
    mockState.settingsResult.data = { ...VIEW, vatRateBasisPoints: 800 }
    const output = html()
    expect(output).toContain("không có quyền đổi cấu hình quán")
    expect(output).not.toContain("Lưu VAT")
    expect(output).not.toContain("Lưu cấu hình")
    expect(output).toContain("disabled")
  })

  it("Admin Read-Only xem được nhưng được nói rõ là không lưu được", () => {
    mockState.readOnly = true
    const output = html()
    expect(output).toContain("cấp chỉ xem")
    expect(output).not.toContain("Lưu cấu hình")
  })
})
