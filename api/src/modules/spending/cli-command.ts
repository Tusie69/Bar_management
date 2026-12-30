export type CliCommand = { kind: 'run' } | { kind: 'groups' } | { kind: 'link'; chatId: number; venueId: number }

const USAGE = 'Cách dùng: run, hoặc groups, hoặc link <mã nhóm> <mã quán>. Mã nhóm là số âm, xem bằng lệnh groups.'

export function parseCliCommand(args: readonly string[]): CliCommand {
  const [kind, chatId = '', venueId = ''] = args
  if ((kind === 'run' || kind === 'groups') && args.length === 1) return { kind }
  if (kind === 'link' && args.length === 3 && /^-\d{1,15}$/.test(chatId) && /^[1-9]\d{0,8}$/.test(venueId)) {
    return { kind, chatId: Number(chatId), venueId: Number(venueId) }
  }
  throw new Error(USAGE)
}
