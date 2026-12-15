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
import {
  estimateSvgTextWidth,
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

function scaleFor(w: number, h: number): number {
  return Math.max(1, Math.min(w / 46, h / 34))
}

function round(value: number): number {
  return Number(value.toFixed(2))
}

/** Tên dài thì cắt dần (giữ đầu tên) và thêm "…", tới khi vừa bề rộng. */
function fitTitle(code: string, names: string[], fontSize: number, maxWidth: number): string {
  const fits = (text: string) =>
    estimateSvgTextWidth(text, fontSize, TITLE_LETTER_SPACING, 700) * MIN_SQUEEZE <= maxWidth
  for (const name of names) {
    if (!name) continue
    const text = `${code} - ${name}`
    if (fits(text)) return text
  }
  const shortest = Array.from(names[names.length - 1] ?? "")
  for (let keep = shortest.length - 1; keep >= 1; keep -= 1) {
    const text = `${code} - ${shortest.slice(0, keep).join("").trimEnd()}…`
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
}): RegularCellLabelLayout {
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
    const subText = phoneDigits
      ? params.subText
        ? `${params.subText} •${phoneDigits}`
        : `•${phoneDigits}`
      : params.subText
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
  const title = fitTitle(table.code, [guest.full, guest.rawName], titleFont, maxWidth)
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
