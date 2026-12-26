/** Đợt 3, Việc 4 — công nợ khách. Ghi nợ một bill thì đi qua `POST /bills/:id/payments` với `method: "CREDIT"`. */
import { Router } from 'express'

import { requireAnyPermission, requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { idempotencyTransaction, idempotent, requireBodyIdempotencyKey } from '../../middleware/idempotency.js'
import { assertPhoneDisclosureAllowed, phoneDisclosureLimiter } from '../bookings/phone-rate-limit.js'
import {
  decideDebtRequest, getDebtBook, repayDebt, requestDebtApproval, revealDebtPhone, setDebtLimit, setUnpaidNote,
  voidDebtPayment, type DebtPaymentMethod,
} from './debt.repository.js'
import { cardReference, moneyValue, objectBody, positiveInteger, reasonText } from './request-values.js'

export const debtRouter: Router = Router()

const id = (value: unknown) => positiveInteger(value, 'INVALID_ID', 'Mã gửi lên không hợp lệ.')

function repaymentMethod(value: unknown): DebtPaymentMethod {
  if (value !== 'CASH' && value !== 'BANK_TRANSFER' && value !== 'CARD') {
    throw new AppError(400, 'INVALID_PAYMENT_METHOD', 'Phương thức thanh toán không hợp lệ.')
  }
  return value
}

debtRouter.get(
  '/', requireAuthentication, requireAnyPermission('payment.collect', 'debt.limit.manage', 'report.read'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(await getDebtBook(requireAuthenticatedActor(request)))
  },
)

debtRouter.put(
  '/limits/:referrerId', requireAuthentication, requireCsrfProtection, requirePermission('debt.limit.manage'),
  async (request, response) => {
    const { limitVnd } = objectBody(request.body)
    await setDebtLimit(requireAuthenticatedActor(request), {
      referrerId: id(request.params.referrerId),
      limitVnd: limitVnd === null ? null : moneyValue(limitVnd, 'INVALID_DEBT_LIMIT', 0),
    })
    response.status(204).end()
  },
)

debtRouter.post(
  '/requests', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  async (request, response) => {
    const body = objectBody(request.body)
    await requestDebtApproval(requireAuthenticatedActor(request), {
      billId: id(body.billId), referrerId: id(body.referrerId), reason: reasonText(body.reason, 'INVALID_DEBT_REASON'),
    })
    response.status(204).end()
  },
)

/** Repository kiểm lại Chủ quán hoặc Admin có quyền sửa. */
debtRouter.post(
  '/requests/:requestId/decide', requireAuthentication, requireCsrfProtection, requirePermission('debt.limit.manage'),
  async (request, response) => {
    const body = objectBody(request.body)
    if (typeof body.approve !== 'boolean') throw new AppError(400, 'INVALID_DECISION', 'Chọn duyệt hoặc từ chối.')
    await decideDebtRequest(requireAuthenticatedActor(request), {
      requestId: id(request.params.requestId), approve: body.approve, reason: reasonText(body.reason, 'INVALID_DEBT_REASON'),
    })
    response.status(204).end()
  },
)

debtRouter.put(
  '/unpaid-notes/:visitId', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  async (request, response) => {
    const { note } = objectBody(request.body)
    await setUnpaidNote(requireAuthenticatedActor(request), {
      visitId: id(request.params.visitId), note: note === null ? null : reasonText(note, 'INVALID_UNPAID_NOTE'),
    })
    response.status(204).end()
  },
)

const money = (route: string) => [
  requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent(route),
]

debtRouter.post('/:debtId/payments', ...money('POST /debts/:id/payments'), async (request, response) => {
  const body = objectBody(request.body)
  const method = repaymentMethod(body.method)
  response.status(201).json({ debt: await repayDebt(requireAuthenticatedActor(request), {
    debtId: id(request.params.debtId),
    method,
    ...(method === 'CARD' ? { cardReference: cardReference(body.cardReference) } : {}),
    amountVnd: moneyValue(body.amountVnd, 'INVALID_REPAYMENT_AMOUNT'),
    observedTransfer: body.observedTransfer === true,
    idempotencyKey: body.idempotencyKey as string,
  }, idempotencyTransaction(response)) })
})

debtRouter.post(
  '/:debtId/payments/:paymentId/void', ...money('POST /debts/:id/payments/:id/void'),
  async (request, response) => {
    const body = objectBody(request.body)
    response.json({ debt: await voidDebtPayment(requireAuthenticatedActor(request), {
      debtId: id(request.params.debtId), paymentId: id(request.params.paymentId),
      reason: reasonText(body.reason, 'INVALID_DEBT_REASON'), idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response)) })
  },
)

debtRouter.post(
  '/:debtId/phone:reveal', requireAuthentication, requireCsrfProtection,
  requireAnyPermission('payment.collect', 'report.read'), requirePermission('customer.phone.reveal'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const debtId = id(request.params.debtId)
    assertPhoneDisclosureAllowed(phoneDisclosureLimiter, actor.userId, `d${debtId}`)
    const phoneNumber = await revealDebtPhone(actor, debtId)
    response.set('Cache-Control', 'no-store, private, max-age=0').set('Pragma', 'no-cache').json({ phoneNumber })
  },
)
