import { visibleFloorCanvas } from "./visible-floor-groups"
import { STATE_META } from "@/components/status-meta"
import { formatHonorificName } from "@/domain/booking-identity"
import { groupCodeFromSymbol, normalizeGroupCode } from "@/domain/group-code"
import type {
  FloorGroup,
  FloorTableState,
  SessionNo,
  TableLiveState,
  TableSessionView,
  TableView,
} from "@/domain/models"
import {
  BAR_OBSTACLE,
  FIXTURES,
  FLOOR_H,
  FLOOR_W,
  LARGE_CELLS,
  WALL_BOUNDS,
  layoutFor,
  getVenueLayout,
  isRoundBarSeat,
  stretchPlanY,
  venueLayout,
  type ZoneCode,
} from "@/domain/venue-layout"
import {
  DEFAULT_BAR_GUEST_LIST_BOUNDS,
  HAS_BAR_GUEST_LIST,
  isEventGuestToken,
  isPhoneLikeGuestName,
} from "./bar-guest-rows"
import { SESSION_NUMBERS } from "@/domain/models"
export { isPhoneLikeGuestName }

/**
 * Approved icon priority (Nam 2026-11-04):
 * ⭐ VIP > 📌 Chỉ định > 🎂 Sinh nhật > O Đã từng đặt bàn > N Chưa từng đặt bàn
 * (05/12/2026, a Luân: chữ O / N đơn giản, không làm thành icon; thay 🔥/🆕.)
 */
export const GUEST_ICON_PRIORITY = ["VIP", "DESIGNATED", "BIRTHDAY", "RETURNING", "NEW"] as const
export type GuestFlag = (typeof GUEST_ICON_PRIORITY)[number]

export const GUEST_FLAG_META: Record<GuestFlag, { glyph: string; label: string }> = {
  VIP: { glyph: "⭐", label: "Sếp đặt" },
  DESIGNATED: { glyph: "📌", label: "Chỉ định" },
  BIRTHDAY: { glyph: "🎂", label: "Sinh nhật" },
  RETURNING: { glyph: "O", label: "Đã từng đặt bàn" },
  NEW: { glyph: "N", label: "Chưa từng đặt bàn" },
}

/**
 * Formats the guest name shown only on a compact floor/table label.
 * - Walk-ins without a real customer name show a short suitable label ("Walk-in" / "Lẻ"), never a fake name.
 * - Whitespace is normalized for display without changing the source value.
 * - Non-bar table cells preserve the beginning of the name (including honorifics like "Anh", "Chị") and truncate at the end with "…".
 * - Bar seats keep the compact trailing word when long.
 * - Unicode code points are truncated safely so a surrogate pair is never split.
 */
export function formatCellGuestName(displayName?: string | null, maxChars = 9, isBarSeat = false): string {
  const raw = (displayName ?? "").trim().replace(/\s+/gu, " ")
  if (!raw || /^(khách walk-in|walk-in|khách vãng lai|khách lẻ|khách)$/i.test(raw)) {
    return isBarSeat ? "Lẻ" : "Walk-in"
  }
  const candidate = isBarSeat && Array.from(raw).length > maxChars ? (raw.split(" ").at(-1) ?? raw) : raw
  const chars = Array.from(candidate)
  if (chars.length <= maxChars) return candidate
  return `${chars
    .slice(0, Math.max(2, maxChars - 1))
    .join("")
    .trimEnd()}…`
}

function charAdvanceEm(ch: string): number {
  if (ch === "…") return 0.96
  if (ch === " ") return 0.25
  if ("Iijlíìỉĩị".includes(ch)) return 0.29
  if (".,:;'\"-!".includes(ch)) return 0.33
  if ("frt".includes(ch)) return 0.39
  if ("MWm".includes(ch)) return 0.86
  if ("ĐOQƠƯw".includes(ch)) return 0.74
  if (ch === "đ") return 0.63
  if (ch >= "0" && ch <= "9") return 0.58
  if ((ch >= "A" && ch <= "Z") || (ch.toUpperCase() !== ch.toLowerCase() && ch === ch.toUpperCase())) {
    return 0.66
  }
  return 0.58
}

/**
 * NA-50 floor cell label scale in SVG plan units (~1.5x over the 8.2 / 7.1 / 5.2 / 5.5 baseline).
 * Scales proportionally with the viewport camera fit k on every device.
 */
export const CELL_PRIMARY_FONT_SIZE = 12.3
export const CELL_EMPTY_CODE_FONT_SIZE = 11
export const CELL_SUB_FONT_SIZE = 10.6
export const BAR_CODE_WITH_SUB_FONT_SIZE = 8.2
export const BAR_CODE_SOLO_FONT_SIZE = 9.5
export const BAR_SUB_BOOKED_FONT_SIZE = 7.8
export const BAR_SUB_SEATED_FONT_SIZE = 7.8
export const AVAIL_SUB_FONT_SIZE = 10.6
export const AVAIL_TIME_FONT_SIZE = 12.3
export const MIN_TEXT_SQUEEZE_RATIO = 0.85
export const CELL_INNER_PADDING = 2.0
export const BAR_CIRCLE_INNER_PADDING = 0.75
const BBOX_OVERHANG_SLACK = 2.6

/**
 * Feedback 04/12/2026 (a Hưng): ô bàn hiện thêm ba số cuối SĐT để Lễ tân phân biệt nhanh hai
 * khách trùng tên. Dấu `•` nói đây là số đã che, cùng quy ước với `maskedPhone` ở các bảng khác,
 * nhưng ngắn hơn vì ô bàn chỉ rộng 40–56px.
 *
 * Đuôi số đi ở **dòng phụ** của ô, cạnh giờ đến. Thêm nó vào dòng tên thì không đủ chỗ: ngay
 * một tên ngắn như "Mr Tùng" cũng bị cắt còn "Mr…", tức mất đúng thứ Lễ tân cần đọc.
 *
 * Chỉ nhận đúng ba chữ số; mọi giá trị khác trả về chuỗi rỗng, nên sơ đồ không bao giờ in
 * một phần số điện thoại thật hay rác dữ liệu.
 */
export function formatCellPhoneLast3(last3?: string | null): string {
  const digits = cellPhoneDigits(last3)
  return digits ? `•${digits}` : ""
}

/** Đúng ba chữ số của đuôi SĐT, hoặc chuỗi rỗng (xem `formatCellPhoneLast3`). */
export function cellPhoneDigits(last3?: string | null): string {
  return typeof last3 === "string" && /^\d{3}$/.test(last3) ? last3 : ""
}

/**
 * Estimates rendered SVG text width in plan units for Roboto bold/semibold labels
 * with tracking, calibrated against Chromium getBBox metrics.
 */
export function estimateSvgTextWidth(text: string, fontSize: number, letterSpacing = -0.4, fontWeight = 700): number {
  const chars = Array.from(text)
  if (chars.length === 0) return 0
  let sumEm = 0
  for (const ch of chars) sumEm += charAdvanceEm(ch)
  const weightScale = fontWeight >= 700 ? 1.03 : fontWeight >= 600 ? 0.97 : 0.92
  const trackingTotal = letterSpacing * Math.max(0, chars.length - 1)
  return Math.max(0, sumEm * fontSize * weightScale + trackingTotal)
}

/**
 * Computes optional SVG `textLength` attributes when a label exceeds `maxWidth`.
 * Clamps horizontal glyph scaling to >= `minScale` (default 0.85).
 */
export function fitSvgTextToWidth(
  text: string,
  fontSize: number,
  maxWidth: number,
  letterSpacing = -0.4,
  fontWeight = 700,
  minScale = MIN_TEXT_SQUEEZE_RATIO,
): { textLength?: number; lengthAdjust?: "spacingAndGlyphs" } {
  const safeMax = Math.max(4, Number(maxWidth.toFixed(2)))
  const est = estimateSvgTextWidth(text, fontSize, letterSpacing, fontWeight)
  if (est <= safeMax) return {}
  const clamped = Math.max(safeMax, est * minScale)
  return { textLength: Number(clamped.toFixed(2)), lengthAdjust: "spacingAndGlyphs" }
}

const HONORIFIC_PREFIX_RE = /^(?:Mr|Ms|Mrs|Anh|Chị|Ông|Bà|Cô|Chú|Em)\.?\s+/iu
const HONORIFIC_TOKEN_RE = /^(?:Mr|Ms|Mrs|Anh|Chị|Ông|Bà|Cô|Chú|Em)\.?$/iu
const WALKIN_RE = /^(khách walk-in|walk-in|khách vãng lai|khách lẻ|khách)$/iu

/** Normalizes raw display name + optional honorific without losing guest identity. */
export function normalizeGuestDisplay(
  displayName?: string | null,
  honorific?: "MR" | "MS" | null,
): {
  full: string
  rawName: string
  honorificPrefix: string
  honorificWord: string
  isWalkIn: boolean
} {
  const rawInput = (displayName ?? "").trim().replace(/\s+/gu, " ")
  if (!rawInput || WALKIN_RE.test(rawInput)) {
    return { full: "Walk-in", rawName: "Walk-in", honorificPrefix: "", honorificWord: "", isWalkIn: true }
  }
  const full = formatHonorificName(rawInput, honorific).trim().replace(/\s+/gu, " ")
  const m = full.match(HONORIFIC_PREFIX_RE)
  const honorificPrefix = m ? m[0] : ""
  const honorificWord = honorificPrefix.trim().replace(/\.$/u, "").toLowerCase()
  const bareName = m ? full.slice(honorificPrefix.length).trim() : full
  return {
    full,
    rawName: bareName || full,
    honorificPrefix,
    honorificWord,
    isWalkIn: false,
  }
}

/**
 * Counts visible identifying characters of the real guest name in a rendered label
 * (after stripping any leading honorific word so "Ms…" / "Mr…" / "Anh…" count as 0).
 */
export function countVisibleRealNameChars(visibleGuestText: string, honorificWord?: string): number {
  const withoutEllipsis = visibleGuestText.replace(/…$/u, "").trim()
  if (!withoutEllipsis) return 0
  if (honorificWord) {
    const firstSpace = withoutEllipsis.indexOf(" ")
    if (firstSpace < 0) {
      const token = withoutEllipsis.replace(/\.$/u, "").toLowerCase()
      if (HONORIFIC_TOKEN_RE.test(token) || honorificWord.startsWith(token) || token === honorificWord) {
        return 0
      }
    } else {
      const lead = withoutEllipsis.slice(0, firstSpace).replace(/\.$/u, "").toLowerCase()
      if (lead === honorificWord || HONORIFIC_TOKEN_RE.test(lead)) {
        return Array.from(withoutEllipsis.slice(firstSpace + 1).replace(/\s+/gu, "")).length
      }
    }
  }
  return Array.from(withoutEllipsis.replace(/\s+/gu, "")).length
}

function fitGuestNameCandidate(
  guest: ReturnType<typeof normalizeGuestDisplay>,
  fontSize: number,
  maxNoSqueezeNat: number,
  maxSqueezedNat: number,
  letterSpacing: number,
  fontWeight: number,
): string | null {
  const totalRealChars = Array.from(guest.rawName.replace(/\s+/gu, "")).length
  const minRealRequired = guest.isWalkIn ? 2 : Math.min(2, totalRealChars)

  for (const budget of [maxNoSqueezeNat, maxSqueezedNat]) {
    if (budget <= 0) continue
    // 1. Try keeping honorific if >= 2 real-name characters also remain visible
    const withHon = truncateSvgTextToWidth(guest.full, fontSize, budget, letterSpacing, fontWeight)
    if (withHon === guest.full || countVisibleRealNameChars(withHon, guest.honorificWord) >= minRealRequired) {
      return withHon
    }
    // 2. Drop honorific from ON-MAP label so real identifying name chars remain readable
    const withoutHon = truncateSvgTextToWidth(guest.rawName, fontSize, budget, letterSpacing, fontWeight)
    if (withoutHon === guest.rawName || countVisibleRealNameChars(withoutHon, "") >= minRealRequired) {
      return withoutHon
    }
  }
  return null
}

/** Truncates `text` cleanly with ellipsis so estimated natural width stays `<= maxNaturalWidth`. */
export function truncateSvgTextToWidth(
  text: string,
  fontSize: number,
  maxNaturalWidth: number,
  letterSpacing = -0.4,
  fontWeight = 700,
): string {
  const trimmed = text.trim()
  if (!trimmed) return ""
  if (estimateSvgTextWidth(trimmed, fontSize, letterSpacing, fontWeight) <= maxNaturalWidth) {
    return trimmed
  }
  const chars = Array.from(trimmed)
  for (let keep = chars.length - 1; keep >= 1; keep--) {
    const stem = chars.slice(0, keep).join("").trimEnd()
    if (!stem) continue
    const candidate = `${stem}…`
    if (estimateSvgTextWidth(candidate, fontSize, letterSpacing, fontWeight) <= maxNaturalWidth) {
      return candidate
    }
  }
  const first = chars[0] ?? ""
  return first ? `${first}…` : "…"
}

/**
 * Formats the single-line ordinary table label ("<code> - <guest>") sized for `CELL_PRIMARY_FONT_SIZE`
 * (12.3) inside `cellWidth` at >= `MIN_TEXT_SQUEEZE_RATIO` (0.85), never truncating `tableCode`.
 */
export function formatTableCellLabel(
  tableCode: string,
  displayName?: string | null,
  honorific?: "MR" | "MS" | null,
  cellWidth = 46,
): string {
  const guest = normalizeGuestDisplay(displayName, honorific)
  const prefix = `${tableCode} - `
  const noSqueezeRem = Math.max(12, cellWidth - 6 - estimateSvgTextWidth(prefix, CELL_PRIMARY_FONT_SIZE, -0.4, 700))
  const maxSqueezeRem = Math.max(
    14,
    (cellWidth - 6) / MIN_TEXT_SQUEEZE_RATIO - estimateSvgTextWidth(prefix, CELL_PRIMARY_FONT_SIZE, -0.4, 700),
  )
  const picked =
    fitGuestNameCandidate(guest, CELL_PRIMARY_FONT_SIZE, noSqueezeRem, maxSqueezeRem, -0.4, 700) ??
    truncateSvgTextToWidth(guest.rawName, CELL_PRIMARY_FONT_SIZE, maxSqueezeRem, -0.4, 700)
  return `${prefix}${picked}`
}

/** Computes usable chord width at height `y` inside a circle of radius `r`, stroke `strokeWidth`, and inner clearance `innerPad`. */
export function barCircleChordWidth(
  r: number,
  strokeWidth: number,
  y: number,
  innerPad = BAR_CIRCLE_INNER_PADDING,
): number {
  const rSafe = Math.max(1, r - strokeWidth / 2 - innerPad)
  const absY = Math.abs(y)
  if (absY >= rSafe) return 0
  return Number((2 * Math.sqrt(rSafe * rSafe - absY * absY)).toFixed(2))
}

export interface BarSeatLabelLayout {
  codeFontSize: number
  codeX: number
  codeY: number
  codeFit: { textLength?: number; lengthAdjust?: "spacingAndGlyphs" }
  subText: string
  subX: number
  subFontSize: number
  subFontWeight: number
  subLetterSpacing: number
  subY: number
  subMaxWidth: number
  subFit: { textLength?: number; lengthAdjust?: "spacingAndGlyphs" }
}

const DESCENDER_RE = /[gjpqy]/u

/**
 * Resolves circle-chord-safe typography and baseline positions for `BAR_SEAT` cells so:
 * - Seat code stays >= pre-NA-50 size (8.2 with sub-line, 9.5 solo).
 * - All ink stays >= `0.75` SVG units inside the inner circle border stroke (`>= 0.85` squeeze).
 * - Seated guest name tries full trailing name first, then >= 2 real-name chars, or omits cleanly if it cannot fit.
 */
export function resolveBarSeatLabelLayout(params: {
  seatCode?: string
  rawSubText: string
  isBooked: boolean
  isSeated: boolean
  suppressGuestName: boolean
  hasToneLabel: boolean
  hasPaidDot?: boolean
  r: number
  strokeWidth: number
}): BarSeatLabelLayout {
  const {
    seatCode = "16",
    rawSubText,
    isBooked,
    isSeated,
    suppressGuestName,
    hasToneLabel,
    hasPaidDot,
    r,
    strokeWidth,
  } = params
  const soloLayout = (): BarSeatLabelLayout => ({
    codeFontSize: BAR_CODE_SOLO_FONT_SIZE,
    codeX: 0,
    codeY: 3.4,
    codeFit: {},
    subText: "",
    subX: 0,
    subFontSize: BAR_SUB_SEATED_FONT_SIZE,
    subFontWeight: 600,
    subLetterSpacing: -0.35,
    subY: 3.6,
    subMaxWidth: 0,
    subFit: {},
  })
  if (!rawSubText) return soloLayout()

  const isTwoDigit = seatCode.trim().length >= 2
  const codeFontSize = BAR_CODE_WITH_SUB_FONT_SIZE
  const codeLs = isTwoDigit ? -0.45 : -0.3
  const codeY = isTwoDigit ? -1.3 : -1.4
  const codeX = isTwoDigit ? -0.25 : 0
  const codeInkTop = codeY - codeFontSize * 0.72
  const codeChord = Math.max(4, Number((barCircleChordWidth(r, strokeWidth, codeInkTop) - 0.1).toFixed(2)))
  const natCodeEst = estimateSvgTextWidth(seatCode, codeFontSize, codeLs, 700)
  // Guard >= 0.85 squeeze across Chromium hinting variations on 2-digit bar numbers (e.g., "10"/"16" natW up to ~9.93);
  // 1-digit codes ("5"/"6") never exceed chord width at natural scale (1.0).
  const codeMinTl = Number((natCodeEst * 0.91).toFixed(2))
  const codeFit =
    !isTwoDigit || natCodeEst <= codeChord
      ? {}
      : {
          textLength: Number(Math.max(codeChord, codeMinTl).toFixed(2)),
          lengthAdjust: "spacingAndGlyphs" as const,
        }

  if (isBooked) {
    const subY = isTwoDigit ? 4.65 : 4.7
    // Use 7.8 when chord permits (>= 0.85 squeeze), or per-seat fallback 7.6 (1.46x over 5.2 baseline) on tight grouped 2-digit circles.
    const subFontWeight = 400
    const subLetterSpacing = -0.85
    const pickBookedSize = () => {
      for (const fs of [BAR_SUB_BOOKED_FONT_SIZE, 7.6]) {
        const inkTop = subY - fs * 0.72
        const chord = Math.min(barCircleChordWidth(r, strokeWidth, inkTop), barCircleChordWidth(r, strokeWidth, subY))
        const maxW = Math.max(8, Number((chord - 0.5).toFixed(2)))
        const natEst = estimateSvgTextWidth(rawSubText, fs, subLetterSpacing, subFontWeight) * 0.96
        if (maxW / Math.max(0.1, natEst) >= MIN_TEXT_SQUEEZE_RATIO) {
          return { fs, maxW, natEst }
        }
      }
      const fs = 7.6
      const inkTop = subY - fs * 0.72
      const chord = Math.min(barCircleChordWidth(r, strokeWidth, inkTop), barCircleChordWidth(r, strokeWidth, subY))
      const maxW = Math.max(8, Number((chord - 0.5).toFixed(2)))
      const natEst = estimateSvgTextWidth(rawSubText, fs, subLetterSpacing, subFontWeight) * 0.96
      return { fs, maxW, natEst }
    }
    const { fs: subFontSize, maxW: subMaxWidth, natEst } = pickBookedSize()
    const subFit =
      natEst <= subMaxWidth
        ? {}
        : {
            textLength: Number(Math.max(subMaxWidth, natEst * MIN_TEXT_SQUEEZE_RATIO).toFixed(2)),
            lengthAdjust: "spacingAndGlyphs" as const,
          }
    return {
      codeFontSize,
      codeX,
      codeY,
      codeFit,
      subText: rawSubText,
      subX: -0.65,
      subFontSize,
      subFontWeight,
      subLetterSpacing,
      subY,
      subMaxWidth,
      subFit,
    }
  }

  // Seated guest name, waiter tone short label, or suppressed booked time on seated bar seat
  const subFontWeight = 600
  const subLetterSpacing = -0.45
  const minInkTop = codeY + 0.35

  let baseWord = rawSubText.trim().replace(/\s+/gu, " ")
  if (isSeated && !suppressGuestName && !hasToneLabel) {
    if (!baseWord || WALKIN_RE.test(baseWord)) {
      baseWord = "Lẻ"
    } else {
      const guest = normalizeGuestDisplay(baseWord)
      const words = guest.rawName.split(" ").filter(Boolean)
      baseWord = words.at(-1) ?? guest.rawName
    }
  }

  const paidClearBounds = (yBot: number): { maxSpan: number; shiftX: number } => {
    const rSafe = Math.max(1, r - strokeWidth / 2 - BAR_CIRCLE_INNER_PADDING)
    if (!hasPaidDot) {
      return { maxSpan: Number.POSITIVE_INFINITY, shiftX: -0.2 }
    }
    const maxRight = r * 0.72 - 5.2
    const leftEdge = -Math.sqrt(Math.max(0, rSafe * rSafe - yBot * yBot))
    return {
      maxSpan: Math.max(4, maxRight - leftEdge - 0.6),
      shiftX: Number(((leftEdge + maxRight) / 2).toFixed(2)),
    }
  }

  const evalCandidate = (
    text: string,
    fs: number,
  ): {
    ok: boolean
    subY: number
    subX: number
    chord: number
    fit: { textLength?: number; lengthAdjust?: "spacingAndGlyphs" }
  } => {
    const hasDesc = DESCENDER_RE.test(text)
    const asc = fs * 0.74
    const desc = hasDesc ? fs * 0.24 : 0
    const subY = Number(Math.max(minInkTop + asc, isTwoDigit ? 4.8 : 4.2).toFixed(2))
    const topY = subY - asc
    const botY = subY + desc
    const topChord = barCircleChordWidth(r, strokeWidth, topY)
    const botChord = barCircleChordWidth(r, strokeWidth, botY)
    const paid = paidClearBounds(botY)
    const avail = Math.min(topChord, botChord, paid.maxSpan) - 0.8
    if (avail < 5) return { ok: false, subY, subX: paid.shiftX, chord: avail, fit: {} }
    const natEst = estimateSvgTextWidth(text, fs, subLetterSpacing, subFontWeight)
    const ratio = avail / Math.max(0.1, natEst)
    if (ratio < MIN_TEXT_SQUEEZE_RATIO + 0.03) {
      return { ok: false, subY, subX: paid.shiftX, chord: avail, fit: {} }
    }
    const fit = natEst <= avail ? {} : fitSvgTextToWidth(text, fs, avail, subLetterSpacing, subFontWeight)
    return { ok: true, subY, subX: paid.shiftX, chord: Number(avail.toFixed(2)), fit }
  }

  // Try full word first across readable sizes (>= 5.5 pre-NA-50 baseline)
  for (const fs of [BAR_SUB_SEATED_FONT_SIZE, 7.0, 6.2, 5.5]) {
    const res = evalCandidate(baseWord, fs)
    if (res.ok) {
      return {
        codeFontSize,
        codeX,
        codeY,
        codeFit,
        subText: baseWord,
        subX: res.subX,
        subFontSize: fs,
        subFontWeight,
        subLetterSpacing,
        subY: res.subY,
        subMaxWidth: res.chord,
        subFit: res.fit,
      }
    }
  }

  // Otherwise try ellipsized truncation with >= 2 real-name chars
  if (isSeated && !suppressGuestName && !hasToneLabel) {
    const minReal = Math.min(2, Array.from(baseWord).length)
    for (const fs of [BAR_SUB_SEATED_FONT_SIZE, 7.0, 6.6]) {
      const chars = Array.from(baseWord)
      for (let keep = chars.length - 1; keep >= minReal; keep--) {
        const stem = chars.slice(0, keep).join("").trimEnd()
        if (Array.from(stem).length < minReal) break
        const cand = `${stem}…`
        const res = evalCandidate(cand, fs)
        if (res.ok) {
          return {
            codeFontSize,
            codeX,
            codeY,
            codeFit,
            subText: cand,
            subX: res.subX,
            subFontSize: fs,
            subFontWeight,
            subLetterSpacing,
            subY: res.subY,
            subMaxWidth: res.chord,
            subFit: res.fit,
          }
        }
      }
    }
    // Could not fit >= 2 real chars inside safe circle chord: omit name per priority rule
    return soloLayout()
  }

  const fallback = evalCandidate(baseWord, 5.6)
  return {
    codeFontSize,
    codeX,
    codeY,
    codeFit,
    subText: baseWord,
    subX: fallback.subX,
    subFontSize: 5.6,
    subFontWeight,
    subLetterSpacing,
    subY: fallback.subY,
    subMaxWidth: Math.max(6, fallback.chord),
    subFit: fallback.fit,
  }
}

export interface RegularCellLineSpec {
  text: string
  x: number
  y: number
  fontSize: number
  letterSpacing: number
  fontWeight: number
  maxWidth: number
  fit: { textLength?: number; lengthAdjust?: "spacingAndGlyphs" }
}

export interface RegularCellLabelLayout {
  mode: "single" | "multi" | "code_only"
  codeLine?: RegularCellLineSpec
  primaryLine: RegularCellLineSpec
  subLine?: RegularCellLineSpec & {
    showTimeIcon: boolean
    iconX: number
    iconY: number
    /** Hệ số cỡ của đồng hồ và biểu tượng điện thoại trên ô lớn; bỏ trống = 1. */
    iconScale?: number
    /**
     * 3 số cuối SĐT vẽ riêng sau giờ, có biểu tượng điện thoại đứng trước (15/12/2026: "•785" không
     * nhìn ra là số điện thoại). Không có khi ô hẹp quá — lúc đó đuôi số nằm trong `text` dạng "•785".
     */
    phone?: { text: string; x: number; iconX: number; iconY: number }
  }
}

interface ExclusionBox {
  left: number
  right: number
  top: number
  bottom: number
}

/** 29/12/2026: ghi chú chỉ có khoảng trắng thì coi như không có. */
export function hasNote(note?: string | null): boolean {
  return Boolean(note?.trim())
}

/** Rộng trên cao của hình bong bóng (`note-bubble.tsx`). */
export const NOTE_BUBBLE_ASPECT = 15.6 / 13.2
/** Phần bề ngang ô dành cho bong bóng ghi chú. */
const NOTE_STRIP_RATIO = 0.4
/** Vùng chạm nới ra ngoài ô tối đa chừng này (đơn vị sơ đồ). */
const NOTE_HIT_PAD = 4

/**
 * Ô nhỏ (21GAM, chốt 30/12/2026): bong bóng là một huy hiệu cỡ số lượt ở góc trên phải, đứng trước số lượt hoặc góc gấp
 * phiên khác. Dải 40% của ô lớn làm tên khách ở đây chỉ còn vài chữ.
 */
export function noteCornerBubble(
  geometry: TableCornerGeometry,
  turnCount?: number | null,
): { x: number; y: number; w: number; h: number; tail: boolean } {
  const badge = geometry.turnBadge
  const h = badge.r * 2 + 0.6
  const w = h * NOTE_BUBBLE_ASPECT
  const count = turnCount && turnCount >= 2 ? turnCount : null
  const right = count
    ? badge.centerXFor(count) - badge.widthFor(count) / 2 - 1.2
    : badge.centerXFor(1) + badge.widthFor(1) / 2
  return {
    x: Number((right - w / 2).toFixed(2)),
    y: badge.y,
    w: Number(w.toFixed(2)),
    h: Number(h.toFixed(2)),
    // Có cả số lượt lẫn góc gấp thì bong bóng lùi vào giữa ô, đuôi sẽ đè lên mã bàn của ô Phục vụ.
    tail: !(count && geometry.sessionFold),
  }
}

/** Bong bóng bị số lượt và góc gấp đẩy sang trái thì vùng chạm theo tới đó. */
export const reachCornerBubble = (hit: RectBox, bubble: { x: number; w: number }): RectBox => ({
  ...hit,
  left: Math.min(hit.left, bubble.x - bubble.w / 2 - 2),
})

/** Vùng chạm ở ô nhỏ: góc trên phải. */
const cornerNoteHitBox = ({ w, h }: { w: number; h: number }): RectBox => ({
  left: w / 2 - 28,
  right: w / 2,
  top: -h / 2,
  bottom: h * 0.1,
})

/** Dải bong bóng ghi chú của ô lớn (MID9, Blank): 40% bên phải ô, toạ độ quanh tâm ô. */
export function noteBubbleBox(table: { w: number; h: number }): RectBox {
  const right = table.w / 2
  return { left: right - table.w * NOTE_STRIP_RATIO, right, top: -table.h / 2, bottom: table.h / 2 }
}

/** Vùng chạm của bong bóng: nới ra ngoài ô nhưng chỉ tới giữa khe với ô bên cạnh. */
export function noteBubbleHitBox(
  table: { id: number; x: number; y: number; w: number; h: number },
  tables: readonly { id: number; x: number; y: number; w: number; h: number }[],
  large = LARGE_CELLS,
): RectBox {
  const box = large ? noteBubbleBox(table) : cornerNoteHitBox(table)
  const pad = { right: NOTE_HIT_PAD, top: NOTE_HIT_PAD, bottom: NOTE_HIT_PAD }
  for (const other of tables) {
    if (other.id === table.id) continue
    const dx = other.x - table.x
    const dy = other.y - table.y
    const gapX = Math.abs(dx) - (table.w + other.w) / 2
    const gapY = Math.abs(dy) - (table.h + other.h) / 2
    if (gapX >= NOTE_HIT_PAD * 2 || gapY >= NOTE_HIT_PAD * 2) continue
    // Ô chéo góc: chỉ cần thu một phía, chọn phía có khe rộng hơn.
    if (gapX > gapY) {
      if (dx > 0) pad.right = Math.min(pad.right, Math.max(0, gapX / 2))
    } else if (dy > 0) pad.bottom = Math.min(pad.bottom, Math.max(0, gapY / 2))
    else pad.top = Math.min(pad.top, Math.max(0, gapY / 2))
  }
  return { left: box.left, right: box.right + pad.right, top: box.top - pad.top, bottom: box.bottom + (large ? pad.bottom : 0) }
}

/** Dời cả bố cục chữ theo chiều ngang (dồn sang trái nhường chỗ cho bong bóng ghi chú). */
export function shiftCellLayout(layout: RegularCellLabelLayout, dx: number): RegularCellLabelLayout {
  const at = (x: number) => Number((x + dx).toFixed(2))
  const { codeLine, primaryLine, subLine } = layout
  return {
    ...layout,
    ...(codeLine ? { codeLine: { ...codeLine, x: at(codeLine.x) } } : {}),
    primaryLine: { ...primaryLine, x: at(primaryLine.x) },
    ...(subLine
      ? {
          subLine: {
            ...subLine,
            x: at(subLine.x),
            iconX: at(subLine.iconX),
            ...(subLine.phone
              ? { phone: { ...subLine.phone, x: at(subLine.phone.x), iconX: at(subLine.phone.iconX) } }
              : {}),
          },
        }
      : {}),
  }
}

/**
 * Computes NA-50 Option (B) layout for regular rectangular tables:
 * - Inner padding >= 2.0 SVG units from table inner stroke AND from all corner badges/icons.
 * - Keeps `code - guest` (+ arrival time) on 1+1 lines when >= 2 distinguishing guest chars fit at >= 0.85 scale.
 * - Falls back to multi-line `[code / guest]` (seated) or `[code / guest / time]` / `[code / time / guest]` (booked)
 *   when badges or narrow width pinch top-line horizontal space.
 * - Arrival time stays at `CELL_SUB_FONT_SIZE` (10.6, >= 1.49x baseline), never shrunk; table code is never truncated.
 */
export function resolveRegularCellLabelLayout(params: {
  table: { code: string; w: number; h: number }
  strokeWidth: number
  clusterPad?: number
  claim?: {
    displayName?: string | null
    honorific?: "MR" | "MS" | null
    partySize?: number | null
    paid?: boolean | null
  } | null
  subText: string
  preferTimeIcon: boolean
  suppressGuestName: boolean
  showCountBadge: boolean
  turnCount?: number | null
  isTurnAnchor: boolean
  hasStaleMark: boolean
  isAnchor: boolean
  hasActiveClaim: boolean
  cornerIcons: CellCornerIcons
  /** Bàn còn phiên khác đã đặt (góc gấp ở góc trên phải). */
  hasSessionFold?: boolean
}): RegularCellLabelLayout {
  const {
    table,
    strokeWidth,
    clusterPad,
    claim,
    subText,
    preferTimeIcon,
    suppressGuestName,
    showCountBadge,
    turnCount,
    isTurnAnchor,
    hasStaleMark,
    isAnchor,
    hasActiveClaim,
    cornerIcons,
    hasSessionFold = false,
  } = params

  const hw = table.w / 2
  const hh = table.h / 2
  const halfStroke = strokeWidth / 2
  const pad = CELL_INNER_PADDING
  const safeLeft = -hw + halfStroke + pad
  const safeRight = hw - halfStroke - pad
  const safeTop = -hh + halfStroke + pad
  const safeBottom = hh - halfStroke - pad
  const safeWidth = Math.max(12, safeRight - safeLeft)

  const cornerGeo = getTableCornerGeometry(table.w, table.h, clusterPad, { sessionFold: hasSessionFold })
  const exclusions: ExclusionBox[] = []
  if (cornerGeo.sessionFold) {
    exclusions.push({
      left: hw - cornerGeo.sessionFold.leg - pad,
      right: hw,
      top: -hh,
      bottom: -hh + cornerGeo.sessionFold.leg + pad,
    })
  }

  const hasTopLeftBadge = showCountBadge && Boolean(claim?.partySize)
  if (hasTopLeftBadge && claim?.partySize) {
    const bw = cornerGeo.guestBadge.widthFor(claim.partySize)
    const bh = cornerGeo.guestBadge.height
    const bs = cornerGeo.guestBadge.strokeWidth / 2
    const cx = cornerGeo.guestBadge.centerXFor(claim.partySize)
    const cy = cornerGeo.guestBadge.y
    exclusions.push({
      left: cx - bw / 2 - bs - pad,
      right: cx + bw / 2 + bs + pad,
      top: cy - bh / 2 - bs - pad,
      bottom: cy + bh / 2 + bs + pad,
    })
  }

  if (hasStaleMark) {
    const sx = cornerGeo.staleMark.xFor(hasTopLeftBadge ? claim?.partySize : null)
    const sy = cornerGeo.staleMark.y
    const sr = cornerGeo.staleMark.r
    exclusions.push({
      left: sx - sr - pad,
      right: sx + sr + pad,
      top: sy - sr - pad,
      bottom: sy + sr + pad,
    })
  }

  const hasTopRightBadge = isTurnAnchor && typeof turnCount === "number" && turnCount >= 2
  if (hasTopRightBadge && turnCount) {
    const tw = cornerGeo.turnBadge.widthFor(turnCount)
    const tr = cornerGeo.turnBadge.r
    const ts = cornerGeo.turnBadge.strokeWidth / 2
    const cx = cornerGeo.turnBadge.centerXFor(turnCount)
    const cy = cornerGeo.turnBadge.y
    exclusions.push({
      left: cx - tw / 2 - ts - pad,
      right: cx + tw / 2 + ts + pad,
      top: cy - tr - ts - pad,
      bottom: cy + tr + ts + pad,
    })
  }

  const blCount = hasActiveClaim && isAnchor ? cornerIcons.bottomLeft.length : 0
  const brIconsCount = hasActiveClaim && isAnchor ? cornerIcons.bottomRight.length : 0
  const hasPaidDot = Boolean(claim?.paid) && brIconsCount === 0

  if (blCount > 0) {
    const r = cornerGeo.bottomLeftIcons.radiusFor(blCount, brIconsCount)
    const step = cornerGeo.bottomLeftIcons.stepFor(blCount, brIconsCount)
    const halfS = cornerGeo.bottomLeftIcons.strokeWidth / 2
    const startX = cornerGeo.bottomLeftIcons.x
    const cy = cornerGeo.bottomLeftIcons.y
    exclusions.push({
      left: startX - r - halfS - pad,
      right: startX + (blCount - 1) * step + r + halfS + pad,
      top: cy - r - halfS - pad,
      bottom: cy + r + halfS + pad,
    })
  }

  if (brIconsCount > 0) {
    const r = cornerGeo.bottomRightIcons.radiusFor(brIconsCount, blCount)
    const step = cornerGeo.bottomRightIcons.stepFor(brIconsCount, blCount)
    const halfS = cornerGeo.bottomRightIcons.strokeWidth / 2
    const endX = cornerGeo.bottomRightIcons.x
    const cy = cornerGeo.bottomRightIcons.y
    exclusions.push({
      left: endX - (brIconsCount - 1) * step - r - halfS - pad,
      right: endX + r + halfS + pad,
      top: cy - r - halfS - pad,
      bottom: cy + r + halfS + pad,
    })
  } else if (hasPaidDot) {
    const r = cornerGeo.bottomRightIcons.radius
    const cx = cornerGeo.bottomRightIcons.x
    const cy = cornerGeo.bottomRightIcons.y
    exclusions.push({
      left: cx - r - 0.45 - pad,
      right: cx + r + 0.45 + pad,
      top: cy - r - 0.45 - pad,
      bottom: cy + r + 0.45 + pad,
    })
  }

  const spanForYRange = (
    yTop: number,
    yBottom: number,
  ): { left: number; right: number; width: number; centerX: number } => {
    let left = safeLeft
    let right = safeRight
    for (const ex of exclusions) {
      if (yBottom <= ex.top || yTop >= ex.bottom) continue
      const exCenter = (ex.left + ex.right) / 2
      if (exCenter < 0) {
        left = Math.max(left, ex.right)
      } else {
        right = Math.min(right, ex.left)
      }
    }
    if (right <= left) {
      return { left, right: left + 1, width: 1, centerX: Number(((safeLeft + safeRight) / 2).toFixed(2)) }
    }
    return {
      left: Number(left.toFixed(2)),
      right: Number(right.toFixed(2)),
      width: Number((right - left).toFixed(2)),
      centerX: Number(((left + right) / 2).toFixed(2)),
    }
  }

  const subDescPad = DESCENDER_RE.test(subText) ? CELL_SUB_FONT_SIZE * 0.34 : 0
  const buildSubLine = (
    y: number,
    fs = CELL_SUB_FONT_SIZE,
    fw = 700,
    ls = -0.3,
  ): RegularCellLabelLayout["subLine"] | undefined => {
    if (!subText) return undefined
    const inkTop = y - fs * 0.74
    const inkBottom = y + (DESCENDER_RE.test(subText) ? fs * 0.34 : 0)
    const span = spanForYRange(inkTop, inkBottom)
    const fitW = Math.max(8, Number((span.width - BBOX_OVERHANG_SLACK).toFixed(2)))
    const textW = estimateSvgTextWidth(subText, fs, ls, fw)
    const iconSpanW = 6.2
    const showTimeIcon =
      preferTimeIcon && textW + iconSpanW <= fitW / MIN_TEXT_SQUEEZE_RATIO && span.left <= -19.5 && span.right >= 16
    const maxW = showTimeIcon ? Math.max(8, Number((fitW - iconSpanW).toFixed(2))) : fitW
    const x = showTimeIcon ? Number((span.centerX + 3.2).toFixed(2)) : span.centerX
    return {
      text: subText,
      x,
      y: Number(y.toFixed(2)),
      fontSize: fs,
      letterSpacing: ls,
      fontWeight: fw,
      maxWidth: maxW,
      showTimeIcon,
      iconX: Number((x - Math.min(textW, maxW) / 2 - 4.2).toFixed(2)),
      iconY: Number((y - 3.3).toFixed(2)),
      fit: fitSvgTextToWidth(subText, fs, maxW, ls, fw),
    }
  }

  if (!claim || suppressGuestName) {
    const py = subText ? -2.2 : 4.2
    const pSpan = spanForYRange(py - CELL_EMPTY_CODE_FONT_SIZE * 0.74, py)
    const pMaxW = Math.max(8, Math.min(safeWidth, pSpan.width) - BBOX_OVERHANG_SLACK)
    const subY = Math.min(safeBottom - subDescPad, hh <= 16 ? 7.8 : 8.5)
    return {
      mode: "code_only",
      primaryLine: {
        text: table.code,
        x: pSpan.centerX,
        y: py,
        fontSize: CELL_EMPTY_CODE_FONT_SIZE,
        letterSpacing: -0.4,
        fontWeight: 700,
        maxWidth: pMaxW,
        fit: fitSvgTextToWidth(table.code, CELL_EMPTY_CODE_FONT_SIZE, pMaxW, -0.4, 700),
      },
      subLine: buildSubLine(subY),
    }
  }

  const guest = normalizeGuestDisplay(claim.displayName, claim.honorific)
  const pySingle = subText ? (hh <= 16 ? -1.4 : -1.8) : 3.2
  const primaryFs = CELL_PRIMARY_FONT_SIZE
  const pSpanSingle = spanForYRange(pySingle - primaryFs * 0.89, pySingle + primaryFs * 0.23)
  const pFitWidthSingle = Math.max(8, Number((pSpanSingle.width - BBOX_OVERHANG_SLACK).toFixed(2)))
  const prefix = `${table.code} - `
  const prefixW = estimateSvgTextWidth(prefix, primaryFs, -0.4, 700)
  const maxNatSingle = pFitWidthSingle / MIN_TEXT_SQUEEZE_RATIO
  const remainingSingle = maxNatSingle - prefixW

  const hasSubCollisionOnBottom = (() => {
    if (!subText) return false
    const subY = Math.min(safeBottom - subDescPad, hh <= 16 ? 11.8 : 11.4)
    const span = spanForYRange(subY - CELL_SUB_FONT_SIZE * 0.74, subY + subDescPad)
    const needW = estimateSvgTextWidth(subText, CELL_SUB_FONT_SIZE, -0.3, 700) * MIN_TEXT_SQUEEZE_RATIO
    return span.width - BBOX_OVERHANG_SLACK < needW
  })()

  if (remainingSingle > 0 && !hasSubCollisionOnBottom) {
    const noSqueezeRem = Math.max(0, pFitWidthSingle - prefixW)
    const pickedSingle = fitGuestNameCandidate(guest, primaryFs, noSqueezeRem, remainingSingle, -0.4, 700)
    if (pickedSingle) {
      const singleText = `${prefix}${pickedSingle}`
      const subY = Math.min(safeBottom - subDescPad, hh <= 16 ? 11.8 : 11.4)
      return {
        mode: "single",
        primaryLine: {
          text: singleText,
          x: pSpanSingle.centerX,
          y: pySingle,
          fontSize: primaryFs,
          letterSpacing: -0.4,
          fontWeight: 700,
          maxWidth: pFitWidthSingle,
          fit: fitSvgTextToWidth(singleText, primaryFs, pFitWidthSingle, -0.4, 700),
        },
        subLine: buildSubLine(subY),
      }
    }
  }

  const codeFsBase = table.code.length >= 3 ? (hh <= 16 || clusterPad ? 8.8 : 9.2) : hh <= 16 || clusterPad ? 9.2 : 9.8
  const codeY = Number(Math.max(safeTop + codeFsBase * 0.74, subText ? -6.7 : -5.8).toFixed(2))
  const codeSpan = spanForYRange(codeY - codeFsBase * 0.75, codeY)
  const codeFitW = Math.max(8, Number((codeSpan.width - 0.8).toFixed(2)))
  let codeFs = codeFsBase
  while (codeFs > 8.2 && estimateSvgTextWidth(table.code, codeFs, -0.4, 700) * MIN_TEXT_SQUEEZE_RATIO > codeFitW) {
    codeFs = Number((codeFs - 0.4).toFixed(1))
  }
  const codeLine: RegularCellLineSpec = {
    text: table.code,
    x: codeSpan.centerX,
    y: codeY,
    fontSize: codeFs,
    letterSpacing: -0.4,
    fontWeight: 700,
    maxWidth: codeFitW,
    fit: fitSvgTextToWidth(table.code, codeFs, codeFitW, -0.4, 700),
  }

  const pickGuestText = (fs: number, spanW: number): { text: string; fitW: number } => {
    const fitW = Math.max(8, Number((spanW - BBOX_OVERHANG_SLACK).toFixed(2)))
    const maxNat = fitW / MIN_TEXT_SQUEEZE_RATIO
    const text =
      fitGuestNameCandidate(guest, fs, fitW, maxNat, -0.4, 700) ??
      truncateSvgTextToWidth(guest.rawName, fs, maxNat, -0.4, 700)
    return { text, fitW }
  }

  if (!subText) {
    const lowSpan = spanForYRange(5.5, safeBottom)
    const useLowBand = lowSpan.width >= safeWidth * 0.85
    const guestFs = useLowBand ? (safeWidth < 42 ? 10.0 : 10.6) : 9.2
    const guestY = useLowBand ? Number(Math.min(safeBottom - 2.2, 7.2).toFixed(2)) : 2.8
    const gSpan = spanForYRange(guestY - guestFs * 0.88, guestY + guestFs * 0.22)
    const picked = pickGuestText(guestFs, gSpan.width)
    return {
      mode: "multi",
      codeLine,
      primaryLine: {
        text: picked.text,
        x: gSpan.centerX,
        y: guestY,
        fontSize: guestFs,
        letterSpacing: -0.4,
        fontWeight: 700,
        maxWidth: picked.fitW,
        fit: fitSvgTextToWidth(picked.text, guestFs, picked.fitW, -0.4, 700),
      },
    }
  }

  const bottomTimeY = Number(
    Math.min(subDescPad > 0 ? safeBottom - 2.6 : safeBottom, hh <= 16 ? 12.2 : 12.9).toFixed(2),
  )
  const bottomTimeSpan = spanForYRange(bottomTimeY - CELL_SUB_FONT_SIZE * 0.74, bottomTimeY + subDescPad)
  const neededTimeMinW = estimateSvgTextWidth(subText, CELL_SUB_FONT_SIZE, -0.3, 700) * MIN_TEXT_SQUEEZE_RATIO

  if (bottomTimeSpan.width - BBOX_OVERHANG_SLACK >= neededTimeMinW) {
    const guestFs = subDescPad > 0 ? 8.4 : hh <= 16 ? 8.4 : 9.0
    const guestY = subDescPad > 0 ? 0.5 : hh <= 16 ? 2.1 : 2.5
    const codeAdjLine =
      subDescPad > 0
        ? {
            ...codeLine,
            y: Number(Math.max(safeTop + 6.5, -7.2).toFixed(2)),
            fontSize: Math.min(codeLine.fontSize, 8.8),
          }
        : codeLine
    const gSpan = spanForYRange(guestY - guestFs * 0.88, guestY + guestFs * 0.22)
    const picked = pickGuestText(guestFs, gSpan.width)
    return {
      mode: "multi",
      codeLine: codeAdjLine,
      primaryLine: {
        text: picked.text,
        x: gSpan.centerX,
        y: guestY,
        fontSize: guestFs,
        letterSpacing: -0.4,
        fontWeight: 700,
        maxWidth: picked.fitW,
        fit: fitSvgTextToWidth(picked.text, guestFs, picked.fitW, -0.4, 700),
      },
      subLine: buildSubLine(bottomTimeY),
    }
  }

  const midTimeY = 2.4
  const guestBotFs = 8.4
  const guestBotY = Number(Math.min(safeBottom - guestBotFs * 0.24, 11.2).toFixed(2))
  const botGuestSpan = spanForYRange(guestBotY - guestBotFs * 0.88, guestBotY + guestBotFs * 0.24)
  const picked = pickGuestText(guestBotFs, botGuestSpan.width)
  return {
    mode: "multi",
    codeLine,
    primaryLine: {
      text: picked.text,
      x: botGuestSpan.centerX,
      y: guestBotY,
      fontSize: guestBotFs,
      letterSpacing: -0.4,
      fontWeight: 700,
      maxWidth: picked.fitW,
      fit: fitSvgTextToWidth(picked.text, guestBotFs, picked.fitW, -0.4, 700),
    },
    subLine: buildSubLine(midTimeY),
  }
}

/** Parses a 6-digit hex color (e.g. "#1b3a0e") into sRGB channels [0..255]. */
export function parseHexColor(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace(/^#/, "")
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color: ${hex}`)
  }
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  }
}

/** WCAG 2.1 relative luminance in [0..1] for an sRGB color. */
export function relativeLuminance(color: string | { r: number; g: number; b: number }): number {
  const { r, g, b } = typeof color === "string" ? parseHexColor(color) : color
  const linearize = (channel: number) => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

/** WCAG 2.1 contrast ratio in [1..21] between two opaque sRGB colors. */
export function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

/** Checks WCAG 2.1 AA contrast threshold (4.5:1 normal text, 3.0:1 large/bold). */
export function meetsWcagAA(fg: string, bg: string, options?: { largeText?: boolean }): boolean {
  const minRatio = options?.largeText ? 3.0 : 4.5
  return contrastRatio(fg, bg) >= minRatio
}

/** Picks the highest-contrast text color candidate against `bgHex`. */
export function pickAccessibleTextColor(bgHex: string, candidates: readonly string[] = ["#081604", "#ffffff"]): string {
  let best = candidates[0] ?? "#081604"
  let bestRatio = -1
  for (const candidate of candidates) {
    const ratio = contrastRatio(candidate, bgHex)
    if (ratio > bestRatio) {
      bestRatio = ratio
      best = candidate
    }
  }
  return best
}

/**
 * Resolved light & dark fill-to-text pairs matching index.css + mobile.css ([data-gm])
 * computed sRGB colors measured in Chromium. Status fill colors remain unchanged;
 * text inks are verified >= 4.5:1 WCAG AA (including StaleMark and oos halo).
 */
export const STATUS_CELL_PALETTE = {
  light: {
    free: { fill: "#ffffff", text: "#1d1a15" },
    spare: { fill: "#e8e6df", text: "#1d1a15" },
    oos: { fill: "#f6f5f1", text: "#1d1a15" },
    reserved: { fill: "#d8ecfc", text: "#1e40af" },
    hold: { fill: "#d8ecfc", text: "#1e40af" },
    upcoming: { fill: "#fbeec2", text: "#854d0e" },
    late: { fill: "#fee2e2", text: "#991b1b" },
    late_confirmed: { fill: "#fee2e2", text: "#991b1b" },
    noshow: { fill: "#fee2e2", text: "#991b1b" },
    hold_overdue: { fill: "#fee2e2", text: "#991b1b" },
    seated: { fill: "#d6f0c2", text: "#1b3a0e" },
    seated_dark_green: { fill: "#559624", text: "#081604" },
  },
  dark: {
    free: { fill: "#292724", text: "#eae8e1" },
    spare: { fill: "#2b2b2c", text: "#eae8e1" },
    oos: { fill: "#1b1917", text: "#eae8e1" },
    reserved: { fill: "#2b343c", text: "#93c5fd" },
    hold: { fill: "#2b343c", text: "#93c5fd" },
    upcoming: { fill: "#443a23", text: "#fcd34d" },
    late: { fill: "#442926", text: "#fca5a5" },
    late_confirmed: { fill: "#442926", text: "#fca5a5" },
    noshow: { fill: "#462826", text: "#ffbfb8" },
    hold_overdue: { fill: "#442926", text: "#fca5a5" },
    seated: { fill: "#58a57b", text: "#0a140e" },
    seated_root: { fill: "#61ae84", text: "#0e1913" },
  },
} as const

export const STATUS_BADGE_PALETTE = {
  light: {
    reserved: { fill: "#378add", text: "#071426" },
    hold: { fill: "#378add", text: "#071426" },
    upcoming: { fill: "#d9a406", text: "#1a1200" },
    seated: { fill: "#559624", text: "#081604" },
    late: { fill: "#dc2626", text: "#ffffff" },
    late_confirmed: { fill: "#dc2626", text: "#ffffff" },
    noshow: { fill: "#dc2626", text: "#ffffff" },
    hold_overdue: { fill: "#dc2626", text: "#ffffff" },
    stale_mark: { fill: "#dc2626", text: "#ffffff" },
    turn_badge: { fill: "#000000", text: "#ffffff" },
  },
  dark: {
    reserved: { fill: "#73b1e6", text: "#071426" },
    hold: { fill: "#73b1e6", text: "#071426" },
    upcoming: { fill: "#e7bf57", text: "#1a1200" },
    seated: { fill: "#6dc393", text: "#081604" },
    late: { fill: "#fd7468", text: "#110c0b" },
    late_confirmed: { fill: "#fd7468", text: "#110c0b" },
    noshow: { fill: "#ce5855", text: "#110c0b" },
    hold_overdue: { fill: "#fd7468", text: "#110c0b" },
    stale_mark: { fill: "#fd7468", text: "#110c0b" },
    turn_badge: { fill: "#000000", text: "#ffffff" },
  },
} as const

/**
 * Resolves WCAG AA-compliant SVG text fill color for a table cell without changing
 * the underlying status fill token or logic.
 */
export function resolveTableCellTextColor(
  state: TableLiveState,
  options?: { cellTone?: { tint: string; ink: string } },
): string {
  if (options?.cellTone) return options.cellTone.ink
  if (state === "seated") return "var(--on-seated)"
  if (state === "free" || state === "spare" || state === "oos") return "var(--foreground)"
  return STATE_META[state].ink
}

/**
 * Resolves WCAG AA-compliant text color for GuestCountBadge pills on status colors
 * (notably dark-green seated, amber upcoming, and blue reserved fills in light & dark themes).
 */
/**
 * Màu số khách trên huy hiệu góc trên trái ô bàn.
 *
 * Rule 11/12/2026: LUÔN trắng ở mọi trạng thái để số nổi lên trên nền huy hiệu (chữ tối trên nền xanh
 * "Đã đặt" khó đọc trên điện thoại). Nền sáng như vàng "Sắp tới" được bù bằng viền tối mảnh quanh
 * chữ — xem `GUEST_BADGE_TEXT_HALO` trong floor-canvas.
 */
export function resolveBadgeTextColor(
  _state: TableLiveState,
  _options?: { cellTone?: { color: string; ink?: string } },
): string {
  return "#ffffff"
}

export interface CellCornerIcons {
  /**
   * Empty since the approved mockup gave the top right corner to the turn
   * badge alone. Kept so a caller that still reads it does not crash.
   */
  topRight: never[]
  bottomLeft: Array<"fire" | "new">
  bottomRight: Array<"star" | "shareholder" | "pin" | "cake" | "event">
}

/**
 * Resolves the corner icons for a table cell per J1 Section 3:
 * - Top right: nothing. The mockup puts the turn badge there, so an icon in
 *   that corner would sit on top of it.
 * - Bottom left: new or regular guest icon. Never both (RETURNING > NEW). UNCLASSIFIED shows none.
 * - Bottom right: table flags - Sếp đặt (star), Khách cổ đông (shareholder),
 *   Chỉ định (pin), Sinh nhật (cake), Khách sự kiện (event).
 */
export function resolveCellCornerIcons(
  claim?: { flags?: string[] | null; iconKeys?: string[] | null } | null,
): CellCornerIcons {
  const result: CellCornerIcons = {
    topRight: [],
    bottomLeft: [],
    bottomRight: [],
  }
  if (!claim) return result

  const tokens = [
    ...(Array.isArray(claim.flags) ? claim.flags : []),
    ...(Array.isArray(claim.iconKeys) ? claim.iconKeys : []),
  ]
    .filter(Boolean)
    .map((t) => String(t).trim().toLowerCase())

  const hasBirthday = tokens.some(
    (k) => k === "birthday" || k === "cake" || k === "is_birthday" || k === "sinh nhật" || k === "sinh nhat",
  )
  const hasReturning = tokens.some(
    (k) => k === "returning" || k === "fire" || k === "regular" || k === "khách quen" || k === "khach quen",
  )
  const hasNew = tokens.some((k) => k === "new" || k === "khách mới" || k === "khach moi")
  if (hasReturning) {
    result.bottomLeft.push("fire")
  } else if (hasNew) {
    result.bottomLeft.push("new")
  }

  const hasStar = tokens.some((k) => k === "star" || k === "vip" || k === "boss" || k === "bàn sếp" || k === "ban sep")
  const hasPin = tokens.some((k) => k === "pin" || k === "designated" || k === "chỉ định" || k === "chi dinh")
  // Order follows the mockup's own list for this corner: VIP, then Chỉ định,
  // then Sinh nhật.
  if (hasStar) result.bottomRight.push("star")
  // 12/12/2026: 💎 Cổ đông ngay sau ⭐ Sếp đặt.
  if (tokens.some((k) => k === "shareholder" || k === "cổ đông" || k === "co dong"))
    result.bottomRight.push("shareholder")
  if (hasPin) result.bottomRight.push("pin")
  if (hasBirthday) result.bottomRight.push("cake")
  // 12/12/2026: Khách sự kiện đứng cuối góc này.
  if (tokens.some(isEventGuestToken)) result.bottomRight.push("event")

  return result
}

export type LegendStatusKey = "free" | "reserved" | "upcoming" | "noshow" | "seated" | "spare" | "oos"

export function calculateStatusCounts(
  tables: (TableView & { state?: TableLiveState; liveState?: TableLiveState; claim?: FloorTableState["claim"] })[],
  states?: Map<number, FloorTableState>,
  options?: { includeOos?: boolean },
): Record<LegendStatusKey, number> {
  const counts: Record<LegendStatusKey, number> = {
    free: 0,
    reserved: 0,
    upcoming: 0,
    noshow: 0,
    seated: 0,
    spare: 0,
    oos: 0,
  }

  const countedGroups = new Set<string>()
  const includeOos = options?.includeOos ?? false

  for (const t of tables) {
    const fs = states?.get(t.id)
    const rawState: TableLiveState = fs?.state ?? t.state ?? t.liveState ?? (t.isSpare ? "spare" : "free")
    const claim = fs?.claim ?? t.claim

    let key: LegendStatusKey
    if (rawState === "late" || rawState === "late_confirmed" || rawState === "noshow" || rawState === "hold_overdue") {
      key = "noshow"
    } else if (rawState === "reserved" || rawState === "hold") {
      key = "reserved"
    } else if (rawState === "upcoming") {
      key = "upcoming"
    } else if (rawState === "seated") {
      key = "seated"
    } else if (includeOos && rawState === "oos") {
      key = "oos"
    } else if (rawState === "spare" || (t.isSpare && rawState === "free")) {
      key = "spare"
    } else {
      key = "free"
    }

    const groupId =
      claim?.groupId ??
      (claim?.groupDisplayCode || claim?.symbolNo ? (claim.groupDisplayCode ?? String(claim.symbolNo)) : null)

    if (groupId) {
      const groupKey = `${key}:${groupId}`
      if (countedGroups.has(groupKey)) {
        continue
      }
      countedGroups.add(groupKey)
    }

    counts[key] = (counts[key] ?? 0) + 1
  }

  return counts
}

export interface LegendChipItem {
  key: LegendStatusKey
  label: string
  count: number
  colorVar: string
  tintVar?: string
  isDashed?: boolean
}

export function buildLegendChips(counts: Record<LegendStatusKey, number>, includeOos = false): LegendChipItem[] {
  const chips: LegendChipItem[] = [
    { key: "free", label: "Trống", count: counts.free, colorVar: "var(--st-free)", tintVar: "var(--st-free-tint)" },
    { key: "reserved", label: "Đã đặt", count: counts.reserved, colorVar: "var(--st-reserved)" },
    { key: "upcoming", label: "Sắp tới", count: counts.upcoming, colorVar: "var(--st-upcoming)" },
    { key: "noshow", label: "Tới muộn", count: counts.noshow, colorVar: "var(--st-noshow)" },
    { key: "seated", label: "Đã tới", count: counts.seated, colorVar: "var(--st-seated)" },
    {
      key: "spare",
      label: "Sơ cua",
      count: counts.spare,
      colorVar: "var(--table-line)",
      tintVar: "var(--st-free-tint)",
      isDashed: true,
    },
  ]
  if (includeOos) {
    chips.push({
      key: "oos",
      label: STATE_META.oos.label,
      count: counts.oos,
      colorVar: STATE_META.oos.color,
    })
  }
  return chips
}

/**
 * Giữ tên cũ cho ba chỗ gọi trong sơ đồ sàn. Luật đặt mã cụm giờ nằm ở
 * `@/domain/group-code`, để sổ lượt và các màn khác dùng chung một nguồn —
 * trước đây mỗi nơi tự quy đổi một kiểu nên cùng một cụm mang hai tên.
 */
export const groupCode = groupCodeFromSymbol
export const formatGroupCode = normalizeGroupCode

export interface ClusterOutlineCandidate {
  /** Hàng `table_groups` mà khung này thuộc về; null khi không suy ra được. */
  groupId: number | null
  tableIds: number[]
  code: string | null
}

/**
 * Mỗi cụm đúng một khung viền trên sơ đồ.
 *
 * Sơ đồ nhận hai nguồn cho cùng một cụm: `groups[]` (thành viên cụm, đọc từ
 * `table_group_members`) và `claim.tableIds` (bàn khách đang chiếm, đọc từ
 * `table_allocations`). Hai danh sách này LỆCH NHAU được: ghép thêm một bàn
 * cho khách đang ngồi trên cụm dùng lại `group_id` nhưng không thêm thành
 * viên vào cụm. Khử trùng theo danh sách bàn vì thế để lọt hai khung lồng
 * nhau, và vì chúng cùng toạ độ gốc nên hai chữ mã cụm bị vẽ đè khít lên
 * nhau — nhìn chỉ như một chữ hơi dày.
 *
 * Khử trùng theo `groupId` và giữ khung ôm nhiều bàn hơn: lúc khách ngồi thì
 * khung bao trọn tốp khách, lúc khách về thì chỉ còn khung của cụm. Dữ liệu
 * không bị đụng tới — cụm không tự lớn lên sau lưng lễ tân.
 */
export function oneOutlinePerCluster(candidates: readonly ClusterOutlineCandidate[]): ClusterOutlineCandidate[] {
  const byGroup = new Map<number, ClusterOutlineCandidate>()
  const ungrouped: ClusterOutlineCandidate[] = []

  for (const candidate of candidates) {
    if (candidate.groupId === null) {
      ungrouped.push(candidate)
      continue
    }
    const kept = byGroup.get(candidate.groupId)
    // Bằng nhau thì giữ cái tới trước: `groups[]` đi trước nên mã cụm vẫn lấy
    // từ cụm, không phải từ claim.
    if (!kept || candidate.tableIds.length > kept.tableIds.length) {
      byGroup.set(candidate.groupId, candidate)
    }
  }

  const seen = new Set<string>()
  const out: ClusterOutlineCandidate[] = []
  for (const candidate of [...byGroup.values(), ...ungrouped]) {
    const key = [...candidate.tableIds].sort((a, b) => a - b).join(",")
    if (seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

export function supportedFlags(flags: string[]): GuestFlag[] {
  return flags.filter(
    (flag, index): flag is GuestFlag =>
      GUEST_ICON_PRIORITY.includes(flag as GuestFlag) && flags.indexOf(flag) === index,
  )
}

export function tableCanActivate(tableId: number, pickable: Set<number> | null | undefined, selected: Set<number>) {
  return !pickable || pickable.has(tableId) || selected.has(tableId)
}

export interface Bounds {
  x: number
  y: number
  w: number
  h: number
}

export const CELL_CORNER_INSET_X = 4.2
export const CELL_CORNER_INSET_Y = 3.1
export const CLUSTER_CORNER_INSET_X = 4.5
export const CLUSTER_DECORATION_CLEARANCE = 0.35
export const GUEST_BADGE_HEIGHT = 11.0
export const GUEST_BADGE_STROKE = 0.9
export const TURN_BADGE_RADIUS = 5.5
export const TURN_BADGE_STROKE = 0.85
export const TABLE_ICON_RADIUS = 5.5
export const TABLE_ICON_STROKE = 0.8
export const TABLE_ICON_MAX_STEP = 12.0

export function guestBadgeWidth(count: number, radius = TURN_BADGE_RADIUS): number {
  const base = count >= 100 ? 18.2 : count >= 10 ? 15.0 : 12.0
  if (radius === TURN_BADGE_RADIUS) return base
  return Number((base * (radius / TURN_BADGE_RADIUS)).toFixed(2))
}

export function turnBadgeWidth(count: number, radius = TURN_BADGE_RADIUS): number {
  if (count >= 100) return Number((radius * 3.12).toFixed(2))
  if (count >= 10) return Number((radius * 2.58).toFixed(2))
  return radius * 2
}

/**
 * 14/12/2026 (chọn phương án A): bàn còn phiên khác đã đặt thì góc trên phải ô gấp lại, tô màu trạng
 * thái của phiên đó và ghi số phiên. Cạnh góc gấp tính theo đơn vị sơ đồ; ô nhỏ thì góc gấp nhỏ theo.
 */
export const SESSION_FOLD_LEG = 12

export function sessionFoldLeg(w: number, h: number, large = LARGE_CELLS): number {
  if (large) {
    const max = w >= LARGE_CELL_MIN_WIDTH ? LARGE_SESSION_FOLD_LEG : 14
    return Math.min(max, Number((Math.min(w, h) * 0.42).toFixed(1)))
  }
  return Math.min(SESSION_FOLD_LEG, Number((Math.min(w, h) * 0.36).toFixed(1)))
}

/**
 * Độ dày viền ô bàn (16/12/2026). Ô bàn to của MID9 / Blank (`LARGE_CELLS`) viền 2–3 trông nặng,
 * các ô sát nhau dính thành khối: viền 1.25, bàn ghép 2 (vẫn dày hơn bàn đơn để nhận ra).
 * Sơ đồ ô nhỏ (cơ sở 1) giữ 2 / 3.
 */
export function cellStrokeWidth(isGroup: boolean, large = LARGE_CELLS): number {
  if (large) return isGroup ? 2 : 1.25
  return isGroup ? 3 : 2
}

/** Góc gấp trên ô lớn (`LARGE_CELLS`). */
export const LARGE_SESSION_FOLD_LEG = 13
/** Bán kính huy hiệu/icon góc, MỘT cỡ cho mọi ô của MID9/Blank (15/12/2026: 1,7 rồi 1,4 lần đều quá to). */
export const LARGE_CORNER_RADIUS = 5.8
/** Nửa chiều cao khối hai dòng chữ của ô hẹp, cộng khe hở và nét viền icon. */
const LARGE_NARROW_TEXT_HALF = 7.9
/** Từ bề rộng này ô đủ chỗ cho chữ nằm giữa hai icon góc cỡ lớn. */
export const LARGE_CELL_MIN_WIDTH = 80
/**
 * Phần icon góc lòi ra ngoài mép ô lớn, để chữ đứng giữa mà không phải co lại. Bề ngang theo khe với ô
 * bên cạnh: cột dọc (rộng ≥ 100) hai bên trống, khu E/G khe 7–8, hàng V khe 6. Bề dọc theo khe 4–8.
 */
function largeProtrusion(w: number): { x: number; y: number } {
  if (w < LARGE_CELL_MIN_WIDTH) return { x: 1.3, y: 1.4 }
  return { x: 2, y: 2 }
}

/** Bán kính icon góc của ô lớn; icon trên và dưới cùng một cạnh không được chạm nhau. */
export function largeCornerRadius(w: number, h: number): number {
  if (w < LARGE_CELL_MIN_WIDTH) {
    const r = Math.min(LARGE_CORNER_RADIUS, (h / 2 - LARGE_NARROW_TEXT_HALF) / 2)
    return Number(Math.max(4.8, r).toFixed(2))
  }
  const byHeight = (h + largeProtrusion(w).y * 2 - 1) / 4
  return Number(Math.max(TURN_BADGE_RADIUS, Math.min(LARGE_CORNER_RADIUS, byHeight)).toFixed(2))
}

export interface TableCornerGeometry {
  hw: number
  hh: number
  /** Góc gấp phiên khác (góc trên phải); null khi bàn không có phiên khác. */
  sessionFold: { leg: number } | null
  guestBadge: {
    y: number
    height: number
    strokeWidth: number
    widthFor: (count: number) => number
    centerXFor: (count: number) => number
  }
  turnBadge: {
    y: number
    r: number
    strokeWidth: number
    widthFor: (count: number) => number
    centerXFor: (count: number) => number
  }
  bottomLeftIcons: {
    x: number
    y: number
    radius: number
    strokeWidth: number
    radiusFor: (count: number, oppositeCount?: number) => number
    stepFor: (count: number, oppositeCount?: number) => number
  }
  bottomRightIcons: {
    x: number
    y: number
    radius: number
    strokeWidth: number
    radiusFor: (count: number, oppositeCount?: number) => number
    stepFor: (count: number, oppositeCount?: number) => number
  }
  staleMark: {
    xFor: (guestCount?: number | null) => number
    y: number
    r: number
  }
}

/**
 * Shared corner geometry for a regular table cell (local coordinates around
 * cell center 0,0). Used by both FloorCanvas and computeClusterDecorations so
 * rendered corner badges/icons and collision-avoidance boxes stay identical.
 *
 * When `clusterPad` is supplied for a grouped table, corner decorations reserve
 * measured clearance from the cluster outline's inner stroke and concentric
 * rounded corners without moving any table or changing ungrouped cells.
 */
export function getTableCornerGeometry(
  w: number,
  h: number,
  clusterPad?: number,
  options: { sessionFold?: boolean; large?: boolean; noteStrip?: number } = {},
): TableCornerGeometry {
  const large = options.large ?? LARGE_CELLS
  // 29/12/2026: dải bong bóng ghi chú bên phải ô; huy hiệu và icon phải lùi về trước dải này.
  const noteStrip = options.noteStrip ?? 0
  const hw = w / 2
  const hh = h / 2

  let insetX = CELL_CORNER_INSET_X
  let insetY = CELL_CORNER_INSET_Y
  let cornerRadius = TURN_BADGE_RADIUS
  let letterInset: { x: number; y: number } | null = null

  if (large) {
    // 15/12/2026: icon lòi ra ngoài mép bàn để chừa chỗ cho chữ; trong nhóm cũng vậy, icon vẽ đè lên khung nhóm.
    const protrude = largeProtrusion(w)
    cornerRadius = Number(largeCornerRadius(w, h).toFixed(2))
    insetX = Number((cornerRadius - protrude.x).toFixed(2))
    insetY = Number((cornerRadius - protrude.y).toFixed(2))
    // Chữ O/N trơn, không nền: nằm hẳn trong ô, lòi ra thì viền ô cắt ngang chữ. Ô thấp thì sát đáy hơn
    // để không chạm huy hiệu số khách phía trên.
    letterInset = {
      x: cornerRadius - 1.3,
      y: cornerRadius - Math.max(1.4, cornerRadius * 4 - h - protrude.y + 0.5),
    }
  } else if (typeof clusterPad === "number" && Number.isFinite(clusterPad)) {
    insetX = CLUSTER_CORNER_INSET_X
    const inner = clusterPad - CLUSTER_OUTLINE_HALF_STROKE
    const maxProtrude = inner - CLUSTER_DECORATION_CLEARANCE
    const maxHalfStroke = Math.max(GUEST_BADGE_STROKE, TURN_BADGE_STROKE, TABLE_ICON_STROKE) / 2
    const maxR = Math.floor(((hh - 7.35 + maxProtrude) / 2 - maxHalfStroke) * 10) / 10
    // 05/12/2026 (ô khu B/C to hơn ~20%): giới hạn cả theo chiều NGANG. Trước đây chỉ chiều dọc bị
    // giới hạn; ô thấp vô tình làm huy hiệu nhỏ nên vẫn lọt khung, còn ô cao 41 cho huy hiệu cỡ tối
    // đa thò quá viền trái/phải của khung nhóm. Huy hiệu ở góc cách mép ô `insetX`, nên bán kính
    // không được vượt `insetX + maxProtrude - maxHalfStroke`.
    const maxRX = Math.floor((insetX + maxProtrude - maxHalfStroke) * 10) / 10
    cornerRadius = Math.min(TURN_BADGE_RADIUS, Math.max(3.8, Math.min(maxR, maxRX)))
    const outerRadius = cornerRadius + maxHalfStroke
    const minInsetY = outerRadius - maxProtrude
    const maxInsetY = hh - 7.35 - outerRadius
    insetY = Number(((minInsetY + Math.max(minInsetY, maxInsetY)) / 2).toFixed(2))
  }

  const topY = -hh + insetY
  const bottomY = hh - insetY
  const letterInsetX = Number((letterInset?.x ?? insetX).toFixed(2))
  const letterInsetY = Number((letterInset?.y ?? insetY).toFixed(2))
  const guestBadgeHeight =
    cornerRadius === TURN_BADGE_RADIUS ? GUEST_BADGE_HEIGHT : Number((cornerRadius * 2).toFixed(2))
  // Outer left edge of guest badge stays aligned with icon circle outer left edge
  const guestLeftInner = -hw + insetX - cornerRadius
  // Outer right edge of turn badge stays aligned with icon circle outer right edge.
  // Có góc gấp phiên khác thì huy hiệu lượt lùi sang trái, đứng ngay trước góc gấp.
  const foldLeg = options.sessionFold ? sessionFoldLeg(w, h, large) : 0
  const turnRightInner =
    noteStrip > 0
      ? hw - noteStrip - TURN_BADGE_STROKE
      : foldLeg > 0
        ? hw - foldLeg - 1
        : hw - insetX + cornerRadius
  const iconRadius = large ? cornerRadius : Math.min(TABLE_ICON_RADIUS, cornerRadius)
  const rightIconX = noteStrip > 0 ? hw - noteStrip - iconRadius - TABLE_ICON_STROKE : hw - insetX
  /** Bề ngang giữa tâm icon trái và tâm icon phải ngoài cùng. */
  const iconSpan = noteStrip > 0 ? rightIconX + hw - insetX : w - 2 * insetX

  const totalIntervalsFor = (count: number, oppositeCount = 0): number => {
    const total = count + oppositeCount
    return Math.max(1, total - 1)
  }

  const iconStepFor = (count: number, oppositeCount = 0): number => {
    if (large) return Number((iconRadiusFor(count, oppositeCount) * 2 + 1).toFixed(2))
    if (count <= 1) return TABLE_ICON_MAX_STEP
    const candidate = iconSpan / totalIntervalsFor(count, oppositeCount)
    return Math.min(TABLE_ICON_MAX_STEP, Number(candidate.toFixed(2)))
  }

  const iconRadiusFor = (count: number, oppositeCount = 0): number => {
    if (large) {
      // Hai icon đầu giữ cỡ lớn; từ ba icon trở lên co dần để hàng icon chừa chỗ cho dòng giờ.
      const crowded = count > 2 ? Math.max(TABLE_ICON_RADIUS, (w * 0.2) / count) : cornerRadius
      const room = noteStrip > 0 ? w - noteStrip - (insetX - cornerRadius) - 3 : w - 2 * (insetX - cornerRadius)
      const perIcon = room / (count + oppositeCount)
      return Number(Math.min(cornerRadius, crowded, (perIcon - 1) / 2).toFixed(2))
    }
    const baseRadius = Math.min(TABLE_ICON_RADIUS, cornerRadius)
    const total = count + oppositeCount
    if (total <= 1) return baseRadius
    const minCenterStep = iconSpan / (total - 1)
    const maxRadiusForGap = (minCenterStep - TABLE_ICON_STROKE - 0.12) / 2
    return Math.min(baseRadius, Number(maxRadiusForGap.toFixed(2)))
  }

  const staleRadius = large ? Number((cornerRadius * 0.9).toFixed(2)) : Math.min(5, cornerRadius)

  return {
    hw,
    hh,
    sessionFold: foldLeg > 0 ? { leg: foldLeg } : null,
    guestBadge: {
      y: topY,
      height: guestBadgeHeight,
      strokeWidth: GUEST_BADGE_STROKE,
      widthFor: (count: number) => guestBadgeWidth(count, cornerRadius),
      // Cột dọc của ô lớn: số hai chữ số nở ra ngoài (tối đa 5), để mép trong không lấn vào tên khách.
      centerXFor: (count: number) =>
        guestLeftInner +
        guestBadgeWidth(count, cornerRadius) / 2 -
        (large && w >= 100 ? Math.min(5, Math.max(0, guestBadgeWidth(count, cornerRadius) - cornerRadius * 2)) : 0),
    },
    turnBadge: {
      y: topY,
      r: cornerRadius,
      strokeWidth: TURN_BADGE_STROKE,
      widthFor: (count: number) => turnBadgeWidth(count, cornerRadius),
      centerXFor: (count: number) => turnRightInner - turnBadgeWidth(count, cornerRadius) / 2,
    },
    bottomLeftIcons: {
      x: -hw + letterInsetX,
      y: hh - letterInsetY,
      radius: iconRadius,
      strokeWidth: TABLE_ICON_STROKE,
      radiusFor: iconRadiusFor,
      stepFor: iconStepFor,
    },
    bottomRightIcons: {
      x: rightIconX,
      y: bottomY,
      radius: iconRadius,
      strokeWidth: TABLE_ICON_STROKE,
      radiusFor: iconRadiusFor,
      stepFor: iconStepFor,
    },
    staleMark: {
      xFor: (guestCount?: number | null) =>
        guestCount && guestCount > 0
          ? guestLeftInner + guestBadgeWidth(guestCount, cornerRadius) + staleRadius + 1
          : -hw + insetX,
      y: topY,
      r: staleRadius,
    },
  }
}

export interface TableCornerObstacleBoxes {
  guestBadge: RectBox | null
  turnBadge: RectBox | null
  bottomLeftIcons: RectBox | null
  bottomRightIcons: RectBox | null
  paidDot: RectBox | null
  staleMark: RectBox | null
  sessionFold: RectBox | null
}

/**
 * Computes stroke-inclusive bounding boxes (in floor SVG space) for every
 * corner badge/icon on a regular table cell using `getTableCornerGeometry`.
 */
export function getTableCornerObstacleBoxes(
  table: Pick<TableView, "x" | "y" | "w" | "h" | "kind">,
  opts: {
    claim?: FloorTableState["claim"] | null
    turnCount?: number | null
    isAnchor?: boolean
    hasActiveClaim?: boolean
    staleFromPreviousDay?: boolean
    clusterPad?: number
    /** Bàn còn phiên khác đã đặt: có góc gấp ở góc trên phải. */
    sessionFold?: boolean
    /** Bề rộng dải bong bóng ghi chú bên phải ô (`noteBubbleBox`); 0 hoặc vắng = không có. */
    noteStrip?: number
  },
  margin = 0.5,
): TableCornerObstacleBoxes {
  const empty: TableCornerObstacleBoxes = {
    guestBadge: null,
    turnBadge: null,
    bottomLeftIcons: null,
    bottomRightIcons: null,
    paidDot: null,
    staleMark: null,
    sessionFold: null,
  }
  if (isRoundBarSeat(table)) return empty

  const geo = getTableCornerGeometry(table.w, table.h, opts.clusterPad, {
    sessionFold: opts.sessionFold,
    noteStrip: opts.noteStrip,
  })
  const isAnchor = opts.isAnchor ?? true
  const hasActiveClaim = opts.hasActiveClaim ?? Boolean(opts.claim)
  const claim = opts.claim ?? null

  let guestBadge: RectBox | null = null
  let bottomLeftIcons: RectBox | null = null
  let bottomRightIcons: RectBox | null = null
  let paidDot: RectBox | null = null
  const icons = resolveCellCornerIcons(claim)

  if (hasActiveClaim && isAnchor && claim) {
    if (claim.partySize && claim.partySize > 0) {
      const bw = geo.guestBadge.widthFor(claim.partySize)
      const bh = geo.guestBadge.height
      const halfStroke = geo.guestBadge.strokeWidth / 2
      const cx = table.x + geo.guestBadge.centerXFor(claim.partySize)
      const cy = table.y + geo.guestBadge.y
      guestBadge = {
        left: cx - bw / 2 - halfStroke - margin,
        top: cy - bh / 2 - halfStroke - margin,
        right: cx + bw / 2 + halfStroke + margin,
        bottom: cy + bh / 2 + halfStroke + margin,
      }
    }

    if (icons.bottomLeft.length > 0) {
      const cx = table.x + geo.bottomLeftIcons.x
      const cy = table.y + geo.bottomLeftIcons.y
      const r = geo.bottomLeftIcons.radiusFor(icons.bottomLeft.length, icons.bottomRight.length)
      const iconPad = r + TABLE_ICON_STROKE / 2 + margin
      const step = geo.bottomLeftIcons.stepFor(icons.bottomLeft.length, icons.bottomRight.length)
      bottomLeftIcons = {
        left: cx - iconPad,
        top: cy - iconPad,
        right: cx + iconPad + (icons.bottomLeft.length - 1) * step,
        bottom: cy + iconPad,
      }
    }

    if (icons.bottomRight.length > 0) {
      const cx = table.x + geo.bottomRightIcons.x
      const cy = table.y + geo.bottomRightIcons.y
      const r = geo.bottomRightIcons.radiusFor(icons.bottomRight.length, icons.bottomLeft.length)
      const iconPad = r + TABLE_ICON_STROKE / 2 + margin
      const step = geo.bottomRightIcons.stepFor(icons.bottomRight.length, icons.bottomLeft.length)
      bottomRightIcons = {
        left: cx - iconPad - (icons.bottomRight.length - 1) * step,
        top: cy - iconPad,
        right: cx + iconPad,
        bottom: cy + iconPad,
      }
    }
  }
  if (claim?.paid && icons.bottomRight.length === 0) {
    const cx = table.x + geo.bottomRightIcons.x
    const cy = table.y + geo.bottomRightIcons.y
    const iconPad = Math.max(TABLE_ICON_RADIUS, geo.bottomRightIcons.radius) + TABLE_ICON_STROKE / 2 + margin
    paidDot = {
      left: cx - iconPad,
      top: cy - iconPad,
      right: cx + iconPad,
      bottom: cy + iconPad,
    }
  }

  let turnBadge: RectBox | null = null
  if (isAnchor && typeof opts.turnCount === "number" && opts.turnCount >= 2) {
    const tw = geo.turnBadge.widthFor(opts.turnCount)
    const th = geo.turnBadge.r * 2
    const halfStroke = geo.turnBadge.strokeWidth / 2
    const cx = table.x + geo.turnBadge.centerXFor(opts.turnCount)
    const cy = table.y + geo.turnBadge.y
    turnBadge = {
      left: cx - tw / 2 - halfStroke - margin,
      top: cy - th / 2 - halfStroke - margin,
      right: cx + tw / 2 + halfStroke + margin,
      bottom: cy + th / 2 + halfStroke + margin,
    }
  }

  let staleMark: RectBox | null = null
  if (opts.staleFromPreviousDay) {
    const activeGuestCount = hasActiveClaim && isAnchor ? claim?.partySize : null
    const cx = table.x + geo.staleMark.xFor(activeGuestCount)
    const cy = table.y + geo.staleMark.y
    const rPad = geo.staleMark.r + margin
    staleMark = {
      left: cx - rPad,
      top: cy - rPad,
      right: cx + rPad,
      bottom: cy + rPad,
    }
  }

  const sessionFold: RectBox | null = geo.sessionFold
    ? {
        left: table.x + geo.hw - geo.sessionFold.leg - margin,
        top: table.y - geo.hh - margin,
        right: table.x + geo.hw + margin,
        bottom: table.y - geo.hh + geo.sessionFold.leg + margin,
      }
    : null

  return { guestBadge, turnBadge, bottomLeftIcons, bottomRightIcons, paidDot, staleMark, sessionFold }
}

export type TableIconCanonicalKey = "star" | "shareholder" | "fire" | "pin" | "cake" | "new" | "event"

export function normalizeIconKey(raw: string): TableIconCanonicalKey | null {
  const k = raw.trim().toLowerCase()
  if (k === "star" || k === "vip" || k === "boss" || k === "bàn sếp" || k === "ban sep") return "star"
  if (k === "shareholder" || k === "cổ đông" || k === "co dong") return "shareholder"
  if (k === "fire" || k === "returning" || k === "regular" || k === "khách quen" || k === "khach quen") return "fire"
  if (k === "pin" || k === "designated" || k === "chỉ định" || k === "chi dinh") return "pin"
  if (k === "cake" || k === "birthday" || k === "is_birthday" || k === "sinh nhật" || k === "sinh nhat") return "cake"
  if (k === "new" || k === "khách mới" || k === "khach moi") return "new"
  if (isEventGuestToken(k)) return "event"
  return null
}

/**
 * Resolves the representative member of a group or multi-table booking (K1 Section 7):
 * - One total guest badge on one representative member with enough room.
 * - Prefers regular tables over Bar seats (more room for badges).
 * - Sorts by code / seqNo so anchor is deterministic.
 */
export function findGroupRepresentativeId(members: TableView[]): number {
  if (members.length === 0) return 0
  if (members.length === 1) return members[0].id
  const regular = members.filter((m) => m.kind !== "BAR_SEAT")
  const pool = regular.length > 0 ? regular : members
  const sorted = [...pool].sort((a, b) => {
    if (a.kind === "BAR_SEAT" && b.kind === "BAR_SEAT") {
      return (a.seqNo ?? a.id) - (b.seqNo ?? b.id)
    }
    const codeA = a.code ?? String(a.id)
    const codeB = b.code ?? String(b.id)
    return codeA.localeCompare(codeB, undefined, { numeric: true })
  })
  return sorted[0].id
}

export function groupDisplayName(members: TableView[], group?: FloorGroup | null): string {
  if (group?.displayCode) return group.displayCode
  const sorted = [...members].sort((a, b) =>
    a.kind === "BAR_SEAT"
      ? (a.seqNo ?? 0) - (b.seqNo ?? 0)
      : a.code.localeCompare(b.code, undefined, { numeric: true }),
  )
  if (sorted[0]?.kind === "BAR_SEAT") {
    const numbers = sorted.map((t) => t.seqNo ?? 0)
    const consecutive = numbers.every((n, i) => n === numbers[0] + i)
    return `Bar${consecutive ? `${numbers[0]}-${numbers.at(-1)}` : numbers.join("-")}`
  }
  return sorted.map((t) => t.code).join("-")
}

/**
 * Every point an absolute SVG path names. Fixture paths use only M, L, H, V, A
 * and Z with absolute values, and an arc never leaves the box its endpoints
 * make, so the points alone bound the path.
 */
export function fixturePathPoints(d: string): [number, number][] {
  const out: [number, number][] = []
  let cur: [number, number] = [0, 0]
  const re = /([MLHVA])([^MLHVAZ]*)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(d)) !== null) {
    const cmd = m[1].toUpperCase()
    const n = (m[2].match(/-?\d*\.?\d+/g) ?? []).map(Number)
    if (cmd === "M" || cmd === "L") {
      for (let i = 0; i + 1 < n.length; i += 2) {
        cur = [n[i], n[i + 1]]
        out.push(cur)
      }
    } else if (cmd === "H") {
      for (const v of n) {
        cur = [v, cur[1]]
        out.push(cur)
      }
    } else if (cmd === "V") {
      for (const v of n) {
        cur = [cur[0], v]
        out.push(cur)
      }
    } else if (cmd === "A") {
      // rx ry rotation large-arc sweep x y
      for (let i = 0; i + 6 < n.length; i += 7) {
        cur = [n[i + 5], n[i + 6]]
        out.push(cur)
      }
    }
  }
  return out
}

export function computeZoneBounds(tables: TableView[], zone: ZoneCode | "ALL", padding?: number): Bounds | null {
  if (zone === "ALL") {
    const pad = padding !== undefined ? padding : 0

    // The whole plan container, 374 x 732 - the frame plus the small margin
    // the mockup leaves around it for the entrance label. Fitting against the
    // container (not the frame) is what makes the camera scale exactly
    // k = min(W / 374, H / 732), the rule the approved mockup states.
    let minX: number = 0
    let minY: number = 0
    let maxX: number = FLOOR_W
    let maxY: number = FLOOR_H

    // Union with every fixture, read from its own path. These used to be
    // hardcoded numbers per fixture kind, which silently kept the old floor's
    // extents after the layout was redrawn and shrank the whole plan on screen.
    for (const f of FIXTURES) {
      for (const [px, py] of fixturePathPoints(f.d)) {
        minX = Math.min(minX, px)
        maxX = Math.max(maxX, px)
        minY = Math.min(minY, py)
        maxY = Math.max(maxY, py)
      }
      if (f.labelAt) {
        minX = Math.min(minX, f.labelAt.x - 20)
        maxX = Math.max(maxX, f.labelAt.x + 20)
        minY = Math.min(minY, f.labelAt.y - 8)
        maxY = Math.max(maxY, f.labelAt.y + 3)
      }
    }

    // The waitlist marker is drawn in floor space too, so it must stay in view.
    const marker = layoutFor(tables.map((t) => t.code)).waitlistMarker
    minX = Math.min(minX, marker.x - marker.width / 2)
    maxX = Math.max(maxX, marker.x + marker.width / 2)
    minY = Math.min(minY, marker.y - marker.height / 2)
    maxY = Math.max(maxY, marker.y + marker.height / 2)

    // Union with all tables and seats
    for (const t of tables) {
      const hw = (t.w || 24) / 2
      const hh = (t.h || 24) / 2
      minX = Math.min(minX, t.x - hw)
      maxX = Math.max(maxX, t.x + hw)
      minY = Math.min(minY, t.y - hh)
      maxY = Math.max(maxY, t.y + hh)
    }

    return {
      x: minX - pad,
      y: minY - pad,
      w: maxX - minX + pad * 2,
      h: maxY - minY + pad * 2,
    }
  }

  const pad = padding !== undefined ? padding : 24
  const inZone = tables.filter((t) => t.zoneCode === zone)
  if (!inZone.length && zone !== "BAR") {
    return null
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const t of inZone) {
    const hw = (t.w || 24) / 2
    const hh = (t.h || 24) / 2
    minX = Math.min(minX, t.x - hw)
    maxX = Math.max(maxX, t.x + hw)
    minY = Math.min(minY, t.y - hh)
    maxY = Math.max(maxY, t.y + hh)
  }

  // Include zone fixtures and labels. Các toạ độ cứng dưới đây là của sơ đồ cơ sở 1; cơ sở
  // khác (kế hoạch 3 cơ sở) chỉ bọc thêm khối quầy "BAR" của chính nó khi zoom khu Bar.
  if (venueLayout !== getVenueLayout(1)) {
    if (zone === "BAR") {
      for (const f of FIXTURES) {
        if (f.label !== "BAR") continue
        for (const [px, py] of fixturePathPoints(f.d)) {
          minX = Math.min(minX, px)
          maxX = Math.max(maxX, px)
          minY = Math.min(minY, py)
          maxY = Math.max(maxY, py)
        }
      }
    }
  } else if (zone === "BAR") {
    minX = Math.min(minX, 396 - 0.6)
    maxX = Math.max(maxX, 552 + 0.6)
    minY = Math.min(minY, 404 - 0.6)
    maxY = Math.max(maxY, 722 + 0.6)
    minX = Math.min(minX, 453)
    maxX = Math.max(maxX, 552.4)
    minY = Math.min(minY, 443.6)
    maxY = Math.max(maxY, 716.4)
  } else if (zone === "A") {
    minX = Math.min(minX, 62)
    maxX = Math.max(maxX, 62 + 35)
    minY = Math.min(minY, 726 - 8)
    maxY = Math.max(maxY, 726 + 2)
    minX = Math.min(minX, 44)
    maxX = Math.max(maxX, 54)
    minY = Math.min(minY, 362)
    maxY = Math.max(maxY, 716)
  } else if (zone === "B") {
    minX = Math.min(minX, 62)
    maxX = Math.max(maxX, 62 + 35)
    minY = Math.min(minY, 194 - 8)
    maxY = Math.max(maxY, 194 + 2)
  } else if (zone === "C") {
    minX = Math.min(minX, 442 - 40)
    maxX = Math.max(maxX, 442)
    minY = Math.min(minY, 84 - 8)
    maxY = Math.max(maxY, 84 + 14)
  }

  return {
    x: minX - pad,
    y: minY - pad,
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2,
  }
}

export const CLUSTER_OUTLINE_STROKE = 1.6
export const CLUSTER_CODE_STROKE = 1.4
const CLUSTER_OUTLINE_HALF_STROKE = CLUSTER_OUTLINE_STROKE / 2
/** Cỡ nhãn nhóm (G01…), chung cho mọi cơ sở. */
export const CLUSTER_CODE_SCALE = 1
const CLUSTER_CODE_HEIGHT = 14 * CLUSTER_CODE_SCALE
const CLUSTER_CODE_HALF_STROKE = CLUSTER_CODE_STROKE / 2
const BAR_CLUSTER_PAD = 2
const TABLE_CLUSTER_MAX_PAD = 3.6
const TABLE_CLUSTER_MIN_PAD = 1.8
const TIGHT_CLUSTER_MIN_PAD = 1.05
const CLUSTER_MIN_STROKE_GAP = 1.2
const CLUSTER_NON_MEMBER_OBSTACLE_CLEARANCE = 0.4

export interface RectBox {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 22/12/2026: icon cái bàn của bàn nổi bật (MID9 B10). Nằm giữa mép trên ô — chỗ trống duy nhất mà
 * bốn góc (số khách, số lượt, dấu cũ, góc gấp, icon góc dưới) và hai dòng chữ giữa ô không dùng. Dòng chữ
 * cao nhất của ô 41 cao bắt đầu ở -7,5 nên icon (toạ độ quanh tâm ô) kết thúc trước -9,5.
 */
export function getHighlightIconBox(table: { w: number; h: number }, strokeWidth: number): RectBox {
  const w = Math.min(14, table.w * 0.3)
  const h = Number((w * 0.58).toFixed(2))
  const top = Number((-table.h / 2 + strokeWidth / 2 + 1.5).toFixed(2))
  return { left: -w / 2, right: w / 2, top, bottom: Number((top + h).toFixed(2)) }
}

/** Góc sơ đồ có cụm nút nổi của Lễ tân. */
export type PlanChromeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right"
export type PlanChromeReserves = Partial<Record<PlanChromeCorner, { width: number; height: number }>>

/** Đổi kích thước (px) các cụm nút nổi ở góc tường sang vùng cấm đặt nhãn, theo toạ độ sơ đồ đã giãn dọc. */
export function chromeReserveBoxes(reserves: PlanChromeReserves, k: number, stretchY = 1): RectBox[] {
  if (!(k > 0)) return []
  const wall = {
    left: WALL_BOUNDS.x,
    top: WALL_BOUNDS.y,
    right: WALL_BOUNDS.x + WALL_BOUNDS.w,
    bottom: WALL_BOUNDS.y + WALL_BOUNDS.h * stretchY,
  }
  return (Object.entries(reserves) as [PlanChromeCorner, { width: number; height: number }][])
    .filter(([, size]) => size.width > 0 && size.height > 0)
    .map(([corner, size]) => {
      const w = size.width / k
      const h = size.height / k
      const left = corner.endsWith("left") ? wall.left : wall.right - w
      const top = corner.startsWith("top") ? wall.top : wall.bottom - h
      return { left, top, right: left + w, bottom: top + h }
    })
}

export interface ClusterDecoration {
  key: string
  x: number
  y: number
  w: number
  h: number
  rx: number
  pad: number
  memberIds: number[]
  code: string | null
  isBar: boolean
  orientation: "horizontal" | "vertical" | null
  cornerCuts: RectBox[]
  label: {
    x: number
    y: number
    width: number
    height: number
    side: "left" | "right" | "top" | "bottom"
  } | null
}

/** Pill width for a cluster code such as "G01" or "◆A". */
export function formatGroupCodeWidth(code: string): number {
  return Math.max(18, code.length * 5.6 + 8) * CLUSTER_CODE_SCALE
}

function rectsOverlapWithGap(a: RectBox, b: RectBox, gap = 0): boolean {
  return !(a.right + gap <= b.left || b.right + gap <= a.left || a.bottom + gap <= b.top || b.bottom + gap <= a.top)
}

function boxGap(a: RectBox, b: RectBox): number {
  const dx = Math.max(0, a.left - b.right, b.left - a.right)
  const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom)
  if (dx === 0 && dy === 0) return 0
  if (dx === 0) return dy
  if (dy === 0) return dx
  if (Math.max(dx, dy) < 10) return Math.hypot(dx, dy)
  return Infinity
}

function deriveTableClusterPad(
  raw: RectBox,
  memberIds: Set<number>,
  tables: TableView[],
  clusteredTableIds: Set<number>,
  nonMemberObstacleBoxes: Map<number, RectBox[]>,
): number {
  let pad = TABLE_CLUSTER_MAX_PAD
  for (const other of tables) {
    if (memberIds.has(other.id)) continue
    const otherRect: RectBox = {
      left: other.x - other.w / 2,
      right: other.x + other.w / 2,
      top: other.y - other.h / 2,
      bottom: other.y + other.h / 2,
    }
    const cellGap = boxGap(raw, otherRect)
    if (Number.isFinite(cellGap)) {
      // Reserve half the cell gap when another cluster can expand across it;
      // allow tight 4-unit gaps (e.g. Khu C) to tighten below 1.8 when needed.
      const cellAvailable = cellGap / 2 - CLUSTER_OUTLINE_HALF_STROKE - CLUSTER_MIN_STROKE_GAP / 2
      const floor = clusteredTableIds.has(other.id) ? TIGHT_CLUSTER_MIN_PAD : TABLE_CLUSTER_MIN_PAD
      pad = Math.min(pad, Math.max(floor, cellAvailable))
    }

    if (!clusteredTableIds.has(other.id)) {
      for (const obs of nonMemberObstacleBoxes.get(other.id) ?? []) {
        const obsGap = boxGap(raw, obs)
        if (Number.isFinite(obsGap)) {
          const obsAvailable = obsGap - CLUSTER_OUTLINE_HALF_STROKE - CLUSTER_NON_MEMBER_OBSTACLE_CLEARANCE
          pad = Math.min(pad, Math.max(TIGHT_CLUSTER_MIN_PAD, obsAvailable))
        }
      }
    }
  }
  return pad
}

/** Hộp chữ nhật của một bàn trên sơ đồ (ghế bar tròn không giãn theo chiều dọc). */
function tableRect(t: TableView, stretchY: number): RectBox {
  const halfH = (isRoundBarSeat(t) ? t.h / stretchY : t.h) / 2
  return { left: t.x - t.w / 2, right: t.x + t.w / 2, top: t.y - halfH, bottom: t.y + halfH }
}

/**
 * 19/12/2026 — chia các bàn của một cụm thành từng phần liền nhau.
 *
 * Hai phần gộp lại khi khung bao chung của chúng không đè lên bàn nào ngoài cụm. Cụm liền kề như trước
 * vẫn là MỘT phần (một khung). Cụm ghép bàn khác khu hoặc bàn xa nhau thành nhiều phần, để khung không
 * trùm lên các bàn của khách khác.
 */
export function clusterParts(members: TableView[], tables: TableView[], stretchY = 1): TableView[][] {
  const memberIds = new Set(members.map((t) => t.id))
  const others = tables.filter((t) => !memberIds.has(t.id)).map((t) => tableRect(t, stretchY))
  const bounds = (part: TableView[]): RectBox => {
    const rects = part.map((t) => tableRect(t, stretchY))
    return {
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    }
  }
  const clear = (box: RectBox) => others.every((o) => !rectsOverlapWithGap(box, o, -0.01))
  const parts = members.map((t) => [t])
  let merged = true
  while (merged && parts.length > 1) {
    merged = false
    outer: for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        if (clear(bounds([...parts[i]!, ...parts[j]!]))) {
          parts[i] = [...parts[i]!, ...parts[j]!]
          parts.splice(j, 1)
          merged = true
          break outer
        }
      }
    }
  }
  return parts
}

/** Nhãn cụm cách khung của nó xa hơn mức này (đơn vị sơ đồ) thì không còn đọc ra là của cụm đó. */
const CLUSTER_CODE_MAX_REACH = 8
/** Nhãn nên gần cụm của nó hơn cụm khác ít nhất chừng này (đơn vị sơ đồ). */
const CLUSTER_CODE_OWN_MARGIN = 6

/**
 * Các chỗ đặt nhãn dọc bốn mép khung cụm, cách mép `offset` (âm = đè lên mép). Tâm nhãn luôn nằm trong
 * bề ngang/chiều cao của khung, nên nhãn không lấn sang cụm bên cạnh.
 */
function slideAlongFrame(
  frame: { x: number; y: number; w: number; h: number },
  pw: number,
  ph: number,
  offset: number,
): { x: number; y: number; side: "left" | "right" | "top" | "bottom" }[] {
  const spots: { x: number; y: number; side: "left" | "right" | "top" | "bottom" }[] = []
  const step = 2
  for (let cx = frame.x; cx <= frame.x + frame.w; cx += step) {
    spots.push({ x: cx - pw / 2, y: frame.y - ph - offset, side: "top" })
    spots.push({ x: cx - pw / 2, y: frame.y + frame.h + offset, side: "bottom" })
  }
  for (let cy = frame.y; cy <= frame.y + frame.h; cy += step) {
    spots.push({ x: frame.x - pw - offset, y: cy - ph / 2, side: "left" })
    spots.push({ x: frame.x + frame.w + offset, y: cy - ph / 2, side: "right" })
  }
  return spots
}

/**
 * Computes non-overlapping cluster outline frames and collision-free group
 * label pill coordinates in SVG floor space without moving any table or seat.
 */
export function computeClusterDecorations({
  tables,
  groups,
  states,
  mode,
  groupRepresentativeMap,
  tableById,
  includeWaitlistMarker = false,
  stretchY = 1,
  reservedBoxes = [],
}: {
  tables: TableView[]
  groups: FloorGroup[]
  states?: Map<number, FloorTableState>
  mode: "live" | "availability"
  groupRepresentativeMap: Map<number, boolean>
  tableById: Map<number, TableView>
  includeWaitlistMarker?: boolean
  /**
   * 13/12/2026: hệ số giãn dọc của sơ đồ điện thoại (`stretchPlanY`). `tables` đã giãn sẵn; các vật cản
   * cố định của bản vẽ (nhãn khu, khối bar, danh sách khách bar, nút Chờ, tường) phải giãn theo, không
   * thì chúng nằm lệch chỗ thật và đẩy mã cụm bar (G07, G01) ra xa cụm của nó.
   */
  stretchY?: number
  /**
   * Vùng toạ độ sơ đồ bị nút nổi chiếm (cột nút phải, ☰/Chờ/Tìm khách, hoàn tác của Lễ tân). Mã cụm
   * (G02…) không được đặt vào đó, nếu không nút che mất mã cụm.
   */
  reservedBoxes?: readonly RectBox[]
}): ClusterDecoration[] {
  const sy = (y: number) => stretchPlanY(y, stretchY)
  const seen = new Set<string>()
  const clusterSpecs: {
    key: string
    raw: RectBox
    memberIdSet: Set<number>
    memberIds: number[]
    code: string | null
    isBar: boolean
    orientation: "horizontal" | "vertical" | null
    members: TableView[]
  }[] = []

  const add = (ids: number[], code: string | null) => {
    const all = ids.map((id) => tableById.get(id)).filter((t): t is TableView => !!t)
    if (all.length < 2) return
    const key = [...ids].sort((a, b) => a - b).join(",")
    if (seen.has(key)) return
    seen.add(key)
    // 19/12/2026: cụm được ghép bàn khác khu / bàn xa nhau. Một khung bao chung sẽ trùm cả các bàn
    // không thuộc cụm, nên chia cụm thành từng phần liền nhau, mỗi phần một khung, cùng mã cụm.
    const parts = clusterParts(all, tables, stretchY)
    parts.forEach((members, index) => addPart(members, parts.length === 1 ? key : `${key}#${index}`, code))
  }

  const addPart = (members: TableView[], key: string, code: string | null) => {
    // Ghế dạng dải (MID9) ghép nhóm như ô bàn: khung chữ nhật, không phải viên thuốc dọc.
    const isBar = members.every(isRoundBarSeat)
    const spreadX = Math.max(...members.map((t) => t.x)) - Math.min(...members.map((t) => t.x))
    const spreadY = Math.max(...members.map((t) => t.y)) - Math.min(...members.map((t) => t.y))
    const orientation = isBar ? (spreadY > spreadX ? "vertical" : "horizontal") : null
    // Ghế bar vẽ thành hình tròn theo kích thước gốc, không giãn theo chiều dọc như ô bàn.
    const halfH = (t: TableView) => (isRoundBarSeat(t) ? t.h / stretchY : t.h) / 2
    const raw: RectBox = {
      left: Math.min(...members.map((t) => t.x - t.w / 2)),
      right: Math.max(...members.map((t) => t.x + t.w / 2)),
      top: Math.min(...members.map((t) => t.y - halfH(t))),
      bottom: Math.max(...members.map((t) => t.y + halfH(t))),
    }
    const memberIds = members.map((m) => m.id)
    clusterSpecs.push({
      key,
      raw,
      memberIdSet: new Set(memberIds),
      memberIds,
      code,
      isBar,
      orientation,
      members,
    })
  }

  // Gom ứng viên từ cả hai nguồn rồi mới chọn. `add` khử trùng theo DANH SÁCH
  // BÀN, mà cùng một cụm có thể xuất hiện ở hai nguồn với hai danh sách lệch
  // nhau: ghép thêm bàn cho khách đang ngồi trên cụm dùng lại `group_id` nhưng
  // không thêm thành viên vào cụm. Khi đó sơ đồ vẽ hai khung lồng nhau và hai
  // chữ mã cụm đè khít lên nhau. Xem `oneOutlinePerCluster`.
  const { groups: visibleGroups, states: visibleStates } = visibleFloorCanvas(groups, states)
  const candidates: ClusterOutlineCandidate[] = visibleGroups.map((g) => ({
    groupId: g.id ?? null,
    tableIds: g.tableIds,
    code: formatGroupCode(g.displayCode ?? g.symbolNo),
  }))
  if (visibleStates) {
    for (const fs of visibleStates.values()) {
      const claim = fs?.claim
      if (claim?.tableIds && claim.tableIds.length > 1) {
        candidates.push({
          groupId: claim.groupId ?? null,
          tableIds: claim.tableIds,
          code: formatGroupCode(claim.groupDisplayCode ?? claim.symbolNo),
        })
      }
    }
  }
  for (const candidate of oneOutlinePerCluster(candidates)) add(candidate.tableIds, candidate.code)

  const groupTurnMap = new Map<number, FloorGroup["seatedTurnCount"]>()
  for (const g of visibleGroups) {
    for (const id of g.tableIds) {
      groupTurnMap.set(id, g.seatedTurnCount)
    }
  }

  const clusteredTableIds = new Set<number>()
  for (const spec of clusterSpecs) {
    if (spec.isBar) continue
    for (const id of spec.memberIds) clusteredTableIds.add(id)
  }

  const nonMemberObstacleBoxes = new Map<number, RectBox[]>()
  if (mode === "live") {
    for (const t of tables) {
      if (isRoundBarSeat(t) || clusteredTableIds.has(t.id)) continue
      const fs = states?.get(t.id)
      const rawState: TableLiveState = fs?.state ?? "free"
      const state = rawState === "late_confirmed" ? "late" : rawState
      const claim = fs?.claim
      const isAnchor = groupRepresentativeMap.get(t.id) ?? true
      const hasActiveClaim = !!claim && state !== "free" && state !== "spare" && state !== "oos"
      const boxes = getTableCornerObstacleBoxes(
        t,
        {
          claim,
          turnCount: fs?.seatedTurnCount ?? groupTurnMap.get(t.id),
          isAnchor,
          hasActiveClaim,
          staleFromPreviousDay: fs?.staleFromPreviousDay,
          sessionFold: otherReservedSessionView(fs?.sessions, claim?.sessionNo) !== null,
        },
        0,
      )
      const list = [
        boxes.guestBadge,
        boxes.turnBadge,
        boxes.sessionFold,
        boxes.bottomLeftIcons,
        boxes.bottomRightIcons,
        boxes.paidDot,
        boxes.staleMark,
      ].filter((box): box is RectBox => box !== null)
      if (list.length > 0) nonMemberObstacleBoxes.set(t.id, list)
    }
  }

  const rawClusters = clusterSpecs.map((spec) => {
    const pad = spec.isBar
      ? BAR_CLUSTER_PAD
      : deriveTableClusterPad(spec.raw, spec.memberIdSet, tables, clusteredTableIds, nonMemberObstacleBoxes)
    const w = spec.raw.right - spec.raw.left + pad * 2
    const h = spec.raw.bottom - spec.raw.top + pad * 2
    const rx = spec.isBar ? Math.min(w, h) / 2 : Number((4.5 + pad).toFixed(2))
    return {
      key: spec.key,
      x: spec.raw.left - pad,
      y: spec.raw.top - pad,
      w,
      h,
      rx,
      pad,
      memberIds: spec.memberIds,
      code: spec.code,
      isBar: spec.isBar,
      orientation: spec.orientation,
      members: spec.members,
    }
  })

  rawClusters.sort((a, b) => a.y - b.y || a.x - b.x || (a.code ?? a.key).localeCompare(b.code ?? b.key))

  const tableClusterPadMap = new Map<number, number>()
  for (const c of rawClusters) {
    if (c.isBar) continue
    for (const id of c.memberIds) {
      const prev = tableClusterPadMap.get(id)
      tableClusterPadMap.set(id, prev === undefined ? c.pad : Math.min(prev, c.pad))
    }
  }

  const baseObstacles: RectBox[] = []
  const cornerObstacles: RectBox[] = []
  for (const t of tables) {
    if (isRoundBarSeat(t)) {
      const r = Math.max(9, (t.w || 20) / 2)
      baseObstacles.push({ left: t.x - r - 1.5, top: t.y - r - 1.5, right: t.x + r + 1.5, bottom: t.y + r + 1.5 })
    } else {
      const hw = t.w / 2
      const hh = t.h / 2
      const chairPad = t.seating === "none" ? 0 : 6.5
      baseObstacles.push({
        left: t.x - hw - 1.5 - chairPad,
        top: t.y - hh - 1.5 - chairPad,
        right: t.x + hw + 1.5 + chairPad,
        bottom: t.y + hh + 1.5 + chairPad,
      })
    }

    if (mode !== "live") continue
    const fs = states?.get(t.id)
    const rawState: TableLiveState = fs?.state ?? "free"
    const state = rawState === "late_confirmed" ? "late" : rawState
    const claim = fs?.claim
    const isAnchor = groupRepresentativeMap.get(t.id) ?? true
    const hasActiveClaim = !!claim && state !== "free" && state !== "spare" && state !== "oos"

    if (!isRoundBarSeat(t)) {
      const boxes = getTableCornerObstacleBoxes(t, {
        claim,
        turnCount: fs?.seatedTurnCount ?? groupTurnMap.get(t.id),
        isAnchor,
        hasActiveClaim,
        staleFromPreviousDay: fs?.staleFromPreviousDay,
        clusterPad: tableClusterPadMap.get(t.id),
        sessionFold: otherReservedSessionView(fs?.sessions, claim?.sessionNo) !== null,
      })
      for (const box of [
        boxes.guestBadge,
        boxes.turnBadge,
        boxes.sessionFold,
        boxes.bottomLeftIcons,
        boxes.bottomRightIcons,
        boxes.paidDot,
        boxes.staleMark,
      ]) {
        if (box) cornerObstacles.push(box)
      }
    }
  }

  const layout = layoutFor(tables.map((t) => t.code))
  const zoneLabelBoxes: RectBox[] = []
  for (const z of layout.zones) {
    if (!z.label) continue
    const ly = sy(z.label.y)
    const labelW = LARGE_CELLS ? z.name.length * 8 + 4 : 42
    if (z.label.anchor === "end") {
      zoneLabelBoxes.push({ left: z.label.x - labelW, top: ly - 9, right: z.label.x + 2, bottom: ly + 3 })
    } else {
      zoneLabelBoxes.push({ left: z.label.x - 2, top: ly - 9, right: z.label.x + labelW, bottom: ly + 3 })
    }
  }
  baseObstacles.push(...zoneLabelBoxes)
  if (BAR_OBSTACLE) {
    baseObstacles.push({
      left: BAR_OBSTACLE.x,
      top: sy(BAR_OBSTACLE.y),
      right: BAR_OBSTACLE.x + BAR_OBSTACLE.width,
      bottom: sy(BAR_OBSTACLE.y + BAR_OBSTACLE.height),
    })
  }
  if (HAS_BAR_GUEST_LIST) baseObstacles.push({
    left: DEFAULT_BAR_GUEST_LIST_BOUNDS.x,
    top: sy(DEFAULT_BAR_GUEST_LIST_BOUNDS.y),
    right: DEFAULT_BAR_GUEST_LIST_BOUNDS.x + DEFAULT_BAR_GUEST_LIST_BOUNDS.width,
    bottom: sy(DEFAULT_BAR_GUEST_LIST_BOUNDS.y) + DEFAULT_BAR_GUEST_LIST_BOUNDS.height * stretchY,
  })
  for (const box of reservedBoxes) baseObstacles.push({ ...box })
  if (includeWaitlistMarker) {
    const marker = layout.waitlistMarker
    baseObstacles.push({
      left: marker.x - marker.width / 2,
      top: sy(marker.y) - marker.height / 2,
      right: marker.x + marker.width / 2,
      bottom: sy(marker.y) + marker.height / 2,
    })
  }

  const wallInner: RectBox = {
    left: WALL_BOUNDS.x + 2,
    top: WALL_BOUNDS.y + 2,
    right: WALL_BOUNDS.x + WALL_BOUNDS.w - 2,
    bottom: WALL_BOUNDS.y + WALL_BOUNDS.h * stretchY - 2,
  }

  const placedLabels: RectBox[] = []

  // 23/12/2026: dãy ghế bar nằm ngang chỉ có chỗ cho nhãn ở khe phía trên, còn cụm bàn đặt được cả bốn
  // phía. Xếp nhãn của dãy ghế trước để nhãn cụm bàn phía trên (B11+B12) không chiếm mất khe đó.
  const labelOrder = [...rawClusters].sort((a, b) => labelPriority(a) - labelPriority(b))
  const decorationByKey = new Map(labelOrder.map((c) => [c.key, decorate(c)]))
  return rawClusters.map((c) => decorationByKey.get(c.key)!)

  function labelPriority(c: { isBar: boolean; orientation: "horizontal" | "vertical" | null }): number {
    return c.isBar && c.orientation === "horizontal" ? 0 : 1
  }

  function decorate(c: (typeof rawClusters)[number]): ClusterDecoration {
    const frameBounds = { left: c.x, top: c.y, right: c.x + c.w, bottom: c.y + c.h }
    const cornerCuts = cornerObstacles.filter((box) =>
      rectsOverlapWithGap(frameBounds, box, CLUSTER_OUTLINE_HALF_STROKE),
    )
    if (!c.code) {
      return {
        key: c.key,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        rx: c.rx,
        pad: c.pad,
        memberIds: c.memberIds,
        code: null,
        isBar: c.isBar,
        orientation: c.orientation,
        cornerCuts,
        label: null,
      }
    }

    const pw = formatGroupCodeWidth(c.code)
    const ph = CLUSTER_CODE_HEIGHT
    const otherOutlines: RectBox[] = rawClusters
      .filter((o) => o.key !== c.key)
      .map((o) => ({
        left: o.x - CLUSTER_OUTLINE_HALF_STROKE,
        top: o.y - CLUSTER_OUTLINE_HALF_STROKE,
        right: o.x + o.w + CLUSTER_OUTLINE_HALF_STROKE,
        bottom: o.y + o.h + CLUSTER_OUTLINE_HALF_STROKE,
      }))
    const obstacles = [...baseObstacles, ...cornerObstacles, ...otherOutlines, ...placedLabels]

    const candidates: { x: number; y: number; side: "left" | "right" | "top" | "bottom" }[] = []
    if (c.isBar && c.orientation === "vertical") {
      candidates.push(
        { x: c.x - pw - 4, y: c.y + 2, side: "left" },
        { x: c.x - pw - 4, y: c.y + (c.h - ph) / 2, side: "left" },
        { x: c.x - pw - 4, y: c.y + c.h - ph - 2, side: "left" },
        { x: c.x + c.w + 4, y: c.y + 2, side: "right" },
        { x: c.x + c.w + 4, y: c.y + (c.h - ph) / 2, side: "right" },
        { x: c.x + (c.w - pw) / 2, y: c.y - ph - 1.5, side: "top" },
        { x: c.x + (c.w - pw) / 2, y: c.y + c.h + 1.5, side: "bottom" },
      )
    } else if (c.isBar && c.orientation === "horizontal") {
      candidates.push(
        { x: c.x + 3, y: c.y - ph - 1.5, side: "top" },
        { x: c.x + c.w - pw - 3, y: c.y - ph - 1.5, side: "top" },
        { x: c.x + 3, y: c.y + c.h + 1.5, side: "bottom" },
        { x: c.x + c.w - pw - 3, y: c.y + c.h + 1.5, side: "bottom" },
        { x: c.x - pw - 4, y: c.y + (c.h - ph) / 2, side: "left" },
        { x: c.x + c.w + 4, y: c.y + (c.h - ph) / 2, side: "right" },
      )
    } else {
      const sortedMembers = [...c.members].sort((a, b) => a.y - b.y || a.x - b.x)
      // 15/12/2026 MID9: ghế bar dạng dải nằm sát dải quầy bên trái, nên nhãn nhóm của cụm ghế đặt
      // bên phải cụm trước, ngang ghế DƯỚI cùng: ghế trên cùng quầy nằm sát mép dưới nút − của cột
      // nút nổi, nhãn ngang nó bị nút che.
      if (c.members.length > 0 && c.members.every((m) => m.kind === "BAR_SEAT")) {
        for (const m of [...sortedMembers].reverse()) {
          candidates.push({ x: c.x + c.w + 3, y: m.y - ph / 2, side: "right" })
        }
      }
      candidates.push(
        { x: c.x + 2, y: c.y - ph - 1.2, side: "top" },
        { x: c.x + c.w - pw - 2, y: c.y - ph - 1.2, side: "top" },
        { x: c.x, y: c.y - ph - 1.2, side: "top" },
        { x: c.x + c.w - pw, y: c.y - ph - 1.2, side: "top" },
        { x: c.x - 2, y: c.y - ph - 1.2, side: "top" },
        { x: c.x + (c.w - pw) / 2, y: c.y - ph - 1.2, side: "top" },
      )
      for (const m of sortedMembers) {
        candidates.push({ x: c.x - pw - 3, y: m.y - ph / 2, side: "left" })
      }
      for (const m of sortedMembers) {
        candidates.push({ x: c.x + c.w + 3, y: m.y - ph / 2, side: "right" })
      }
      candidates.push(
        { x: c.x + 2, y: c.y + c.h + 1.2, side: "bottom" },
        { x: c.x + c.w - pw - 2, y: c.y + c.h + 1.2, side: "bottom" },
        { x: c.x, y: c.y + c.h + 1.2, side: "bottom" },
        { x: c.x + c.w - pw, y: c.y + c.h + 1.2, side: "bottom" },
        { x: c.x - 2, y: c.y + c.h + 1.2, side: "bottom" },
        { x: c.x + (c.w - pw) / 2, y: c.y + c.h + 1.2, side: "bottom" },
      )
    }

    const toBox = (cand: { x: number; y: number }): RectBox => ({
      left: cand.x - CLUSTER_CODE_HALF_STROKE,
      top: cand.y - CLUSTER_CODE_HALF_STROKE,
      right: cand.x + pw + CLUSTER_CODE_HALF_STROKE,
      bottom: cand.y + ph + CLUSTER_CODE_HALF_STROKE,
    })

    const fitsInWall = (box: RectBox) =>
      box.left >= wallInner.left &&
      box.right <= wallInner.right &&
      box.top >= wallInner.top &&
      box.bottom <= wallInner.bottom

    const gap = 0.4
    const canPlace = (point: { x: number; y: number }) => {
      const box = toBox(point)
      return fitsInWall(box) && obstacles.every((obs) => !rectsOverlapWithGap(box, obs, gap))
    }
    // 23/12/2026: nhãn phải gần cụm của chính nó hơn mọi cụm khác, nếu không Lễ tân đọc nhầm nhóm
    // (nhãn G11 của ghế 20+21 từng nằm trên ghế 16).
    const reach = (box: RectBox, frame: RectBox) =>
      Math.hypot(
        Math.max(0, frame.left - box.right, box.left - frame.right),
        Math.max(0, frame.top - box.bottom, box.top - frame.bottom),
      )
    const readsAsOwn = (point: { x: number; y: number }) => {
      const box = toBox(point)
      const own = reach(box, frameBounds)
      return own <= CLUSTER_CODE_MAX_REACH && otherOutlines.every((other) => own <= reach(box, other))
    }
    type LabelSpot = (typeof candidates)[number]
    const nearestFirst = (spots: LabelSpot[]) => {
      const from = candidates[0]
      return spots.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))
    }
    // Kẹp giữa hai cụm thì dù gần cụm mình hơn vẫn dễ nhầm (G04 của B11+B12 ngay trên ghế 18–19).
    const clearlyOwn = (point: { x: number; y: number }) => {
      const box = toBox(point)
      const own = reach(box, frameBounds)
      return otherOutlines.every((other) => own + CLUSTER_CODE_OWN_MARGIN <= reach(box, other))
    }
    const slides = nearestFirst(slideAlongFrame(c, pw, ph, 1.5))
    // Vị trí quen thuộc trước; bận thì trượt nhãn dọc theo mép khung của chính cụm.
    let chosen: LabelSpot | undefined =
      candidates.find((spot) => canPlace(spot) && clearlyOwn(spot)) ??
      slides.find((spot) => canPlace(spot) && clearlyOwn(spot)) ??
      candidates.find(canPlace) ??
      slides.find((spot) => canPlace(spot) && readsAsOwn(spot))
    let distant: LabelSpot | undefined
    if (!chosen) {
      obstacles.push(frameBounds)
      const nearby = candidates[0]
      const margin = CLUSTER_CODE_HALF_STROKE + gap + 0.01
      // Axis-aligned clearance changes only at obstacle edges, so test the clear sides of each edge.
      const xs = new Set([
        nearby.x,
        wallInner.left + CLUSTER_CODE_HALF_STROKE,
        ...obstacles.flatMap((box) => [box.left - pw - margin, box.right + margin]),
      ])
      const ys = new Set([
        nearby.y,
        wallInner.top + CLUSTER_CODE_HALF_STROKE,
        ...obstacles.flatMap((box) => [box.top - ph - margin, box.bottom + margin]),
      ])
      let bestDistance = Infinity
      for (const x of xs) {
        for (const y of ys) {
          const distance = (x - nearby.x) ** 2 + (y - nearby.y) ** 2
          if (distance >= bestDistance || !canPlace({ x, y })) continue
          bestDistance = distance
          const side = y + ph <= c.y ? "top" : y >= c.y + c.h ? "bottom" : x + pw <= c.x ? "left" : "right"
          distant = { x, y, side }
        }
      }
      if (distant && readsAsOwn(distant)) chosen = distant
      // Quanh cụm hết chỗ: đè nhãn lên viền khung của chính cụm, vẫn tránh nút nổi, nhãn khác, bàn
      // khác và huy hiệu. Nhãn trôi sang cụm khác còn tệ hơn vì chỉ sai nhóm.
      if (!chosen) {
        const members = new Set(c.memberIds)
        const hard = [
          ...reservedBoxes,
          ...zoneLabelBoxes,
          ...placedLabels,
          ...otherOutlines,
          ...cornerObstacles,
          ...tables.filter((t) => !members.has(t.id)).map((t) => tableRect(t, stretchY)),
        ]
        // Lấn vào ô ít nhất có thể: chạm mép trước, nửa nhãn là tối đa.
        for (const inset of [0, 2, 4, ph / 2]) {
          chosen = nearestFirst(slideAlongFrame(c, pw, ph, -inset)).find((spot) => {
            const box = toBox(spot)
            return fitsInWall(box) && hard.every((obs) => !rectsOverlapWithGap(box, obs))
          })
          if (chosen) break
        }
      }
      chosen ??= distant
    }

    if (chosen) placedLabels.push(toBox(chosen))
    return {
      key: c.key,
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      rx: c.rx,
      pad: c.pad,
      memberIds: c.memberIds,
      code: c.code,
      isBar: c.isBar,
      orientation: c.orientation,
      cornerCuts,
      label: chosen ? { ...chosen, width: pw, height: ph } : null,
    }
  }
}

/** Minimum screen-pixel touch target dimension on floor tables and bar seats (UI-11). */
export const MIN_TABLE_HIT_PX = 44.5

export function computeTableHitBox(t: TableView, minHitSvg: number): { w: number; h: number } {
  if (isRoundBarSeat(t)) {
    const r = Math.max(9, (t.w || 20) / 2)
    const side = Math.max(r * 2 + 10, minHitSvg)
    return { w: side, h: side }
  }
  return {
    w: Math.max(t.w + 16, minHitSvg),
    h: Math.max(t.h + 16, minHitSvg),
  }
}

function distanceToTableVisual(t: TableView, svgX: number, svgY: number): number {
  if (isRoundBarSeat(t)) {
    const r = Math.max(9, (t.w || 20) / 2)
    return Math.max(0, Math.hypot(svgX - t.x, svgY - t.y) - r)
  }
  const dx = Math.max(0, Math.abs(svgX - t.x) - t.w / 2)
  const dy = Math.max(0, Math.abs(svgY - t.y) - t.h / 2)
  return Math.hypot(dx, dy)
}

export function findNearestTableInHitArea(
  tables: TableView[],
  svgX: number,
  svgY: number,
  minHitSvg: number,
  focusZone?: ZoneCode | null,
): TableView | null {
  let best: { table: TableView; dimmed: boolean; edgeDist: number; centerDist: number } | null = null
  for (const t of tables) {
    const hit = computeTableHitBox(t, minHitSvg)
    if (Math.abs(svgX - t.x) > hit.w / 2 || Math.abs(svgY - t.y) > hit.h / 2) continue
    const dimmed = Boolean(focusZone && t.zoneCode !== focusZone)
    const edgeDist = distanceToTableVisual(t, svgX, svgY)
    const centerDist = Math.hypot(svgX - t.x, svgY - t.y)
    if (
      !best ||
      (best.dimmed && !dimmed) ||
      (best.dimmed === dimmed &&
        (edgeDist < best.edgeDist - 1e-6 ||
          (Math.abs(edgeDist - best.edgeDist) <= 1e-6 && centerDist < best.centerDist)))
    ) {
      best = { table: t, dimmed, edgeDist, centerDist }
    }
  }
  return best?.table ?? null
}

/**
 * Phiên 1/2/3: ô bàn chỉ in được MỘT phiên, nên khi Lễ tân đang xem phiên này
 * mà bàn còn có booking ở phiên khác thì ô phải tự báo, bằng **góc gấp** ở góc trên phải (14/12/2026).
 * Áp dụng cả booking còn xa giờ đến (state `reserved`), để không bị ẩn khỏi sơ đồ.
 *
 * Trả về số phiên đến sớm nhất trong các phiên khác đang được giữ; không có thì `null`.
 */
export function otherReservedSession(
  sessions: readonly TableSessionView[] | null | undefined,
  shownSessionNo?: SessionNo | null,
): SessionNo | null {
  return otherReservedSessionView(sessions, shownSessionNo)?.sessionNo ?? null
}

/**
 * Như `otherReservedSession` nhưng trả cả phiên, để góc gấp tô màu theo TRẠNG THÁI của phiên
 * đó (a Hưng chốt 05/12/2026): còn xa giờ đến → xanh "Đã đặt", sắp tới → vàng, tới muộn → đỏ.
 */
export function otherReservedSessionView(
  sessions: readonly TableSessionView[] | null | undefined,
  shownSessionNo?: SessionNo | null,
): TableSessionView | null {
  const reservedStates: readonly TableLiveState[] = [
    "reserved",
    "upcoming",
    "late",
    "late_confirmed",
    "noshow",
    "hold",
    "hold_overdue",
  ]
  const others = (sessions ?? []).filter((s) => s.sessionNo !== shownSessionNo && reservedStates.includes(s.state))
  if (others.length === 0) return null
  const sorted = [...others].sort((l, r) => l.arrivalAt.getTime() - r.arrivalAt.getTime() || l.sessionNo - r.sessionNo)
  return sorted[0] ?? null
}

export { SESSION_NUMBERS }

/**
 * 14/12/2026: các ô phiên hiện trong cửa sổ bàn. Một bàn có tới 5 phiên, đủ 5 ô tròn thì chật cạnh tên
 * bàn trên điện thoại, nên chỉ hiện các phiên đã có khách, thêm ô trống nhỏ nhất kế tiếp để đặt bàn
 * (khi được phép đặt). Bàn chưa có phiên nào thì chỉ còn ô 1.
 */
export function visibleSessionNumbers(
  sessions: readonly Pick<TableSessionView, "sessionNo">[] | null | undefined,
  includeNextFree: boolean,
): SessionNo[] {
  const taken = new Set((sessions ?? []).map((session) => session.sessionNo))
  const nextFree = SESSION_NUMBERS.find((sessionNo) => !taken.has(sessionNo))
  return SESSION_NUMBERS.filter((sessionNo) => taken.has(sessionNo) || (includeNextFree && sessionNo === nextFree))
}

export interface SessionChoice {
  sessionNo: SessionNo
  /** Trạng thái phiên này trên các bàn đang chọn; `null` khi chưa ai giữ. */
  state: TableLiveState | null
  /** Nhãn đọc được cho Lễ tân: "Trống", "Đã đặt", "Tới muộn"… */
  label: string
  /** Không chọn được vì một bàn đang chọn đã có khách ở đúng phiên này. */
  disabled: boolean
}

/**
 * Các nút phiên 1–5 trong form đặt bàn (feedback 04/12/2026; 5 phiên từ 14/12/2026).
 *
 * Một bàn nhận được NHIỀU phiên, nhưng mỗi phiên chỉ một khách: ràng buộc
 * `uq_alloc_one_open_claim (venue, business_date, table, session_no)` ở máy chủ.
 * Nên nút bị tắt khi một bàn đang chọn đã có người ở đúng phiên đó, và nhãn nói
 * ra trạng thái của họ ("Đã đặt", "Tới muộn", "Đã tới") để Lễ tân không phải
 * bấm thử rồi nhận lỗi 409.
 *
 * Chưa chọn bàn nào thì mọi phiên đều chọn được: lúc ấy chưa có gì để chặn.
 * Nhiều bàn thì lấy trạng thái của bàn đầu tiên có người ở phiên ấy — ghép bàn
 * mà một bàn đã kín phiên là cả cụm không đặt được phiên đó.
 */
export function sessionChoices(
  sessionsByTable: readonly (readonly TableSessionView[] | null | undefined)[],
): SessionChoice[] {
  return SESSION_NUMBERS.map((sessionNo) => {
    const taken = sessionsByTable
      .flatMap((sessions) => sessions ?? [])
      .find((session) => session.sessionNo === sessionNo)
    const state = taken?.state ?? null
    return {
      sessionNo,
      state,
      label: state ? STATE_META[state].label : "Trống",
      disabled: state !== null,
    }
  })
}

/**
 * Chốt 05/12/2026 (a Hưng): "Check-in phiên 2 có thể thực hiện tại ô bàn."
 *
 * Trả về lý do KHÔNG cho check-in phiên này, `null` nghĩa là cho.
 *
 * Luật cuối cùng vẫn ở máy chủ: `lockOccupancyConflicts` với `intent: 'USAGE'` chặn khi bàn đã
 * có một phiên đang sử dụng, bất kể số phiên (`uq_alloc_one_active_usage`). Hàm này nói trước
 * điều đó ra màn hình, để Lễ tân không bấm rồi mới nhận lỗi 409.
 */
export function sessionCheckInBlock(
  session: TableSessionView,
  sessions: readonly TableSessionView[] | null | undefined,
): string | null {
  if (session.kind !== "reservation" || session.reservationId === null) return "Chỉ check-in được phiên là booking."
  if (session.state === "seated") return "Phiên này đã có khách trong bàn."
  const seated = (sessions ?? []).find((other) => other.state === "seated")
  if (seated) return `Bàn đang có khách của phiên ${seated.sessionNo}. Một bàn chỉ một phiên đang sử dụng cùng lúc.`
  return null
}
