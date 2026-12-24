/**
 * NA-50 Floor-plan readability & WCAG AA contrast E2E verification.
 *
 * Verifies at 6 real viewports (Android 412x915, iPhone 390x844, iPad portrait 820x1180,
 * iPad landscape 1180x820, laptop 1366x768, desktop 1920x1080) in light & dark themes:
 *   1. Table cells follow the 05/12 sample (one "code - guest" line >= 8.2, one arrival line >= 7.1, never smaller
 *      on screen than before NA-50); bar arrival stays >= 1.45x, availability time 12.3; guest name >= 2 real chars.
 *   2. Ink of every glyph stays inside the cell border (>= 1.5 SVG units) and never touches a corner badge/icon,
 *      intra-cell label separation, and bar circle chord clearance + 0-pixel stroke raster diff
 *      across all 6 viewports in light mode plus iPhone/Desktop dark & stress.
 *   3. Horizontal glyph squeeze ratio >= 0.85 (never crushed narrow) and never honorific-only (Ms…/Mr…).
 *   4. No two cell label bboxes from different tables intersect; zero horizontal overflow.
 *   5. Computed browser contrast >= 4.5:1 WCAG AA across all live status fills, availability reserved,
 *      hatch oos halo, GuestCountBadge, TurnBadge, and StaleMark.
 *   6. Fixed long-name stress fixture (B4 12/12 + Ms Nguyễn Huỳnh Thị Hoàng Yến 22:00, A6/A5,
 *      booked B21/B22 at 22:30 with RETURNING+VIP bottom icons, A0 stale, Bar 5/6 Long / Ms Đặng Hoàng Phương,
 *      Bar 16/17 22:15) + availability mode.
 *
 * Usage:
 *   E2E_BASE_URL=http://127.0.0.1:43950 pnpm e2e:na50
 *   E2E_BASE_URL=http://127.0.0.1:43950 pnpm e2e:na50 -- --prove-red
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { chromium } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:43950"
const shotDir = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, ".artifacts", "na50", "after")
const proveRedMode = process.argv.includes("--prove-red")

const VIEWPORTS = [
  {
    name: "android-412x915",
    width: 412,
    height: 915,
    phone: true,
    beforeCssPx: { primary: 8.68, arrival: 7.52, barArrival: 5.51, barSeated: 5.82 },
  },
  {
    name: "iphone-390x844",
    width: 390,
    height: 844,
    phone: true,
    beforeCssPx: { primary: 8.12, arrival: 7.03, barArrival: 5.15, barSeated: 5.45 },
  },
  {
    name: "ipad-portrait-820x1180",
    width: 820,
    height: 1180,
    phone: false,
    beforeCssPx: { primary: 11.89, arrival: 10.29, barArrival: 7.54, barSeated: 7.97 },
  },
  {
    name: "ipad-landscape-1180x820",
    width: 1180,
    height: 820,
    phone: false,
    beforeCssPx: { primary: 7.85, arrival: 6.8, barArrival: 4.98, barSeated: 5.27 },
  },
  {
    name: "laptop-1366x768",
    width: 1366,
    height: 768,
    phone: false,
    beforeCssPx: { primary: 7.27, arrival: 6.29, barArrival: 4.61, barSeated: 4.88 },
  },
  {
    name: "desktop-1920x1080",
    width: 1920,
    height: 1080,
    phone: false,
    beforeCssPx: { primary: 10.71, arrival: 9.27, barArrival: 6.79, barSeated: 7.18 },
  },
]

const BEFORE_SVG_SIZES = {
  tablePrimary: 8.2,
  tableArrival: 7.1,
  barCodeWithSub: 8.2,
  barCodeSolo: 9.5,
  barArrival: 5.2,
  barSeated: 5.5,
  availTime: 8.2,
}

/**
 * Khoảng cách tối thiểu (đơn vị SVG) trong ô bàn của Lễ tân.
 *
 * Mẫu của a Hưng ngày 05/12 (`reception-cell-layout.ts`) thay bố cục "Option B" mà NA-50 dựng ban đầu: một dòng
 * "mã - tên" và một dòng giờ + điện thoại, chữ 8,2–9,2 / 7,1–8, lề trong 1,9 và không chạm huy hiệu góc. Lề 1,9
 * tính trên bề rộng ước lượng, nên bề rộng thật được phép ăn vào tối đa 0,4.
 */
const CELL_INNER_MARGIN = 1.5
const CELL_BADGE_CLEARANCE = 0.2

const HONORIFIC_PREFIX_RE = /^(?:Mr|Ms|Mrs|Anh|Chị|Ông|Bà|Cô|Chú|Em)\.?\s+/iu
const HONORIFIC_TOKEN_ONLY_RE = /^(?:Mr|Ms|Mrs)\.?$/iu

function extractGuestDisplayPart(labelText) {
  const s = (labelText || "").trim()
  const dashIdx = s.indexOf(" - ")
  return dashIdx >= 0 ? s.slice(dashIdx + 3).trim() : s
}

function countVisibleRealNameChars(guestLabelText) {
  const withoutEllipsis = extractGuestDisplayPart(guestLabelText).replace(/…+$/u, "").trim()
  if (!withoutEllipsis || HONORIFIC_TOKEN_ONLY_RE.test(withoutEllipsis)) return 0
  const stripped = withoutEllipsis.replace(HONORIFIC_PREFIX_RE, "").trim()
  if (!stripped || HONORIFIC_TOKEN_ONLY_RE.test(stripped)) return 0
  return Array.from(stripped.replace(/\s+/gu, "")).length
}

function isHonorificOnlyText(guestLabelText) {
  const withoutEllipsis = extractGuestDisplayPart(guestLabelText).replace(/…+$/u, "").trim()
  if (!withoutEllipsis) return false
  return /^(?:Mr|Ms|Mrs|Anh|Chị|Ông|Bà|Cô|Chú|Em)\.?$/iu.test(withoutEllipsis) && guestLabelText.includes("…")
}

function oklchToSrgb(L, C, H, a = 1) {
  const hRad = (H * Math.PI) / 180
  const a_ = C * Math.cos(hRad)
  const b_ = C * Math.sin(hRad)
  const l_ = L + 0.3963377774 * a_ + 0.2158037573 * b_
  const m_ = L - 0.1055613458 * a_ - 0.0638541728 * b_
  const s_ = L - 0.0894841775 * a_ - 1.291485548 * b_
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  const rl = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  const to255 = (x) => {
    const c = Math.max(0, Math.min(1, x))
    const g = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
    return g * 255
  }
  return { r: to255(rl), g: to255(gl), b: to255(bl), a }
}

function parseColor(str) {
  if (!str) return null
  let m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i)
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 }
  m = str.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i)
  if (m) {
    let a = 1
    if (m[4] !== undefined) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    return oklchToSrgb(+m[1], +m[2], +m[3], a)
  }
  m = str.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i)
  if (m) {
    let a = 1
    if (m[4] !== undefined) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    return { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a }
  }
  return null
}

function relLum({ r, g, b }) {
  const f = (c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function blend(fg, bg) {
  const a = fg.a ?? 1
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 }
}

function contrastRatio(c1, c2) {
  const l1 = relLum(c1)
  const l2 = relLum(c2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function rectsOverlap(a, b, pad = 0) {
  return a.right > b.left - pad && b.right > a.left - pad && a.bottom > b.top - pad && b.bottom > a.top - pad
}

function boxClearance(a, b) {
  const dx = Math.max(0, b.left - a.right, a.left - b.right)
  const dy = Math.max(0, b.top - a.bottom, a.top - b.bottom)
  return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy)
}

async function dismissModals(page) {
  for (const btnName of ["Đã xem, xử lý sau", "Đóng thông báo"]) {
    const btn = page.getByRole("button", { name: btnName, exact: true })
    if (await btn.isVisible().catch(() => false)) {
      await btn.click()
      await page.waitForTimeout(150)
    }
  }
}

async function applyStressFixture(page, barLongVariant = "Long") {
  const injected = await page.evaluate(async (barName) => {
    const mod = await import("/src/services/index.ts")
    const api = mod.api
    if (!api || !api.getFloorState) return { ok: false, reason: "mock api unavailable" }

    const catalog = await api.getCatalog()
    const allTables = catalog.tables || []
    const byCode = new Map(allTables.map((t) => [t.kind === "BAR_SEAT" ? `Bar${t.seqNo}` : t.code, t]))

    const origGetFloorState = api.__origGetFloorState || api.getFloorState.bind(api)
    const origGetAvailability = api.__origGetAvailability || api.getAvailability.bind(api)
    api.__origGetFloorState = origGetFloorState
    api.__origGetAvailability = origGetAvailability

    api.getFloorState = async (atTime, businessDate) => {
      const snap = await origGetFloorState(atTime, businessDate)
      const stateById = new Map(snap.tables.map((s) => [s.tableId, structuredClone(s)]))
      const dStr = snap.businessDate || "2026-11-30"
      const at = (hhmm) => new Date(`${dStr}T${hhmm}:00+07:00`)

      // B4: 2-digit GuestCountBadge (12) + 2-digit TurnBadge (12) + long honorific name + 22:00
      const tB4 = byCode.get("B4")
      if (tB4) {
        stateById.set(tB4.id, {
          tableId: tB4.id,
          state: "reserved",
          seatedTurnCount: 12,
          staleFromPreviousDay: false,
          claim: {
            reservationId: 9901,
            displayName: "Nguyễn Huỳnh Thị Hoàng Yến",
            honorific: "MS",
            partySize: 12,
            startsAt: at("22:00"),
            reservedExpectedAt: at("22:00"),
            tableIds: [tB4.id],
            flags: [],
          },
        })
      }

      // Cluster A6 + A5 with long honorific name
      const tA6 = byCode.get("A6")
      const tA5 = byCode.get("A5")
      let nextGroups = structuredClone(snap.groups || [])
      if (tA6 && tA5) {
        const grpId = 991
        for (const t of [tA6, tA5]) {
          stateById.set(t.id, {
            tableId: t.id,
            state: "reserved",
            staleFromPreviousDay: false,
            claim: {
              reservationId: 9902,
              groupId: grpId,
              symbolNo: 91,
              groupDisplayCode: "G91",
              displayName: "Nguyễn Thị Hoàng Bảo Trâm",
              honorific: "MS",
              partySize: 8,
              startsAt: at("19:30"),
              reservedExpectedAt: at("19:30"),
              tableIds: [tA6.id, tA5.id],
              flags: [],
            },
          })
        }
        nextGroups = nextGroups.filter((g) => !g.tableIds.includes(tA6.id) && !g.tableIds.includes(tA5.id))
        nextGroups.push({ id: grpId, symbolNo: 91, displayCode: "G91", tableIds: [tA6.id, tA5.id] })
      }

      // Cluster B21 + B22 booked at 22:30 with 2 bottom icons (RETURNING, VIP) and Mr long honorific name
      const tB21 = byCode.get("B21")
      const tB22 = byCode.get("B22")
      if (tB21 && tB22) {
        const grpId = 992
        for (const t of [tB21, tB22]) {
          stateById.set(t.id, {
            tableId: t.id,
            state: "reserved",
            staleFromPreviousDay: false,
            claim: {
              reservationId: 9903,
              groupId: grpId,
              symbolNo: 92,
              groupDisplayCode: "G92",
              displayName: "Nguyễn Hoàng Bảo Trâm",
              honorific: "MR",
              partySize: 8,
              startsAt: at("22:30"),
              reservedExpectedAt: at("22:30"),
              tableIds: [tB21.id, tB22.id],
              flags: ["RETURNING", "VIP"],
            },
          })
        }
        nextGroups = nextGroups.filter((g) => !g.tableIds.includes(tB21.id) && !g.tableIds.includes(tB22.id))
        nextGroups.push({ id: grpId, symbolNo: 92, displayCode: "G92", tableIds: [tB21.id, tB22.id] })
      }

      // A0 with StaleMark (!) + GuestCountBadge
      const tA0 = byCode.get("A0")
      if (tA0) {
        stateById.set(tA0.id, {
          tableId: tA0.id,
          state: "seated",
          staleFromPreviousDay: true,
          claim: {
            visitId: 9904,
            displayName: "Lý Anh Thư",
            partySize: 4,
            startsAt: at("19:00"),
            tableIds: [tA0.id],
            flags: [],
          },
        })
      }

      // C1 out-of-service hatch halo check
      const tC1 = byCode.get("C1")
      if (tC1) {
        stateById.set(tC1.id, { tableId: tC1.id, state: "oos", staleFromPreviousDay: false, claim: null })
      }

      // Bar 5/6 seated Long / Ms Đặng Hoàng Phương
      const bar5 = byCode.get("Bar5")
      const bar6 = byCode.get("Bar6")
      if (bar5 && bar6) {
        const grpId = 993
        for (const t of [bar5, bar6]) {
          stateById.set(t.id, {
            tableId: t.id,
            state: "seated",
            staleFromPreviousDay: false,
            claim: {
              visitId: 9905,
              groupId: grpId,
              symbolNo: 93,
              groupDisplayCode: "G93",
              displayName: barName,
              partySize: 2,
              startsAt: at("20:15"),
              tableIds: [bar5.id, bar6.id],
              flags: [],
            },
          })
        }
        nextGroups = nextGroups.filter((g) => !g.tableIds.includes(bar5.id) && !g.tableIds.includes(bar6.id))
        nextGroups.push({ id: grpId, symbolNo: 93, displayCode: "G93", tableIds: [bar5.id, bar6.id] })
      }

      // Bar 16/17 booked at 22:15
      const bar16 = byCode.get("Bar16")
      const bar17 = byCode.get("Bar17")
      if (bar16 && bar17) {
        const grpId = 994
        for (const t of [bar16, bar17]) {
          stateById.set(t.id, {
            tableId: t.id,
            state: "reserved",
            staleFromPreviousDay: false,
            claim: {
              reservationId: 9906,
              groupId: grpId,
              symbolNo: 94,
              groupDisplayCode: "G94",
              displayName: "Mai Bảo Khoa",
              partySize: 2,
              startsAt: at("22:15"),
              reservedExpectedAt: at("22:15"),
              tableIds: [bar16.id, bar17.id],
              flags: [],
            },
          })
        }
        nextGroups = nextGroups.filter((g) => !g.tableIds.includes(bar16.id) && !g.tableIds.includes(bar17.id))
        nextGroups.push({ id: grpId, symbolNo: 94, displayCode: "G94", tableIds: [bar16.id, bar17.id] })
      }

      return {
        ...snap,
        tables: Array.from(stateById.values()),
        groups: nextGroups,
        changeSeq: (snap.changeSeq || 0) + 1,
      }
    }

    api.getAvailability = async (atTime, partySize) => {
      const avail = await origGetAvailability(atTime, partySize)
      const list = structuredClone(avail.tables || [])
      const tB4 = byCode.get("B4")
      if (tB4) {
        const idx = list.findIndex((x) => x.tableId === tB4.id)
        const dStr = avail.businessDate || "2026-11-30"
        const entry = {
          tableId: tB4.id,
          status: "reserved",
          claimStartsAt: new Date(`${dStr}T22:00:00+07:00`),
          reason: "Đã đặt 22:00",
        }
        if (idx >= 0) list[idx] = entry
        else list.push(entry)
      }
      return { ...avail, tables: list }
    }

    api.emit({
      latestSeq: ++api.seq,
      action: "RESERVATION_UPDATED",
      entityType: "reservation",
      actorKind: "USER",
      actorUserId: 1,
      summary: "na50-stress-fixture",
    })
    return { ok: true }
  }, barLongVariant)
  if (!injected.ok) return injected
  // Lượt tải đang dở lúc chèn có thể trả về dữ liệu cũ: chờ tới khi nhóm G94 của cảnh thử thật sự lên sơ đồ.
  const applied = page.locator('[aria-label^="Ghế Bar 16,"][aria-label*="G94"]').first()
  for (let attempt = 0; attempt < 10 && !(await applied.isVisible()); attempt++) {
    await page.evaluate(async () => {
      const { api } = await import("/src/services/index.ts")
      api.emit({
        latestSeq: ++api.seq,
        action: "RESERVATION_UPDATED",
        entityType: "reservation",
        actorKind: "USER",
        actorUserId: 1,
        summary: "na50-stress-fixture",
      })
    })
    await applied.waitFor({ timeout: 2_000 }).catch(() => {})
  }
  return (await applied.isVisible()) ? injected : { ok: false, reason: "stress fixture never reached the floor" }
}

async function collectFloorMetrics(page) {
  return page.evaluate(async () => {
    await document.fonts.ready
    const scrollWidth = document.documentElement.scrollWidth
    const clientWidth = document.documentElement.clientWidth
    const floorEl = document.querySelector('[data-bg="1"]')?.closest("div") || document.body
    const floorBg = getComputedStyle(floorEl).backgroundColor
    const svgFloorFill = getComputedStyle(document.querySelector("[data-gm]") || document.documentElement)
      .getPropertyValue("--floor")
      .trim()

    const svg = document.querySelector('svg[aria-label*="Sơ đồ"]')
    if (!svg) return { scrollWidth, clientWidth, missingSvg: true }

    const buttons = [...svg.querySelectorAll('g[role="button"]')]
    const tables = []
    const allLabels = []
    let kScale = null

    const canvas = document.createElement("canvas")
    const ctx = canvas.getContext("2d")

    buttons.forEach((g, tableIdx) => {
      const aria = g.getAttribute("aria-label") || ""
      const isBar = aria.startsWith("Ghế Bar")
      const rectEl = [...g.children].find((el) => el.tagName === "rect" && el.getAttribute("rx") === "8")
      const circleEl = [...g.children].find(
        (el) =>
          el.tagName === "circle" &&
          el.getAttribute("fill") &&
          el.getAttribute("fill") !== "transparent" &&
          el.getAttribute("fill") !== "none",
      )
      const shape = rectEl || circleEl
      const shapeRect = shape ? shape.getBoundingClientRect() : null
      const shapeFill = shape ? getComputedStyle(shape).fill : null
      const strokeWidth = shape ? Number(shape.getAttribute("stroke-width") || 2) : 2

      let svgShape = null
      if (rectEl) {
        const x = Number(rectEl.getAttribute("x"))
        const y = Number(rectEl.getAttribute("y"))
        const w = Number(rectEl.getAttribute("width"))
        const h = Number(rectEl.getAttribute("height"))
        svgShape = {
          kind: "rect",
          innerLeft: x + strokeWidth / 2,
          innerRight: x + w - strokeWidth / 2,
          innerTop: y + strokeWidth / 2,
          innerBottom: y + h - strokeWidth / 2,
        }
      } else if (circleEl) {
        const r = Number(circleEl.getAttribute("r"))
        svgShape = { kind: "circle", r, sw: strokeWidth, rInner: r - strokeWidth / 2 }
      }

      const labels = [...g.querySelectorAll("text[data-cell-label]")].map((t) => {
        const role = t.getAttribute("data-cell-label")
        const cs = getComputedStyle(t)
        const ctm = t.getScreenCTM()
        const scale = ctm ? Math.hypot(ctm.a, ctm.b) : 1
        if (kScale === null && scale > 0) kScale = scale
        const fsSvg = Number(t.getAttribute("font-size") || parseFloat(cs.fontSize))
        const fw = t.getAttribute("font-weight") || "700"
        const text = t.textContent?.trim() || ""
        const rect = t.getBoundingClientRect()
        const bb = t.getBBox()

        const origTl = t.getAttribute("textLength")
        const origLa = t.getAttribute("lengthAdjust")
        if (origTl) t.removeAttribute("textLength")
        if (origLa) t.removeAttribute("lengthAdjust")
        const natW = t.getBBox().width
        if (origTl) t.setAttribute("textLength", origTl)
        if (origLa) t.setAttribute("lengthAdjust", origLa)

        const baseY = Number(t.getAttribute("y") || 0)
        ctx.font = `${fw} ${fsSvg * 10}px ${cs.fontFamily}`
        const tm = ctx.measureText(text)
        const asc = tm.actualBoundingBoxAscent / 10
        const desc = tm.actualBoundingBoxDescent / 10
        const tlNum = origTl ? Number(origTl) : null

        // Khung mực thật của từng ký tự. Một khung chung cho cả dòng lấy dấu của "ễ" làm trần cho cả "A5",
        // nên báo chạm huy hiệu ở chỗ không có nét chữ nào.
        const glyphs = []
        const raw = t.textContent || ""
        for (let i = 0; i < raw.length && i < t.getNumberOfChars(); i++) {
          if (!raw[i].trim()) continue
          const ext = t.getExtentOfChar(i)
          const gm = ctx.measureText(raw[i])
          const stretch = gm.width > 0 ? ext.width / (gm.width / 10) : 1
          glyphs.push({
            left: ext.x - (gm.actualBoundingBoxLeft / 10) * stretch,
            right: ext.x + (gm.actualBoundingBoxRight / 10) * stretch,
            top: baseY - gm.actualBoundingBoxAscent / 10,
            bottom: baseY + gm.actualBoundingBoxDescent / 10,
          })
        }
        const squeezeRatio = tlNum && natW > 0 ? tlNum / natW : 1

        const item = {
          tableIdx,
          aria,
          isBar,
          role,
          text,
          fontSizeSvg: fsSvg,
          fontSizeCssPx: Number((fsSvg * scale).toFixed(2)),
          squeezeRatio: Number(squeezeRatio.toFixed(3)),
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          glyphs,
          svgBox: {
            left: Number((glyphs.length ? Math.min(...glyphs.map((b) => b.left)) : bb.x).toFixed(2)),
            right: Number((glyphs.length ? Math.max(...glyphs.map((b) => b.right)) : bb.x + bb.width).toFixed(2)),
            top: Number((baseY - asc).toFixed(2)),
            bottom: Number((baseY + desc).toFixed(2)),
          },
          fillComputed: cs.fill,
          strokeComputed: t.getAttribute("stroke") ? cs.stroke : null,
          paintOrder: t.getAttribute("paint-order") || null,
          opacity: cs.opacity,
        }
        allLabels.push(item)
        return item
      })

      // Collect SVG-space bounds of badges/icons/PaidDot/StaleMark inside this cell
      const obstacles = []
      const badges = []
      const guestBadge = g.querySelector('[data-testid="guest-count-badge"]')
      if (guestBadge) {
        const m = (guestBadge.getAttribute("transform") || "").match(/translate\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/)
        const rEl = guestBadge.querySelector("rect")
        const tEl = guestBadge.querySelector("text")
        if (m && rEl && tEl) {
          const cx = +m[1],
            cy = +m[2],
            w = +rEl.getAttribute("width"),
            h = +rEl.getAttribute("height")
          const sw = +(rEl.getAttribute("stroke-width") || 0.9)
          obstacles.push({
            kind: "guest-badge",
            left: cx - w / 2 - sw / 2,
            right: cx + w / 2 + sw / 2,
            top: cy - h / 2 - sw / 2,
            bottom: cy + h / 2 + sw / 2,
          })
          badges.push({
            kind: "guest-badge",
            halo:
              tEl.getAttribute("stroke") && tEl.getAttribute("paint-order")?.includes("stroke")
                ? getComputedStyle(tEl).stroke
                : null,
            fill: getComputedStyle(rEl).fill,
            textFill: getComputedStyle(tEl).fill,
            text: tEl.textContent?.trim() || "",
          })
        }
      }
      const turnBadge = g.querySelector('[data-testid="turn-badge"]')
      if (turnBadge) {
        const m = (turnBadge.getAttribute("transform") || "").match(/translate\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/)
        const rEl = turnBadge.querySelector("rect")
        const cEl = turnBadge.querySelector("circle")
        const tEl = turnBadge.querySelector("text")
        if (m && tEl && (rEl || cEl)) {
          const cx = +m[1],
            cy = +m[2]
          const hw = rEl ? +rEl.getAttribute("width") / 2 : +cEl.getAttribute("r")
          const hh = rEl ? +rEl.getAttribute("height") / 2 : +cEl.getAttribute("r")
          const bgEl = rEl || cEl
          const sw = +(bgEl.getAttribute("stroke-width") || 0.85)
          obstacles.push({
            kind: "turn-badge",
            left: cx - hw - sw / 2,
            right: cx + hw + sw / 2,
            top: cy - hh - sw / 2,
            bottom: cy + hh + sw / 2,
          })
          badges.push({
            kind: "turn-badge",
            fill: getComputedStyle(bgEl).fill,
            textFill: getComputedStyle(tEl).fill,
            text: tEl.textContent?.trim() || "",
          })
        }
      }
      for (const childG of [...g.children].filter((el) => el.tagName === "g" && !el.dataset.testid)) {
        const m = (childG.getAttribute("transform") || "").match(/translate\(\s*([-\d.]+)\s+([-\d.]+)\s*\)/)
        if (!m) continue
        const cx = +m[1],
          cy = +m[2]
        const cEl = childG.querySelector("circle")
        const tEl = childG.querySelector("text")
        if (cEl && tEl && tEl.textContent?.trim() === "!") {
          const r = +cEl.getAttribute("r")
          obstacles.push({ kind: "stale-mark", left: cx - r, right: cx + r, top: cy - r, bottom: cy + r })
          badges.push({
            kind: "stale-mark",
            fill: getComputedStyle(cEl).fill,
            textFill: getComputedStyle(tEl).fill,
            text: "!",
          })
        } else if (cEl && !tEl && childG.querySelector("path") && cEl.getAttribute("r")) {
          const r = +cEl.getAttribute("r") + +(cEl.getAttribute("stroke-width") || 0.9) / 2
          obstacles.push({ kind: "paid-dot", left: cx - r, right: cx + r, top: cy - r, bottom: cy + r })
        }
      }
      for (const tid of ["table-icons-bottom-left", "table-icons-bottom-right"]) {
        for (const ic of g.querySelectorAll(`[data-testid="${tid}"]`)) {
          // TableIcons may apply translate(x,y) on inner/self groups; convert via CTM relative to cell `<g>`
          const gCtm = g.getCTM()
          const icCtm = ic.getCTM()
          const bb = ic.getBBox()
          let dx = 0,
            dy = 0
          if (gCtm && icCtm) {
            const rel = gCtm.inverse().multiply(icCtm)
            dx = rel.e
            dy = rel.f
          }
          obstacles.push({
            kind: tid,
            left: bb.x + dx,
            right: bb.x + bb.width + dx,
            top: bb.y + dy,
            bottom: bb.y + bb.height + dy,
          })
        }
      }

      tables.push({
        tableIdx,
        aria,
        isBar,
        shapeAttrFill: shape?.getAttribute("fill") || null,
        shapeFill,
        svgShape,
        shapeRect: shapeRect
          ? {
              left: shapeRect.left,
              top: shapeRect.top,
              right: shapeRect.right,
              bottom: shapeRect.bottom,
              width: shapeRect.width,
              height: shapeRect.height,
            }
          : null,
        labels,
        obstacles,
        badges,
      })
    })

    return { scrollWidth, clientWidth, floorBg, svgFloorFill, kScale, tables, allLabels }
  })
}

async function checkBarStrokePixels(page, scope, failFn) {
  const checkedSeats = [1, 5, 6, 10, 11, 12, 14, 16, 17]
  const targets = await page.evaluate((seats) => {
    const svg = document.querySelector('svg[aria-label*="Sơ đồ"]')
    if (!svg) return {}
    const out = {}
    for (const g of svg.querySelectorAll('g[role="button"]')) {
      const aria = g.getAttribute("aria-label") || ""
      for (const n of seats) {
        if (aria.startsWith(`Ghế Bar ${n},`) || aria.startsWith(`Ghế Bar ${n}:`)) {
          const c = [...g.children].find(
            (el) =>
              el.tagName === "circle" &&
              el.getAttribute("fill") &&
              el.getAttribute("fill") !== "transparent" &&
              el.getAttribute("fill") !== "none",
          )
          if (!c) continue
          const m = c.getScreenCTM()
          const pt = new DOMPoint(0, 0).matrixTransform(m)
          const r = Number(c.getAttribute("r"))
          const sw = Number(c.getAttribute("stroke-width") || 2)
          const box = c.getBoundingClientRect()
          out[`Bar ${n}`] = {
            cx: pt.x,
            cy: pt.y,
            scale: Math.hypot(m.a, m.b),
            rInner: r - sw / 2,
            rOuter: r + sw / 2,
            box: { x: box.x, y: box.y, w: box.width, h: box.height },
          }
        }
      }
    }
    return out
  }, checkedSeats)

  for (const n of [5, 6, 16, 17]) {
    if (!targets[`Bar ${n}`]) failFn(scope, `Bar ${n} circle missing for stroke pixel check`)
  }

  const shots = {}
  for (const vis of [true, false]) {
    await page.evaluate((v) => {
      document.querySelectorAll('svg[aria-label*="Sơ đồ"] text[data-cell-label]').forEach((el) => {
        el.style.display = v ? "" : "none"
      })
    }, vis)
    await page.waitForTimeout(40)
    shots[vis ? "on" : "off"] = await page.screenshot({ type: "png" })
  }
  await page.evaluate(() => {
    document.querySelectorAll('svg[aria-label*="Sơ đồ"] text[data-cell-label]').forEach((el) => {
      el.style.display = ""
    })
  })

  const stats = await page.evaluate(
    async ({ onB64, offB64, targets }) => {
      const load = (b64) =>
        new Promise((res) => {
          const img = new Image()
          img.onload = () => res(img)
          img.src = "data:image/png;base64," + b64
        })
      const [imgOn, imgOff] = await Promise.all([load(onB64), load(offB64)])
      const c1 = document.createElement("canvas")
      c1.width = imgOn.width
      c1.height = imgOn.height
      const c2 = document.createElement("canvas")
      c2.width = imgOff.width
      c2.height = imgOff.height
      c1.getContext("2d").drawImage(imgOn, 0, 0)
      c2.getContext("2d").drawImage(imgOff, 0, 0)
      const d1 = c1.getContext("2d").getImageData(0, 0, c1.width, c1.height).data
      const d2 = c2.getContext("2d").getImageData(0, 0, c2.width, c2.height).data
      const dpr = window.devicePixelRatio || 1
      const out = {}
      for (const [name, info] of Object.entries(targets)) {
        let onBorder = 0
        let outsideInner = 0
        const x0 = Math.max(0, Math.floor((info.box.x - 4) * dpr))
        const x1 = Math.min(c1.width - 1, Math.ceil((info.box.x + info.box.w + 4) * dpr))
        const y0 = Math.max(0, Math.floor((info.box.y - 4) * dpr))
        const y1 = Math.min(c1.height - 1, Math.ceil((info.box.y + info.box.h + 4) * dpr))
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            const idx = (py * c1.width + px) * 4
            const diff = Math.hypot(d1[idx] - d2[idx], d1[idx + 1] - d2[idx + 1], d1[idx + 2] - d2[idx + 2])
            if (diff > 15) {
              const rad = Math.hypot((px + 0.5) / dpr - info.cx, (py + 0.5) / dpr - info.cy) / info.scale
              if (rad >= info.rInner - 0.05) outsideInner++
              if (rad >= info.rInner - 0.05 && rad <= info.rOuter + 0.15) onBorder++
            }
          }
        }
        out[name] = { onBorder, outsideInner }
      }
      return out
    },
    { onB64: shots.on.toString("base64"), offB64: shots.off.toString("base64"), targets },
  )

  for (const [name, st] of Object.entries(stats)) {
    if (st.onBorder > 0 || st.outsideInner > 0) {
      failFn(scope, `${name} draws ${st.onBorder} px on border (${st.outsideInner} outside inner stroke)`)
    }
  }
  return stats
}

function validateMetrics(metrics, vp, theme, scope, failFn, options = {}) {
  if (metrics.missingSvg) {
    failFn(scope, "missing floor SVG")
    return
  }
  if (metrics.scrollWidth > metrics.clientWidth + 1) {
    failFn(scope, `horizontal overflow: scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth}`)
  }

  for (const code of options.requiredTables ?? []) {
    const found = metrics.tables.find((t) =>
      code.startsWith("Bar ")
        ? t.aria.startsWith(`Ghế ${code},`) || t.aria.startsWith(`Ghế ${code}:`)
        : t.aria.startsWith(`Bàn ${code},`) || t.aria.startsWith(`Bàn ${code}:`),
    )
    if (!found) {
      failFn(scope, `required fixture table "${code}" not found`)
      continue
    }
    if (!found.shapeRect || !found.svgShape) {
      failFn(scope, `table "${code}" missing rendered SVG shape`)
    }
    if (found.labels.length === 0) {
      failFn(scope, `table "${code}" missing all text labels`)
    }
    if ((options.requireArrivalOn ?? []).includes(code)) {
      const sub = found.labels.find((l) => l.role === "sub" && /^\d{2}:\d{2}$/.test(l.text))
      if (!sub) failFn(scope, `table "${code}" missing arrival time label (sub)`)
    }
    if ((options.requireBadgesOn ?? {})[code]) {
      for (const bk of options.requireBadgesOn[code]) {
        if (!found.badges.some((b) => b.kind === bk) && !found.obstacles.some((o) => o.kind === bk)) {
          failFn(scope, `table "${code}" missing required badge/icon obstacle "${bk}"`)
        }
      }
    }
    if ((options.requireRealNameOn ?? []).includes(code)) {
      const targetLbl = found.isBar
        ? found.labels.find((l) => l.role === "sub")
        : found.labels.find((l) => l.role === "primary")
      if (!targetLbl) {
        failFn(scope, `table "${code}" missing visible guest label for real-name check`)
      } else if (isHonorificOnlyText(targetLbl.text) || countVisibleRealNameChars(targetLbl.text) < 2) {
        failFn(scope, `table "${code}" shows honorific-only or <2 real-name chars in "${targetLbl.text}"`)
      }
    }
    if ((options.requireExactSubOn ?? {})[code]) {
      const expectedSub = options.requireExactSubOn[code]
      const sub = found.labels.find((l) => l.role === "sub")
      if (!sub || sub.text !== expectedSub) {
        failFn(scope, `table "${code}" expected sub label "${expectedSub}", got "${sub?.text ?? "NONE"}"`)
      }
    }
  }

  // Global honorific-only guard: never allow Mr… / Ms… / Anh… / Chị… on any cell label
  for (const tbl of metrics.tables) {
    for (const lbl of tbl.labels) {
      if ((lbl.role === "primary" || lbl.role === "sub") && isHonorificOnlyText(lbl.text)) {
        failFn(scope, `${tbl.aria} renders honorific-only label "${lbl.text}"`)
      }
    }
  }

  // Real geometry, padding, squeeze floor, intra-cell separation, badge clearance
  for (const tbl of metrics.tables) {
    if (!tbl.shapeRect || !tbl.svgShape) {
      failFn(scope, `${tbl.aria} missing shape bounds`)
      continue
    }

    for (const lbl of tbl.labels) {
      // Check horizontal glyph squeeze >= 0.85
      if (lbl.squeezeRatio < 0.845) {
        failFn(scope, `${tbl.aria} "${lbl.text}" (${lbl.role}) squeezed to ${lbl.squeezeRatio} < 0.85`)
      }

      if (tbl.svgShape.kind === "rect") {
        const g = tbl.svgShape
        const b = lbl.svgBox
        const minMargin = Math.min(
          b.left - g.innerLeft,
          g.innerRight - b.right,
          b.top - g.innerTop,
          g.innerBottom - b.bottom,
        )
        if (minMargin < CELL_INNER_MARGIN) {
          failFn(
            scope,
            `${tbl.aria} "${lbl.text}" (${lbl.role}) rect inner margin ${minMargin.toFixed(2)} < ${CELL_INNER_MARGIN} SVG units`,
          )
        }
        // Check against every badge/icon obstacle in this cell (không chạm)
        for (const ob of tbl.obstacles) {
          if (rectsOverlap(b, ob, CELL_BADGE_CLEARANCE)) {
            const dist = Math.min(...(lbl.glyphs.length ? lbl.glyphs : [b]).map((box) => boxClearance(box, ob)))
            if (dist < CELL_BADGE_CLEARANCE) {
              failFn(
                scope,
                `${tbl.aria} "${lbl.text}" (${lbl.role}) clears ${ob.kind} by only ${dist.toFixed(2)} < ${CELL_BADGE_CLEARANCE} SVG units`,
              )
            }
          }
        }
      } else if (tbl.svgShape.kind === "circle") {
        // Ink box in SVG coordinates must stay inside inner circle diameter [-rInner, +rInner],
        // and actual painted pixels are verified via checkBarStrokePixels across all 6 viewports.
        const rIn = tbl.svgShape.rInner
        const b = lbl.svgBox
        if (b.left < -rIn || b.right > rIn || b.top < -rIn || b.bottom > rIn) {
          failFn(scope, `${tbl.aria} "${lbl.text}" (${lbl.role}) ink bbox exceeds bar inner radius ${rIn}`)
        }
      }
    }

    // Intra-cell non-overlap between distinct lines in the same table
    for (let i = 0; i < tbl.labels.length; i++) {
      for (let j = i + 1; j < tbl.labels.length; j++) {
        const a = tbl.labels[i].svgBox
        const b = tbl.labels[j].svgBox
        const touching = tbl.labels[i].glyphs.some((x) => tbl.labels[j].glyphs.some((y) => rectsOverlap(x, y, 0)))
        if (rectsOverlap(a, b, 0.05) && touching) {
          failFn(scope, `${tbl.aria} labels "${tbl.labels[i].text}" and "${tbl.labels[j].text}" overlap inside cell`)
        }
      }
    }
  }

  // Cross-table label non-intersection
  for (let i = 0; i < metrics.allLabels.length; i++) {
    for (let j = i + 1; j < metrics.allLabels.length; j++) {
      const a = metrics.allLabels[i]
      const b = metrics.allLabels[j]
      if (a.tableIdx === b.tableIdx) continue
      if (
        a.rect.right > b.rect.left + 0.1 &&
        b.rect.right > a.rect.left + 0.1 &&
        a.rect.bottom > b.rect.top + 0.1 &&
        b.rect.bottom > a.rect.top + 0.1
      ) {
        failFn(scope, `labels from different tables intersect: "${a.text}" (${a.aria}) vs "${b.text}" (${b.aria})`)
      }
    }
  }

  // Font-size checks
  const bookedRegular = metrics.tables.filter(
    (t) => !t.isBar && (t.aria.includes("Đã đặt") || t.aria.includes("Sắp tới") || t.aria.includes("Tới muộn")),
  )
  const seatedRegular = metrics.tables.filter((t) => !t.isBar && t.aria.includes("Đã tới"))
  const bookedBar = metrics.tables.filter((t) => t.isBar && t.aria.includes("Đã đặt"))
  const seatedBar = metrics.tables.filter((t) => t.isBar && t.aria.includes("Đã tới"))

  if (!options.skipSizeChecks) {
    assert(bookedRegular.length > 0, `${scope}: expected booked regular tables`)
    assert(seatedRegular.length > 0, `${scope}: expected seated regular tables`)

    for (const tbl of [...bookedRegular, ...seatedRegular]) {
      const p = tbl.labels.find((l) => l.role === "primary")
      const isMulti = tbl.labels.some((l) => l.role === "code")
      if (!p) {
        failFn(scope, `${tbl.aria} missing primary label`)
        continue
      }
      const minSvg = BEFORE_SVG_SIZES.tablePrimary
      if (p.fontSizeSvg < minSvg) {
        failFn(scope, `${tbl.aria} primary SVG font ${p.fontSizeSvg} < ${minSvg}`)
      }
      if (isMulti) failFn(scope, `${tbl.aria} tách mã bàn khỏi tên khách, mẫu 05/12 để chung một dòng`)
      if (p.fontSizeCssPx < vp.beforeCssPx.primary) {
        failFn(scope, `${tbl.aria} primary CSS px ${p.fontSizeCssPx} < baseline ${vp.beforeCssPx.primary}`)
      }
    }

    for (const tbl of bookedRegular) {
      const sub = tbl.labels.find((l) => l.role === "sub")
      if (!sub) {
        failFn(scope, `${tbl.aria} missing booked arrival sub label`)
        continue
      }
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.tableArrival) {
        failFn(scope, `${tbl.aria} arrival SVG font ${sub.fontSizeSvg} < ${BEFORE_SVG_SIZES.tableArrival}`)
      }
      if (sub.fontSizeCssPx < vp.beforeCssPx.arrival) {
        failFn(scope, `${tbl.aria} arrival CSS px ${sub.fontSizeCssPx} < baseline ${vp.beforeCssPx.arrival}`)
      }
    }

    for (const tbl of bookedBar) {
      const code = tbl.labels.find((l) => l.role === "primary")
      const sub = tbl.labels.find((l) => l.role === "sub")
      if (!code || code.fontSizeSvg < BEFORE_SVG_SIZES.barCodeWithSub) {
        failFn(
          scope,
          `${tbl.aria} bar code SVG font ${code?.fontSizeSvg ?? "NONE"} < ${BEFORE_SVG_SIZES.barCodeWithSub} baseline`,
        )
      }
      if (!sub) {
        failFn(scope, `${tbl.aria} missing bar booked time label`)
        continue
      }
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.barArrival * 1.45) {
        failFn(scope, `${tbl.aria} bar arrival SVG font ${sub.fontSizeSvg} < 1.45x of ${BEFORE_SVG_SIZES.barArrival}`)
      }
    }

    for (const tbl of seatedBar) {
      const code = tbl.labels.find((l) => l.role === "primary")
      const sub = tbl.labels.find((l) => l.role === "sub")
      const minCode = sub ? BEFORE_SVG_SIZES.barCodeWithSub : BEFORE_SVG_SIZES.barCodeSolo
      if (!code || code.fontSizeSvg < minCode) {
        failFn(scope, `${tbl.aria} bar code SVG font ${code?.fontSizeSvg ?? "NONE"} < ${minCode}`)
      }
      if (!sub) continue
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.barSeated) {
        failFn(scope, `${tbl.aria} bar seated SVG font ${sub.fontSizeSvg} < ${BEFORE_SVG_SIZES.barSeated} baseline`)
      }
    }

    for (const tbl of metrics.tables.filter((t) => t.isBar && !bookedBar.includes(t) && !seatedBar.includes(t))) {
      const code = tbl.labels.find((l) => l.role === "primary")
      const sub = tbl.labels.find((l) => l.role === "sub")
      const minCode = sub ? BEFORE_SVG_SIZES.barCodeWithSub : BEFORE_SVG_SIZES.barCodeSolo
      if (code && code.fontSizeSvg < minCode) {
        failFn(scope, `${tbl.aria} bar code SVG font ${code.fontSizeSvg} < ${minCode}`)
      }
    }
  }

  // Computed WCAG AA contrast check (>= 4.5:1) including oos hatch halo & all 3 badge types
  if (options.checkContrast) {
    const floorBg = parseColor(metrics.floorBg)
    const haloBg = parseColor(metrics.svgFloorFill) || floorBg
    if (!floorBg) {
      failFn(scope, `unparseable floorBg color: ${metrics.floorBg}`)
      return null
    }
    const contrastRows = []
    const seen = new Set()

    for (const tbl of metrics.tables) {
      const status = tbl.aria.split(",")[1]?.trim() || tbl.aria
      const isHatch = Boolean(tbl.shapeAttrFill && tbl.shapeAttrFill.startsWith("url("))

      if (isHatch) {
        for (const lbl of tbl.labels) {
          if (!lbl.strokeComputed || !lbl.paintOrder?.includes("stroke")) {
            failFn(scope, `${tbl.aria} hatched cell missing paint-order halo`)
            continue
          }
          const fgC = parseColor(lbl.fillComputed)
          const stC = parseColor(lbl.strokeComputed)
          if (!fgC || !stC) {
            failFn(scope, `${tbl.aria} unparseable hatch color (${lbl.fillComputed} / ${lbl.strokeComputed})`)
            continue
          }
          const effBg = blend(stC, haloBg)
          const cr = contrastRatio(blend(fgC, effBg), effBg)
          const key = `hatch|${status}|${lbl.fillComputed}|${lbl.strokeComputed}`
          if (!seen.has(key)) {
            seen.add(key)
            contrastRows.push({
              status: `${status} (hatch halo)`,
              role: lbl.role,
              text: lbl.text,
              cr: Number(cr.toFixed(2)),
            })
          }
          if (cr < 4.5) failFn(scope, `hatch halo contrast < 4.5:1 (${lbl.text}): ${cr.toFixed(2)}:1`)
        }
      } else {
        const fillC = parseColor(tbl.shapeFill)
        if (!fillC) {
          failFn(scope, `${tbl.aria} unparseable shape fill "${tbl.shapeFill}"`)
          continue
        }
        const effFill = blend(fillC, floorBg)
        for (const lbl of tbl.labels) {
          const fgC = parseColor(lbl.fillComputed)
          if (!fgC) {
            failFn(scope, `${tbl.aria} unparseable label fill "${lbl.fillComputed}"`)
            continue
          }
          fgC.a = (fgC.a ?? 1) * Number(lbl.opacity || 1)
          const effFg = blend(fgC, effFill)
          const cr = contrastRatio(effFg, effFill)
          const key = `${status}|${lbl.role}|${tbl.shapeFill}|${lbl.fillComputed}`
          if (!seen.has(key)) {
            seen.add(key)
            contrastRows.push({ status, role: lbl.role, text: lbl.text, cr: Number(cr.toFixed(2)) })
          }
          if (cr < 4.5) failFn(scope, `contrast < 4.5:1 for ${status} (${lbl.role} "${lbl.text}"): ${cr.toFixed(2)}:1`)
        }
      }

      for (const b of tbl.badges) {
        const bFill = parseColor(b.fill)
        const bText = parseColor(b.textFill)
        if (!bFill || !bText) {
          failFn(scope, `${tbl.aria} unparseable badge color (${b.kind}: ${b.fill} / ${b.textFill})`)
          continue
        }
        // Số trắng có viền tối phía sau chữ (ddb6647, 11/12): nền sát nét chữ là viền tối đó trên màu huy hiệu.
        const bHalo = parseColor(b.halo)
        const effBFill = bHalo ? blend(bHalo, blend(bFill, floorBg)) : blend(bFill, floorBg)
        const effBText = blend(bText, effBFill)
        const cr = contrastRatio(effBText, effBFill)
        const bKey = `${b.kind}|${status}|${b.fill}|${b.textFill}`
        if (!seen.has(bKey)) {
          seen.add(bKey)
          contrastRows.push({ status: `${status} (${b.kind})`, role: b.kind, text: b.text, cr: Number(cr.toFixed(2)) })
        }
        if (cr < 4.5) {
          failFn(scope, `${b.kind} contrast < 4.5:1 for ${status}: ${cr.toFixed(2)}:1`)
        }
      }
    }
    return contrastRows
  }
  return null
}

const defaultChrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
fs.mkdirSync(shotDir, { recursive: true })
const browser = await chromium.launch(
  process.env.PW_CHROMIUM_PATH
    ? { executablePath: process.env.PW_CHROMIUM_PATH }
    : fs.existsSync(defaultChrome)
      ? { executablePath: defaultChrome }
      : {},
)

const failures = []
const report = { viewports: [], contrast: {}, stressFixture: {}, availability: {}, barRaster: {} }
function fail(scope, msg) {
  failures.push(`${scope}: ${msg}`)
}

// Optional --prove-red counter-check simulating 4 old a43b74e defects before running main gates
if (proveRedMode) {
  const redCases = []
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  })
  const page = await ctx.newPage()
  await page.addInitScript(() =>
    localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1, theme: "light" })),
  )
  await page.goto(`${base}/floor`, { waitUntil: "networkidle" })
  await page.waitForTimeout(500)
  await dismissModals(page)
  await applyStressFixture(page, "Ms Đặng Hoàng Phương")
  await page.waitForTimeout(300)

  // Defect 1: Bar label touching circle rim (simulate old y=6.0, textLength=15.2 on Bar 16)
  {
    const err = []
    await page.evaluate(() => {
      const g = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Ghế Bar 16"),
      )
      const sub = g?.querySelector('text[data-cell-label="sub"]')
      if (sub) {
        sub.setAttribute("y", "6.0")
        sub.setAttribute("textLength", "15.2")
        sub.setAttribute("x", "0")
      }
    })
    await checkBarStrokePixels(page, "prove-red-bar-rim", (_s, m) => err.push(m))
    redCases.push({ name: "bar-label-on-rim", caught: err.length > 0, reason: err[0] || "NONE" })
  }

  // Reload clean stress fixture and simulate Defect 2 (missing arrival label on B4)
  await page.reload({ waitUntil: "networkidle" })
  await dismissModals(page)
  await applyStressFixture(page)
  await page.waitForTimeout(300)
  {
    const err = []
    await page.evaluate(() => {
      const g = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Bàn B4,"),
      )
      g?.querySelector('text[data-cell-label="sub"]')?.remove()
    })
    const m = await collectFloorMetrics(page)
    validateMetrics(m, VIEWPORTS[1], "light", "prove-red-missing-arrival", (_s, msg) => err.push(msg), {
      requiredTables: ["B4"],
      requireArrivalOn: ["B4"],
    })
    redCases.push({ name: "missing-arrival-label", caught: err.length > 0, reason: err[0] || "NONE" })
  }

  // Simulate Defect 3 (squeeze < 0.85 on A5) + Defect 4 (badge contrast < 4.5:1 on B4)
  {
    const err = []
    await page.evaluate(() => {
      const gA5 = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Bàn A5,"),
      )
      const p = gA5?.querySelector('text[data-cell-label="primary"]')
      if (p) {
        p.textContent = "A5 - Ms Nguyễn Thị Hoàng Bảo Trâm"
        p.setAttribute("textLength", "25")
        p.setAttribute("lengthAdjust", "spacingAndGlyphs")
      }
      const gB4 = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Bàn B4,"),
      )
      const bTxt = gB4?.querySelector('[data-testid="guest-count-badge"] text')
      // Số trắng chỉ đọc được nhờ viền tối phía sau: bỏ viền là phải báo đỏ.
      bTxt?.removeAttribute("stroke")
      bTxt?.removeAttribute("paint-order")
    })
    const m = await collectFloorMetrics(page)
    validateMetrics(m, VIEWPORTS[1], "light", "prove-red-squeeze-and-badge", (_s, msg) => err.push(msg), {
      checkContrast: true,
    })
    const sqCaught = err.find((x) => x.includes("squeezed"))
    const badgeCaught = err.find((x) => x.includes("guest-badge contrast"))
    redCases.push({ name: "squeeze-below-0.85", caught: Boolean(sqCaught), reason: sqCaught || "NONE" })
    redCases.push({ name: "badge-contrast-below-4.5", caught: Boolean(badgeCaught), reason: badgeCaught || "NONE" })
  }

  // Reload clean stress fixture and simulate Defect 5 (honorific-only "Ms…") + Defect 6 (Bar 16 code shrunk to 5.2)
  await page.reload({ waitUntil: "networkidle" })
  await dismissModals(page)
  await applyStressFixture(page, "Ms Đặng Hoàng Phương")
  await page.waitForTimeout(300)
  {
    const err = []
    await page.evaluate(() => {
      const gA5 = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Bàn A5,"),
      )
      const pA5 = gA5?.querySelector('text[data-cell-label="primary"]')
      if (pA5) {
        pA5.textContent = "A5 - Ms…"
        pA5.removeAttribute("textLength")
        pA5.removeAttribute("lengthAdjust")
      }
      const gB16 = [...document.querySelectorAll('g[role="button"]')].find((el) =>
        (el.getAttribute("aria-label") || "").startsWith("Ghế Bar 16,"),
      )
      const pB16 = gB16?.querySelector('text[data-cell-label="primary"]')
      if (pB16) {
        pB16.setAttribute("font-size", "5.2")
      }
    })
    const m = await collectFloorMetrics(page)
    validateMetrics(m, VIEWPORTS[1], "light", "prove-red-round2", (_s, msg) => err.push(msg), {
      requiredTables: ["A5", "Bar 16"],
      requireRealNameOn: ["A5"],
    })
    const honCaught = err.find((x) => x.includes("honorific-only"))
    const barCodeCaught = err.find((x) => x.includes("Bar 16") && x.includes("bar code SVG font"))
    redCases.push({ name: "honorific-only-name", caught: Boolean(honCaught), reason: honCaught || "NONE" })
    redCases.push({
      name: "bar-code-shrunk-below-8.2",
      caught: Boolean(barCodeCaught),
      reason: barCodeCaught || "NONE",
    })
  }

  await ctx.close()
  console.log("NA-50 --prove-red counter-checks:")
  for (const rc of redCases) {
    console.log(`  [${rc.caught ? "CAUGHT RED" : "MISSED"}] ${rc.name}: ${rc.reason}`)
    assert(rc.caught, `--prove-red failed to catch ${rc.name}`)
  }
}

// 1. Seed run across 6 viewports x 2 themes (captures AFTER screenshots & viewport table)
for (const theme of ["light", "dark"]) {
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 2,
      isMobile: vp.phone,
      hasTouch: vp.phone,
    })
    const page = await context.newPage()
    const consoleErrors = []
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 140))
    })

    await page.addInitScript(
      ([t]) => {
        localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1, theme: t }))
      },
      [theme],
    )
    await page.goto(`${base}/floor`, { waitUntil: "networkidle" })
    await page.waitForTimeout(700)
    await dismissModals(page)

    const suffix = theme === "light" ? "" : "-dark"
    await page.screenshot({ path: path.join(shotDir, `${vp.name}${suffix}.png`), fullPage: false })

    const scope = `${vp.name} (${theme})`
    const metrics = await collectFloorMetrics(page)
    const contrastRows = validateMetrics(metrics, vp, theme, scope, fail, {
      requiredTables: ["A5", "B4", "B21", "A0", "Bar 5", "Bar 6", "Bar 16", "Bar 17"],
      requireArrivalOn: ["B4", "B21", "Bar 16", "Bar 17"],
      requireRealNameOn: ["A5", "B4", "B21", "A0", "Bar 5", "Bar 6"],
      requireExactSubOn: { "Bar 5": "Long", "Bar 6": "Long" },
      checkContrast: vp.name === "desktop-1920x1080",
    })
    if (contrastRows) report.contrast[theme] = contrastRows

    if (theme === "light" || vp.name === "iphone-390x844" || vp.name === "desktop-1920x1080") {
      report.barRaster[`${vp.name}-${theme}`] = await checkBarStrokePixels(page, `${scope} bar-stroke`, fail)
    }

    if (theme === "light" && !metrics.missingSvg) {
      const oneLineSingle = metrics.tables.find(
        (t) =>
          !t.isBar &&
          t.labels.some(
            (l) => l.role === "primary" && !t.labels.some((c) => c.role === "code") && t.aria.includes("Đã"),
          ),
      )
      const sampleBooked = metrics.tables.find(
        (t) =>
          !t.isBar &&
          (t.aria.includes("Đã đặt") || t.aria.includes("Sắp tới") || t.aria.includes("Tới muộn")) &&
          t.labels.some((l) => l.role === "sub"),
      )
      const sampleBarBooked = metrics.tables.find((t) => t.isBar && t.aria.includes("Đã đặt"))
      const sampleBarSeated = metrics.tables.find((t) => t.isBar && t.aria.includes("Đã tới"))
      const primaryCss =
        oneLineSingle?.labels.find((l) => l.role === "primary")?.fontSizeCssPx ??
        sampleBooked?.labels.find((l) => l.role === "primary")?.fontSizeCssPx ??
        0
      const arrivalCss = sampleBooked?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      const barArrivalCss = sampleBarBooked?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      const barSeatedCss = sampleBarSeated?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      report.viewports.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        kScale: metrics.kScale,
        before: vp.beforeCssPx,
        after: { primary: primaryCss, arrival: arrivalCss, barArrival: barArrivalCss, barSeated: barSeatedCss },
        ratio: {
          primary: Number((primaryCss / vp.beforeCssPx.primary).toFixed(2)),
          arrival: Number((arrivalCss / vp.beforeCssPx.arrival).toFixed(2)),
          barArrival: Number((barArrivalCss / vp.beforeCssPx.barArrival).toFixed(2)),
          barSeated: Number((barSeatedCss / vp.beforeCssPx.barSeated).toFixed(2)),
        },
      })
    }

    for (const err of consoleErrors) fail(scope, `console error: ${err}`)
    await context.close()
  }
}

// 2. Fixed stress-fixture + AvailabilityGlyph flow verification in light & dark themes (iPhone + Desktop)
for (const theme of ["light", "dark"]) {
  for (const [vp, barVariant] of [
    [VIEWPORTS[1], "Ms Đặng Hoàng Phương"],
    [VIEWPORTS[5], "Long"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 2,
      isMobile: vp.phone,
      hasTouch: vp.phone,
    })
    const page = await context.newPage()
    await page.addInitScript(
      ([t]) => {
        localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1, theme: t }))
      },
      [theme],
    )
    await page.goto(`${base}/floor`, { waitUntil: "networkidle" })
    await page.waitForTimeout(500)
    await dismissModals(page)

    const injected = await applyStressFixture(page, barVariant)
    assert(injected.ok, `Stress fixture injection failed: ${injected.reason}`)
    await page.waitForTimeout(400)

    const scope = `stress ${vp.name} (${theme})`
    const m = await collectFloorMetrics(page)
    const contrastRows = validateMetrics(m, vp, theme, scope, fail, {
      requiredTables: ["B4", "A6", "A5", "B21", "B22", "A0", "C1", "Bar 5", "Bar 6", "Bar 16", "Bar 17"],
      requireArrivalOn: ["B4", "A6", "A5", "B21", "B22", "Bar 16", "Bar 17"],
      requireBadgesOn: {
        B4: ["guest-badge", "turn-badge"],
        B21: ["table-icons-bottom-left"],
        A0: ["stale-mark", "guest-badge"],
      },
      requireRealNameOn: ["B4", "A6", "A5", "B21", "B22", "A0", "Bar 5", "Bar 6"],
      requireExactSubOn: barVariant === "Long" ? { "Bar 5": "Long", "Bar 6": "Long" } : {},
      checkContrast: true,
    })
    if (vp.name === "iphone-390x844") {
      report.stressFixture[theme] = {
        barRaster: await checkBarStrokePixels(page, `${scope} bar-stroke`, fail),
        contrastCount: contrastRows?.length ?? 0,
      }
      await page.screenshot({ path: path.join(shotDir, `stress-${vp.name}${theme === "light" ? "" : "-dark"}.png`) })
    }

    // Open B5 -> Đặt bàn to verify AvailabilityGlyph reserved B4 at 22:00 has ~12.3 fontSize and >= 2 inner clearance
    const b5 = page.locator('svg[aria-label*="Sơ đồ"] g[role="button"][aria-label^="Bàn B5,"]').first()
    await b5.click()
    await page.waitForTimeout(250)
    const bookBtn = page.getByRole("button", { name: "Đặt bàn", exact: true }).first()
    await bookBtn.waitFor({ state: "visible", timeout: 5000 })
    await bookBtn.click()
    await page.waitForSelector('svg[aria-label*="Sơ đồ khả dụng"]', { timeout: 5000 })
    await page.waitForTimeout(300)

    const availMetrics = await collectFloorMetrics(page)
    const availScope = `availability ${vp.name} (${theme})`
    const availB4 = availMetrics.tables.find((t) => t.aria.startsWith("Bàn B4:"))
    if (!availB4) {
      fail(availScope, "B4 not found in Đặt bàn availability map")
    } else {
      const b4Sub = availB4.labels.find((l) => l.role === "sub" && l.text === "22:00")
      const b4Code = availB4.labels.find((l) => l.role === "primary" && l.text === "B4")
      if (!b4Code || !b4Sub) {
        fail(
          availScope,
          `B4 missing code/22:00 in availability mode (labels=${JSON.stringify(availB4.labels.map((l) => l.text))})`,
        )
      } else {
        const ratio = b4Sub.fontSizeSvg / BEFORE_SVG_SIZES.availTime
        if (ratio < 1.45 || ratio > 1.55) {
          fail(
            availScope,
            `B4 availability reserved time fontSize=${b4Sub.fontSizeSvg} (ratio=${ratio.toFixed(2)} outside 1.45..1.55)`,
          )
        }
        report.availability[`${vp.name}-${theme}`] = {
          code: b4Code.text,
          time: b4Sub.text,
          fontSizeSvg: b4Sub.fontSizeSvg,
          fontSizeCssPx: b4Sub.fontSizeCssPx,
          ratio: Number(ratio.toFixed(2)),
        }
      }
      validateMetrics(availMetrics, vp, theme, availScope, fail, {
        skipSizeChecks: true,
        checkContrast: true,
      })
    }

    await context.close()
  }
}

await browser.close()
fs.writeFileSync(path.join(shotDir, "after-measurements.json"), JSON.stringify(report, null, 2))

console.log(`NA-50 screenshots & measurements saved to ${shotDir}`)
for (const v of report.viewports) {
  console.log(
    `  ${v.name} (k=${v.kScale?.toFixed(3)}): primary ${v.before.primary}px -> ${v.after.primary}px (${v.ratio.primary}x), arrival ${v.before.arrival}px -> ${v.after.arrival}px (${v.ratio.arrival}x), barTime ${v.before.barArrival}px -> ${v.after.barArrival}px (${v.ratio.barArrival}x)`,
  )
}
if (failures.length) {
  console.error(`\n${failures.length} NA-50 readability/contrast failures:`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(
  `PASS: ${VIEWPORTS.length} viewports x 2 themes + stress fixtures + availability mode verified with zero border hits, >= 0.85 squeeze, 05/12 sample sizes, and >= 4.5:1 WCAG AA contrast.`,
)
