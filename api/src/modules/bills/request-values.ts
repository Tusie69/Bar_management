/** Đọc giá trị người dùng gửi lên, dùng chung cho các route thu tiền. Chỉ kiểm hình dạng, không kiểm luật nghiệp vụ. */
import { AppError } from '../../errors/app-error.js'
import { assertNoteHasNoPhoneNumber } from '../../security/note-privacy.js'
import { MAX_LINE_QUANTITY } from '../orders/order.repository.js'
import { parseReturnDecision, requireReturnKind } from '../orders/order-returns.js'
import { MAX_BILL_LINES } from './bill-total.js'
import type { ReceivingAccount } from './bill.model.js'
import type { CollectionInput } from './group.repository.js'
import type { RefundItemInput } from './refund.repository.js'
import type { RefundMethod } from './void.repository.js'

export function positiveInteger(value: unknown, code: string, message: string): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new AppError(400, code, message)
    return value
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new AppError(400, code, message)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new AppError(400, code, message)
  return parsed
}

export function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Nội dung yêu cầu không hợp lệ.')
  }
  return value as Record<string, unknown>
}

/** Lý do gõ tay: 3–200 ký tự, không có số điện thoại. */
export function reasonText(value: unknown, code: string): string {
  const reason = typeof value === 'string' ? value.trim() : ''
  if (reason.length < 3 || reason.length > 200) throw new AppError(422, code, 'Ghi lý do từ 3 đến 200 ký tự.')
  assertNoteHasNoPhoneNumber(reason)
  return reason
}

const MAX_AMOUNT_VND = 4_950_000_000_000

/** Số tiền nguyên VND trong thân JSON; `min` là 0 khi được phép bằng không. */
export function moneyValue(value: unknown, code: string, min: 0 | 1 = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > MAX_AMOUNT_VND) {
    throw new AppError(422, code, 'Số tiền phải là số nguyên, đơn vị đồng.')
  }
  return value
}

const REFUND_METHODS = new Set<RefundMethod>(['CASH', 'BANK_TRANSFER', 'CARD', 'DEBT_CANCEL'])

export function refundMethod(value: unknown): RefundMethod {
  if (typeof value !== 'string' || !REFUND_METHODS.has(value as RefundMethod)) {
    throw new AppError(400, 'INVALID_REFUND_METHOD', 'Chọn cách hoàn tiền cho khách.')
  }
  return value as RefundMethod
}

/** Các món muốn hoàn: mỗi dòng đơn một lần, có số lượng và tình trạng món. */
export function refundItems(value: unknown): RefundItemInput[] {
  const fail = (message = 'Chọn ít nhất một món và số lượng cần hoàn.') => new AppError(400, 'INVALID_REFUND_ITEMS', message)
  if (!Array.isArray(value) || !value.length || value.length > MAX_BILL_LINES) throw fail()
  const items = value.map((entry: unknown): RefundItemInput => {
    const raw = objectBody(entry)
    const { orderLineId, quantity } = raw
    if (typeof orderLineId !== 'number' || !Number.isSafeInteger(orderLineId) || orderLineId <= 0) throw fail()
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) throw fail()
    const decision = parseReturnDecision(raw)
    requireReturnKind(decision.returnKind)
    return { orderLineId, quantity, ...decision }
  })
  if (new Set(items.map((item) => item.orderLineId)).size !== items.length) throw fail('Mỗi món chỉ chọn một lần.')
  return items
}

/** `keepSeated` của một lần thu: vắng là người bấm chưa được hỏi. */
export function seatedChoice(value: unknown): { keepSeated?: boolean } {
  if (value === undefined) return {}
  if (typeof value !== 'boolean') throw new AppError(400, 'INVALID_SEATED_CHOICE', 'Chọn khách còn ngồi hoặc trả bàn.')
  return { keepSeated: value }
}

export function receivingAccount(value: unknown): ReceivingAccount {
  if (value === undefined) return 'PRIMARY'
  if (value !== 'PRIMARY' && value !== 'BACKUP') {
    throw new AppError(400, 'INVALID_RECEIVING_ACCOUNT', 'Tài khoản nhận tiền phải là PRIMARY hoặc BACKUP.')
  }
  return value
}

/**
 * Mã giao dịch in trên phiếu của máy thẻ. Từ chối mọi chuỗi có từ 13 đến 19 chữ số (kể cả khi viết cách ra): đó là độ dài
 * của số thẻ, và hệ thống không được giữ số thẻ.
 */
export function cardReference(value: unknown): string {
  const reference = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (/\d(?:[ ./-]*\d){12,18}/.test(reference)) {
    throw new AppError(422, 'CARD_NUMBER_NOT_ALLOWED', 'Không nhập số thẻ. Chỉ nhập mã giao dịch in trên phiếu của máy thẻ.')
  }
  if (!/^[A-Z0-9][A-Z0-9 ./-]{3,39}$/.test(reference)) {
    throw new AppError(422, 'INVALID_CARD_REFERENCE', 'Nhập mã giao dịch in trên phiếu của máy thẻ, từ 4 đến 40 chữ và số.')
  }
  return reference
}

/** Cách khách trả một lần cho nhiều bill, chung cho "Thu chung" và bill gộp. */
export function collectionInput(body: Record<string, unknown>): CollectionInput {
  const { method } = body
  if (method !== 'CASH' && method !== 'BANK_TRANSFER' && method !== 'CARD') {
    throw new AppError(400, 'INVALID_PAYMENT_METHOD', 'Thu chung chỉ nhận tiền mặt, chuyển khoản hoặc thẻ.')
  }
  const input: CollectionInput = {
    expectedTotalVnd: moneyValue(body.expectedTotalVnd, 'INVALID_EXPECTED_TOTAL', 1),
    method, idempotencyKey: body.idempotencyKey as string,
  }
  if (method === 'CASH') input.tenderedAmountVnd = moneyValue(body.tenderedAmountVnd, 'INVALID_TENDERED_AMOUNT', 1)
  if (method === 'CARD') input.cardReference = cardReference(body.cardReference)
  if (body.acknowledgePendingOrders === true) input.acknowledgePendingOrders = true
  if (method === 'BANK_TRANSFER') {
    input.account = receivingAccount(body.account)
    input.observedTransfer = body.observedTransfer === true
    if (body.receivedAmountVnd !== undefined) input.receivedAmountVnd = moneyValue(body.receivedAmountVnd, 'INVALID_RECEIVED_AMOUNT', 1)
    if (body.proofSkipReason !== undefined) input.proofSkipReason = reasonText(body.proofSkipReason, 'INVALID_PROOF_SKIP_REASON')
  }
  return input
}
