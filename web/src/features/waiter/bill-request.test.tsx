/**
 * 26/12/2026 — Báo tính tiền trên máy Phục vụ.
 *
 * Dự án chưa có jsdom: phần quyết định (báo, thiếu chai, lỗi, hoàn tác) nằm ở hàm thuần nhận sẵn các lệnh gọi, phần
 * nhìn thấy kiểm trên HTML đã render.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { BillRequestView, Catalog, ClaimView, FloorTableState, TableView, WaiterVisitPhase } from "@/domain/models"
import type { SocialGroupView } from "@/domain/social"
import { redactFloorForWaiter } from "@/domain/waiter-privacy"
import type { VisitBottleStatus } from "@/features/bottle-events/bottle-event-api"
import { BottleWaiverForm } from "@/features/bottle-events/bottle-waiver-form"
import { ApiError } from "@/services"
import { mapFloorProjection, type BackendFloorProjection } from "@/services/http/floor-adapter"
import { sendBillRequest, undoBillRequest, type BillRequestDeps } from "./bill-request-api"
import { BillRequestControl, billRequestStep, canRequestBill } from "./bill-request-control"
import {
  BILL_REQUEST_TONE,
  WAITER_PHASE_ORDER,
  WAITER_PHASE_TONE,
  waiterBillRequestCount,
  waiterCellTones,
  waiterPhaseCounts,
} from "./waiter-phase"
import type { SessionBills } from "@/services/payment"
import { owesMoney } from "./waiter-invoice-model"
import { buildSocialSheetView, WaiterSocialList } from "./waiter-social"
import { waiterGestureRows } from "./waiter-gestures"
import { WaiterStatusLegendBody } from "./waiter-status-legend"
import { buildWaiterSheetView, WaiterTableSheetBody } from "./waiter-table-sheet"

/** 21:40 giờ Việt Nam. */
const AT = new Date("2026-12-26T14:40:00.000Z")
const request: BillRequestView = { requestedAt: AT, byName: "Lan" }
const shortage: VisitBottleStatus = {
  visitId: 9001,
  eventName: "Đêm nhạc",
  requiredBottles: 2,
  orderedBottles: 1,
  short: true,
  waived: false,
}

const html = (node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)

function claim(overrides: Partial<ClaimView> = {}): ClaimView {
  return {
    kind: "visit",
    visitId: 9001,
    reservationId: null,
    waitlistEntryId: null,
    holdId: null,
    displayName: "",
    phoneLast3: null,
    partySize: 4,
    startsAt: new Date("2026-12-26T13:05:00.000Z"),
    deadlineAt: null,
    paid: false,
    origin: null,
    tableIds: [11],
    groupId: null,
    warning: null,
    minutesLate: 0,
    sourceCode: null,
    note: null,
    version: 3,
    ...overrides,
  }
}

function seated(
  tableId: number,
  waiterPhase: WaiterVisitPhase,
  billRequest: BillRequestView | null = null,
  overrides: Partial<ClaimView> = {},
): FloorTableState {
  return {
    tableId,
    state: "seated",
    claim: claim({ visitId: 9000 + tableId, tableIds: [tableId], ...overrides }),
    staleFromPreviousDay: false,
    waiterPhase,
    billRequest,
  }
}

const floor = (...tables: FloorTableState[]) => new Map(tables.map((entry) => [entry.tableId, entry]))

const table = (id: number, code: string): TableView => ({
  id,
  version: 1,
  code,
  displayName: code,
  zoneId: 1,
  zoneCode: "A",
  kind: "TABLE",
  capacity: 4,
  seqNo: null,
  isSpare: false,
  status: "ACTIVE",
  x: 0,
  y: 0,
  w: 40,
  h: 30,
  seating: undefined,
})
const TABLES = [table(11, "A1"), table(12, "A2")]
const BY_ID = new Map(TABLES.map((entry) => [entry.id, entry]))

const sheetView = (state: FloorTableState | undefined, canOrder = true) =>
  buildWaiterSheetView({
    tableId: 11,
    state,
    byId: BY_ID,
    zoneName: "Khu A",
    serverNow: AT,
    canOrder,
    canRearrange: true,
  })

function deps(patch: Partial<BillRequestDeps> = {}) {
  const undo: { message: string; onUndo?: () => void }[] = []
  const errors: { title: string; description?: string }[] = []
  const made: BillRequestDeps = {
    settled: vi.fn(async () => true),
    request: vi.fn(async () => ({ changed: true })),
    withdraw: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    showUndo: (message, opts) => void undo.push({ message, onUndo: opts?.onUndo }),
    showError: (title, description) => void errors.push({ title, description }),
    ...patch,
  }
  return { made, undo, errors }
}

describe("báo tính tiền", () => {
  it("báo xong: có dòng Hoàn tác ghi đúng bàn, sơ đồ được tải lại; Hoàn tác thì bỏ báo", async () => {
    const { made, undo, errors } = deps()
    await expect(sendBillRequest(made, { visitId: 9001, place: "A1 + A2" })).resolves.toEqual({ kind: "requested" })
    expect(made.request).toHaveBeenCalledWith(9001)
    expect(made.refresh).toHaveBeenCalledTimes(1)
    expect(undo.map((line) => line.message)).toEqual(["Đã báo Thu ngân: A1 + A2"])

    undo[0]!.onUndo!()
    await vi.waitFor(() => expect(made.refresh).toHaveBeenCalledTimes(2))
    expect(made.withdraw).toHaveBeenCalledWith(9001)
    expect(errors).toEqual([])
  })

  it("máy chủ vừa nhận là đóng được cửa sổ bàn, không chờ sơ đồ tải lại", async () => {
    let finishRefresh = () => {}
    const { made } = deps({ refresh: () => new Promise<void>((resolve) => (finishRefresh = resolve)) })
    const onAccepted = vi.fn()
    const sending = sendBillRequest(made, { visitId: 9001, place: "A1", onAccepted })
    await vi.waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1))
    finishRefresh()
    await expect(sending).resolves.toEqual({ kind: "requested" })
  })

  it("người khác vừa báo trước: không có Hoàn tác, để khỏi bỏ mất báo của họ", async () => {
    const { made, undo } = deps({ request: async () => ({ changed: false }) })
    await expect(sendBillRequest(made, { visitId: 9001, place: "A1" })).resolves.toEqual({ kind: "requested" })
    expect(undo).toEqual([{ message: "A1 đã được báo trước rồi", onUndo: undefined }])
  })

  it("bàn còn đơn đang chờ: gửi đơn xong mới báo; đơn chưa xuống quầy thì không báo", async () => {
    const calls: string[] = []
    const { made } = deps({
      settled: async () => (calls.push("gửi đơn"), true),
      request: async () => (calls.push("báo"), { changed: true }),
    })
    await sendBillRequest(made, { visitId: 9001, place: "A1" })
    expect(calls).toEqual(["gửi đơn", "báo"])

    const stuck = deps({ settled: async () => false })
    await expect(sendBillRequest(stuck.made, { visitId: 9001, place: "A1" })).resolves.toEqual({ kind: "failed" })
    expect(stuck.made.request).not.toHaveBeenCalled()
    expect(stuck.errors[0]?.title).toBe("Chưa báo được Thu ngân")
  })

  it("mất mạng: nói thẳng là chưa báo được, không có dòng Hoàn tác", async () => {
    const { made, undo, errors } = deps({
      request: async () => {
        throw new ApiError(0, "NETWORK_ERROR", "Không thể kết nối tới máy chủ.")
      },
    })
    await expect(sendBillRequest(made, { visitId: 9001, place: "A1" })).resolves.toEqual({ kind: "failed" })
    expect(errors).toEqual([{ title: "Chưa báo được Thu ngân. Thử lại", description: undefined }])
    expect(undo).toEqual([])
  })

  it("máy chủ từ chối: nêu lý do và tải lại sơ đồ, vì bàn đã đổi", async () => {
    const { made, errors } = deps({
      request: async () => {
        throw new ApiError(409, "VISIT_ALREADY_PAID", "Bàn này đã thanh toán xong.")
      },
    })
    await expect(sendBillRequest(made, { visitId: 9001, place: "A1" })).resolves.toEqual({ kind: "failed" })
    expect(errors).toEqual([{ title: "Chưa báo được Thu ngân", description: "Bàn này đã thanh toán xong." }])
    expect(made.refresh).toHaveBeenCalledTimes(1)
  })

  it("máy chủ báo thiếu chai mà máy này chưa biết: trả tình trạng chai để hiện ô lý do, không báo lỗi", async () => {
    const { made, errors } = deps({
      request: async () => {
        throw new ApiError(409, "BOTTLE_MINIMUM_NOT_MET", "Chưa đủ chai.", { ...shortage })
      },
    })
    await expect(sendBillRequest(made, { visitId: 9001, place: "A1" })).resolves.toEqual({
      kind: "short",
      status: shortage,
    })
    expect(errors).toEqual([])
  })

  it("bỏ báo không được thì nói ra", async () => {
    const { made, errors } = deps({
      withdraw: async () => {
        throw new ApiError(0, "REQUEST_TIMEOUT", "Chậm")
      },
    })
    await expect(undoBillRequest(made, 9001)).resolves.toBe(false)
    expect(errors).toEqual([{ title: "Chưa bỏ báo được. Thử lại", description: undefined }])
  })
})

describe("chỗ báo tính tiền trong cửa sổ bàn", () => {
  it("bước: đã báo > cần lý do > nút báo", () => {
    expect(billRequestStep({ request, shortage, asking: true })).toBe("done")
    expect(billRequestStep({ request: null, shortage, asking: true })).toBe("reason")
    // Chưa bấm thì chưa hỏi lý do: phần lớn lần mở cửa sổ bàn không phải để tính tiền.
    expect(billRequestStep({ request: null, shortage, asking: false })).toBe("ask")
    expect(billRequestStep({ request: null, shortage: null, asking: true })).toBe("ask")
  })

  it("đã báo thì ghi giờ, người báo và có nút Bỏ báo", () => {
    const text = html(<BillRequestControl visitId={9001} place="A1" request={request} shortage={null} />)
    expect(text).toContain("Đã báo lúc 21:40 · Lan")
    expect(text).toContain("Bỏ báo")
    expect(text).not.toContain("Báo tính tiền")
  })

  it("chưa báo thì có nút Báo tính tiền cao 44px", () => {
    const text = html(<BillRequestControl visitId={9001} place="A1" request={null} shortage={null} />)
    expect(text).toMatch(/<button[^>]*class="[^"]*\bh-11\b[^"]*"[^>]*>.*Báo tính tiền/)
    expect(text).not.toContain("Bỏ báo")
  })

  it("chỉ hiện khi bàn đang phục vụ, đã có món và người này gọi món được", () => {
    const serving = sheetView(seated(11, "DINING"))
    expect(canRequestBill(serving, true)).toBe(true)
    expect(canRequestBill(serving, false)).toBe(false)
    expect(canRequestBill(sheetView(seated(11, "DINING"), false), true)).toBe(false)
    expect(canRequestBill(sheetView(seated(11, "PAYMENT", null, { paid: true })), true)).toBe(false)
    expect(canRequestBill(sheetView(undefined), true)).toBe(false)
    // Đã báo thì hiện ngay, không chờ danh sách món tải xong.
    expect(canRequestBill(sheetView(seated(11, "DINING", request)), false)).toBe(true)
  })

  it("ô lý do nói đúng việc sắp làm: báo tính tiền, không phải xem tạm tính", () => {
    const text = html(<BottleWaiverForm status={shortage} purpose="request" />)
    expect(text).toContain("Ghi lý do và báo tính tiền")
    expect(text).toContain("ghi lý do để báo tính tiền")
    expect(text).not.toContain("tạm tính")
  })

  it("cửa sổ bàn đã báo: nhãn cùng màu với ô bàn, kèm trạng thái đang có", () => {
    const text = html(
      <WaiterTableSheetBody
        view={sheetView(seated(11, "AWAITING_FOOD", request))}
        tables={TABLES}
        byId={BY_ID}
        canMove
        canCombine
        canSplit
        pending={false}
        onOrder={() => {}}
        onViewOrders={() => {}}
        onMove={() => {}}
        onMerge={() => {}}
        onSplit={async () => undefined}
      />,
    )
    expect(text).toContain(BILL_REQUEST_TONE.label)
    expect(text).toContain(BILL_REQUEST_TONE.tint)
    expect(text).toContain("Chờ đồ")
    expect(text).toContain("Đã báo lúc 21:40 · Lan")
  })
})

describe("màn xem tạm tính", () => {
  const session = (patch: object) =>
    ({ status: "SERVING", unbilledLineCount: 0, bills: [], ...patch }) as unknown as SessionBills

  it("còn món chưa lên hóa đơn hoặc hóa đơn chưa thu thì báo được; trả đủ hay đã đóng thì không", () => {
    expect(owesMoney(session({ unbilledLineCount: 1 }))).toBe(true)
    expect(owesMoney(session({ status: "AWAITING_PAYMENT", bills: [{ billStatus: "UNPAID" }] }))).toBe(true)
    expect(owesMoney(session({ bills: [{ billStatus: "PAID" }] }))).toBe(false)
    expect(owesMoney(session({}))).toBe(false)
    expect(owesMoney(session({ status: "CLOSED_UNPAID", unbilledLineCount: 1 }))).toBe(false)
  })
})

describe("sơ đồ Phục vụ", () => {
  it("ô bàn đã báo ghi 'đã báo', bàn khác và bàn đã trả giữ tông cũ", () => {
    const tones = waiterCellTones(
      floor(seated(1, "DINING", request), seated(2, "DINING"), seated(3, "PAYMENT", request)),
    )
    expect(tones.get(1)).toBe(BILL_REQUEST_TONE)
    expect(tones.get(1)!.short).toBe("đã báo")
    expect(tones.get(2)).toBe(WAITER_PHASE_TONE.DINING)
    expect(tones.get(3)).toBe(WAITER_PHASE_TONE.PAYMENT)
  })

  it("màu riêng, không trùng trạng thái nào", () => {
    expect(WAITER_PHASE_ORDER.map((phase) => WAITER_PHASE_TONE[phase].color)).not.toContain(BILL_REQUEST_TONE.color)
  })

  it("chú giải đếm bàn đã báo một lần cho cả cụm, không đếm lại ở trạng thái khác", () => {
    const states = floor(
      seated(1, "DINING", request, { visitId: 77 }),
      seated(2, "DINING", request, { visitId: 77 }),
      seated(3, "DINING"),
    )
    expect(waiterBillRequestCount(states)).toBe(1)
    expect(waiterPhaseCounts(states).DINING).toBe(1)
    const text = html(<WaiterStatusLegendBody counts={waiterPhaseCounts(states)} billRequested={1} gestures={[]} />)
    expect(text).toContain("Đã báo tính tiền")
  })

  it("trang Thao tác chỉ nói cử chỉ mà vai đó dùng được", () => {
    const none = { canOrder: false, canMove: false, canGroup: false, canCombine: false }
    const titles = (can: Partial<typeof none>) => waiterGestureRows({ ...none, ...can }).map((row) => row.title)
    expect(titles({})).toEqual(["Chạm bàn"])
    expect(titles({ canOrder: true })).toContain("Chạm đúp bàn có khách")
    expect(titles({ canOrder: true }).join()).not.toContain("kéo")
    expect(titles({ canMove: true, canGroup: true })).toEqual([
      "Chạm bàn",
      "Giữ bàn có khách rồi kéo",
      "Giữ bàn trống rồi kéo",
      "Bấm Ghép bàn rồi rê",
    ])
  })

  it("nhóm khách đứng đã báo: thấy trong danh sách và trong cửa sổ của nhóm", () => {
    const group: SocialGroupView = {
      visitId: 7,
      version: 2,
      socialNo: 4,
      label: "Nam",
      guestName: "Nam",
      partySize: 2,
      startedAt: new Date("2026-12-26T13:10:00Z"),
      payment: "OPEN",
      billRequest: request,
    }
    const list = html(
      <WaiterSocialList social={{ tableId: 1, groupCount: 1, guestCount: 2, groups: [group] }} onPick={() => {}} />,
    )
    expect(list).toContain("Đã báo tính tiền lúc 21:40")
    expect(buildSocialSheetView(group, AT, true)).toMatchObject({ billRequest: request, place: "Social · Nam" })
  })
})

describe("đọc báo từ máy chủ", () => {
  const catalog = { tables: TABLES } as unknown as Catalog
  const row = { tableId: 11, tableCode: "A1", catalogStatus: "ACTIVE", isSpare: false, displayState: "AVAILABLE" }
  const payload = (extra: object) =>
    ({
      businessDate: "2026-12-26",
      serverNow: AT.toISOString(),
      changeSeq: "1",
      groups: [],
      tables: [
        {
          ...row,
          arrivalPhase: null,
          arrivalTime: null,
          minutesLate: 0,
          claim: null,
          groupId: null,
          groupDisplayCode: null,
          groupMemberTableIds: [],
          staleFromPreviousDay: false,
          ...extra,
        },
      ],
    }) as unknown as BackendFloorProjection

  it("bàn mang người và giờ báo; máy chủ cũ không gửi thì trường này vắng mặt", () => {
    expect(mapFloorProjection(payload({ billRequest: request }), catalog).tables[0]!.billRequest).toEqual(request)
    expect(mapFloorProjection(payload({}), catalog).tables[0]).not.toHaveProperty("billRequest")
  })

  it("bản mô phỏng: báo đi theo bàn có khách, không sót lại ở bàn trống", () => {
    const shown = redactFloorForWaiter({
      at: AT,
      businessDate: "2026-12-26",
      groups: [],
      tables: [
        seated(11, "ARRIVED", request),
        { ...seated(12, "ARRIVED", request), state: "reserved", claim: claim({ kind: "reservation", visitId: null }) },
      ],
    } as never)
    expect(shown.tables.map((entry) => entry.billRequest)).toEqual([request, null])
  })
})
