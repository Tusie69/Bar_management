import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import { guestCountSlotAt, stepGuestCount } from "./guest-count-values"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined })
  vi.stubGlobal("document", {
    documentElement: { classList: { toggle: () => undefined }, style: {} },
    querySelector: () => null,
  })
})
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
import { allAutoCounts } from "@/domain/auto-counts"
import { qk } from "@/hooks/use-data"
import { GuestCountCard, GuestCountSheetPanel } from "./guest-count-card"
import {
  draftGuestCountTotal,
  GUEST_COUNT_MAX,
  guestCountDraft,
  parseGuestCountDraft,
  stepGuestCountValue,
} from "./guest-count-values"

const values = {
  arrivedBefore: 2,
  arrivedAfter: 0,
  arrivedTotal: 2,
  bookedTables: 6,
  bookedGuests: 6,
  returningGuests: 0,
  newGuests: 0,
}

const sampleCount = {
  businessDate: "2026-11-15" as const,
  ...values,
  version: 1,
  updatedAt: null,
  live: { walkInTables: 3, bookedTables: 4, inUseTables: 5 },
}

describe("GuestCountCard", () => {
  it("renders collapsed chip by default on phones and expands to show all fields at >=12px with no inline edit inputs", () => {
    const client = new QueryClient()
    const collapsedHtml = renderToString(
      createElement(QueryClientProvider, { client }, createElement(GuestCountCard, { businessDate: "2026-11-15" })),
    )
    expect(collapsedHtml).toContain('data-testid="guest-count-card"')
    expect(collapsedHtml).toContain('data-testid="guest-count-toggle"')
    expect(collapsedHtml).toContain('aria-expanded="false"')
    expect(collapsedHtml).toContain("Đếm khách")
    expect(collapsedHtml).not.toContain("<input")

    const expandedHtml = renderToString(
      createElement(
        QueryClientProvider,
        { client },
        createElement(GuestCountCard, { businessDate: "2026-11-15", defaultExpanded: true }),
      ),
    )
    expect(expandedHtml).toContain('data-testid="guest-count-card"')
    expect(expandedHtml).toContain("Đếm khách")
    expect(expandedHtml).toContain("Trước 21:30")
    expect(expandedHtml).toContain("Sau 21:30")
    expect(expandedHtml).toContain("Tổng đã tới")
    expect(expandedHtml).toContain("Tổng bàn đặt")
    expect(expandedHtml).toContain("Tổng khách đặt")
    expect(expandedHtml).toContain("Từng đặt (O)")
    expect(expandedHtml).toContain("Chưa đặt (N)")
    expect(expandedHtml).toContain("text-xs")
    expect(expandedHtml).not.toMatch(/text-\[(?:8|9|9\.5|10|11)px\]/)
    expect(expandedHtml).not.toContain("lg:min-h-8")
    expect(expandedHtml).not.toContain("lg:min-w-8")
    expect(expandedHtml).not.toContain("<input")
  })

  it("renders view summary and modal edit controls inside GuestCountSheetPanel without expanding the map card", () => {
    const viewHtml = renderToString(
      createElement(GuestCountSheetPanel, {
        count: sampleCount,
        editing: false,
        canEdit: true,
        draft: null,
        valid: true,
        remoteChanged: false,
        pending: false,
        onStartEdit: () => undefined,
        onDraftChange: () => undefined,
        onReload: () => undefined,
        onCancel: () => undefined,
        onSave: () => undefined,
      }),
    )
    expect(viewHtml).toContain('data-testid="guest-count-summary"')
    expect(viewHtml).toContain("Khách đặt · hệ thống tự đếm")
    expect(viewHtml).toContain("Sửa bộ đếm khách")
    expect(viewHtml).not.toContain('data-testid="guest-count-editor"')

    const editHtml = renderToString(
      createElement(GuestCountSheetPanel, {
        count: sampleCount,
        editing: true,
        canEdit: true,
        draft: guestCountDraft(values),
        valid: true,
        remoteChanged: false,
        pending: false,
        onStartEdit: () => undefined,
        onDraftChange: () => undefined,
        onReload: () => undefined,
        onCancel: () => undefined,
        onSave: () => undefined,
      }),
    )
    expect(editHtml).toContain('data-testid="guest-count-editor"')
    expect(editHtml).toContain('aria-label="Trước 21:30"')
    // Yêu cầu 10/12/2026: bốn ô khách đặt hệ thống tự đếm — chỉ đọc, không có ô nhập.
    expect(editHtml).not.toContain('aria-label="Đã từng đặt bàn (O)"')
    expect(editHtml).not.toContain('aria-label="Tổng bàn đặt"')
    expect(editHtml).toContain('data-testid="guest-count-booked"')
    expect(editHtml).toContain('data-testid="guest-count-booked-newGuests"')
    // Hai ô gõ tay; Tổng đã tới tự cộng, chỉ đọc (12/12/2026).
    expect(editHtml.match(/<input/g)).toHaveLength(2)
    expect(editHtml).toContain('data-testid="guest-count-total"')
    expect(editHtml).toContain("Hủy")
    expect(editHtml).toContain("Lưu")
    // Mỗi ô có hai nút cộng trừ ngay cạnh, con số đọc từ trái sang.
    expect(editHtml).toContain('aria-label="Thêm 1 · Trước 21:30"')
    expect(editHtml).toContain('aria-label="Bớt 1 · Trước 21:30"')
    expect(editHtml).toContain("text-left")
    expect(editHtml).not.toContain("text-right")

    const conflictHtml = renderToString(
      createElement(GuestCountSheetPanel, {
        count: sampleCount,
        editing: true,
        canEdit: true,
        draft: { ...guestCountDraft(values), arrivedAfter: "" },
        valid: false,
        remoteChanged: true,
        pending: false,
        onStartEdit: () => undefined,
        onDraftChange: () => undefined,
        onReload: () => undefined,
        onCancel: () => undefined,
        onSave: () => undefined,
      }),
    )
    expect(conflictHtml).toContain("Máy khác vừa lưu số mới. Bấm Tải lại")
    expect(conflictHtml.indexOf("guest-count-remote-changed")).toBeLessThan(conflictHtml.indexOf("guest-count-editor"))
    expect(conflictHtml).toContain("Nhập số nguyên không âm")
  })

  it("21/12/2026: Bàn out / Bàn hủy chỉ đọc khi tự đếm, thành ô gõ khi tắt trong Cài đặt", () => {
    const panel = (auto: boolean, editing: boolean) => {
      const count = {
        ...sampleCount,
        exits: { auto, outTables: 71, cancelledTables: 83 },
        auto: { ...allAutoCounts(), outTables: auto, cancelledTables: auto },
      }
      return renderToString(
        createElement(GuestCountSheetPanel, {
          count,
          editing,
          canEdit: true,
          draft: editing ? guestCountDraft(count) : null,
          valid: true,
          remoteChanged: false,
          pending: false,
          onStartEdit: () => undefined,
          onDraftChange: () => undefined,
          onReload: () => undefined,
          onCancel: () => undefined,
          onSave: () => undefined,
        }),
      )
    }
    expect(panel(true, false)).toContain("Bàn out, bàn hủy · hệ thống tự đếm")
    expect(panel(true, true).match(/<input/g)).toHaveLength(2)
    expect(panel(false, false)).toContain("Bàn out, bàn hủy · Lễ tân tự điền")
    expect(panel(false, false)).toContain(">71<")
    const manual = panel(false, true)
    expect(manual.match(/<input/g)).toHaveLength(4)
    expect(manual).toContain('aria-label="Bàn out"')
    expect(manual).toContain('aria-label="Bàn hủy"')
  })

  it("21/12/2026: bản nháp có ô Bàn out / Bàn hủy thì gửi kèm và kiểm cùng luật", () => {
    const draft = guestCountDraft({
      ...values,
      exits: { auto: false, outTables: 4, cancelledTables: 0 },
      auto: { ...allAutoCounts(), outTables: false, cancelledTables: false },
    })
    expect(parseGuestCountDraft({ ...draft, cancelledTables: "2" })).toEqual({
      arrivedBefore: 2,
      arrivedAfter: 0,
      arrivedTotal: 2,
      manual: { outTables: 4, cancelledTables: 2 },
    })
    expect(parseGuestCountDraft({ ...draft, outTables: "" })).toBeNull()
  })

  it("21/12/2026: tắt từng số thì chỉ số đó thành ô gõ, các số còn lại trong nhóm vẫn chỉ đọc", () => {
    const count = {
      ...sampleCount,
      exits: { auto: true, outTables: 0, cancelledTables: 0 },
      auto: { ...allAutoCounts(), bookedGuests: false, reservedTables: false },
    }
    const draft = guestCountDraft(count)
    expect(draft).toEqual({ arrivedBefore: "2", arrivedAfter: "0", bookedGuests: "6", reservedTables: "4" })
    const panel = (editing: boolean) =>
      renderToString(
        createElement(GuestCountSheetPanel, {
          count,
          editing,
          canEdit: true,
          draft: editing ? draft : null,
          valid: true,
          remoteChanged: false,
          pending: false,
          onStartEdit: () => undefined,
          onDraftChange: () => undefined,
          onReload: () => undefined,
          onCancel: () => undefined,
          onSave: () => undefined,
        }),
      )
    expect(panel(false)).toContain("Khách đặt · tự đếm và tự điền")
    expect(panel(false).match(/>tự điền</g)).toHaveLength(2)
    const editing = panel(true)
    expect(editing.match(/<input/g)).toHaveLength(4)
    expect(editing).toContain('aria-label="Tổng khách đặt"')
    expect(editing).toContain('aria-label="Bàn đã đặt, chưa tới"')
    expect(editing).not.toContain('data-testid="guest-count-booked-bookedGuests"')
    expect(editing).toContain('data-testid="guest-count-booked-bookedTables"')
  })

  it("Tổng đã tới luôn tự cộng = Trước 21:30 + Sau 21:30 (12/12/2026)", () => {
    expect(parseGuestCountDraft(guestCountDraft(values))).toEqual({
      arrivedBefore: 2,
      arrivedAfter: 0,
      arrivedTotal: 2,
    })
    expect(parseGuestCountDraft({ arrivedBefore: "5", arrivedAfter: "7" })).toEqual({
      arrivedBefore: 5,
      arrivedAfter: 7,
      arrivedTotal: 12,
    })
    // Ô sửa chỉ còn hai ô gõ tay; tổng đang gõ tính ô trống như 0.
    expect(guestCountDraft(values)).toEqual({ arrivedBefore: "2", arrivedAfter: "0" })
    expect(draftGuestCountTotal({ arrivedBefore: "3", arrivedAfter: "" })).toBe(3)
    // Tổng vượt trần UNSIGNED INT thì không cho lưu.
    expect(parseGuestCountDraft({ arrivedBefore: String(GUEST_COUNT_MAX), arrivedAfter: "1" })).toBeNull()
  })

  it("nút cộng trừ đi từng bước và không bao giờ ra giá trị bị từ chối", () => {
    expect(stepGuestCountValue("0", 1)).toBe("1")
    expect(stepGuestCountValue("7", -1)).toBe("6")
    // Ô trống tính như 0 — bấm + lần đầu phải ra 1.
    expect(stepGuestCountValue("", 1)).toBe("1")
    // Không tụt xuống âm, không vượt trần UNSIGNED INT.
    expect(stepGuestCountValue("0", -1)).toBe("0")
    expect(stepGuestCountValue(String(GUEST_COUNT_MAX), 1)).toBe(String(GUEST_COUNT_MAX))
  })

  it("rejects blanks, negative values and decimals", () => {
    const draft = guestCountDraft(values)
    expect(parseGuestCountDraft({ ...draft, arrivedBefore: "" })).toBeNull()
    expect(parseGuestCountDraft({ ...draft, arrivedAfter: "-1" })).toBeNull()
    expect(parseGuestCountDraft({ ...draft, arrivedBefore: "1.5" })).toBeNull()
  })

  it("renders full 3-digit and 4-digit populated metrics in two non-truncated columns", () => {
    const client = new QueryClient()
    client.setQueryData(qk.guestCount("2026-11-15"), {
      businessDate: "2026-11-15",
      arrivedBefore: 123,
      arrivedAfter: 345,
      arrivedTotal: 468,
      bookedTables: 42,
      bookedGuests: 129,
      returningGuests: 1299,
      newGuests: 77,
      version: 2,
      updatedAt: null,
      live: { walkInTables: 11, bookedTables: 22, inUseTables: 33 },
      floorTables: { current: 9, total: 17 },
    })
    const html = renderToString(
      createElement(
        QueryClientProvider,
        { client },
        createElement(GuestCountCard, { businessDate: "2026-11-15", defaultExpanded: true }),
      ),
    )
    expect(html).toContain("Tổng số bàn hiện tại")
    expect(html).toContain("9/17")
    for (const num of ["123", "345", "468", "42", "129", "1299", "77", "11", "22", "33"]) {
      expect(html).toContain(`>${num}<`)
    }
    expect(html).toContain('data-testid="guest-count-label-arrivedTotal"')
    expect(html).toContain('data-testid="guest-count-value-arrivedTotal"')
    expect(html).toContain('data-testid="guest-count-label-returningGuests"')
    expect(html).toContain('data-testid="guest-count-value-returningGuests"')
    // a Hưng 08/12/2026: ô N cạnh ô O, ký hiệu bằng chữ in hoa; ba số bàn tự đếm.
    expect(html).toContain('data-testid="guest-count-value-newGuests"')
    expect(html).toContain("Chưa đặt (N)")
    expect(html).toContain("(O)")
    expect(html).toContain("(N)")
    expect(html).not.toMatch(/[ⓄⓃ🔥🆕]/u)
    for (const label of ["Walk-in", "Đã đặt", "Đang dùng"]) expect(html).toContain(label)
    expect(html).toContain('data-testid="guest-count-live-inUseTables"')
  })
})

describe("13/12/2026 — nút + − đếm khách theo giờ thật", () => {
  it("trước 21:30 cộng vào Trước 21:30; từ 21:30 và sau nửa đêm cộng vào Sau 21:30", () => {
    expect(guestCountSlotAt("19:00")).toBe("arrivedBefore")
    expect(guestCountSlotAt("21:29")).toBe("arrivedBefore")
    expect(guestCountSlotAt("21:30")).toBe("arrivedAfter")
    expect(guestCountSlotAt("23:59")).toBe("arrivedAfter")
    expect(guestCountSlotAt("00:15")).toBe("arrivedAfter")
    expect(guestCountSlotAt("04:59")).toBe("arrivedAfter")
  })

  it("bước + − giữ tổng đúng và không xuống dưới 0", () => {
    const base = { arrivedBefore: 3, arrivedAfter: 0 }
    expect(stepGuestCount(base, "arrivedBefore", 1)).toEqual({ arrivedBefore: 4, arrivedAfter: 0, arrivedTotal: 4 })
    expect(stepGuestCount(base, "arrivedAfter", -1)).toEqual({ arrivedBefore: 3, arrivedAfter: 0, arrivedTotal: 3 })
    expect(stepGuestCount(base, "arrivedAfter", 2)).toEqual({ arrivedBefore: 3, arrivedAfter: 2, arrivedTotal: 5 })
  })
})
