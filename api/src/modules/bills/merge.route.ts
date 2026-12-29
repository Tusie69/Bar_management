/** Đợt 4, phiên F — gộp bill nhiều bàn thành một tờ. Người có quyền thu tiền thì gộp, bỏ gộp và thu được. */
import { Router, type Response } from 'express'

import { requireAnyPermission, requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import {
  afterIdempotencyCommit, idempotencyTransaction, idempotent, requireBodyIdempotencyKey,
} from '../../middleware/idempotency.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import { MAX_GROUP_BILLS } from './group.repository.js'
import { addToMerge, collectMerge, getMerge, mergeBills, previewMerge, removeFromMerge } from './merge.repository.js'
import { collectionInput, moneyValue, objectBody, positiveInteger } from './request-values.js'

export const billMergeRouter: Router = Router()

const visitId = (value: unknown) => positiveInteger(value, 'INVALID_VISIT_ID', 'Mã lượt khách không hợp lệ.')
const mergeId = (value: unknown) => positiveInteger(value, 'INVALID_MERGE_ID', 'Mã bill gộp không hợp lệ.')

/** Bàn trả và các bàn gộp vào, không trùng nhau. */
function tables(body: Record<string, unknown>): { payerVisitId: number; visitIds: number[] } {
  const payerVisitId = visitId(body.payerVisitId)
  const visitIds = Array.isArray(body.visitIds) ? body.visitIds.map(visitId) : []
  if (!visitIds.length || visitIds.length >= MAX_GROUP_BILLS || new Set([payerVisitId, ...visitIds]).size !== visitIds.length + 1) {
    throw new AppError(400, 'INVALID_BILL_MERGE', 'Chọn ít nhất một bàn khác bàn trả để gộp.')
  }
  return { payerVisitId, visitIds }
}

const publish = (response: Response, actor: AuthenticatedActor) =>
  afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))

const collector = [requireAuthentication, requireCsrfProtection, requirePermission('payment.collect')]
const acknowledged = (body: Record<string, unknown>) => ({
  ...(body.acknowledgePendingOrders === true ? { acknowledgePendingOrders: true } : {}), idempotencyKey: body.idempotencyKey as string,
})

billMergeRouter.post('/preview', ...collector, async (request, response) => {
  response.setHeader('Cache-Control', 'private, no-store')
  response.json({ preview: await previewMerge(requireAuthenticatedActor(request), tables(objectBody(request.body))) })
})

billMergeRouter.get(
  '/:mergeId', requireAuthentication, requireAnyPermission('payment.collect', 'payment.void', 'report.read'),
  async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store')
    response.json({ merge: await getMerge(requireAuthenticatedActor(request), mergeId(request.params.mergeId)) })
  },
)

billMergeRouter.post(
  '/', ...collector, requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-merges'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const merge = await mergeBills(actor, {
      ...tables(body), expectedTotalVnd: moneyValue(body.expectedTotalVnd, 'INVALID_EXPECTED_TOTAL', 1), ...acknowledged(body),
    }, idempotencyTransaction(response))
    publish(response, actor)
    response.status(201).json({ merge })
  },
)

billMergeRouter.post(
  '/:mergeId/bills', ...collector, requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-merges/:id/bills'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    const merge = await addToMerge(actor, {
      mergeId: mergeId(request.params.mergeId), visitId: visitId(body.visitId),
      expectedAddedVnd: moneyValue(body.expectedAddedVnd, 'INVALID_EXPECTED_TOTAL', 1), ...acknowledged(body),
    }, idempotencyTransaction(response))
    publish(response, actor)
    response.status(201).json({ merge })
  },
)

billMergeRouter.post(
  '/:mergeId/bills/:billId/remove', ...collector,
  requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-merges/:id/bills/:id/remove'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const merge = await removeFromMerge(actor, {
      mergeId: mergeId(request.params.mergeId),
      billId: positiveInteger(request.params.billId, 'INVALID_BILL_ID', 'Mã bill không hợp lệ.'),
      idempotencyKey: objectBody(request.body).idempotencyKey as string,
    }, idempotencyTransaction(response))
    publish(response, actor)
    response.json({ merge })
  },
)

billMergeRouter.post(
  '/:mergeId/collect', ...collector, requireBodyIdempotencyKey('idempotencyKey'), idempotent('POST /bill-merges/:id/collect'),
  async (request, response) => {
    const body = objectBody(request.body)
    const actor = requireAuthenticatedActor(request)
    if (!Array.isArray(body.keepSeatedVisitIds)) {
      throw new AppError(400, 'INVALID_SEATED_CHOICE', 'Chọn bàn nào khách còn ngồi, bàn nào trả bàn.')
    }
    const result = await collectMerge(actor, {
      ...collectionInput(body), mergeId: mergeId(request.params.mergeId), keepSeatedVisitIds: body.keepSeatedVisitIds.map(visitId),
    }, idempotencyTransaction(response))
    publish(response, actor)
    response.status(201).json(result)
  },
)
