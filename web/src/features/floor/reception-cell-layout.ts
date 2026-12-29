/**
 * Feedback 05/12/2026 (a Lương Tuấn Hưng) — chữ trong ô bàn khu A/B/C của Lễ tân phải đúng như mẫu:
 *
 *   ┌─────────────────┐
 *   │④               │   góc trên trái: số khách · góc trên phải: số lượt
 *   │   B3 - Hưng     │   dòng 1: mã bàn - tên khách (một dòng)
 *   │ ⊟ 21:30 ✆257    │   dòng 2: đồng hồ + giờ đến, điện thoại + 3 số cuối SĐT
 *   │O             🎂│   góc dưới: chữ O/N trái, ⭐📌🎂 phải
 *   └─────────────────┘
 *
 * Không bao giờ ghi tên trạng thái ("Đến muộn", "Sắp tới", "giữ", "quá hạn", "sơ cua"...) — trạng
 * thái đã nằm ở màu và kiểu viền ô.
 *
 * Bố cục "Option B" (NA-50) tách mã bàn / tên / giờ thành 2–3 dòng chữ 12,3 và cắt tên rất sớm; a
 * Hưng không duyệt bố cục đó cho Lễ tân. Ở đây giữ đúng hai dòng của mẫu, cỡ chữ lớn dần theo ô
 * (ô khu B/C to hơn ~20% từ migration 0055) và luôn nằm giữa các huy hiệu góc, không chạm chúng.
 */
import { LARGE_CELLS } from "@/domain/venue-layout"
import {
  LARGE_CELL_MIN_WIDTH,
  type RectBox,
  estimateSvgTextWidth,
  shiftCellLayout,
  fitSvgTextToWidth,
  normalizeGuestDisplay,
  type RegularCellLabelLayout,
} from "./floor-visual-rules"

/** Cỡ chữ của mẫu trên ô 46 x 34 (bố cục trước NA-50). */
const BASE_TITLE_FONT = 8.2
const BASE_SUB_FONT = 7.1
const BASE_CODE_ONLY_FONT = 11
/** Ô to hơn thì chữ to theo, nhưng không quá mức này để vẫn đủ chỗ cho tên. */
const MAX_TITLE_FONT = 9.2
const MAX_SUB_FONT = 8
const TITLE_LETTER_SPACING = -0.4
const SUB_LETTER_SPACING = -0.3
const CLOCK_W = 4.8
const CLOCK_GAP = 1.6
/** Biểu tượng điện thoại trước đuôi số: rộng bằng đồng hồ, cách giờ một khoảng như dấu cách. */
const PHONE_W = 5.4
const PHONE_GAP = 1.2
const PHONE_SEP = 2.6
/** Lề trong của chữ so với viền ô (đã tính nửa nét viền). */
const SIDE_PADDING = 1.9
/** Ép chữ ngang tối đa 14% trước khi cắt tên (vẫn đọc rõ). */
const MIN_SQUEEZE = 0.86
/** Mã weight 900 rộng hơn weight 700 chừng này (Roboto Black). */
const HIGHLIGHT_CODE_EXTRA = 0.06
/** Ô trống không giờ: mã bàn nổi bật to thêm (tối đa 15%). */
const HIGHLIGHT_EMPTY_CODE_SCALE = 1.12

function scaleFor(w: number, h: number): number {
  return Math.max(1, Math.min(w / 46, h / 34))
}

function round(value: number): number {
  return Number(value.toFixed(2))
}

/** Tên dài thì cắt dần (giữ đầu tên) và thêm "…", tới khi vừa bề rộng. */
function fitTitle(
  code: string,
  names: string[],
  fontSize: number,
  maxWidth: number,
  extra = 0,
  separator = " - ",
): string {
  const fits = (text: string) =>
    (estimateSvgTextWidth(text, fontSize, TITLE_LETTER_SPACING, 700) + extra) * MIN_SQUEEZE <= maxWidth
  for (const name of names) {
    if (!name) continue
    const text = `${code}${separator}${name}`
    if (fits(text)) return text
  }
  const shortest = Array.from(names[names.length - 1] ?? "")
  for (let keep = shortest.length - 1; keep >= 1; keep -= 1) {
    const text = `${code}${separator}${shortest.slice(0, keep).join("").trimEnd()}…`
    if (fits(text)) return text
  }
  return code
}

export function resolveReceptionCellLayout(params: {
  table: { code: string; w: number; h: number }
  strokeWidth: number
  /** Khách của ô; null khi ô trống / sơ cua / ngưng phục vụ. */
  claim?: { displayName?: string | null; honorific?: "MR" | "MS" | null } | null
  /** Dòng 2: giờ đến. Không bao giờ là tên trạng thái. */
  subText: string
  /**
   * 3 chữ số cuối SĐT (đã kiểm tra, xem `cellPhoneDigits`), vẽ sau giờ với biểu tượng điện thoại.
   * Ô hẹp không đủ chỗ cho biểu tượng thì ghép vào dòng 2 dạng "•785" như trước.
   */
  phoneDigits?: string
  /** Có vẽ đồng hồ trước giờ không (khi dòng 2 bắt đầu bằng giờ). */
  timeIcon: boolean
  /** Không có quyền xem tên khách: dòng 1 chỉ ghi mã bàn. */
  suppressGuestName: boolean
  /** Khung huy hiệu/icon ở bốn góc (toạ độ quanh tâm ô). Chỉ ô lớn dùng để né. */
  obstacles?: readonly RectBox[]
  /** Ô lớn của MID9/Blank: chữ to hơn, né icon góc. */
  large?: boolean
  /**
   * Bàn nổi bật (MID9 B10): mã vẽ weight 900 nên rộng hơn ~6%; dòng tên chừa chỗ đó. Ô trống không giờ thì
   * mã to thêm 12%. Bàn khác không truyền thì bố cục y như cũ.
   */
  highlight?: boolean
  /**
   * 29/12/2026: bề rộng dải bong bóng ghi chú bên phải ô (`noteBubbleBox`). Chữ dồn vào phần còn lại:
   * tên bàn và tên khách cách nhau một dấu cách ("A3 Tùng"), đuôi số bỏ đi khi không đủ chỗ (xem trong cửa sổ bàn).
   */
  noteStrip?: number
  /** Nội bộ: đang xếp chữ trong ô đã thu hẹp vì ghi chú. */
  narrowed?: boolean
}): RegularCellLabelLayout {
  if (params.noteStrip) {
    const { noteStrip, table: cell, obstacles, ...rest } = params
    const dx = noteStrip / 2
    const layout = resolveReceptionCellLayout({
      ...rest,
      table: { ...cell, w: cell.w - noteStrip },
      obstacles: obstacles?.map((o) => ({ ...o, left: o.left + dx, right: o.right + dx })),
      narrowed: true,
    })
    return shiftCellLayout(layout, -dx)
  }
  if (params.large ?? LARGE_CELLS) return resolveLargeCellLayout(params)
  const { table, strokeWidth, claim, timeIcon, suppressGuestName } = params
  const phoneDigits = params.phoneDigits ?? ""
  const hasSub = Boolean(params.subText || phoneDigits)
  const k = scaleFor(table.w, table.h)
  const titleFont = round(Math.min(MAX_TITLE_FONT, BASE_TITLE_FONT * k))
  const subFont = round(Math.min(MAX_SUB_FONT, BASE_SUB_FONT * k))
  const maxWidth = round(table.w - strokeWidth - SIDE_PADDING * 2)

  // Hai dòng đặt cân giữa ô: trên ô 34 cao đúng vị trí của mẫu (-0,9 và 6,3).
  const titleY = round(-0.9 - (table.h - 34) * 0.1)
  const subY = round(titleY + titleFont * 0.88)

  const est = (s: string) => (s ? estimateSvgTextWidth(s, subFont, SUB_LETTER_SPACING, 600) : 0)

  /** Giờ + biểu tượng điện thoại + đuôi số, khi vừa ô (chưa ép chữ). */
  const subLineWithPhone = (): RegularCellLabelLayout["subLine"] | null => {
    const time = params.subText
    const timeW = est(time)
    const phoneW = est(phoneDigits)
    const phoneBlock = PHONE_W + PHONE_GAP + phoneW
    const bare = (time ? timeW + PHONE_SEP : 0) + phoneBlock
    if (bare > maxWidth) return null
    const withIcon = Boolean(time) && timeIcon && bare + CLOCK_W + CLOCK_GAP <= maxWidth
    const total = bare + (withIcon ? CLOCK_W + CLOCK_GAP : 0)
    const start = -total / 2
    const timeLeft = start + (withIcon ? CLOCK_W + CLOCK_GAP : 0)
    const phoneLeft = time ? timeLeft + timeW + PHONE_SEP : start
    const iconY = round(subY - subFont * 0.34)
    return {
      text: time,
      x: round(timeLeft + timeW / 2),
      y: subY,
      fontSize: subFont,
      letterSpacing: SUB_LETTER_SPACING,
      fontWeight: 600,
      maxWidth: round(timeW),
      showTimeIcon: withIcon,
      iconX: round(start + CLOCK_W / 2),
      iconY,
      fit: {},
      phone: {
        text: phoneDigits,
        x: round(phoneLeft + PHONE_W + PHONE_GAP + phoneW / 2),
        iconX: round(phoneLeft + PHONE_W / 2),
        iconY,
      },
    }
  }

  const subLine = (): RegularCellLabelLayout["subLine"] => {
    if (phoneDigits) {
      const split = subLineWithPhone()
      if (split) return split
    }
    // Không có đuôi số, hoặc ô hẹp quá cho biểu tượng: một dòng chữ, đuôi số dạng "•785".
    const withDigits = phoneDigits
      ? params.subText
        ? `${params.subText} •${phoneDigits}`
        : `•${phoneDigits}`
      : params.subText
    const dropDigits = params.narrowed && Boolean(params.subText) && est(withDigits) * 0.85 > maxWidth
    const subText = dropDigits ? params.subText : withDigits
    if (!subText) return undefined
    const textW = estimateSvgTextWidth(subText, subFont, SUB_LETTER_SPACING, 600)
    const withIcon = timeIcon && textW * 0.88 + CLOCK_GAP + CLOCK_W <= maxWidth
    const total = withIcon ? CLOCK_W + CLOCK_GAP + textW : textW
    const start = -total / 2
    const textCenter = withIcon ? start + CLOCK_W + CLOCK_GAP + textW / 2 : 0
    const textMax = withIcon ? maxWidth - CLOCK_W - CLOCK_GAP : maxWidth
    return {
      text: subText,
      x: round(textCenter),
      y: subY,
      fontSize: subFont,
      letterSpacing: SUB_LETTER_SPACING,
      fontWeight: 600,
      maxWidth: round(textMax),
      showTimeIcon: withIcon,
      iconX: round(start + CLOCK_W / 2),
      iconY: round(subY - subFont * 0.34),
      fit: fitSvgTextToWidth(subText, subFont, textMax, SUB_LETTER_SPACING, 600, 0.85),
    }
  }

  if (!claim || suppressGuestName) {
    const font = hasSub ? titleFont : round(BASE_CODE_ONLY_FONT * Math.min(k, 1.1))
    const y = hasSub ? titleY : round(font * 0.36)
    return {
      mode: "code_only",
      primaryLine: {
        text: table.code,
        x: 0,
        y,
        fontSize: font,
        letterSpacing: TITLE_LETTER_SPACING,
        fontWeight: 700,
        maxWidth,
        fit: fitSvgTextToWidth(table.code, font, maxWidth, TITLE_LETTER_SPACING, 700),
      },
      subLine: subLine(),
    }
  }

  const guest = normalizeGuestDisplay(claim.displayName, claim.honorific)
  const separator = params.narrowed ? " " : undefined
  const title = fitTitle(table.code, [guest.full, guest.rawName], titleFont, maxWidth, 0, separator)
  return {
    mode: "single",
    primaryLine: {
      text: title,
      x: 0,
      y: hasSub ? titleY : round(titleFont * 0.36),
      fontSize: titleFont,
      letterSpacing: TITLE_LETTER_SPACING,
      fontWeight: 700,
      maxWidth,
      fit: fitSvgTextToWidth(title, titleFont, maxWidth, TITLE_LETTER_SPACING, 700, MIN_SQUEEZE),
    },
    subLine: subLine(),
  }
}

/**
 * 15/12/2026 — các ô cùng cỡ của một khách (D3 + D2, N3 + N4…) né chung một bộ icon. Chỉ một ô mang huy
 * hiệu, nên tính riêng từng ô thì hai ô cạnh nhau ra hai cỡ chữ khác nhau, trông lệch.
 */
export function sharedGroupObstacles(
  tables: readonly { id: number; w: number; h: number }[],
  claimTableIds: (id: number) => readonly number[] | undefined,
  obstaclesOf: (id: number) => readonly RectBox[],
): Map<number, RectBox[]> {
  const byId = new Map(tables.map((t) => [t.id, t]))
  const out = new Map<number, RectBox[]>()
  for (const t of tables) {
    const members = claimTableIds(t.id)
    if (!members || members.length < 2) continue
    const sameSize = members.filter((id) => byId.get(id)?.w === t.w && byId.get(id)?.h === t.h)
    if (sameSize.length < 2) continue
    out.set(t.id, sameSize.flatMap((id) => [...obstaclesOf(id)]))
  }
  return out
}

/**
 * Cỡ chữ ô lớn: [ô rộng ≥ 80, ô hẹp]. 15/12/2026: MỌI ô rộng cùng một cỡ (B10 cao 56 cũng như dải ghế
 * cao 30). Tên dài thì ép nhẹ bề ngang trước; chỉ tên quá dài mới nhỏ dần về `LARGE_TITLE_FLOOR` rồi cắt.
 */
const LARGE_TITLE_FONT = [9, 8.2] as const
/** 8,2 đơn vị trên sơ đồ đã căng ra vẫn bằng cỡ chữ trên màn hình trước 15/12/2026. */
const LARGE_TITLE_FLOOR = 8.2
const LARGE_SUB_FONT = [8, 7.1] as const
const LARGE_SUB_FLOOR = 7.1
const LARGE_CODE_FONT = [12, 12] as const
/** Phần cao của chữ hoa/chữ số so với cỡ chữ. */
const CAP = 0.74

/** Các cỡ chữ từ to xuống nhỏ, bước 0,4, luôn gồm cỡ nhỏ nhất. */
function fontSteps(max: number, min: number): number[] {
  const out: number[] = []
  for (let f = max; f > min; f -= 0.4) out.push(round(f))
  out.push(Math.min(max, min))
  return out
}

/**
 * 15/12/2026 — ô lớn của MID9/Blank: icon góc to gần gấp đôi nên có thể ngang hàng với chữ. Mỗi dòng
 * lấy khoảng trống thật giữa các icon cùng độ cao và LUÔN đứng giữa ô, cùng một cỡ chữ. Tên dài thì ép
 * nhẹ bề ngang (tối đa 14%), rồi mới nhỏ chữ; cỡ nhỏ nhất vẫn vướng mới nhích khỏi giữa, cuối cùng cắt tên.
 */
function resolveLargeCellLayout(
  params: Parameters<typeof resolveReceptionCellLayout>[0],
): RegularCellLabelLayout {
  const { table, strokeWidth, claim, timeIcon, suppressGuestName, subText, obstacles = [] } = params
  const phoneDigits = params.phoneDigits ?? ""
  const hasSub = Boolean(subText || phoneDigits)
  const size = table.w >= LARGE_CELL_MIN_WIDTH ? 0 : 1
  const titleMax = round(Math.min(LARGE_TITLE_FONT[size], (table.h - 7) * 0.56))
  const subMax = round(Math.min(LARGE_SUB_FONT[size], titleMax * 0.9))
  const half = table.w / 2 - strokeWidth / 2 - SIDE_PADDING
  const extraAt = (font: number) =>
    params.highlight ? estimateSvgTextWidth(table.code, font, TITLE_LETTER_SPACING, 700) * HIGHLIGHT_CODE_EXTRA : 0

  // Hai dòng cân đúng giữa ô theo chiều dọc, ô nào cũng vậy; icon góc lòi ra ngoài mép bàn để nhường chỗ.
  // Khe giữa hai dòng đủ cho chân chữ g, y của dòng tên.
  const lineStep = subMax * CAP + titleMax * 0.27
  const balancedY = titleMax * CAP - (titleMax * CAP + lineStep) / 2
  const titleY = hasSub ? round(balancedY) : round(titleMax * 0.36)
  const subY = round(titleY + lineStep)

  const spanAt = (top: number, bottom: number) => {
    let left = -half
    let right = half
    for (const o of obstacles) {
      if (bottom <= o.top || top >= o.bottom) continue
      if ((o.left + o.right) / 2 < 0) left = Math.max(left, o.right)
      else right = Math.min(right, o.left)
    }
    return right - left > 8 ? { left, right, width: right - left } : { left: -half, right: half, width: half * 2 }
  }
  /** Phần đối xứng quanh giữa ô của khoảng trống: chữ vừa trong này thì đứng đúng giữa. */
  const centered = (span: { left: number; right: number }) => {
    const m = Math.max(0, Math.min(-span.left, span.right))
    return { left: -m, right: m, width: m * 2 }
  }
  /** Tâm dòng chữ rộng `w`: giữa ô nếu vừa, không thì vừa đủ lệch để né icon. */
  const centerIn = (span: { left: number; right: number }, w: number) => {
    const lo = span.left + w / 2
    const hi = span.right - w / 2
    return round(lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, 0)))
  }

  /** Dòng giờ đứng giữa ô; chỉ nhích khi nhiều icon góc dưới không còn chỗ. */
  const subLine = (): RegularCellLabelLayout["subLine"] => {
    if (!hasSub) return undefined
    const free = spanAt(subY - subMax * CAP, subY + 0.5)
    const steps = fontSteps(subMax, LARGE_SUB_FLOOR)
    const est = (s: string, f: number) => (s ? estimateSvgTextWidth(s, f, SUB_LETTER_SPACING, 600) : 0)
    // Đủ đồng hồ trước, nhưng không đổi chữ giờ nhỏ quá 85% để giữ nó; rồi bỏ đồng hồ; cuối cùng bỏ biểu tượng điện thoại.
    const clockChoices = timeIcon && subText ? [true, false] : [false]
    for (const [span, clock] of [centered(free), free].flatMap((s) => clockChoices.map((c) => [s, c] as const))) {
      for (const f of steps) {
        const s = round(f / BASE_SUB_FONT)
        const timeW = est(subText, f)
        const phoneW = est(phoneDigits, f)
        const clockW = clock ? (CLOCK_W + CLOCK_GAP) * s : 0
        const phoneBlock = phoneDigits ? (PHONE_W + PHONE_GAP) * s + phoneW : 0
        const sep = phoneDigits && subText ? PHONE_SEP * s : 0
        const total = clockW + timeW + sep + phoneBlock
        if (total > span.width || (clock && f < subMax * 0.85)) continue
        const start = centerIn(span, total) - total / 2
        const phoneLeft = start + clockW + timeW + sep
        const iconY = round(subY - f * 0.34)
        return {
          text: subText,
          x: round(start + clockW + timeW / 2),
          y: subY,
          fontSize: f,
          letterSpacing: SUB_LETTER_SPACING,
          fontWeight: 600,
          maxWidth: round(timeW),
          showTimeIcon: clock,
          iconX: round(start + (CLOCK_W * s) / 2),
          iconY,
          iconScale: s,
          fit: {},
          ...(phoneDigits
            ? {
                phone: {
                  text: phoneDigits,
                  x: round(phoneLeft + (PHONE_W + PHONE_GAP) * s + phoneW / 2),
                  iconX: round(phoneLeft + (PHONE_W * s) / 2),
                  iconY,
                },
              }
            : {}),
        }
      }
    }
    const span = free
    const f = LARGE_SUB_FLOOR
    const withDigits = phoneDigits ? `${subText} •${phoneDigits}`.trim() : subText
    const dropDigits = params.narrowed && Boolean(subText) && est(withDigits, f) * 0.85 > span.width
    const text = dropDigits ? subText : withDigits
    return {
      text,
      x: centerIn(span, Math.min(span.width, est(text, f))),
      y: subY,
      fontSize: f,
      letterSpacing: SUB_LETTER_SPACING,
      fontWeight: 600,
      maxWidth: round(span.width),
      showTimeIcon: false,
      iconX: 0,
      iconY: round(subY - f * 0.34),
      fit: fitSvgTextToWidth(text, f, span.width, SUB_LETTER_SPACING, 600, 0.85),
    }
  }

  const title = (text: string, font: number, y: number, span: { left: number; right: number; width: number }) => {
    const extra = extraAt(font)
    return {
      text,
      x: centerIn(span, Math.min(span.width, estimateSvgTextWidth(text, font, TITLE_LETTER_SPACING, 700) + extra)),
      y,
      fontSize: font,
      letterSpacing: TITLE_LETTER_SPACING,
      fontWeight: 700,
      maxWidth: round(span.width),
      fit: fitSvgTextToWidth(text, font, span.width - extra, TITLE_LETTER_SPACING, 700, MIN_SQUEEZE),
    }
  }

  if (!claim || suppressGuestName) {
    const plainFont = hasSub ? titleMax : round(Math.min(LARGE_CODE_FONT[size], table.h * 0.54))
    const font = params.highlight && !hasSub ? round(plainFont * HIGHLIGHT_EMPTY_CODE_SCALE) : plainFont
    const y = hasSub ? titleY : round(font * 0.36)
    const primaryLine = title(table.code, font, y, spanAt(y - font * CAP, y))
    return { mode: "code_only", primaryLine, subLine: subLine() }
  }

  const guest = normalizeGuestDisplay(claim.displayName, claim.honorific)
  // Chữ đầu dòng là mã bàn (không dấu) nên cao đúng bằng chữ hoa; huy hiệu bên trái lại bo tròn, cho
  // phép sát thêm 1. Cuối dòng là tên có dấu (ế, ỹ) nên chừa cao hơn.
  const titleSpan = (f: number) => {
    const left = spanAt(titleY - f * CAP + 1, titleY + f * 0.2).left
    const right = spanAt(titleY - f * 0.9, titleY + f * 0.2).right
    return { left, right, width: right - left }
  }
  const floor = Math.min(titleMax, LARGE_TITLE_FLOOR)
  const separator = params.narrowed ? " " : " - "
  const full = guest.full ? `${table.code}${separator}${guest.full}` : table.code
  const fullWidth = (f: number) => estimateSvgTextWidth(full, f, TITLE_LETTER_SPACING, 700) + extraAt(f)
  const steps = fontSteps(titleMax, floor)
  const centeredFont = steps.find((f) => fullWidth(f) * MIN_SQUEEZE <= centered(titleSpan(f)).width)
  const font = centeredFont ?? steps.find((f) => fullWidth(f) <= titleSpan(f).width) ?? floor
  const span = centeredFont === undefined ? titleSpan(font) : centered(titleSpan(font))
  const text = fitTitle(table.code, [guest.full, guest.rawName], font, span.width, extraAt(font), separator)
  const primaryLine = title(text, font, titleY, span)
  return { mode: "single", primaryLine, subLine: subLine() }
}
