/**
 * TU-45 — năm endpoint của bill đã chốt, cộng một endpoint trả lời "chưa làm".
 *
 * Venue KHÔNG bao giờ đọc từ request: nó nằm trong session (`actor.venueId`),
 * nên một máy của quán A không chốt được bill của quán B kể cả khi nó biết
 * `visitId` của quán B.
 *
 * Validator ở đây chỉ kiểm HÌNH DẠNG payload. Mọi luật nghiệp vụ — Phiên còn
 * mở, còn món, không còn yêu cầu hủy treo, chưa có bill đang mở — nằm trong
 * repository, trong cùng transaction đang giữ khóa Phiên.
 *
 * Quyền: `payment.collect`, thuộc OWNER, ADMIN và CASHIER (migration 0027).
 * Phục vụ ĐỌC được bill (`order.read`) nhưng không chốt được. Quyết định nghiệp
 * vụ "Phục vụ chốt bill" mâu thuẫn phân quyền 15/11, và mockup NA-44 đánh dấu
 * điểm đó là CHỜ BA CHỐT — nên tuần này đi theo phân quyền đã có, vì cấp quyền
 * thu tiền rồi thu hồi giữa ca là việc không ai muốn làm.
 */
import { Router } from 'express'

import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { requireAuthentication, requireCsrfProtection, requireAnyPermission, requirePermission } from '../../auth/auth.middleware.js'
import { AppError } from '../../errors/app-error.js'
import {
  afterIdempotencyCommit,
  idempotencyTransaction,
  idempotent,
  requireBodyIdempotencyKey,
} from '../../middleware/idempotency.js'
import { assertNoteHasNoPhoneNumber } from '../../security/note-privacy.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import {
  BILL_FEATURES_IN_DEVELOPMENT,
  type CapturePaymentInput,
  type CloseBillInput,
  type CreditInput,
  type PaymentMethod,
  type SplitSelection,
} from './bill.model.js'
import {
  closeBill, getBill, getSessionBills, listOpenBills, listOutstandingBills, previewBill,
} from './bill.repository.js'
import { capturePayment, confirmPayment, getPayment, recalculateBill } from './payment.repository.js'
import { readPaymentFeatures } from './payment-features.js'
import { parseProofImage } from './proof-image.js'
import { addTransferProof, listTransferProofs, readTransferProof } from './proof.repository.js'
import { getRefundOptions, previewRefund, refundBillItems } from './refund.repository.js'
import {
  cardReference, moneyValue, objectBody, positiveInteger, reasonText, receivingAccount, refundItems, refundMethod, seatedChoice,
} from './request-values.js'
import { previewSplit, readSplitDraft, splitBill, undoSplit } from './split.repository.js'
import { listSettledBills, voidPaidBill } from './void.repository.js'

export const billRouter: Router = Router()

const businessDatePattern = /^\d{4}-\d{2}-\d{2}$/

function businessDateParam(value: unknown): string {
  if (typeof value !== 'string' || !businessDatePattern.test(value)) {
    throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày kinh doanh phải có dạng YYYY-MM-DD.')
  }
  return value
}

/**
 * Mã Phiên trên query string.
 *
 * Thẻ việc viết `?session=`, nhưng trong repo này "session" đã mang nghĩa khác:
 * `auth_sessions`, `session-lifecycle.ts` — phiên ĐĂNG NHẬP. Phiên bàn ở mọi
 * endpoint khác là `visitId`. Hai nghĩa cho một chữ trong cùng một API là cách
 * để một bug ngồi yên sáu tháng, nên endpoint nhận cả hai tên và tài liệu
 * khuyến nghị `visitId`.
 */
function visitIdFromQuery(query: Record<string, unknown>): number {
  const raw = query.visitId ?? query.session
  if (raw === undefined) {
    throw new AppError(400, 'INVALID_VISIT_ID', 'Thiếu mã Phiên bàn (visitId).')
  }
  return positiveInteger(raw, 'INVALID_VISIT_ID', 'visitId phải là số nguyên dương.')
}

/**
 * Con số SẼ được chốt, cùng lý do chưa chốt được.
 *
 * `GET`, nên nó không ghi gì và không đổi trạng thái bàn. Quyền `order.read`
 * chứ không phải `payment.collect`: đây là một con số để xem trước, và Phục vụ
 * đọc được đơn thì đọc được tổng của đơn — họ vẫn là người đưa nó cho khách xem.
 */
billRouter.get(
  '/preview',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const visitId = visitIdFromQuery(request.query)
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ preview: await previewBill(requireAuthenticatedActor(request), visitId) })
  },
)

/**
 * Màn 1 — Phiên đang mở của một ngày kinh doanh, kèm số đếm cho bộ lọc.
 *
 * Một cụm bàn ghép cho ra đúng một hàng: cả cụm dùng một Phiên, nên "cụm bàn
 * ghép chỉ có 1 thẻ" đúng tự nhiên.
 */
billRouter.get(
  '/',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const businessDate = businessDateParam((request.query as Record<string, unknown>).businessDate)
    response.setHeader('Cache-Control', 'private, no-cache')
    response.json(await listOpenBills(requireAuthenticatedActor(request), businessDate))
  },
)

/**
 * Chốt bill.
 *
 * Mã chống trùng nằm TRONG body (`idempotencyKey`), không phải header — đúng
 * hợp đồng của module gọi món, nên mọi client (kể cả mock và E2E) chỉ phải nhớ
 * một chỗ. Mã là BẮT BUỘC: một lần bấm "Chốt bill" không có mã thì hai lần chạm
 * vào cùng cái nút sẽ thành hai bill cho một bàn.
 */
billRouter.post(
  '/',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('POST /bills'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const visitId = positiveInteger(body.visitId, 'INVALID_VISIT_ID', 'visitId phải là số nguyên dương.')
    const expectedTotalVnd = body.expectedTotalVnd === undefined || body.expectedTotalVnd === null
      ? undefined
      : positiveInteger(body.expectedTotalVnd, 'INVALID_EXPECTED_TOTAL', 'Tổng tiền mong đợi không hợp lệ.')

    const input: CloseBillInput = { visitId, idempotencyKey: body.idempotencyKey as string }
    if (expectedTotalVnd !== undefined) input.expectedTotalVnd = expectedTotalVnd
    if (body.acknowledgePendingOrders === true) input.acknowledgePendingOrders = true
    const bill = await closeBill(actor, input, idempotencyTransaction(response))

    // Phát SSE chỉ SAU KHI transaction chống trùng đã bền. Transaction đó được
    // giữ qua cả route handler, nên gọi thẳng `publishCommittedFloorChange` ở
    // đây sẽ phát một event cho dữ liệu chưa commit — và một thiết bị khác sẽ
    // đọc lại rồi không thấy gì.
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json({ bill })
  },
)


/**
 * NA-45 — mọi hoá đơn của một Phiên, cộng phần món chưa lên hoá đơn.
 *
 * Màn Thu ngân đọc endpoint này cho các bước Chi tiết → Chọn phương thức → Thu
 * tiền. Quyền `order.read`: Phục vụ và Bartender cũng phải xem được hoá đơn họ
 * vừa đưa khách, chỉ không thu tiền.
 *
 * Đặt TRƯỚC `/:billId` vì "session" sẽ bị route đó nuốt như một mã bill.
 */
billRouter.get(
  '/session/:visitId',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const visitId = positiveInteger(request.params.visitId, 'INVALID_VISIT_ID', 'visitId phải là số nguyên dương.')
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ session: await getSessionBills(requireAuthenticatedActor(request), visitId) })
  },
)

/* ------------------------- đợt 4: tách bill theo món ------------------------ */

const visitIdOf = (value: unknown) => positiveInteger(value, 'INVALID_VISIT_ID', 'visitId phải là số nguyên dương.')

function splitSelection(value: unknown): SplitSelection[] {
  const invalid = () => new AppError(400, 'INVALID_SPLIT_SELECTION', 'Chọn ít nhất một phần món để tách.')
  if (!Array.isArray(value) || !value.length || value.length > 500) throw invalid()
  const selection = value.map((entry) => {
    const { orderLineId, quantity } = objectBody(entry)
    if (typeof orderLineId !== 'number' || typeof quantity !== 'number'
      || !Number.isSafeInteger(orderLineId) || !Number.isSafeInteger(quantity) || orderLineId < 1 || quantity < 1) throw invalid()
    return { orderLineId, quantity }
  })
  if (new Set(selection.map((entry) => entry.orderLineId)).size !== selection.length) throw invalid()
  return selection
}

function splitNote(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const note = typeof value === 'string' ? value.trim() : null
  if (note === null || note.length > 100) throw new AppError(422, 'INVALID_SPLIT_NOTE', 'Ghi chú tối đa 100 ký tự.')
  return note || undefined
}

/** Món chưa thu của bàn, theo từng dòng đơn, để chọn phần trả trước. */
billRouter.get(
  '/session/:visitId/split', requireAuthentication, requirePermission('payment.collect'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ draft: await readSplitDraft(requireAuthenticatedActor(request), visitIdOf(request.params.visitId)) })
  },
)

/** Chỉ tính, không ghi gì. `POST` vì phần món được chọn dài hơn một đường dẫn. */
billRouter.post(
  '/split/preview', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  async (request, response) => {
    const body = objectBody(request.body)
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({
      preview: await previewSplit(requireAuthenticatedActor(request), visitIdOf(body.visitId), splitSelection(body.selection)),
    })
  },
)

billRouter.post(
  '/split', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bills/split'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const note = splitNote(body.note)
    if (!Array.isArray(body.openBillIds)) throw new AppError(400, 'INVALID_OPEN_BILLS', 'Thiếu danh sách tạm tính đang mở của bàn.')
    const result = await splitBill(actor, {
      visitId: visitIdOf(body.visitId),
      selection: splitSelection(body.selection),
      openBillIds: body.openBillIds.map((id) => positiveInteger(id, 'INVALID_BILL_ID', 'Mã bill không hợp lệ.')),
      expectedNowTotalVnd: positiveInteger(body.expectedNowTotalVnd, 'INVALID_EXPECTED_TOTAL', 'Tổng tiền mong đợi không hợp lệ.'),
      ...(note === undefined ? {} : { note }),
      ...(body.acknowledgePendingOrders === true ? { acknowledgePendingOrders: true } : {}),
      idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json(result)
  },
)

/** Bỏ một tờ tách chưa thu: món về lại phần còn lại của bàn. */
billRouter.post(
  '/:billId/unsplit', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bills/:id/unsplit'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const result = await undoSplit(actor, {
      billId: positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'Mã bill không hợp lệ.'),
      idempotencyKey: objectBody(request.body).idempotencyKey as string,
    }, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.json(result)
  },
)

/** Khoản chưa thu của lượt khách đã đóng. Đặt trước `/:billId` cùng lý do với `/session`. */
billRouter.get(
  '/outstanding',
  requireAuthentication,
  requirePermission('payment.collect'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(await listOutstandingBills(requireAuthenticatedActor(request)))
  },
)

/** Bill đã thu và đã huỷ của một ngày kinh doanh; vắng `businessDate` = ca đang chạy. */
billRouter.get(
  '/settled',
  requireAuthentication,
  requireAnyPermission('payment.collect', 'payment.void', 'report.read'),
  async (request, response) => {
    const { businessDate } = request.query
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(await listSettledBills(
      requireAuthenticatedActor(request), businessDate === undefined ? undefined : businessDateParam(businessDate),
    ))
  },
)

/** Món bị huỷ sau khi xuất bill: thay bill chưa thu bằng bill mới đúng số tiền (404). */
billRouter.post(
  '/:billId/recalculate',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('POST /bills/:id/recalculate'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    const result = await recalculateBill(
      actor, { billId, idempotencyKey: body.idempotencyKey as string }, idempotencyTransaction(response),
    )
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json(result)
  },
)

billRouter.get(
  '/:billId',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ bill: await getBill(requireAuthenticatedActor(request), billId) })
  },
)

/* --------------------------- TU-46: thanh toán --------------------------- */

const PAYMENT_METHODS = new Set<PaymentMethod>(['CASH', 'BANK_TRANSFER', 'CREDIT', 'CARD'])

function paymentMethod(value: unknown): PaymentMethod {
  if (typeof value !== 'string' || !PAYMENT_METHODS.has(value as PaymentMethod)) {
    throw new AppError(400, 'INVALID_PAYMENT_METHOD', 'Phương thức thanh toán không hợp lệ.')
  }
  return value as PaymentMethod
}

function creditInput(value: unknown): CreditInput {
  const { referrerId, customerName, phoneNumber, overLimitReason } = objectBody(value)
  const name = typeof customerName === 'string' ? customerName.replace(/\s+/g, ' ').trim() : ''
  if (!name || name.length > 120) throw new AppError(422, 'INVALID_CUSTOMER_NAME', 'Nhập tên khách nợ, tối đa 120 ký tự.')
  assertNoteHasNoPhoneNumber(name)
  if (typeof phoneNumber !== 'string') throw new AppError(422, 'INVALID_PHONE_NUMBER', 'Nhập số điện thoại khách nợ.')
  return {
    referrerId: positiveInteger(referrerId, 'INVALID_REFERRER_ID', 'Chọn nhân viên đứng ra.'),
    customerName: name,
    phoneNumber,
    ...(overLimitReason === undefined ? {} : { overLimitReason: reasonText(overLimitReason, 'INVALID_DEBT_REASON') }),
  }
}

/**
 * Tạo giao dịch thanh toán.
 *
 * Tiền mặt: một bước, về `CAPTURED` ngay và Phiên đóng. Chuyển khoản: dừng ở
 * `PENDING` kèm chuỗi QR, chờ `/confirm`.
 *
 * Ghi nợ: một bước, cần `credit` (người đứng ra, tên khách, số điện thoại). Quán chưa bật thì repository trả
 * `422 PAYMENT_METHOD_NOT_AVAILABLE` như trước, và database chỉ nhận dòng CREDIT có người đứng ra.
 */
billRouter.post(
  '/:billId/payments',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('POST /bills/:id/payments'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    const method = paymentMethod(body.method)

    const input: CapturePaymentInput = {
      billId, method, ...seatedChoice(body.keepSeated), idempotencyKey: body.idempotencyKey as string,
    }
    if (method === 'CASH') {
      input.tenderedAmountVnd = positiveInteger(
        body.tenderedAmountVnd,
        'INVALID_TENDERED_AMOUNT',
        'Số tiền khách đưa không hợp lệ.',
      )
    }
    if (method === 'BANK_TRANSFER') input.account = receivingAccount(body.account)
    if (method === 'CREDIT' && body.credit !== undefined) input.credit = creditInput(body.credit)
    if (method === 'CARD') input.cardReference = cardReference(body.cardReference)
    if (body.acknowledgePendingOrders === true) input.acknowledgePendingOrders = true

    const result = await capturePayment(actor, input, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json(result)
  },
)

/**
 * Xác nhận TAY một giao dịch chuyển khoản (TN-09).
 *
 * `observedTransfer` phải là `true` tường minh: người bấm đang thay một cổng
 * thanh toán khẳng định tiền đã về, và dấu tick đó là thứ duy nhất phân biệt
 * "đã xem sao kê" với "bấm cho xong".
 */
billRouter.post(
  '/:billId/payments/:paymentId/confirm',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('POST /bills/:id/payments/:id/confirm'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const result = await confirmPayment(
      actor,
      {
        billId: positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.'),
        paymentId: positiveInteger(
          request.params.paymentId,
          'INVALID_PAYMENT_ID',
          'paymentId phải là số nguyên dương.',
        ),
        observedTransfer: body.observedTransfer === true,
        ...seatedChoice(body.keepSeated),
        ...(body.acknowledgePendingOrders === true ? { acknowledgePendingOrders: true } : {}),
        ...(body.receivedAmountVnd === undefined ? {} : {
          receivedAmountVnd: positiveInteger(
            body.receivedAmountVnd, 'INVALID_RECEIVED_AMOUNT', 'Số tiền đã nhận không hợp lệ.',
          ),
        }),
        ...(body.proofSkipReason === undefined ? {} : {
          proofSkipReason: reasonText(body.proofSkipReason, 'INVALID_PROOF_SKIP_REASON'),
        }),
        idempotencyKey: body.idempotencyKey as string,
      },
      idempotencyTransaction(response),
    )
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.json(result)
  },
)

/** Đợt 3 — ảnh chuyển khoản. Người xem được bill của quán thì xem được ảnh; chỉ người thu tiền thêm được. */
billRouter.get('/:billId/proofs', requireAuthentication, requirePermission('order.read'), async (request, response) => {
  const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
  response.setHeader('Cache-Control', 'private, no-store')
  response.json({ proofs: await listTransferProofs(requireAuthenticatedActor(request), billId) })
})

billRouter.get(
  '/:billId/proofs/:proofId',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    const proofId = positiveInteger(request.params.proofId, 'INVALID_PROOF_ID', 'proofId phải là số nguyên dương.')
    const { contentType, bytes } = await readTransferProof(requireAuthenticatedActor(request), billId, proofId)
    response.setHeader('Cache-Control', 'private, no-store')
    // Trả trong JSON chứ không phải một đường dẫn ảnh: không ai mở hay gửi lại được ảnh khi chỉ có địa chỉ.
    response.json({ proof: { contentType, dataBase64: bytes.toString('base64') } })
  },
)

billRouter.post(
  '/:billId/proofs',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('payment.collect'),
  async (request, response) => {
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    const image = parseProofImage(objectBody(request.body).dataBase64)
    response.setHeader('Cache-Control', 'private, no-store')
    response.status(201).json({ proofs: await addTransferProof(requireAuthenticatedActor(request), billId, image) })
  },
)

/**
 * Đọc lại một giao dịch — nút "Kiểm tra" của Màn 6.
 *
 * `GET`, và đó là cả điểm: nó KHÔNG tự đóng bill dù đọc thấy gì. Chưa có cổng
 * thanh toán, nên không có nguồn nào ngoài con mắt của nhân viên để nói rằng
 * tiền đã về.
 */
billRouter.get(
  '/:billId/payments/:paymentId',
  requireAuthentication,
  requirePermission('order.read'),
  async (request, response) => {
    const billId = positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    const paymentId = positiveInteger(
      request.params.paymentId,
      'INVALID_PAYMENT_ID',
      'paymentId phải là số nguyên dương.',
    )
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ payment: await getPayment(requireAuthenticatedActor(request), billId, paymentId) })
  },
)

/**
 * Huỷ bill đã thu và hoàn tiền (đợt 3, Việc 2).
 *
 * Quán chưa bật tính năng thì trả đúng câu 501 như trước đợt 3 và không đổi gì (có test canh ở `bill-close`).
 */
billRouter.post(
  '/:billId/void',
  requireAuthentication,
  requireCsrfProtection,
  requireAnyPermission('payment.void', 'payment.collect'),
  async (request, _response, next) => {
    positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')
    if (!(await readPaymentFeatures(requireAuthenticatedActor(request))).voidPaid) {
      throw new AppError(501, 'BILL_VOID_NOT_AVAILABLE', 'Quán chưa bật tính năng huỷ bill đã thu.', {
        status: 'IN_DEVELOPMENT',
        feature: BILL_FEATURES_IN_DEVELOPMENT.find((flag) => flag.feature === 'VOID_PAID_BILL')?.feature,
      })
    }
    next()
  },
  requirePermission('payment.void'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('POST /bills/:id/void'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const result = await voidPaidBill(actor, {
      billId: positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.'),
      refundMethod: refundMethod(body.refundMethod),
      reason: reasonText(body.reason, 'INVALID_VOID_REASON'),
      idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.json({ void: result })
  },
)

const refundBillId = (value: unknown) => positiveInteger(value, 'INVALID_BILL_ID', 'billId phải là số nguyên dương.')

/** Đợt 4: quản lý hoàn tiền từng món trên bill đã thu. Luật "chỉ quản lý, quán bật leader" nằm ở `refund-access.ts`. */
billRouter.get(
  '/:billId/refund-options', requireAuthentication, requirePermission('payment.void'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ options: await getRefundOptions(requireAuthenticatedActor(request), refundBillId(request.params.billId)) })
  },
)

/** Tính số tiền sẽ hoàn, không ghi gì. */
billRouter.post(
  '/:billId/refunds/preview', requireAuthentication, requireCsrfProtection, requirePermission('payment.void'),
  async (request, response) => {
    response.json({ preview: await previewRefund(requireAuthenticatedActor(request), {
      billId: refundBillId(request.params.billId), items: refundItems(objectBody(request.body).items),
    }) })
  },
)

billRouter.post(
  '/:billId/refunds', requireAuthentication, requireCsrfProtection, requirePermission('payment.void'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bills/:id/refunds'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const refund = await refundBillItems(actor, {
      billId: refundBillId(request.params.billId),
      items: refundItems(body.items),
      method: refundMethod(body.method),
      reason: reasonText(body.reason, 'INVALID_REFUND_REASON'),
      expectedAmountVnd: moneyValue(body.expectedAmountVnd, 'INVALID_REFUND_AMOUNT'),
      idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json({ refund })
  },
)
