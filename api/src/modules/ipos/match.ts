/**
 * Gợi ý cặp bill giữa iPOS và app trong một đêm. Hai bên không có mã chung, nên chỉ dựa vào bàn, tiền món và giờ trả.
 *
 * Tiền món là tiền trước giảm giá, phí và VAT, con số duy nhất có cùng nghĩa ở cả hai bên. Hàm thuần, không đụng database.
 */
export interface Side {
  id: string
  /** Đã qua `tableKey`; bàn không đổi được là mảng rỗng. */
  tables: string[]
  closedAt: Date
  goodsVnd: number
  totalVnd: number
  method: string | null
}
export interface Pair { ipos: Side; app: Side; kind: 'MATCHED' | 'MATCHED_OTHER_TABLE' | 'AMOUNT_DIFF'; methodDiffers: boolean }
export interface NightMatch {
  pairs: Pair[]
  iposOnly: Side[]
  appOnly: Side[]
  /** Bill có từ hai ứng viên ngang nhau. Vẫn nằm trong `iposOnly`, `appOnly`. */
  ambiguousIds: string[]
  zero: { ipos: Side[]; app: Side[] }
}
export type NightStatus = 'MATCHED' | 'DIFFERENT' | 'NO_APP_BILLS' | 'NO_IPOS_FILE'

const MAX_GAP_MS = 30 * 60_000

const sameTable = (ipos: Side, app: Side) => ipos.tables.some((table) => app.tables.includes(table))
const ROUNDS: readonly [Pair['kind'], (ipos: Side, app: Side) => boolean][] = [
  ['MATCHED', (ipos, app) => sameTable(ipos, app) && ipos.goodsVnd === app.goodsVnd],
  ['MATCHED_OTHER_TABLE', (ipos, app) => ipos.goodsVnd === app.goodsVnd],
  ['AMOUNT_DIFF', sameTable],
]

interface Candidate { ipos: Side; app: Side; gap: number }

/** Các cặp dính nhau qua một bill chung, trong số các cặp có cùng khoảng cách giờ. */
function cluster(ties: Candidate[]): { ipos: Set<Side>; app: Set<Side>; size: number } {
  const ipos = new Set([ties[0]!.ipos])
  const app = new Set([ties[0]!.app])
  for (let grew = true; grew;) {
    grew = false
    for (const tie of ties) {
      if (ipos.has(tie.ipos) === app.has(tie.app)) continue
      ipos.add(tie.ipos)
      app.add(tie.app)
      grew = true
    }
  }
  return { ipos, app, size: ties.filter((tie) => ipos.has(tie.ipos)).length }
}

const byId = (left: Side, right: Side) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
const oneAmount = (sides: Set<Side>) => new Set([...sides].map((side) => side.goodsVnd)).size === 1

export function matchNight(ipos: readonly Side[], app: readonly Side[]): NightMatch {
  const zero = { ipos: ipos.filter((bill) => bill.totalVnd === 0), app: app.filter((bill) => bill.goodsVnd === 0) }
  const leftIpos = new Set(ipos.filter((bill) => bill.totalVnd !== 0))
  const leftApp = new Set(app.filter((bill) => bill.goodsVnd !== 0))
  const ambiguous = new Set<Side>()
  const pairs: Pair[] = []

  for (const [kind, accepts] of ROUNDS) {
    let candidates: Candidate[] = []
    for (const left of leftIpos) {
      for (const right of leftApp) {
        const gap = Math.abs(left.closedAt.getTime() - right.closedAt.getTime())
        if (gap <= MAX_GAP_MS && !ambiguous.has(left) && !ambiguous.has(right) && accepts(left, right)) candidates.push({ ipos: left, app: right, gap })
      }
    }
    while (candidates.length) {
      const nearest = candidates.reduce((least, candidate) => Math.min(least, candidate.gap), Infinity)
      const group = cluster(candidates.filter((candidate) => candidate.gap === nearest))
      // Ghép kiểu nào cũng ra cùng kết quả thì mới ghép; còn lại để người xem quyết.
      const interchangeable = group.ipos.size === group.app.size && group.size === group.ipos.size * group.app.size
        && oneAmount(group.ipos) && oneAmount(group.app)
      if (interchangeable) {
        const rights = [...group.app].sort(byId)
        for (const [index, left] of [...group.ipos].sort(byId).entries()) {
          const right = rights[index]!
          pairs.push({ ipos: left, app: right, kind, methodDiffers: left.method !== right.method })
          leftIpos.delete(left)
          leftApp.delete(right)
        }
      } else {
        for (const bill of [...group.ipos, ...group.app]) ambiguous.add(bill)
      }
      candidates = candidates.filter((candidate) => !group.ipos.has(candidate.ipos) && !group.app.has(candidate.app))
    }
  }
  return { pairs, iposOnly: [...leftIpos], appOnly: [...leftApp], ambiguousIds: [...ambiguous].map((bill) => bill.id), zero }
}

/** `covered`: đêm nằm trong khoảng ngày của ít nhất một lần nhập còn hiệu lực. */
export function nightStatus(match: NightMatch, covered: boolean): NightStatus {
  if (!covered) return 'NO_IPOS_FILE'
  if (!match.appOnly.length && !match.pairs.length && !match.zero.app.length) return 'NO_APP_BILLS'
  return match.iposOnly.length || match.appOnly.length || match.pairs.some((pair) => pair.kind === 'AMOUNT_DIFF') ? 'DIFFERENT' : 'MATCHED'
}
