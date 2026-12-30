/** Lịch xoay khu, thuần tính toán. Nhóm ở khu thứ i tuần này sang khu thứ i+1 tuần sau; khu cuối về khu đầu. */

/** Mã khu → mã nhóm; `null` là khu chưa có nhóm. */
export type ZoneTeams = Record<string, number | null>

const DAY_MS = 86_400_000
const dayOf = (date: string): number => Date.parse(`${date}T00:00:00Z`)
const dateAt = (time: number): string => new Date(time).toISOString().slice(0, 10)

/** Thứ Hai của tuần chứa ngày KINH DOANH này, nên 02:00 sáng thứ Hai vẫn thuộc tuần cũ. */
export function weekStartOf(businessDate: string): string {
  const time = dayOf(businessDate)
  return dateAt(time - ((new Date(time).getUTCDay() + 6) % 7) * DAY_MS)
}

export function weeksBetween(fromWeek: string, toWeek: string): number {
  return Math.round((dayOf(toWeek) - dayOf(fromWeek)) / (7 * DAY_MS))
}

export function addWeeks(week: string, weeks: number): string {
  return dateAt(dayOf(week) + weeks * 7 * DAY_MS)
}

/** Khu trong chu kỳ mà lịch gốc không nhắc tới được coi là khu trống, và khu trống cũng dịch theo. */
export function rotateZones(cycle: readonly string[], teams: ZoneTeams, weeks: number): ZoneTeams {
  const size = cycle.length
  return Object.fromEntries(cycle.map((zone, index) =>
    [zone, teams[cycle[(((index - weeks) % size) + size) % size]!] ?? null]))
}
