export type ProposalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID'
export const PROPOSAL_STATUSES: readonly ProposalStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'PAID']

/** Bot thường chỉ đặt được một biểu tượng mỗi tin; đặt cái mới là thay cái cũ. Cả năm đều có trong danh sách Telegram cho phép. */
export type Reaction = '👀' | '👍' | '👎' | '🎉' | '🤔'

/** Một tin trong nhóm, đã bỏ mọi thứ bot không dùng. */
export interface IncomingMessage {
  chat: { id: number; title: string }
  messageId: number
  /** Giờ gửi; với tin sửa là giờ sửa. */
  sentAt: Date
  isEdit: boolean
  /** `null`: admin ẩn danh hoặc tin gửi thay mặt kênh. Không có mã người nên không duyệt được. */
  from: { id: number; name: string } | null
  anonymousName: string | null
  /** Chữ của tin, hoặc chú thích của ảnh. */
  text: string | null
  /** Mã tin được trả lời. `0`: trả lời một tin ở nhóm khác, bot không biết là tin nào. */
  replyTo: number | null
  /** Số đề xuất, khi tin được trả lời là dòng trạng thái của chính bot. */
  replyToCode: number | null
  photoFileId: string | null
  mediaGroupId: string | null
  migratedTo: number | null
  migratedFrom: number | null
}

/** `text`: dòng bot nhắn, trả lời tin `onMessageId`. */
export interface MessageEffect { reaction: Reaction; onMessageId: number; text: string }

/** Lỗi mà thử lại cũng vậy: bot phải dừng để người sửa. */
export class FatalBotError extends Error {}
