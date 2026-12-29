/**
 * Đọc số tiền trong câu đề xuất. Chỉ trả về khi chắc: đọc nhầm thì tổng tiền sai mà không ai biết, còn `null` thì trang
 * quản trị ghi "Chưa rõ số tiền" và Kế toán điền.
 */
const MAX_AMOUNT_VND = 100_000_000_000
const MIN_AMOUNT_VND = 1_000
/** Số có dấu chấm nhưng không có đơn vị: từ mức này trở lên mới coi là tiền ("1.500" có thể là số lượng). */
const MIN_BARE_VND = 100_000

const SCALE: Readonly<Record<string, number>> = {
  'tỷ': 1e9, 'tỉ': 1e9, ty: 1e9,
  'triệu': 1e6, trieu: 1e6, tr: 1e6, 'củ': 1e6, cu: 1e6,
  'nghìn': 1e3, nghin: 1e3, 'ngàn': 1e3, ngan: 1e3, k: 1e3,
  'đồng': 1, dong: 1, 'vnđ': 1, vnd: 1, 'đ': 1, d: 1,
}
const UNIT = Object.keys(SCALE).sort((a, b) => b.length - a.length).join('|')
const NUMBER = String.raw`\d+(?:[.,]\d+)*`
const CURRENCY = '(?:đồng|dong|vnđ|vnd|đ|d)(?!\\p{L})'

const CANDIDATE = new RegExp(`(?<![\\p{L}\\p{N}.,])(${NUMBER})(?: *(${UNIT})(?!\\p{L}))?`, 'gu')
const SMALLER_PART = new RegExp(`^ *(${NUMBER}) *(${UNIT})(?!\\p{L})`, 'u')
const HALF = /^ *(?:rưỡi|rưởi|ruoi)(?!\p{L})/u
const TAIL = new RegExp(`^( *)(\\d{1,3})(?![\\d/]|[.,-]\\d)(?: *${CURRENCY})?`, 'u')
const TRAILING_CURRENCY = new RegExp(`^ *${CURRENCY}`, 'u')

/** "5-6 triệu", "5 đến 6 triệu"; không tính số của ngày tháng như "09/01 - 5tr". */
const RANGE_BEFORE = /(?<![\d/.,])\d[\d.,]* *(?:[-–—~/]|đến|den|tới|toi|hoặc|hoac|hay) *$/u
const TIMES_BEFORE = /(?<!\p{L})[x×*] *$/u
const RATE_AFTER = /^ *(?:[x×*](?!\p{L})|\/)/u
const EACH = /(?<!\p{L})mỗi(?!\p{L})/u

const GROUPED = /^[1-9]\d{0,2}(?:(?:\.\d{3})+|(?:,\d{3})+)$/

/** Một con số đi với đơn vị. `null` khi dấu chấm phẩy không nói rõ là phần nghìn hay phần lẻ. */
function valueOf(number: string, scale: number): number | null {
  if (/^\d+$/.test(number)) return Number(number) * scale
  if (GROUPED.test(number)) {
    // "1,250 triệu" có thể là 1,25 triệu hoặc 1 tỷ 250.
    return scale >= 1e6 ? null : Number(number.replace(/[.,]/g, '')) * scale
  }
  if (scale === 1 || !/^\d+[.,]\d+$/.test(number)) return null
  const value = Number(number.replace(',', '.')) * scale
  const rounded = Math.round(value)
  return Math.abs(value - rounded) < 1e-3 ? rounded : null
}

/** Phần sau đơn vị đầu: "1 triệu 500 nghìn", "1tr5", "1 triệu rưỡi". `null` là mơ hồ. */
function readRest(text: string, first: number, firstScale: number): { value: number; end: number } | null {
  let value = first
  let scale = firstScale
  let end = 0
  for (;;) {
    const rest = text.slice(end)
    const part = SMALLER_PART.exec(rest)
    const partScale = part ? SCALE[part[2]!]! : 0
    if (!part || partScale <= 1 || partScale >= scale) break
    const amount = valueOf(part[1]!, partScale)
    if (amount === null || amount >= scale) return null
    value += amount
    scale = partScale
    end += part[0].length
  }
  const rest = text.slice(end)
  const half = scale > 1 ? HALF.exec(rest) : null
  if (half) return { value: value + scale / 2, end: end + half[0].length }
  const tail = scale >= 1e6 ? TAIL.exec(rest) : null
  if (tail) {
    const [whole, gap = '', digits = ''] = tail
    const after = rest.slice(whole.length)
    // "1tr5 tiền loa" rõ, còn "10 triệu 2 loa" thì số 2 là số lượng hay phần lẻ đều có thể.
    const separate = gap ? !/^ *[\p{L}\p{N}]/u.test(after) : !/^[\p{L}\p{N}]/u.test(after)
    if (!separate || digits.length === 2 || value % scale !== 0) return null
    return { value: value + Number(digits) * (scale / 10 ** digits.length), end: end + whole.length }
  }
  const currency = TRAILING_CURRENCY.exec(rest)
  return { value, end: end + (currency?.[0].length ?? 0) }
}

export function parseAmountVnd(source: string): number | null {
  const text = source.normalize('NFC').toLowerCase().replace(/[^\S\n]/gu, ' ')
  const found = new Set<number>()
  CANDIDATE.lastIndex = 0
  for (let match = CANDIDATE.exec(text); match; match = CANDIDATE.exec(text)) {
    const [whole, number = '', unit] = match
    if (!unit) {
      if (!GROUPED.test(number)) continue
      const bare = Number(number.replace(/[.,]/g, ''))
      if (bare < MIN_BARE_VND) continue
      if (isRate(text, match.index, match.index + whole.length)) return null
      found.add(bare)
      continue
    }
    const scale = SCALE[unit]!
    const first = valueOf(number, scale)
    if (first === null) return null
    const start = match.index + whole.length
    const read = readRest(text.slice(start), first, scale)
    if (!read || isRate(text, match.index, start + read.end)) return null
    found.add(read.value)
    CANDIDATE.lastIndex = start + read.end
  }
  if (found.size !== 1 || EACH.test(text)) return null
  const [amount = 0] = found
  return amount >= MIN_AMOUNT_VND && amount <= MAX_AMOUNT_VND ? amount : null
}

/** Khoảng tiền, đơn giá hoặc phép nhân: tổng thật là số khác. */
function isRate(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start)
  return RANGE_BEFORE.test(before) || TIMES_BEFORE.test(before) || RATE_AFTER.test(text.slice(end))
}
