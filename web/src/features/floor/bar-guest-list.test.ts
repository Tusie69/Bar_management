import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { FloorTableState, TableLiveState, TableView } from "@/domain/models"
import { BarGuestList } from "./bar-guest-list"
import { barGuestListPixelScale } from "./phone-plan-fit"
import {
  BAR_GUEST_LIST_GAP_PX,
  barTopSeatRowBottom,
  DEFAULT_BAR_GUEST_LIST_BOUNDS,
  type BarGuestRow,
} from "./bar-guest-rows"

function makeSampleRow(overrides: Partial<BarGuestRow> = {}): BarGuestRow {
  return {
    bookingKey: "res:101",
    seatNumbers: [1],
    seatsLabel: "Bar1",
    time: "21:00",
    seatedTime: null,
    partySize: 2,
    guestName: "Nam",
    phoneLast3: null,
    state: "seated" as TableLiveState,
    icons: {},
    ...overrides,
  }
}

describe("BarGuestList presentational component", () => {
  it("keeps the scroll region keyboard accessible with a contextual name", () => {
    const html = renderToString(
      createElement(BarGuestList, {
        rows: [],
        as: "html",
        ariaLabel: "Khách quầy bar - Sơ đồ chọn bàn đặt trước",
      }),
    )
    expect(html).toContain('role="region" tabindex="0" aria-label="Khách quầy bar - Sơ đồ chọn bàn đặt trước"')
    expect(html).toContain("Khách quầy bar</div>")
  })

  it("renders in SVG mode inside a foreignObject with default bounds", () => {
    const rows = [makeSampleRow()]
    const html = renderToString(createElement("svg", null, createElement(BarGuestList, { rows, as: "svg" })))

    expect(html).toContain("<foreignObject")
    expect(html).toContain(`x="${DEFAULT_BAR_GUEST_LIST_BOUNDS.x}"`)
    expect(html).toContain(`y="${DEFAULT_BAR_GUEST_LIST_BOUNDS.y}"`)
    expect(html).toContain(`width="${DEFAULT_BAR_GUEST_LIST_BOUNDS.width}"`)
    expect(html).toContain(`height="${DEFAULT_BAR_GUEST_LIST_BOUNDS.height}"`)

    expect(html).toContain("Khách quầy bar")
    expect(html).toContain("Bar1")
    expect(html).toContain("Nam")
    expect(html).toContain("21:00")
  })

  it("renders in HTML mode as standalone container without foreignObject", () => {
    const rows = [makeSampleRow()]
    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))

    expect(html).not.toContain("<foreignObject")
    expect(html).toContain('data-testid="bar-guest-list"')
    expect(html).toContain(`width:${DEFAULT_BAR_GUEST_LIST_BOUNDS.width}px`)
    expect(html).toContain(`height:${DEFAULT_BAR_GUEST_LIST_BOUNDS.height}px`)
  })

  it("applies counter-scaling transform when mapScale is provided", () => {
    const rows = [makeSampleRow()]
    const html = renderToString(
      createElement("svg", null, createElement(BarGuestList, { rows, as: "svg", mapScale: 0.62 })),
    )

    // innerPixelWidth = Math.round(panel width * 0.62)
    // innerPixelHeight = Math.round(284 * 0.62) = 176px
    // transform = scale(1 / 0.62) = scale(1.6129...)
    const px = barGuestListPixelScale(0.62)
    expect(html).toContain(`width:${Math.round(DEFAULT_BAR_GUEST_LIST_BOUNDS.width * px)}px`)
    expect(html).toContain(`height:${Math.round(DEFAULT_BAR_GUEST_LIST_BOUNDS.height * px)}px`)
    expect(html).toContain("transform:scale(")
    expect(html).toContain("transform-origin:top left")
  })

  it("iPhone 11/12/2026: overlay mode renders OUTSIDE the SVG at the camera-mapped box (Safari foreignObject bug)", () => {
    const rows = [makeSampleRow()]
    const view = { x: 18, y: 20, k: 0.9 }
    const html = renderToString(createElement(BarGuestList, { rows, as: "overlay", view, mapScale: view.k }))
    const b = DEFAULT_BAR_GUEST_LIST_BOUNDS
    expect(html).not.toContain("<foreignObject")
    expect(html).toContain('data-testid="bar-guest-list-overlay"')
    expect(html).toContain(`left:${view.x + b.x * view.k}px`)
    expect(html).toContain(`top:${view.y + b.y * view.k}px`)
    expect(html).toContain(`width:${b.width * view.k}px`)
    // Cùng cỡ chữ như chế độ svg: pixel danh sách co về đúng ô sơ đồ bằng scale(k).
    const px = barGuestListPixelScale(view.k)
    expect(html).toContain(`width:${Math.round(b.width * px)}px`)
    expect(html).toContain(`transform:scale(${view.k})`)
  })

  it("renders consecutive ranges and non-adjacent seat labels", () => {
    const rows = [
      makeSampleRow({ bookingKey: "res:1", seatNumbers: [7, 8], seatsLabel: "Bar7-8", guestName: "Hưng" }),
      makeSampleRow({ bookingKey: "res:2", seatNumbers: [5, 17], seatsLabel: "Bar5, 17", guestName: "Đức" }),
    ]

    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))
    expect(html).toContain("Bar7-8")
    expect(html).toContain("Bar5, 17")
  })

  it("a Luân 05/12/2026: tên khách dài cắt bớt trên MỘT dòng, vẫn xem đủ qua tooltip; cửa sổ phóng to thì hiện đủ", () => {
    const longName = "Nguyễn Thị Hoàng Oanh"
    const rows = [makeSampleRow({ guestName: longName })]

    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))
    expect(html).toContain(`title="${longName}"`)
    expect(html).toContain(longName)
    expect(html).not.toContain("line-clamp-2")
    // Một dòng cho mỗi khách: tên co lại và cắt bớt thay vì đẩy khung cao thêm.
    expect(html).toContain("truncate")
    expect(html).toContain("flex-nowrap")
  })

  it("a Luân 05/12/2026: mỗi khách đúng một dòng cao tối thiểu 26px, và không dưới 24px thật khi sơ đồ co 75%", () => {
    const interactive = renderToString(createElement(BarGuestList, { rows: [makeSampleRow()], as: "html" }))
    expect(interactive).toMatch(/<button[^>]*data-bar-guest-row/)
    expect(interactive).toContain("min-height:26px")
    expect(interactive).not.toContain("min-h-[45px]")

    // readOnly: dòng khách là <div> tĩnh. (Nút phóng to vẫn là <button> — xem được thì không sửa gì.)
    const staticHtml = renderToString(
      createElement(BarGuestList, { rows: [makeSampleRow()], as: "html", readOnly: true }),
    )
    expect(staticHtml).not.toMatch(/<button[^>]*data-bar-guest-row/)
    expect(staticHtml).toContain("min-height:26px")

    // Máy thấp: sơ đồ co còn 75%, nên dòng phải cao lên để trên màn hình thật vẫn >= 24px.
    const smallest = 0.75 * (357 / 370)
    const scaled = renderToString(
      createElement(BarGuestList, { rows: [makeSampleRow()], as: "svg", mapScale: smallest }),
    )
    const minHeight = Number(/min-height:(\d+)px/.exec(scaled)?.[1])
    expect(minHeight).toBe(32)
    expect(minHeight * 0.75).toBeGreaterThanOrEqual(24)
  })

  it("a Luân 05/12/2026: có nút phóng to mở cửa sổ xem toàn bộ danh sách, và khung không có khách thì không có nút", () => {
    const html = renderToString(createElement(BarGuestList, { rows: [makeSampleRow()], as: "html" }))
    expect(html).toContain('data-testid="bar-guest-list-expand"')
    expect(html).toContain('aria-label="Phóng to: xem toàn bộ 1 khách quầy bar"')

    const empty = renderToString(createElement(BarGuestList, { rows: [], as: "html" }))
    expect(empty).not.toContain('data-testid="bar-guest-list-expand"')

    // Bản đồ readOnly (Admin) là ảnh tĩnh, không một nút nào — kể cả nút phóng to.
    const readOnlyHtml = renderToString(
      createElement(BarGuestList, { rows: [makeSampleRow()], as: "html", readOnly: true }),
    )
    expect(readOnlyHtml).not.toContain('data-testid="bar-guest-list-expand"')
    expect(readOnlyHtml).not.toContain("<button")
  })

  it("renders walk-in without a name and contains no phone number", () => {
    const rows = [makeSampleRow({ guestName: "Khách Walk-in" })]

    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))
    expect(html).toContain("Khách Walk-in")
    expect(html).not.toMatch(/090\d+/)
  })

  it('a Luân 05/12/2026: không còn dòng tiêu đề "Khách quầy bar" trên màn hình (chỉ cho trình đọc màn hình)', () => {
    const html = renderToString(createElement(BarGuestList, { rows: [makeSampleRow()], as: "html" }))
    expect(html).toMatch(/class="sr-only">Khách quầy bar</)
    expect(html).not.toMatch(/font-semibold[^"]*"[^>]*>Khách quầy bar</)
  })

  it("renders metadata icons when present", () => {
    const rows = [
      makeSampleRow({
        icons: { cake: true, vip: true, returning: true, pin: true },
      }),
    ]

    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))
    expect(html).toContain('aria-label="Sinh nhật"')
    expect(html).toContain("🎂")
    expect(html).toContain('aria-label="Sếp đặt"')
    expect(html).toContain("⭐")
    expect(html).toContain('aria-label="Đã từng đặt bàn"')
    // a Luân 05/12/2026: chữ O đơn giản, không làm thành icon.
    expect(html).toMatch(/aria-label="Đã từng đặt bàn"[^>]*>O</)
    expect(html).toContain('aria-label="Chỉ định"')
    expect(html).toContain("📌")
  })

  it("supports empty state 'title-only' and 'hidden'", () => {
    // title-only renders frame with title and empty message
    const htmlTitleOnly = renderToString(
      createElement(BarGuestList, { rows: [], as: "html", emptyState: "title-only" }),
    )
    expect(htmlTitleOnly).toContain("Khách quầy bar")
    expect(htmlTitleOnly).toContain("Chưa có khách")

    // hidden returns empty string
    const htmlHidden = renderToString(createElement(BarGuestList, { rows: [], as: "html", emptyState: "hidden" }))
    expect(htmlHidden).toBe("")
  })

  it("provides accessible list semantics and full details in aria-label", () => {
    const rows = [
      makeSampleRow({
        seatsLabel: "Bar1",
        time: "21:00",
        partySize: 2,
        guestName: "Nam",
        state: "seated",
      }),
    ]

    const html = renderToString(createElement(BarGuestList, { rows, as: "html" }))
    expect(html).toContain('role="list"')
    expect(html).toContain('aria-label="Danh sách khách quầy bar"')
    expect(html).toContain('role="listitem"')
    expect(html).toContain('aria-label="Bar1, lúc 21:00, 2 khách, Nam, Trạng thái: Đã tới"')
    expect(html).toContain("sr-only")
    expect(html).toContain("(Đã tới)")
  })

  it("automatically derives rows from tables and states when rows prop is not passed", () => {
    const table: TableView = {
      id: 1,
      version: 1,
      code: "BAR01",
      displayName: "Ghế 1",
      zoneId: 2,
      zoneCode: "BAR",
      kind: "BAR_SEAT",
      capacity: 1,
      seqNo: 1,
      isSpare: false,
      status: "ACTIVE",
      x: 350,
      y: 400,
      w: 24,
      h: 24,
      seating: "bar",
    }

    const state: FloorTableState = {
      tableId: 1,
      state: "seated",
      staleFromPreviousDay: false,
      claim: {
        kind: "visit",
        visitId: 55,
        reservationId: null,
        waitlistEntryId: null,
        holdId: null,
        displayName: "Lan",
        phoneLast3: "111",
        partySize: 1,
        startsAt: new Date("2026-11-09T14:00:00.000Z"),
        deadlineAt: null,
        paid: false,
        origin: null,
        tableIds: [1],
        groupId: null,
        warning: null,
        minutesLate: 0,
        sourceCode: null,
        note: null,
        version: 1,
        reservedExpectedAt: null,
        flags: [],
        iconKeys: [],
      },
    }

    const html = renderToString(
      createElement(BarGuestList, {
        tables: [table],
        states: new Map([[1, state]]),
        as: "html",
      }),
    )

    expect(html).toContain("Bar1")
    expect(html).toContain("Lan")
  })

  it("handles BR-05 case: Bar2-4, 12 guests, 4 icons with at most 2 visible icons, +2 marker, and full accessible label", () => {
    const row = makeSampleRow({
      bookingKey: "res:234",
      seatNumbers: [2, 3, 4],
      seatsLabel: "Bar2-4",
      time: "22:00",
      partySize: 12,
      guestName: "Overflow guest",
      state: "reserved",
      icons: { cake: true, vip: true, returning: true, pin: true },
    })

    const html = renderToString(createElement(BarGuestList, { rows: [row], as: "html" }))

    // Seat label and status
    expect(html).toContain("Bar2-4")

    // Visible icons: at most 2 icons + (+2) marker
    expect(html).toContain("🎂")
    expect(html).toContain("⭐")
    expect(html).toContain("+2")

    // Full list in accessible label
    expect(html).toContain(
      'aria-label="Bar2-4, lúc 22:00, 12 khách, Overflow guest, Sinh nhật, Sếp đặt, Đã từng đặt bàn, Chỉ định, Trạng thái: Đã đặt"',
    )

    // Guest count 12 must be present and never clipped
    expect(html).toContain("22:00")
    expect(html).toContain("12")

    // Guest name
    expect(html).toContain("Overflow guest")

    // Accessible hidden icons for screen readers
    expect(html).toContain("sr-only")
    expect(html).toContain("Đã từng đặt bàn")
    expect(html).toContain("Chỉ định")
  })

  it.each([
    { viewport: 360, scale: 0.584 },
    { viewport: 390, scale: 0.635 },
    { viewport: 430, scale: 0.703 },
    { viewport: 768, scale: 1.28 },
    { viewport: 1366, scale: 1.5 },
  ])("renders Bar2-4 with 12 guests and 4 icons across viewport $viewport (scale $scale)", ({ scale }) => {
    const row = makeSampleRow({
      bookingKey: "res:234",
      seatNumbers: [2, 3, 4],
      seatsLabel: "Bar2-4",
      time: "22:00",
      partySize: 12,
      guestName: "Overflow guest",
      state: "reserved",
      icons: { cake: true, vip: true, returning: true, pin: true },
    })

    const html = renderToString(
      createElement("svg", null, createElement(BarGuestList, { rows: [row], as: "svg", mapScale: scale })),
    )

    // Inner pixel width scales to real screen pixels
    const px = barGuestListPixelScale(scale)
    expect(html).toContain(`width:${Math.round(DEFAULT_BAR_GUEST_LIST_BOUNDS.width * px)}px`)
    expect(html).toContain(`transform:scale(${1 / px})`)

    // Bar2-4, 12 guests, 4 icons are properly rendered
    expect(html).toContain("Bar2-4")
    expect(html).toContain("22:00")
    expect(html).toContain("12")
    expect(html).toContain("🎂")
    expect(html).toContain("⭐")
    expect(html).toContain("+2")
  })

  it("renders bar guest rows with square corners (no rounded row cards)", () => {
    const html = renderToString(
      createElement(BarGuestList, {
        rows: [makeSampleRow()],
        as: "html",
      }),
    )
    const listStart = html.indexOf('role="list"')
    const listHtml = html.slice(listStart)
    const rowLi = listHtml.match(/<li[^>]*>/)?.[0] ?? ""
    const rowButton = listHtml.match(/<button[^>]*>/)?.[0] ?? ""
    expect(rowLi).toContain("rounded-none")
    expect(rowButton).toContain("rounded-none")
    expect(rowLi).not.toMatch(/rounded-(sm|md|lg|xl|2xl|full)/)
    expect(rowButton).not.toMatch(/rounded-(sm|md|lg|xl|2xl|full)/)
    // Mã ghế, giờ và số khách gói gọn, tên khách xuống dòng để không mất tên hoặc mã ở 320px.
    // a Luân 05/12/2026: icon luôn cùng dòng với bàn/nhóm, số khách và giờ — không xuống dòng.
    expect(listHtml).toContain("flex-nowrap")
  })
})

describe("khung trên điện thoại (TU-39 follow-up 16/11)", () => {
  /**
   * Khung mặc định 166 x 334 nằm trong hệ toạ độ sơ đồ 374 x 732 — 44% chiều
   * ngang, 46% chiều cao. Trên màn to đó là khoảng trống của khu pha chế;
   * trên điện thoại nó là một mảng trắng che gần nửa sơ đồ.
   */
  it("không vẽ gì khi chưa có khách", () => {
    const html = renderToString(
      createElement("svg", null, createElement(BarGuestList, { rows: [], as: "svg", emptyState: "hidden" })),
    )
    expect(html).not.toContain("foreignObject")
    expect(html).not.toContain("Chưa có khách")
  })

  it("co chiều cao về đúng số dòng khi bật fitToRows", () => {
    const one = renderToString(
      createElement("svg", null, createElement(BarGuestList, { rows: [makeSampleRow()], as: "svg", fitToRows: true })),
    )
    const height = Number(/<foreignObject[^>]*height="(\d+)"/.exec(one)?.[1])
    expect(height).toBeGreaterThan(0)
    expect(height).toBeLessThan(DEFAULT_BAR_GUEST_LIST_BOUNDS.height / 3)
  })

  it("nhiều dòng thì cao hơn, nhưng không bao giờ vượt khung gốc", () => {
    const heightOf = (count: number) => {
      const rows = Array.from({ length: count }, (_, index) =>
        makeSampleRow({ bookingKey: `res:${index}`, seatNumbers: [index + 1], seatsLabel: `Bar${index + 1}` }),
      )
      const html = renderToString(
        createElement("svg", null, createElement(BarGuestList, { rows, as: "svg", fitToRows: true })),
      )
      return Number(/<foreignObject[^>]*height="(\d+)"/.exec(html)?.[1])
    }
    expect(heightOf(4)).toBeGreaterThan(heightOf(1))
    expect(heightOf(100)).toBeLessThanOrEqual(DEFAULT_BAR_GUEST_LIST_BOUNDS.height)
  })

  it("tên khách nằm cùng dòng nên không làm khung cao thêm", () => {
    const heightOf = (guestName: string) => {
      const html = renderToString(
        createElement(
          "svg",
          null,
          createElement(BarGuestList, { rows: [makeSampleRow({ guestName })], as: "svg", fitToRows: true }),
        ),
      )
      return Number(/<foreignObject[^>]*height="(\d+)"/.exec(html)?.[1])
    }
    // Mỗi khách đúng một dòng: có tên hay không thì khung cũng cao như nhau.
    expect(heightOf("Hưng")).toBe(heightOf(""))
  })

  it("Feedback 05/12/2026: khung nằm ngay dưới dãy ghế 15–21, cách ~2 mm (12 px màn hình)", () => {
    const seat = (seqNo: number, x: number, y: number) =>
      ({ id: seqNo, code: `BAR${seqNo}`, kind: "BAR_SEAT", seqNo, x, y, w: 20, h: 20 }) as unknown as TableView
    const tables = [seat(15, 180, 326), seat(21, 356, 326), seat(14, 156, 350)]
    expect(barTopSeatRowBottom(tables)).toBe(336)
    // MID9 15/12/2026: không có dãy ghế nào phía trên khung thì không neo — khung giữ mép trên của
    // nó (đầu quầy), không lấy số 336 của cơ sở 1 rồi trôi xuống giữa quầy.
    expect(barTopSeatRowBottom([])).toBeNull()
    expect(barTopSeatRowBottom([seat(14, 156, 350)])).toBeNull()

    const boxOf = (mapScale: number) => {
      const html = renderToString(
        createElement(
          "svg",
          null,
          createElement(BarGuestList, { rows: [makeSampleRow()], tables, as: "svg", fitToRows: true, mapScale }),
        ),
      )
      const y = Number(/<foreignObject[^>]*\sy="([\d.]+)"/.exec(html)?.[1])
      const h = Number(/<foreignObject[^>]*\sheight="([\d.]+)"/.exec(html)?.[1])
      return { y, h }
    }
    // Ở mọi mức phóng, khoảng hở bằng 12 px màn hình = 12 / scale đơn vị sơ đồ.
    expect(boxOf(1).y).toBeCloseTo(336 + BAR_GUEST_LIST_GAP_PX, 5)
    expect(boxOf(2).y).toBeCloseTo(336 + BAR_GUEST_LIST_GAP_PX / 2, 5)
    // Ít khách thì khung co lại nhưng mép trên vẫn bám dãy ghế, không trôi xuống giữa.
    const { y: boundsY, height: boundsHeight } = DEFAULT_BAR_GUEST_LIST_BOUNDS
    expect(boxOf(1).y + boxOf(1).h).toBeLessThan(boundsY + boundsHeight)

    // Không có dãy ghế phía trên (MID9): khung bắt đầu đúng tại mép trên của nó.
    const unanchoredY = Number(
      /<foreignObject[^>]*\sy="([\d.]+)"/.exec(
        renderToString(
          createElement(
            "svg",
            null,
            createElement(BarGuestList, { rows: [makeSampleRow()], tables: [], as: "svg", fitToRows: true, mapScale: 1 }),
          ),
        ),
      )?.[1],
    )
    expect(unanchoredY).toBeCloseTo(boundsY, 5)
  })

  it("Feedback 04/12/2026: hiện đuôi ba số cạnh tên, và bỏ nó khi tên bị che", () => {
    const row = makeSampleRow({ guestName: "Nam", phoneLast3: "321" })
    const shown = renderToString(createElement(BarGuestList, { rows: [row], as: "html" }))
    expect(shown).toContain("••• 321")
    expect(shown).toContain("đuôi số 321")

    const hidden = renderToString(createElement(BarGuestList, { rows: [row], as: "html", hideGuestNames: true }))
    expect(hidden).not.toContain("321")
    expect(hidden).not.toContain("Nam")
  })

  it("không bật fitToRows thì giữ nguyên khung như màn hình lớn", () => {
    const html = renderToString(
      createElement("svg", null, createElement(BarGuestList, { rows: [makeSampleRow()], as: "svg" })),
    )
    expect(html).toContain(`height="${DEFAULT_BAR_GUEST_LIST_BOUNDS.height}"`)
  })
})
