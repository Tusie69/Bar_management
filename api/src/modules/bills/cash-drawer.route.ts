/** Đợt 3, Việc 3 — két tiền mặt. Mọi lệnh ghi cần quyền `cash_drawer.manage`; người xem báo cáo chỉ đọc. */
import { Router } from 'express'

import { requireAnyPermission, requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { idempotencyTransaction, idempotent, requireBodyIdempotencyKey } from '../../middleware/idempotency.js'
import {
  countCashShift, EXPENSE_CATEGORIES, getCashDrawer, openCashShift, receiveCashShift, recordCashExpense, voidCashExpense,
  type ExpenseCategory,
} from './cash-drawer.repository.js'
import { moneyValue, objectBody, positiveInteger, reasonText } from './request-values.js'

export const cashDrawerRouter: Router = Router()

const write = (route: string) => [
  requireAuthentication, requireCsrfProtection, requirePermission('cash_drawer.manage'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent(route),
]

const shiftId = (value: unknown) => positiveInteger(value, 'INVALID_CASH_SHIFT_ID', 'Mã lần mở két không hợp lệ.')

function expenseCategory(value: unknown): ExpenseCategory {
  if (typeof value !== 'string' || !Object.hasOwn(EXPENSE_CATEGORIES, value)) {
    throw new AppError(422, 'INVALID_EXPENSE_CATEGORY', 'Chọn nhóm chi.')
  }
  return value as ExpenseCategory
}

cashDrawerRouter.get(
  '/', requireAuthentication, requireAnyPermission('cash_drawer.manage', 'report.read'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(await getCashDrawer(requireAuthenticatedActor(request)))
  },
)

cashDrawerRouter.post('/shifts', ...write('POST /cash-drawer/shifts'), async (request, response) => {
  const body = objectBody(request.body)
  response.status(201).json({ shift: await openCashShift(requireAuthenticatedActor(request), {
    openingVnd: moneyValue(body.openingVnd, 'INVALID_OPENING_AMOUNT', 0),
    idempotencyKey: body.idempotencyKey as string,
  }, idempotencyTransaction(response)) })
})

cashDrawerRouter.post('/shifts/:shiftId/expenses', ...write('POST /cash-drawer/shifts/:id/expenses'), async (request, response) => {
  const body = objectBody(request.body)
  response.status(201).json({ shift: await recordCashExpense(requireAuthenticatedActor(request), {
    cashShiftId: shiftId(request.params.shiftId),
    categoryCode: expenseCategory(body.categoryCode),
    amountVnd: moneyValue(body.amountVnd, 'INVALID_EXPENSE_AMOUNT'),
    reason: reasonText(body.reason, 'INVALID_EXPENSE_REASON'),
    idempotencyKey: body.idempotencyKey as string,
  }, idempotencyTransaction(response)) })
})

cashDrawerRouter.post(
  '/shifts/:shiftId/expenses/:expenseId/void', ...write('POST /cash-drawer/shifts/:id/expenses/:id/void'),
  async (request, response) => {
    const body = objectBody(request.body)
    response.json({ shift: await voidCashExpense(requireAuthenticatedActor(request), {
      cashShiftId: shiftId(request.params.shiftId),
      expenseId: positiveInteger(request.params.expenseId, 'INVALID_EXPENSE_ID', 'Mã khoản chi không hợp lệ.'),
      reason: reasonText(body.reason, 'INVALID_EXPENSE_REASON'),
      idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response)) })
  },
)

cashDrawerRouter.post('/shifts/:shiftId/count', ...write('POST /cash-drawer/shifts/:id/count'), async (request, response) => {
  const body = objectBody(request.body)
  response.json({ shift: await countCashShift(requireAuthenticatedActor(request), {
    cashShiftId: shiftId(request.params.shiftId),
    countedVnd: moneyValue(body.countedVnd, 'INVALID_COUNTED_AMOUNT', 0),
    reason: body.reason === undefined ? null : reasonText(body.reason, 'INVALID_DIFFERENCE_REASON'),
    idempotencyKey: body.idempotencyKey as string,
  }, idempotencyTransaction(response)) })
})

cashDrawerRouter.post('/shifts/:shiftId/receive', ...write('POST /cash-drawer/shifts/:id/receive'), async (request, response) => {
  const body = objectBody(request.body)
  response.json({ shift: await receiveCashShift(requireAuthenticatedActor(request), {
    cashShiftId: shiftId(request.params.shiftId), idempotencyKey: body.idempotencyKey as string,
  }, idempotencyTransaction(response)) })
})
