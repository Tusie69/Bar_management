/**
 * NA-50 Floor-plan readability & WCAG AA contrast E2E verification.
 *
 * Verifies at 6 real viewports (Android 412x915, iPhone 390x844, iPad portrait 820x1180,
 * iPad landscape 1180x820, laptop 1366x768, desktop 1920x1080) in light & dark themes:
 *   1. Guest name and arrival time labels render ~1.5x larger than the BEFORE baseline.
 *   2. No cell label bbox overflows its table/bar-seat shape.
 *   3. No two cell label bboxes from different tables intersect.
 *   4. No horizontal page overflow and zero console errors.
 *   5. Status cell and badge text colors meet WCAG AA (>= 4.5:1).
 *
 * Usage:
 *   E2E_BASE_URL=http://127.0.0.1:43950 pnpm e2e:na50
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { chromium } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:43950"
const shotDir = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, ".artifacts", "na50", "after")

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
    beforeCssPx: { primary: 10.77, arrival: 9.32, barArrival: 6.83, barSeated: 7.22 },
  },
]

const BEFORE_SVG_SIZES = {
  tablePrimary: 8.2,
  tableArrival: 7.1,
  barArrival: 5.2,
  barSeated: 5.5,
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
const report = { viewports: [], contrast: {} }

function fail(scope, msg) {
  failures.push(`${scope}: ${msg}`)
}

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

    for (const btnName of ["Đã xem, xử lý sau", "Đóng thông báo"]) {
      const btn = page.getByRole("button", { name: btnName, exact: true })
      if (await btn.isVisible().catch(() => false)) {
        await btn.click()
        await page.waitForTimeout(200)
      }
    }

    const suffix = theme === "light" ? "" : "-dark"
    await page.screenshot({ path: path.join(shotDir, `${vp.name}${suffix}.png`), fullPage: false })

    const metrics = await page.evaluate(() => {
      const scrollWidth = document.documentElement.scrollWidth
      const clientWidth = document.documentElement.clientWidth
      const floorBg = getComputedStyle(
        document.querySelector('[data-bg="1"]')?.closest("div") || document.body,
      ).backgroundColor
      const svg = document.querySelector('svg[aria-label*="Sơ đồ bàn"]')
      if (!svg) return { scrollWidth, clientWidth, missingSvg: true }

      const buttons = [...svg.querySelectorAll('g[role="button"]')]
      const tables = []
      const allLabels = []
      let kScale = null

      buttons.forEach((g, tableIdx) => {
        const aria = g.getAttribute("aria-label") || ""
        const isBar = aria.startsWith("Ghế Bar")
        const shape = g.querySelector('rect[rx="4.5"], circle[r]:not([fill="transparent"]):not(.focus-ring)')
        const shapeRect = shape ? shape.getBoundingClientRect() : null
        const shapeFill = shape ? getComputedStyle(shape).fill : null
        const labels = [...g.querySelectorAll("text[data-cell-label]")].map((t) => {
          const role = t.getAttribute("data-cell-label")
          const cs = getComputedStyle(t)
          const ctm = t.getScreenCTM()
          const scale = ctm ? Math.hypot(ctm.a, ctm.b) : 1
          if (kScale === null && scale > 0) kScale = scale
          const fsSvg = Number(t.getAttribute("font-size") || parseFloat(cs.fontSize))
          const rect = t.getBoundingClientRect()
          const item = {
            tableIdx,
            aria,
            isBar,
            role,
            text: t.textContent?.trim() || "",
            fontSizeSvg: fsSvg,
            fontSizeCssPx: Number((fsSvg * scale).toFixed(2)),
            rect: {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            },
            fillComputed: cs.fill,
            opacity: cs.opacity,
          }
          allLabels.push(item)
          return item
        })

        const badge = g.querySelector('[data-testid="guest-count-badge"]')
        const badgeRectEl = badge?.querySelector("rect")
        const badgeTextEl = badge?.querySelector("text")
        const badgeInfo =
          badgeRectEl && badgeTextEl
            ? {
                fill: getComputedStyle(badgeRectEl).fill,
                textFill: getComputedStyle(badgeTextEl).fill,
                text: badgeTextEl.textContent?.trim() || "",
              }
            : null

        tables.push({
          tableIdx,
          aria,
          isBar,
          shapeFill,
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
          badgeInfo,
        })
      })

      return { scrollWidth, clientWidth, floorBg, kScale, tables, allLabels }
    })

    const scope = `${vp.name} (${theme})`
    if (metrics.missingSvg) {
      fail(scope, "missing floor SVG")
      await context.close()
      continue
    }

    if (metrics.scrollWidth > metrics.clientWidth + 1) {
      fail(scope, `horizontal overflow: scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth}`)
    }

    // Check table shape containment & cross-table label non-intersection
    for (const tbl of metrics.tables) {
      if (!tbl.shapeRect) continue
      const sb = tbl.shapeRect
      for (const lbl of tbl.labels) {
        const r = lbl.rect
        if (
          r.left < sb.left - 0.75 ||
          r.right > sb.right + 0.75 ||
          r.top < sb.top - 0.75 ||
          r.bottom > sb.bottom + 0.75
        ) {
          fail(
            scope,
            `label "${lbl.text}" (${lbl.role}) overflows "${tbl.aria}" shape: label=[${r.left.toFixed(1)},${r.top.toFixed(1)},${r.right.toFixed(1)},${r.bottom.toFixed(1)}] vs shape=[${sb.left.toFixed(1)},${sb.top.toFixed(1)},${sb.right.toFixed(1)},${sb.bottom.toFixed(1)}]`,
          )
        }
      }
    }

    for (let i = 0; i < metrics.allLabels.length; i++) {
      for (let j = i + 1; j < metrics.allLabels.length; j++) {
        const a = metrics.allLabels[i]
        const b = metrics.allLabels[j]
        if (a.tableIdx === b.tableIdx) continue
        const ar = a.rect
        const br = b.rect
        const intersects =
          ar.right > br.left + 0.1 && br.right > ar.left + 0.1 && ar.bottom > br.top + 0.1 && br.bottom > ar.top + 0.1
        if (intersects) {
          fail(scope, `labels from different tables intersect: "${a.text}" (${a.aria}) vs "${b.text}" (${b.aria})`)
        }
      }
    }

    // Check size increases over baseline
    const bookedRegular = metrics.tables.filter(
      (t) => !t.isBar && (t.aria.includes("Đã đặt") || t.aria.includes("Sắp tới") || t.aria.includes("Tới muộn")),
    )
    const seatedRegular = metrics.tables.filter((t) => !t.isBar && t.aria.includes("Đã tới"))
    const bookedBar = metrics.tables.filter((t) => t.isBar && t.aria.includes("Đã đặt"))
    const seatedBar = metrics.tables.filter((t) => t.isBar && t.aria.includes("Đã tới"))

    assert(bookedRegular.length > 0, `${scope}: expected booked regular tables in mock data`)
    assert(seatedRegular.length > 0, `${scope}: expected seated regular tables in mock data`)

    for (const tbl of [...bookedRegular, ...seatedRegular]) {
      const p = tbl.labels.find((l) => l.role === "primary")
      if (!p) continue
      if (p.fontSizeSvg < BEFORE_SVG_SIZES.tablePrimary * 1.45) {
        fail(scope, `${tbl.aria} primary SVG font ${p.fontSizeSvg} < 1.45x of ${BEFORE_SVG_SIZES.tablePrimary}`)
      }
      if (p.fontSizeCssPx <= vp.beforeCssPx.primary * 1.4) {
        fail(scope, `${tbl.aria} primary CSS px ${p.fontSizeCssPx} <= 1.4x baseline ${vp.beforeCssPx.primary}`)
      }
    }

    for (const tbl of bookedRegular) {
      const sub = tbl.labels.find((l) => l.role === "sub")
      if (!sub) continue
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.tableArrival * 1.45) {
        fail(scope, `${tbl.aria} arrival SVG font ${sub.fontSizeSvg} < 1.45x of ${BEFORE_SVG_SIZES.tableArrival}`)
      }
      if (sub.fontSizeCssPx <= vp.beforeCssPx.arrival * 1.4) {
        fail(scope, `${tbl.aria} arrival CSS px ${sub.fontSizeCssPx} <= 1.4x baseline ${vp.beforeCssPx.arrival}`)
      }
    }

    for (const tbl of bookedBar) {
      const sub = tbl.labels.find((l) => l.role === "sub")
      if (!sub) continue
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.barArrival * 1.45) {
        fail(scope, `${tbl.aria} bar arrival SVG font ${sub.fontSizeSvg} < 1.45x of ${BEFORE_SVG_SIZES.barArrival}`)
      }
    }

    for (const tbl of seatedBar) {
      const sub = tbl.labels.find((l) => l.role === "sub")
      if (!sub) continue
      if (sub.fontSizeSvg < BEFORE_SVG_SIZES.barSeated * 1.45) {
        fail(scope, `${tbl.aria} bar seated SVG font ${sub.fontSizeSvg} < 1.45x of ${BEFORE_SVG_SIZES.barSeated}`)
      }
    }

    // Record light-theme viewport table for reporting
    if (theme === "light") {
      const sampleBooked = bookedRegular[0]
      const sampleSeated = seatedRegular[0]
      const sampleBarBooked = bookedBar[0]
      const sampleBarSeated = seatedBar[0]
      const primaryCss = sampleBooked?.labels.find((l) => l.role === "primary")?.fontSizeCssPx ?? 0
      const arrivalCss = sampleBooked?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      const seatedPrimaryCss = sampleSeated?.labels.find((l) => l.role === "primary")?.fontSizeCssPx ?? 0
      const barArrivalCss = sampleBarBooked?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      const barSeatedCss = sampleBarSeated?.labels.find((l) => l.role === "sub")?.fontSizeCssPx ?? 0
      report.viewports.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        kScale: metrics.kScale,
        before: vp.beforeCssPx,
        after: {
          primary: primaryCss,
          arrival: arrivalCss,
          seatedPrimary: seatedPrimaryCss,
          barArrival: barArrivalCss,
          barSeated: barSeatedCss,
        },
        ratio: {
          primary: Number((primaryCss / vp.beforeCssPx.primary).toFixed(2)),
          arrival: Number((arrivalCss / vp.beforeCssPx.arrival).toFixed(2)),
          barArrival: Number((barArrivalCss / vp.beforeCssPx.barArrival).toFixed(2)),
          barSeated: Number((barSeatedCss / vp.beforeCssPx.barSeated).toFixed(2)),
        },
      })
    }

    // Contrast check on desktop viewport for every rendered status
    if (vp.name === "desktop-1920x1080") {
      const floorBg = parseColor(metrics.floorBg)
      const contrastRows = []
      const seen = new Set()
      for (const tbl of metrics.tables) {
        if (!tbl.shapeFill || tbl.shapeFill.startsWith("url(")) continue
        const status = tbl.aria.split(",")[1]?.trim() || tbl.aria
        const fillC = parseColor(tbl.shapeFill)
        if (!fillC || !floorBg) continue
        const effFill = blend(fillC, floorBg)
        for (const lbl of tbl.labels) {
          const key = `${status}|${lbl.role}|${tbl.shapeFill}|${lbl.fillComputed}`
          if (seen.has(key)) continue
          seen.add(key)
          const fgC = parseColor(lbl.fillComputed)
          if (!fgC) continue
          fgC.a = (fgC.a ?? 1) * Number(lbl.opacity || 1)
          const effFg = blend(fgC, effFill)
          const cr = contrastRatio(effFg, effFill)
          contrastRows.push({ status, role: lbl.role, text: lbl.text, cr: Number(cr.toFixed(2)) })
          if (cr < 4.5) {
            fail(scope, `contrast < 4.5:1 for ${status} (${lbl.role} "${lbl.text}"): ${cr.toFixed(2)}:1`)
          }
        }
        if (tbl.badgeInfo) {
          const bFill = parseColor(tbl.badgeInfo.fill)
          const bText = parseColor(tbl.badgeInfo.textFill)
          if (bFill && bText && floorBg) {
            const effBFill = blend(bFill, floorBg)
            const effBText = blend(bText, effBFill)
            const cr = contrastRatio(effBText, effBFill)
            const bKey = `badge|${status}|${tbl.badgeInfo.fill}|${tbl.badgeInfo.textFill}`
            if (!seen.has(bKey)) {
              seen.add(bKey)
              contrastRows.push({
                status: `${status} (badge)`,
                role: "badge",
                text: tbl.badgeInfo.text,
                cr: Number(cr.toFixed(2)),
              })
            }
            if (cr < 4.5) {
              fail(scope, `badge contrast < 4.5:1 for ${status}: ${cr.toFixed(2)}:1`)
            }
          }
        }
      }
      report.contrast[theme] = contrastRows
    }

    for (const err of consoleErrors) fail(scope, `console error: ${err}`)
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
  `PASS: ${VIEWPORTS.length} viewports x 2 themes verified with zero overflows, zero cross-table overlaps, ~1.5x sizes, and >= 4.5:1 WCAG AA contrast.`,
)
