/** Dòng bot nhắn trong nhóm. Dòng về một đề xuất luôn mở đầu bằng số, để người ta trả lời thẳng vào dòng đó cũng biết là đề xuất nào. */
import type { ProposalStatus } from './spending.model.js'

const LABELS: Readonly<Record<ProposalStatus, string>> = {
  PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối', PAID: 'Đã chi',
}

export const UNCHANGED = 'Tin vừa gửi không đổi gì.'
export const UNKNOWN_PROPOSAL = 'Chưa rõ đề xuất nào nên không đổi gì. Hãy trả lời đúng tin đề xuất rồi gõ lại lệnh.'
export const UNKNOWN_COMMAND =
  'Chưa hiểu lệnh nên không đổi gì. Gõ /đề xuất kèm nội dung và số tiền, hoặc trả lời tin đề xuất bằng /duyệt hay /từ chối.'

/** Một dòng, cắt theo ký tự để không cắt đôi một biểu tượng cảm xúc. */
function oneLine(text: string, max: number): string {
  const characters = [...text.replace(/\s+/g, ' ').trim()]
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : characters.join('')
}

export function statusLine(
  proposal: { code: number; content: string }, status: ProposalStatus, { reason = null, early = false }: { reason?: string | null; early?: boolean } = {},
): string {
  return `Số ${proposal.code} · ${oneLine(proposal.content, 100)} đang ở trạng thái: ${LABELS[status]}${early ? ', chi trước khi duyệt' : ''}.${
    reason ? ` Lý do: ${oneLine(reason, 200)}` : ''}`
}

/** Số đề xuất trong một dòng của `statusLine`. */
export function codeOfStatusLine(text: string): number | null {
  const code = /^Số (\d{1,9}) · /.exec(text)?.[1]
  return code ? Number(code) : null
}
