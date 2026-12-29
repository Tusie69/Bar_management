/** Đọc lệnh gõ tay trong nhóm Telegram: có dấu hay không dấu, chữ hoa, dính `@tenbot` đều nhận. */
export type SpendingCommand =
  | { kind: 'PROPOSE'; content: string }
  | { kind: 'APPROVE'; code: number | null }
  | { kind: 'REJECT'; reason: string | null }
  | { kind: 'UNCLEAR' }

const NAMES: Readonly<Record<string, 'PROPOSE' | 'APPROVE' | 'REJECT'>> = {
  dexuat: 'PROPOSE', duyet: 'APPROVE', tuchoi: 'REJECT',
}

/** `rest` phải tách khỏi tên lệnh: `/duyệtxyz` là chữ khác, không phải `/duyệt`. */
const COMMAND = /^\s*\/(\p{L}+(?:[\s_]+\p{L}+)?)(?:@\w+)?(?![\p{L}\p{N}_@])([\s\S]*)$/u
const ONE_WORD = /^\s*\/(\p{L}+)(?:@\w+)?(?![\p{L}\p{N}_@])([\s\S]*)$/u

const fold = (word: string) =>
  word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[đð]/g, 'd').replace(/[\s_]+/g, '')

/** `null`: không phải lệnh của bot này, bỏ qua. */
export function parseSpendingCommand(text: string): SpendingCommand | null {
  const source = text.normalize('NFC')
  // Thử hai chữ trước (`/đề xuất`), rồi một chữ (`/duyệt nhé` có chữ sau là phần đi kèm).
  for (const pattern of [COMMAND, ONE_WORD]) {
    const [, name = '', tail = ''] = pattern.exec(source) ?? []
    const kind = NAMES[fold(name)]
    if (!kind) continue
    const rest = tail.replace(/^[\s:]+/, '').trimEnd()
    if (kind === 'PROPOSE') return rest ? { kind, content: rest } : { kind: 'UNCLEAR' }
    if (kind === 'REJECT') return { kind, reason: rest || null }
    if (!rest) return { kind, code: null }
    const code = /^#?(\d{1,9})$/.exec(rest)?.[1]
    return code ? { kind, code: Number(code) } : { kind: 'UNCLEAR' }
  }
  return null
}
