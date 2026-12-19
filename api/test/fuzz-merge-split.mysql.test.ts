/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions, no-useless-assignment */
/**
 * 19/12/2026 — thử ngẫu nhiên có hạt giống cho ghép / tách bàn: nhiều "buổi tối", mỗi buổi là một chuỗi thao tác
 * Lễ tân qua API thật, sau mỗi bước kiểm database và sơ đồ còn khớp nhau. Không chạy cùng bộ test thường.
 *
 * Chạy: RUN_FUZZ=1 RUN_MYSQL_INTEGRATION=1 DB_NAME=gam21_platform_module4_test (XOÁ dữ liệu của DB test đó).
 * FUZZ_SEED, FUZZ_SEEDS, FUZZ_STEPS: chạy lại đúng một buổi; FUZZ_PAR=3: ba thao tác cùng lúc; FUZZ_OUT: nơi ghi kết quả.
 */
import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  login,
  resetFixture,
  tableId,
} from './support/integration-fixture.js'

const on = process.env.RUN_FUZZ === '1'
const SEED0 = Number(process.env.FUZZ_SEED ?? 1),
  SEEDS = Number(process.env.FUZZ_SEEDS ?? 10),
  STEPS = Number(process.env.FUZZ_STEPS ?? 60)
const OUT = process.env.FUZZ_OUT ?? 'fuzz-out'
const tomorrow = '2030-10-25'
// khu A: A1 + 5 bàn + 3 ghế bar + 1 sơ cua ; khu C: 2 bàn
const T = [tableId, 9901, 9902, 9903, 9904, 9905],
  BAR = [9906, 9907, 9908],
  SP = 9909,
  C = [9910, 9911]
const ALL = [...T, ...BAR, SP, ...C]
const rng = (a: number) => () => {
  a |= 0
  a = (a + 0x6d2b79f5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const q = async (sql: string, p: any[] = []) => (await databasePool.query<any[]>(sql, p))[0]
const d = (v: any) => (v == null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10))

async function setup() {
  await resetFixture()
  const { organizationId: o, venueId: v } = actor
  await q("INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (9935,?,?,'C','C')", [o, v])
  const add = (id: number, code: string, kind: string, cap: number, zone: number, spare = 0) =>
    q(
      'INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y, seq_no) VALUES (?,?,?,?,?,?,?,?,?,?,20,?)',
      [id, o, v, zone, code, code, kind, cap, spare, id - 9900, kind === 'BAR_SEAT' ? id - 9888 : null],
    )
  for (const [i, id] of T.slice(1).entries()) await add(id, `B${i + 3}`, 'TABLE', 4, tableId)
  for (const [i, id] of BAR.entries()) await add(id, `BAR${18 + i}`, 'BAR_SEAT', 1, tableId)
  await add(SP, 'SP1', 'TABLE', 2, tableId, 1)
  for (const [i, id] of C.entries()) await add(id, `C${i + 1}`, 'TABLE', 4, 9935)
}
async function snap() {
  const al = await q(
    `SELECT a.id,a.table_id t,a.kind,a.hold_id,a.visit_id,a.group_id g,a.session_no s,a.business_date bd,gr.origin,gr.dissolved_at dis,gr.day_business_date gd,
      COALESCE((SELECT r.id FROM reservations r WHERE r.visit_id=a.visit_id AND a.visit_id IS NOT NULL LIMIT 1),(SELECT h.reservation_id FROM table_holds h WHERE h.id=a.hold_id)) res
    FROM table_allocations a LEFT JOIN table_groups gr ON gr.id=a.group_id WHERE a.venue_id=? AND a.released_at IS NULL ORDER BY a.table_id,a.id`,
    [actor.venueId],
  )
  const ly = await q(
    `SELECT g.id,g.day_business_date gd,g.version v,m.table_id t FROM table_groups g LEFT JOIN table_group_members m ON m.group_id=g.id AND m.left_at IS NULL WHERE g.venue_id=? AND g.origin='LAYOUT' AND g.dissolved_at IS NULL ORDER BY g.id,m.table_id`,
    [actor.venueId],
  )
  const cl = await q(
    `SELECT g.id FROM table_groups g WHERE g.venue_id=? AND g.origin<>'LAYOUT' AND g.dissolved_at IS NULL`,
    [actor.venueId],
  )
  const layouts = new Map<number, { day: string | null; tables: number[] }>()
  for (const r of ly) {
    const e = layouts.get(+r.id) ?? { day: d(r.gd), tables: [] as number[] }
    if (r.t) e.tables.push(+r.t)
    layouts.set(+r.id, e)
  }
  const owners = new Map<string, any[]>()
  for (const a of al) {
    a.bd = d(a.bd)
    a.gd = d(a.gd)
    a.t = +a.t
    a.g = a.g == null ? null : +a.g
    a.s = +a.s
    const k = a.res ? `R${a.res}` : a.visit_id ? `V${a.visit_id}` : `H${a.hold_id}`
    a.own = k
    owners.set(k, [...(owners.get(k) ?? []), a])
  }
  return { al, layouts, claims: cl.map((r: any) => +r.id), owners }
}
type Snap = Awaited<ReturnType<typeof snap>>
const sigO = (s: Snap) =>
  [...s.owners]
    .map(([k, a]) => `${k}:${a[0].kind}:s${a[0].s}:${a.map((x) => x.t).join('+')}`)
    .sort()
    .join(' | ')
/** Cụm đang áp dụng cho một ngày: kế hoạch ngày nếu có, không thì cụm mặc định. */
const raw = (s: Snap) => JSON.stringify([s.al.map((a: any) => [a.id, a.t, a.g, a.s, a.kind]), [...s.layouts]])

function invariants(s: Snap): string[] {
  const bad: string[] = []
  const slot = new Map<string, string>(),
    usage = new Map<number, string>()
  for (const a of s.al) {
    const k = `${a.t}/${a.bd}/${a.s}`
    if (slot.has(k)) bad.push(`I5 trùng phiên ${k}`)
    slot.set(k, a.own)
    if (a.kind === 'USAGE') {
      if (usage.has(a.t)) bad.push(`I5 hai khách ngồi bàn ${a.t}`)
      usage.set(a.t, a.own)
    }
    if (a.g && a.dis) bad.push(`I3 chỗ ${a.own} bàn ${a.t} trỏ nhóm đã giải tán ${a.g}`)
    if (a.g && a.origin === 'LAYOUT' && !a.dis && !s.layouts.get(a.g)?.tables.includes(a.t))
      bad.push(`I3 bàn ${a.t} (${a.own}) mang mã cụm ${a.g} nhưng không thuộc cụm`)
    if (a.g && a.origin === 'LAYOUT' && a.gd && a.gd !== a.bd) bad.push(`I3 cụm ngày ${a.gd} dùng cho chỗ ngày ${a.bd}`)
  }
  const byG = new Map<number, Set<string>>()
  for (const [k, as] of s.owners) {
    if (new Set(as.map((a) => a.g)).size > 1) bad.push(`I4 ${k} nhiều nhóm ${as.map((a) => a.g)}`)
    if (new Set(as.map((a) => a.s)).size > 1) bad.push(`I4 ${k} nhiều phiên`)
    if (new Set(as.map((a) => a.kind)).size > 1) bad.push(`I4 ${k} vừa giữ vừa ngồi`)
    if (as.length > 1 && !as[0].g) bad.push(`I4 ${k} ${as.length} bàn mà không có nhóm`)
    if (as.length === 1 && as[0].g) bad.push(`I4 ${k} một bàn mà còn mã nhóm ${as[0].g} ${as[0].origin}`)
    if (as[0].g && as[0].origin !== 'LAYOUT') byG.set(as[0].g, (byG.get(as[0].g) ?? new Set()).add(k))
    if (as[0].g && as[0].origin === 'LAYOUT' && s.layouts.get(as[0].g)?.tables.join() !== as.map((a) => a.t).join())
      bad.push(`I4 ${k} mang mã cụm ${as[0].g} [${s.layouts.get(as[0].g)?.tables}] nhưng giữ [${as.map((a) => a.t)}]`)
  }
  for (const [g, o] of byG) if (o.size > 1) bad.push(`I4 nhóm tạm ${g} nhiều chủ`)
  for (const g of s.claims) if (!s.al.some((a: any) => a.g === g)) bad.push(`I6 nhóm tạm ${g} mồ côi`)
  const seen = new Set<string>()
  for (const [g, l] of s.layouts) {
    if (l.tables.length < 2) bad.push(`I7 cụm ${g} còn ${l.tables.length} bàn`)
    for (const t of l.tables) {
      const k = `${l.day}/${t}`
      if (seen.has(k)) bad.push(`I7 bàn ${t} ở hai cụm ngày ${l.day}`)
      seen.add(k)
    }
  }
  return bad
}
function projInvariants(p: any, s: Snap, day: string): string[] {
  const bad: string[] = []
  const G = new Map<number, any>(p.groups.map((g: any) => [g.id, g]))
  const ok = (r: any, t: number) => r == null || r.groupId == null || G.get(r.groupId)?.tableIds.includes(t)
  for (const t of p.tables) {
    if (!ok(t, t.tableId)) bad.push(`P2 bàn ${t.tableId} nhóm ${t.groupId} lệch`)
    if (!ok(t.claim, t.tableId)) bad.push(`P2 claim bàn ${t.tableId} nhóm ${t.claim.groupId} lệch`)
    for (const x of t.sessions)
      if (!ok(x.claim, t.tableId)) bad.push(`P2 phiên ${x.sessionNo} bàn ${t.tableId} nhóm ${x.claim.groupId} lệch`)
    if (t.groupId != null && G.get(t.groupId) && G.get(t.groupId).displayCode !== t.groupDisplayCode)
      bad.push(`P2 mã hiển thị bàn ${t.tableId}`)
    const live = s.al.filter((a: any) => a.t === t.tableId && a.bd === day)
    if (t.sessions.length !== live.length)
      bad.push(`P8 bàn ${t.tableId}: sơ đồ ${t.sessions.length} phiên, DB ${live.length}`)
    for (const x of t.sessions) {
      const a = live.find((y: any) => y.s === x.sessionNo)
      if (!a) {
        bad.push(`P8 bàn ${t.tableId} phiên ${x.sessionNo} thừa`)
        continue
      }
      const own = s.owners
          .get(a.own)!
          .map((y) => y.t)
          .join(),
        c = x.claim
      if (!c) {
        bad.push(`P8 bàn ${t.tableId} phiên ${x.sessionNo} không có claim`)
        continue
      }
      if (own.includes(',') && [...c.groupMemberTableIds].sort((m: number, n: number) => m - n).join() !== own)
        bad.push(`P8 claim ${a.own} bàn ${t.tableId} hiện [${c.groupMemberTableIds}] thực giữ [${own}]`)
      if (!own.includes(',') && c.groupMemberTableIds.length > 1)
        bad.push(`P8 claim ${a.own} một bàn nhưng hiện [${c.groupMemberTableIds}]`)
    }
  }
  for (const g of p.groups) if (g.tableIds.length < 2) bad.push(`P2 nhóm ${g.id} có ${g.tableIds.length} bàn`)
  return bad
}

;(on ? describe : describe.skip)('fuzz ghép/tách', () => {
  beforeAll(initializeFixture)
  afterAll(clearFixture)
  it('chạy ngẫu nhiên', async () => {
    fs.mkdirSync(OUT, { recursive: true })
    const hist: Record<string, { n: number; ex: string }> = {},
      fails: any[] = []
    for (let seed = SEED0; seed < SEED0 + SEEDS; seed++) {
      await setup()
      const R = rng(seed),
        pick = <X>(a: readonly X[]): X => a[Math.floor(R() * a.length)]!,
        some = <X>(a: readonly X[], n: number) => [...a].sort(() => R() - 0.5).slice(0, n)
      const { agent, csrfToken } = await login()
      const post = (u: string, b: any, key = `fz-${seed}-${Math.floor(R() * 1e12)}`) =>
        agent
          .post('/api/v1' + u)
          .set('Origin', env.webOrigin)
          .set('X-CSRF-Token', csrfToken)
          .set('Idempotency-Key', key)
          .send(b)
      const floor = async (day: string) => {
        const r = await agent.get(`/api/v1/tables?date=${day}`)
        if (r.status !== 200) throw new Error(`floor ${r.status} ${JSON.stringify(r.body)}`)
        return r.body
      }
      const log: string[] = []
      const fail = (m: string[], extra: any = {}) => {
        fails.push({ seed, step: log.length, m, log: log.slice(-12), ...extra })
      }
      if (seed % 2 === 0) {
        // cụm mặc định (không gắn ngày) có sẵn như bản thật
        for (const ids of [
          [T[1], T[2]],
          [T[3], T[4]],
          [BAR[0], BAR[1]],
        ])
          await post('/tables/groups', { tableIds: ids })
        await q('UPDATE table_groups SET day_business_date=NULL WHERE venue_id=?', [actor.venueId])
        await q('UPDATE table_group_members SET day_business_date=NULL WHERE venue_id=?', [actor.venueId])
        await q('DELETE FROM table_group_day_plans WHERE venue_id=?', [actor.venueId])
      }
      let before = await snap(),
        guest = 0
      for (let step = 0; step < STEPS; step++) {
        await q("UPDATE reservations SET checked_in_at='2030-10-24 14:28:00' WHERE checked_in_at<'2030-01-01'")
        const day = R() < 0.85 ? businessDate : tomorrow
        const p = await floor(day)
        const L = p.groups.filter((g: any) => g.version !== undefined)
        const claims = new Map<string, any>()
        for (const t of p.tables)
          for (const x of t.sessions)
            if (x.claim)
              claims.set(`${x.claim.visitId ? 'V' + x.claim.visitId : 'R' + x.claim.reservationId}`, {
                ...x.claim,
                sessionNo: x.sessionNo,
                tables: x.claim.groupMemberTableIds.length ? x.claim.groupMemberTableIds : [t.tableId],
              })
        const visits = [...claims.values()].filter((c) => c.kind === 'VISIT'),
          res = [...claims.values()].filter((c) => c.kind === 'RESERVATION')
        const free = p.tables
          .filter((t: any) => !t.claim && t.catalogStatus === 'ACTIVE' && !t.isSpare)
          .map((t: any) => t.tableId)
        const ids = (n: number, from = free) =>
          some(
            (from.length > 3 && R() < 0.7 ? from : ALL)
              .filter((i: number) => i !== SP || R() < 0.1)
              .filter((i: number) => (R() < 0.85 ? !BAR.includes(i) && !C.includes(i) : true)),
            n,
          )
        const bars = () => some(BAR, 2 + Math.floor(R() * 2))
        const gen = () => {
          let name = '',
            url = '',
            body: any = {},
            want: ((s: Snap, r: any) => string | null) | null = null,
            mustWork = false
          const k = R()
          const owner = (c: any) => (c.visitId ? { kind: 'VISIT', id: c.visitId } : { kind: 'HOLD', id: c.holdId })
          const ownKey = (c: any) => (c.reservationId ? `R${c.reservationId}` : `V${c.visitId}`)
          const tablesOf = (s: Snap, key: string) => (s.owners.get(key) ?? []).map((a) => a.t).join()
          const sorted = (a: number[]) => [...a].sort((x, y) => x - y).join()
          if (k < 0.1) {
            name = 'group.create'
            url = '/tables/groups'
            body = { tableIds: R() < 0.25 ? bars() : ids(2 + Math.floor(R() * 2)), businessDate: day }
            want = (s) =>
              [...s.layouts.values()].some((l) => l.tables.join() === sorted(body.tableIds))
                ? null
                : 'không có cụm vừa ghép'
          } else if (k < 0.22 && L.length) {
            const g = pick<any>(L),
              add = ids(1 + Math.floor(R() * 2)).filter((i) => !g.tableIds.includes(i)),
              rm = R() < 0.6 ? some<number>(g.tableIds, 1 + Math.floor(R() * g.tableIds.length)) : []
            name = rm.length ? 'group.edit' : 'group.add'
            url = `/tables/groups/${g.id}/members`
            body = {
              version: g.version,
              tableIds: add,
              absorbGroups: R() < 0.6,
              ...(rm.length ? { removeTableIds: rm } : {}),
              businessDate: day,
            }
            const exp = sorted([...g.tableIds.filter((i: number) => !rm.includes(i)), ...add])
            want = (_s, r) =>
              r.group?.tableIds.join() === exp ? null : `cụm thành [${r.group?.tableIds}] muốn [${exp}]`
          } else if (k < 0.27 && L.length) {
            const g = pick<any>(L),
              rm = some<number>(g.tableIds, 1 + Math.floor(R() * (g.tableIds.length - 1)))
            name = 'group.remove'
            url = `/tables/groups/${g.id}/members/remove`
            body = { version: g.version, tableIds: rm, businessDate: day }
          } else if (k < 0.31 && L.length) {
            const g = pick<any>(L)
            name = 'group.dissolve'
            url = `/tables/groups/${g.id}/split`
            body = { version: g.version, mode: 'ALL_TO_SINGLE', businessDate: day }
          } else if (k < 0.48) {
            const n = ids(1 + Math.floor(R() * 3), R() < 0.5 ? T : free),
              no = 1 + Math.floor(R() * 2),
              m = Math.floor(R() * 12) * 5
            name = 'book'
            url = '/bookings/direct'
            body = {
              guestName: `K${++guest}`,
              partySize: 2,
              sourceCode: 'HOTLINE',
              sessionNo: no,
              businessDate: day,
              capacityOverrideConfirmed: true,
              expectedAt: `${day}T${no === 1 ? 21 : 23}:${String(no === 1 ? 35 + (m % 25) : m).padStart(2, '0')}:00+07:00`,
              tableIds: R() < 0.15 ? bars() : n,
            }
          } else if (k < 0.58 && res.length && day === businessDate) {
            const c = pick(res)
            name = 'checkin'
            url = `/bookings/${c.reservationId}/check-in`
            body = { version: c.version }
            want = (s) => (tablesOf(s, ownKey(c)) === tablesOf(before, ownKey(c)) ? null : 'đón khách đổi bàn')
          } else if (k < 0.66) {
            const n = ids(1 + Math.floor(R() * 2))
            name = 'walkin'
            url = '/bookings/walk-ins'
            body = { partySize: 1, businessDate, tableIds: n, capacityOverrideConfirmed: true }
            want = (s, r) =>
              n.every((i) => s.owners.get(`V${r.visitId}`)?.some((a) => a.t === i)) ? null : 'walk-in thiếu bàn'
          } else if (k < 0.8) {
            const multi = [...claims.values()].filter((c) => c.tables.length > 1)
            if (!multi.length) return null
            const c = pick(multi),
              keep = some<number>(c.tables, 1 + Math.floor(R() * (c.tables.length - 1)))
            name = `split.${c.visitId ? 'visit' : 'hold'}`
            url = `/tables/groups/${c.groupId}/split`
            body = { keepTableIds: keep, owner: owner(c) }
            mustWork = true
            want = (s) => {
              if (tablesOf(s, ownKey(c)) !== sorted(keep))
                return `giữ [${tablesOf(s, ownKey(c))}] muốn [${sorted(keep)}]`
              for (const [o, a] of before.owners)
                if (o !== ownKey(c) && tablesOf(s, o) !== a.map((x) => x.t).join()) return `khách khác ${o} bị đổi bàn`
              return s.owners.get(ownKey(c))![0].s === before.owners.get(ownKey(c))![0].s ? null : 'đổi số phiên'
            }
          } else if (k < 0.88 && claims.size) {
            const c = pick([...claims.values()]),
              n = [
                ...new Set([
                  ...c.tables,
                  ...ids(
                    1 + Math.floor(R() * 2),
                    free.filter((i: number) => !c.tables.includes(i)),
                  ),
                ]),
              ]
            const v = !!c.visitId
            name = v ? 'merge.visit' : 'merge.booking'
            url = v ? `/visits/${c.visitId}/merge` : `/bookings/${c.reservationId}/merge`
            body = { version: c.version, tableIds: n, capacityOverrideConfirmed: true }
            want = (s) =>
              tablesOf(s, ownKey(c)) === sorted(n)
                ? null
                : `sau ghép giữ [${tablesOf(s, ownKey(c))}] muốn [${sorted(n)}]`
          } else if (k < 0.94 && claims.size) {
            const c = pick([...claims.values()]),
              n = ids(1 + Math.floor(R() * 2)),
              v = !!c.visitId
            name = v ? 'move.visit' : 'assign'
            url = v ? `/visits/${c.visitId}/move` : `/bookings/${c.reservationId}/assign`
            body = { version: c.version, tableIds: n, capacityOverrideConfirmed: true }
            want = (s) =>
              n.every((i) => tablesOf(s, ownKey(c)).split(',').includes(String(i))) ? null : 'chuyển thiếu bàn'
          } else if (k < 0.96 && claims.size > 1) {
            const [a, b] = some([...claims.values()], 2)
            const side = (c: any) =>
              c.visitId
                ? { kind: 'VISIT', id: c.visitId, version: c.version }
                : { kind: 'RESERVATION', id: c.reservationId, version: c.version }
            name = 'swap'
            if (!a.visitId && !b.visitId) {
              url = '/bookings/swap-tables'
              body = { first: side(a), second: side(b), capacityOverrideConfirmed: true }
            } else {
              url = '/bookings/swap-seated'
              body = { first: side(a), second: side(b), warningsConfirmed: true }
            }
          } else if (visits.some((c) => c.reservationId) && R() < 0.3) {
            const c = pick(visits.filter((c) => c.reservationId))
            name = 'undoCheckin'
            url = `/visits/${c.visitId}/undo-check-in`
            body = { version: c.version }
          } else if (visits.length && R() < 0.6) {
            const c = pick(visits)
            name = 'close'
            url = `/visits/${c.visitId}/close`
            body = { version: c.version, mode: 'MANUAL', reason: 'GUEST_LEFT' }
          } else if (res.length) {
            const c = pick(res)
            name = 'cancel'
            url = `/bookings/${c.reservationId}/cancel`
            body = { version: c.version }
          } else return null
          return { name, url, body, want, mustWork }
        }
        const PAR = Number(process.env.FUZZ_PAR ?? 1)
        if (PAR > 1 && step > 12) {
          const ops = Array.from({ length: PAR }, gen).filter((x) => x !== null)
          if (R() < 0.4 && ops[0]) ops.push(ops[0]) // hai máy bấm cùng một việc
          const t0 = Date.now(),
            rs = await Promise.all(ops.map((o) => post(o.url, o.body)))
          const problems: string[] = []
          rs.forEach((r, i) => {
            const c = r.status < 300 ? 'OK' : (r.body?.error?.code ?? 'HTTP')
            ;(hist[`// ${ops[i]!.name} → ${r.status} ${c}`] ??= { n: 0, ex: r.body?.error?.message ?? '' }).n++
            log.push(`// ${ops[i]!.name} ${ops[i]!.url} ${JSON.stringify(ops[i]!.body)} → ${r.status} ${c}`)
            if (r.status >= 500) problems.push(`I1 song song ${ops[i]!.name}: ${r.status} ${JSON.stringify(r.body)}`)
          })
          if (Date.now() - t0 > 5000) problems.push(`I1 song song chậm ${Date.now() - t0}ms`)
          const after = await snap()
          problems.push(
            ...invariants(after),
            ...projInvariants(await floor(businessDate), after, businessDate),
            ...projInvariants(await floor(tomorrow), after, tomorrow),
          )
          if (problems.length) {
            fail([...new Set(problems)], {
              before: sigO(before),
              beforeLayouts: [...before.layouts],
              after: sigO(after),
              afterLayouts: [...after.layouts],
            })
            if (problems.some((x) => !x.startsWith('I1'))) break
          }
          before = after
          continue
        }
        const op = gen()
        if (!op) continue
        const { name, url, body, want, mustWork } = op
        const other = day === businessDate ? tomorrow : businessDate
        const plan = async (dd: string) => {
          const r = await agent.get(`/api/v1/tables/groups?businessDate=${dd}`)
          return (r.body.groups ?? r.body)
            .map((g: any) => g.tableIds.join('+'))
            .sort()
            .join(' ')
        }
        const planOther = await plan(other),
          planDay = await plan(day)
        log.push(`${name} ${url} ${JSON.stringify(body)}`)
        const prevUndo = (await agent.get('/api/v1/operations/undo-state')).body.undo?.operationId
        const t0 = Date.now(),
          r = await post(url, body),
          code = r.status < 300 ? 'OK' : (r.body?.error?.code ?? `HTTP${r.status}`)
        const h = (hist[`${name} → ${r.status} ${code}`] ??= { n: 0, ex: `${r.body?.error?.message ?? ''}` })
        h.n++
        log[log.length - 1] += ` → ${r.status} ${code}`
        const after = await snap(),
          problems: string[] = []
        if (r.status >= 500) problems.push(`I1 lỗi máy chủ ${r.status} ${JSON.stringify(r.body)}`)
        if (Date.now() - t0 > 4000) problems.push(`I1 chậm ${Date.now() - t0}ms`)
        if (r.status >= 400 && raw(after) !== raw(before)) problems.push('I9 bị từ chối nhưng dữ liệu đã đổi')
        if (r.status >= 400 && mustWork) problems.push(`I11 ${name} không tách được: ${code} ${r.body?.error?.message}`)
        if ((await plan(other)) !== planOther)
          problems.push(`P9 ${name} ngày ${day} làm đổi cụm ngày ${other}: [${planOther}] → [${await plan(other)}]`)
        if (!name.startsWith('group') && !name.startsWith('split') && (await plan(day)) !== planDay)
          problems.push(`P9 ${name} làm đổi cụm sơ đồ: [${planDay}] → [${await plan(day)}]`)
        if (name.startsWith('group') && sigO(after) !== sigO(before)) problems.push(`P9 ${name} làm đổi bàn của khách`)
        const busy = (ids: number[]) => ids.some((i) => before.al.some((a: any) => a.t === i && a.kind === 'USAGE'))
        if (name === 'walkin' && code === 'TABLE_ALREADY_OCCUPIED' && !busy(body.tableIds))
          problems.push(`I11 walk-in bị từ chối dù bàn trống [${body.tableIds}]`)
        if (name === 'checkin' && code === 'TABLE_ALREADY_OCCUPIED') {
          const rr = `R${url.split('/')[2]}`
          if (!busy((before.owners.get(rr) ?? []).map((a) => a.t)))
            problems.push('I11 đón khách bị từ chối dù bàn trống')
        }
        if (r.status < 300 && want) {
          const w = want(after, r.body)
          if (w) problems.push(`I10 ${name}: ${w}`)
        }
        problems.push(
          ...invariants(after),
          ...projInvariants(await floor(businessDate), after, businessDate),
          ...projInvariants(await floor(tomorrow), after, tomorrow),
        )
        // Hoàn tác / làm lại
        let cur = after
        if (!problems.length && r.status < 300 && R() < 0.35) {
          const u = (await agent.get('/api/v1/operations/undo-state')).body
          if (u.undo && u.undo.operationId !== prevUndo) {
            const x = await post('/operations/undo', { operationId: u.undo.operationId })
            log.push(
              `  undo #${u.undo.operationId} ${u.undo.summary ?? ''} → ${x.status} ${x.body?.error?.code ?? 'OK'}`,
            )
            const uh = (hist[`undo(${name}) → ${x.status} ${x.body?.error?.code ?? 'OK'}`] ??= {
              n: 0,
              ex: x.body?.error?.message ?? '',
            })
            uh.n++
            cur = await snap()
            if (x.status >= 500) problems.push(`I1 undo ${x.status}`)
            if (x.status < 300) {
              if (sigO(cur) !== sigO(before))
                problems.push(
                  `I10 hoàn tác ${name} không trả lại như cũ:\n   trước: ${sigO(before)}\n   sau  : ${sigO(cur)}`,
                )
              problems.push(...invariants(cur), ...projInvariants(await floor(businessDate), cur, businessDate))
              if (!problems.length && R() < 0.5) {
                const v = (await agent.get('/api/v1/operations/undo-state')).body
                if (v.redo) {
                  const y = await post('/operations/redo', { operationId: v.redo.operationId })
                  log.push(`  redo → ${y.status} ${y.body?.error?.code ?? 'OK'}`)
                  const rh = (hist[`redo(${name}) → ${y.status} ${y.body?.error?.code ?? 'OK'}`] ??= {
                    n: 0,
                    ex: y.body?.error?.message ?? '',
                  })
                  rh.n++
                  cur = await snap()
                  if (y.status >= 500) problems.push('I1 redo 5xx')
                  if (y.status < 300 && sigO(cur) !== sigO(after))
                    problems.push(`I10 làm lại ${name} khác:\n   muốn: ${sigO(after)}\n   được: ${sigO(cur)}`)
                  problems.push(...invariants(cur), ...projInvariants(await floor(businessDate), cur, businessDate))
                }
              }
            }
          }
        }
        if (problems.length) {
          fail([...new Set(problems)], {
            before: sigO(before),
            beforeLayouts: [...before.layouts],
            after: sigO(after),
            afterLayouts: [...after.layouts],
            al: after.al.map((a: any) => `${a.own} t${a.t} g${a.g} ${a.origin} s${a.s}`),
          })
          if (problems.some((x) => !x.startsWith('I11'))) break
        }
        before = cur
      }
      fs.writeFileSync(`${OUT}/fails.json`, JSON.stringify(fails, null, 1))
      fs.writeFileSync(`${OUT}/hist.json`, JSON.stringify(Object.fromEntries(Object.entries(hist).sort()), null, 1))
    }
    expect(fails.length).toBe(0)
  }, 3_600_000)
})
