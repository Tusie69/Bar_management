import { isDate, VENUES } from '../sheet-report/settings.js'

export type Command =
  | { kind: 'scheduled' | 'preview'; businessDate: string }
  | { kind: 'resend'; businessDate: string; venueId: number }
  | { kind: 'find-chat' }

const USAGE = 'Cách dùng: --preview [YYYY-MM-DD], hoặc --resend YYYY-MM-DD --venue 1|11|12, hoặc --find-chat.'

/** Chỉ báo cáo ngày đã chốt: `closedDate` trở về trước. */
export function parseCommand(args: readonly string[], closedDate: string): Command {
  if (!args.length) return { kind: 'scheduled', businessDate: closedDate }
  if (args[0] === '--find-chat' && args.length === 1) return { kind: 'find-chat' }
  const businessDate = args[1] ?? closedDate
  if (!isDate(businessDate) || businessDate > closedDate) throw new Error(USAGE)
  if (args[0] === '--preview' && args.length <= 2) return { kind: 'preview', businessDate }
  const venue = VENUES.find(({ venueId }) => String(venueId) === args[3])
  if (args[0] === '--resend' && args[2] === '--venue' && args.length === 4 && venue) {
    return { kind: 'resend', businessDate, venueId: venue.venueId }
  }
  throw new Error(USAGE)
}
