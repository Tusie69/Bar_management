/** Đợt 3, Việc 5 — thu một lần cho nhiều bill của nhiều bàn không ghép. */
import { Router } from 'express'

import { requireAnyPermission, requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import {
  afterIdempotencyCommit, idempotencyTransaction, idempotent, requireBodyIdempotencyKey,
} from '../../middleware/idempotency.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import {
  collectGroup, getBillGroup, listGroupCandidates, MAX_GROUP_BILLS, previewGroup, voidGroup,
  type CollectGroupInput, type GroupMethod,
} from './group.repository.js'
import { cardReference, moneyValue, objectBody, positiveInteger, reasonText, receivingAccount, refundMethod, seatedChoice } from './request-values.js'

export const billGroupRouter: Router = Router()

function billIds(value: unknown): number[] {
  const ids = Array.isArray(value) ? value.map((id) => positiveInteger(id, 'INVALID_BILL_ID', 'Mã bill không hợp lệ.')) : []
  if (ids.length < 2 || ids.length > MAX_GROUP_BILLS || new Set(ids).size !== ids.length) {
    throw new AppError(400, 'INVALID_BILL_GROUP', `Chọn từ 2 đến ${MAX_GROUP_BILLS} bill khác nhau để thu chung.`)
  }
  return ids
}

const groupId = (value: unknown) => positiveInteger(value, 'INVALID_GROUP_ID', 'Mã lần thu chung không hợp lệ.')

function groupMethod(value: unknown): GroupMethod {
  if (value !== 'CASH' && value !== 'BANK_TRANSFER' && value !== 'CARD') {
    throw new AppError(400, 'INVALID_PAYMENT_METHOD', 'Thu chung chỉ nhận tiền mặt, chuyển khoản hoặc thẻ.')
  }
  return value
}

billGroupRouter.get(
  '/candidates', requireAuthentication, requirePermission('payment.collect'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ bills: await listGroupCandidates(requireAuthenticatedActor(request)) })
  },
)

billGroupRouter.get(
  '/preview', requireAuthentication, requirePermission('payment.collect'),
  async (request, response) => {
    const { billIds: raw } = request.query
    response.setHeader('Cache-Control', 'private, no-store')
    response.json(await previewGroup(
      requireAuthenticatedActor(request), billIds(typeof raw === 'string' ? raw.split(',').map(Number) : raw),
    ))
  },
)

billGroupRouter.get(
  '/:groupId', requireAuthentication, requireAnyPermission('payment.collect', 'payment.void', 'report.read'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ group: await getBillGroup(requireAuthenticatedActor(request), groupId(request.params.groupId)) })
  },
)

billGroupRouter.post(
  '/', requireAuthentication, requireCsrfProtection, requirePermission('payment.collect'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-groups'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const input: CollectGroupInput = {
      billIds: billIds(body.billIds),
      expectedTotalVnd: moneyValue(body.expectedTotalVnd, 'INVALID_EXPECTED_TOTAL', 1),
      method: groupMethod(body.method),
      ...seatedChoice(body.keepSeated),
      idempotencyKey: body.idempotencyKey as string,
    }
    if (input.method === 'CASH') input.tenderedAmountVnd = moneyValue(body.tenderedAmountVnd, 'INVALID_TENDERED_AMOUNT', 1)
    if (input.method === 'CARD') input.cardReference = cardReference(body.cardReference)
    if (body.acknowledgePendingOrders === true) input.acknowledgePendingOrders = true
    if (input.method === 'BANK_TRANSFER') {
      input.account = receivingAccount(body.account)
      input.observedTransfer = body.observedTransfer === true
      if (body.receivedAmountVnd !== undefined) {
        input.receivedAmountVnd = moneyValue(body.receivedAmountVnd, 'INVALID_RECEIVED_AMOUNT', 1)
      }
      if (body.proofSkipReason !== undefined) {
        input.proofSkipReason = reasonText(body.proofSkipReason, 'INVALID_PROOF_SKIP_REASON')
      }
    }
    const result = await collectGroup(actor, input, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.status(201).json(result)
  },
)

billGroupRouter.post(
  '/:groupId/void', requireAuthentication, requireCsrfProtection, requirePermission('payment.void'),
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-groups/:id/void'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const group = await voidGroup(actor, {
      groupId: groupId(request.params.groupId),
      refundMethod: refundMethod(body.refundMethod),
      reason: reasonText(body.reason, 'INVALID_VOID_REASON'),
      idempotencyKey: body.idempotencyKey as string,
    }, idempotencyTransaction(response))
    afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
    response.json({ group })
  },
)
