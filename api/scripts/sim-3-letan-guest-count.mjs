// Feedback 09/12/2026: giả lập 3 Lễ tân gọi API thật cùng lúc (bộ đếm khách + xuất text + mở bàn).
// Cần API ở localhost:3000 (APP_ENV=dev, DB đã seed) và 3 tài khoản letan_dev, letan2_dev, letan3_dev.
// Chạy: node api/scripts/sim-3-letan-guest-count.mjs

const BASE = 'http://localhost:3000/api/v1'
const ORIGIN = 'http://localhost:5173'
const PASSWORD = 'Test21gam!2026'
const results = []
const note = (ok, name, detail = '') => { results.push({ ok, name, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }

class Receptionist {
  constructor(username) { this.username = username; this.cookie = ''; this.csrf = '' }
  async req(method, path, body, extraHeaders = {}) {
    const headers = { Origin: ORIGIN, Cookie: this.cookie, 'x-device-id': `sim-${this.username}`, ...extraHeaders }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (method !== 'GET') headers['X-CSRF-Token'] = this.csrf
    const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const set = res.headers.getSetCookie?.() ?? []
    if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ')
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* text */ }
    return { status: res.status, json, text, headers: res.headers }
  }
  async login() {
    const r = await this.req('POST', '/auth/login', { username: this.username, password: PASSWORD, portal: 'receptionist' })
    if (r.status !== 200) throw new Error(`login ${this.username} ${r.status} ${r.text}`)
    this.csrf = r.json.csrfToken
  }
  getCount(date) { return this.req('GET', `/reception/guest-counts?date=${date}`) }
  putCount(date, version, values) { return this.req('PUT', '/reception/guest-counts', { businessDate: date, version, ...values }) }
  exportText(date) { return this.req('GET', `/bookings/export${date ? `?date=${date}` : ''}`) }
}

function statsFrom(text) {
  const grab = (label) => {
    const line = text.split('\n').find((l) => l.startsWith(label))
    return line === undefined ? undefined : line.slice(label.length).trim()
  }
  return {
    arrivedBefore: grab('Khách vào trước 21:30:'),
    arrivedAfter: grab('Khách vào sau 21:30:'),
    booked: grab('Tổng bàn đặt/ Tổng khách đặt:'),
    walkIn: grab('Tổng bàn Walk-in:'),
    bookedLive: grab('Tổng bàn Đã đặt:'),
    inUse: grab('Tổng bàn Đang sử dụng:'),
    returning: grab('Bàn khách từng đặt bàn O:'),
    newGuests: grab('Bàn khách chưa từng đặt bàn N:'),
    arrivedTotal: grab('Tổng khách đã đến:'),
  }
}
function expectedStats(c) {
  return {
    arrivedBefore: String(c.arrivedBefore), arrivedAfter: String(c.arrivedAfter),
    booked: `${c.bookedTables}/${c.bookedGuests}`,
    walkIn: String(c.live.walkInTables), bookedLive: String(c.live.bookedTables), inUse: String(c.live.inUseTables),
    returning: String(c.returningGuests), newGuests: String(c.newGuests), arrivedTotal: String(c.arrivedTotal),
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const values = (seed) => ({
  arrivedBefore: seed, arrivedAfter: seed + 1, arrivedTotal: seed * 2 + 1, bookedTables: seed + 2,
  bookedGuests: seed + 3, returningGuests: seed + 4, newGuests: seed + 5,
})

const lt = [new Receptionist('letan_dev'), new Receptionist('letan2_dev'), new Receptionist('letan3_dev')]
await Promise.all(lt.map((r) => r.login()))
const probe = await lt[0].exportText()
const date = probe.headers.get('x-business-date')
console.log(`Ngày kinh doanh server: ${date}`)
note(probe.status === 200, 'Xuất text không truyền ngày trả 200', `status ${probe.status}`)

// S1: 3 Lễ tân cùng mở bộ đếm (cùng version) và cùng bấm Lưu
{
  const start = (await lt[0].getCount(date)).json.guestCount
  const puts = await Promise.all(lt.map((r, i) => r.putCount(date, start.version, values(10 * (i + 1)))))
  const statuses = puts.map((p) => p.status)
  const winners = puts.filter((p) => p.status === 200)
  note(winners.length === 1 && statuses.filter((s) => s === 409).length === 2,
    'S1 ba máy cùng lưu một version: đúng 1 máy thắng, 2 máy nhận 409', `status ${statuses.join(',')}`)
  const final = (await lt[1].getCount(date)).json.guestCount
  const exports = await Promise.all(lt.map((r) => r.exportText()))
  note(exports.every((e) => e.status === 200 && same(statsFrom(e.text), expectedStats(final))),
    'S1 text của cả 3 máy khớp số của máy thắng', JSON.stringify(statsFrom(exports[2].text)))
  // Hai máy thua: số họ nhập KHÔNG có trong text (đúng thiết kế khoá lạc quan, nhưng là "mất" nếu họ không lưu lại)
  const losers = puts.map((p, i) => ({ p, i })).filter(({ p }) => p.status === 409)
  for (const { i } of losers) {
    const mine = values(10 * (i + 1))
    note(!same(statsFrom(exports[0].text).arrivedTotal, String(mine.arrivedTotal)),
      `S1 số của ${lt[i].username} (bị 409) chưa vào text cho tới khi lưu lại`, `đã nhập Tổng đã tới ${mine.arrivedTotal}`)
  }
}

// S2: máy thua tải lại rồi lưu — text phản ánh ngay
{
  const cur = (await lt[2].getCount(date)).json.guestCount
  const r = await lt[2].putCount(date, cur.version, values(77))
  const t = await lt[0].exportText()
  note(r.status === 200 && statsFrom(t.text).arrivedTotal === String(values(77).arrivedTotal),
    'S2 lưu lại sau khi tải mới: máy khác xuất text thấy ngay số mới', `put ${r.status}, text Tổng đã tới ${statsFrom(t.text).arrivedTotal}`)
}

// S3: 40 vòng — LT1 mở Walk-in / đặt bàn, LT2 lưu bộ đếm, LT3 xuất text, chạy song song
{
  const tables = [8, 7, 6, 5, 4, 3, 2, 18, 19, 16, 17, 14, 15, 13, 12, 10, 11, 22, 23, 20, 21]
  let errors = 0, inconsistent = 0, saved = 0, conflicts = 0, exportsOk = 0, ops = 0
  const savedSnapshots = new Map()
  for (let round = 0; round < 40; round++) {
    const table = tables[round % tables.length]
    const op = round % 2 === 0
      ? lt[0].req('POST', '/bookings/walk-ins', { guestName: `Walk ${round}`, partySize: 2, businessDate: date, tableIds: [table] })
      : lt[0].req('POST', '/bookings/direct', { guestName: `Dat ${round}`, partySize: 3, expectedAt: `${date}T23:30:00+07:00`, businessDate: date, sourceCode: 'HOTLINE', tableIds: [table] })
    const counter = (async () => {
      const cur = (await lt[1].getCount(date)).json.guestCount
      const put = await lt[1].putCount(date, cur.version, values(100 + round))
      if (put.status === 200) { saved++; savedSnapshots.set(put.json.guestCount.version, put.json.guestCount) } else if (put.status === 409) conflicts++; else errors++
      return put
    })()
    const exp = lt[2].exportText()
    const [o, , e] = await Promise.all([op, counter, exp])
    if (o.status >= 500) errors++; else ops++
    if (e.status !== 200) { errors++; continue }
    exportsOk++
    // Text phải là một ảnh chụp nhất quán: 7 số nhập tay cùng thuộc một lần lưu
    const s = statsFrom(e.text)
    const seed = Number(s.arrivedBefore)
    const consistent = Object.entries(values(seed)).every(([k, v]) => ({
      arrivedBefore: s.arrivedBefore, arrivedAfter: s.arrivedAfter, arrivedTotal: s.arrivedTotal,
      bookedTables: s.booked.split('/')[0], bookedGuests: s.booked.split('/')[1],
      returningGuests: s.returning, newGuests: s.newGuests,
    })[k] === String(v))
    if (!consistent) inconsistent++
  }
  note(errors === 0, 'S3 không có lỗi 5xx / xuất text hỏng trong 40 vòng song song', `lưu ${saved}, xung đột ${conflicts}, xuất ${exportsOk}, thao tác bàn ${ops}, lỗi ${errors}`)
  note(inconsistent === 0, 'S3 mỗi bản text là một bộ số nhất quán (không lẫn 2 lần lưu)', `${inconsistent} bản lẫn`)
  const final = (await lt[0].getCount(date)).json.guestCount
  const t = await lt[1].exportText()
  note(same(statsFrom(t.text), expectedStats(final)), 'S3 text cuối cùng khớp bộ đếm + 3 số tự đếm', JSON.stringify(statsFrom(t.text)))
}

// S4: máy còn giữ bản web CŨ (trước LT-0812b) gửi 6 số → bị từ chối, số không vào text
{
  const cur = (await lt[0].getCount(date)).json.guestCount
  const old = values(5); delete old.newGuests
  const r = await lt[0].putCount(date, cur.version, old)
  note(r.status === 400, 'S4 bản web cũ (6 số, thiếu N) KHÔNG lưu được', `status ${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 80)}`)
}

// S5: xuất có truyền ngày và không truyền ngày phải ra cùng nội dung
{
  const [a, b] = await Promise.all([lt[0].exportText(), lt[1].exportText(date)])
  note(a.text === b.text, 'S5 xuất theo ngày server và theo ngày máy (cùng ngày) giống hệt nhau')
}

// S6: lưu xong là xuất NGAY (cùng máy) — API phải trả số mới
{
  let stale = 0
  for (let i = 0; i < 20; i++) {
    const cur = (await lt[1].getCount(date)).json.guestCount
    await lt[1].putCount(date, cur.version, values(300 + i))
    const t = await lt[1].exportText()
    if (statsFrom(t.text).arrivedBefore !== String(300 + i)) stale++
  }
  note(stale === 0, 'S6 API: lưu xong xuất ngay 20 lần đều ra số mới', `${stale} lần cũ`)
}

const failed = results.filter((r) => !r.ok)
console.log(`\nTổng: ${results.length - failed.length}/${results.length} đạt`)
if (failed.length) process.exitCode = 1
