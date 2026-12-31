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

const MAX_GAP_MINUTES = 30

const sameTable = (ipos: Side, app: Side) => ipos.tables.some((table) => app.tables.includes(table))
const ROUNDS: readonly [Pair['kind'], (ipos: Side, app: Side) => boolean][] = [
  ['MATCHED', (ipos, app) => sameTable(ipos, app) && ipos.goodsVnd === app.goodsVnd],
  ['MATCHED_OTHER_TABLE', (ipos, app) => ipos.goodsVnd === app.goodsVnd],
  ['AMOUNT_DIFF', sameTable],
]

interface Candidate { ipos: Side; app: Side; gap: number }

/** iPOS chỉ ghi tới phút, nên giờ của app cũng cắt về phút: 23:15:12 và 23:15:48 là cùng lúc. */
const minuteOf = (side: Side) => Math.floor(side.closedAt.getTime() / 60_000)
const byTime = (left: Side, right: Side) => minuteOf(left) - minuteOf(right) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
const oneAmount = (sides: Iterable<Side>) => new Set([...sides].map((side) => side.goodsVnd)).size === 1

/** Tách các cặp thành từng cụm không chung bill nào với cụm khác. */
function clusters(candidates: readonly Candidate[]): Candidate[][] {
  const links = new Map<Side, Candidate[]>()
  for (const candidate of candidates) {
    for (const side of [candidate.ipos, candidate.app]) {
      const list = links.get(side)
      if (list) list.push(candidate)
      else links.set(side, [candidate])
    }
  }
  const seen = new Set<Side>()
  const result: Candidate[][] = []
  for (const start of links.keys()) {
    if (seen.has(start)) continue
    seen.add(start)
    const queue = [start]
    const members = new Set<Candidate>()
    for (let side = queue.pop(); side; side = queue.pop()) {
      for (const candidate of links.get(side)!) {
        members.add(candidate)
        for (const next of [candidate.ipos, candidate.app]) {
          if (seen.has(next)) continue
          seen.add(next)
          queue.push(next)
        }
      }
    }
    result.push([...members])
  }
  return result
}

type Couple = [ipos: Side, app: Side]

/** Hai bên có số bill bằng nhau, cùng một số tiền và xếp theo giờ thì ghép hết được: ghép kiểu nào cũng không sót bill nào. */
function pairAll(cluster: readonly Candidate[]): Couple[] | null {
  const ipos = [...new Set(cluster.map((candidate) => candidate.ipos))].sort(byTime)
  const app = [...new Set(cluster.map((candidate) => candidate.app))].sort(byTime)
  if (ipos.length !== app.length || !oneAmount(ipos) || !oneAmount(app)) return null
  const allowed = new Map<Side, Set<Side>>()
  for (const candidate of cluster) allowed.set(candidate.ipos, (allowed.get(candidate.ipos) ?? new Set()).add(candidate.app))
  return ipos.every((bill, index) => allowed.get(bill)!.has(app[index]!)) ? ipos.map((bill, index) => [bill, app[index]!]) : null
}

/**
 * `twins` là các bill giống hệt nhau (cùng phút, bàn, tiền) đang tranh nhau. Bên kia đủ bill thì mỗi bill nhận một bill gần giờ nhất,
 * miễn là không giành bill gần với bill khác hơn. Không chắc thì trả `null` để người xem quyết.
 */
function pairTwins(twins: readonly Side[], from: 'ipos' | 'app', candidates: readonly Candidate[]): Side[] | null {
  const to = from === 'ipos' ? 'app' : 'ipos'
  const first = twins[0]!
  const alike = (side: Side) => minuteOf(side) === minuteOf(first) && side.goodsVnd === first.goodsVnd
    && [...side.tables].sort().join() === [...first.tables].sort().join()
  if (!twins.every(alike)) return null
  const options = candidates.filter((candidate) => candidate[from] === first).sort((left, right) => left.gap - right.gap || byTime(left[to], right[to]))
  const chosen = options.slice(0, twins.length)
  if (chosen.length < twins.length || options[twins.length]?.gap === chosen.at(-1)!.gap) return null
  if (!oneAmount(chosen.map((option) => option[to]))) return null
  const wantedElsewhere = chosen.some((option) => candidates.some((other) =>
    other[to] === option[to] && !twins.includes(other[from]) && other.gap <= option.gap))
  return wantedElsewhere ? null : chosen.map((option) => option[to])
}

export function matchNight(ipos: readonly Side[], app: readonly Side[]): NightMatch {
  const zero = { ipos: ipos.filter((bill) => bill.totalVnd === 0), app: app.filter((bill) => bill.goodsVnd === 0) }
  const leftIpos = new Set(ipos.filter((bill) => bill.totalVnd !== 0))
  const leftApp = new Set(app.filter((bill) => bill.goodsVnd !== 0))
  const ambiguous = new Set<Side>()
  const pairs: Pair[] = []

  for (const [kind, accepts] of ROUNDS) {
    const take = (couples: readonly Couple[]) => {
      for (const [left, right] of couples) {
        pairs.push({ ipos: left, app: right, kind, methodDiffers: left.method !== right.method })
        leftIpos.delete(left)
        leftApp.delete(right)
      }
    }
    const all: Candidate[] = []
    for (const left of leftIpos) {
      for (const right of leftApp) {
        const gap = Math.abs(minuteOf(left) - minuteOf(right))
        if (gap <= MAX_GAP_MINUTES && !ambiguous.has(left) && !ambiguous.has(right) && accepts(left, right)) all.push({ ipos: left, app: right, gap })
      }
    }
    const waiting = clusters(all)
    for (let cluster = waiting.pop(); cluster; cluster = waiting.pop()) {
      const everything = pairAll(cluster)
      if (everything) {
        take(everything)
        continue
      }
      // Không ghép hết được thì đi từ cặp gần giờ nhất.
      const nearest = cluster.reduce((least, candidate) => Math.min(least, candidate.gap), Infinity)
      const tied = clusters(cluster.filter((candidate) => candidate.gap === nearest))[0]!
      const iposTied = [...new Set(tied.map((candidate) => candidate.ipos))].sort(byTime)
      const appTied = [...new Set(tied.map((candidate) => candidate.app))].sort(byTime)
      const apps = iposTied.length >= appTied.length ? pairTwins(iposTied, 'ipos', cluster) : null
      const iposes = apps ? null : pairTwins(appTied, 'app', cluster)
      const couples = pairAll(tied) ?? apps?.map((bill, index): Couple => [iposTied[index]!, bill])
        ?? iposes?.map((bill, index): Couple => [bill, appTied[index]!])
      if (couples) take(couples)
      else for (const bill of [...iposTied, ...appTied]) ambiguous.add(bill)
      const done = new Set<Side>(couples ? couples.flat() : [...iposTied, ...appTied])
      waiting.push(...clusters(cluster.filter((candidate) => !done.has(candidate.ipos) && !done.has(candidate.app))))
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
