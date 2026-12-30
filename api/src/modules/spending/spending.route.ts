/** API của trang "Đề xuất chi". Đề xuất chỉ sinh ra từ nhóm Telegram; ở đây xem, sửa số tiền và chọn người duyệt. */
import { Router, type Request } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { objectOf, positiveId } from '../inventory/inventory.model.js'
import { PROPOSAL_STATUSES, type ProposalStatus } from './spending.model.js'
import {
  ANONYMOUS_SENDER, botStatus, listPeople, listProposals, listSenders, readProposal, readReceipt, setPersonRoles, setProposalAmount,
  totalsOf, type ProposalFilter,
} from './spending-view.repository.js'

export const spendingRouter: Router = Router()

const DAY_MS = 86_400_000
const VENUE_OFFSET_MS = 7 * 3_600_000
/** Khớp khu Kế toán: dài hơn một quý thì xem từng quý. */
const MAX_RANGE_DAYS = 92
/** Khớp CHECK của cột `amount_vnd`. */
const MAX_AMOUNT_VND = 100_000_000_000

spendingRouter.use(requireAuthentication, requirePermission('spending.read'), (_request, response, next) => {
  response.setHeader('Cache-Control', 'private, no-store')
  next()
})

const bad = (message: string) => new AppError(422, 'INVALID_SPENDING_FILTER', message)

/** Nửa đêm giờ Việt Nam. Dùng ngày lịch, không dùng ngày kinh doanh: khớp với ngày người xem thấy trong Telegram. */
function midnightOf(value: unknown): number {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) throw bad('Ngày không hợp lệ.')
  return time - VENUE_OFFSET_MS
}

function wholeNumber(value: unknown, label: string): number | null {
  if (value === undefined) return null
  const parsed = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : NaN
  if (Number.isNaN(parsed)) throw bad(`${label} không hợp lệ.`)
  return parsed
}

function filterOf({ query }: Request): ProposalFilter & { status: ProposalStatus | null } {
  const since = midnightOf(query.from)
  const last = midnightOf(query.to)
  if (since > last) throw bad('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
  if ((last - since) / DAY_MS >= MAX_RANGE_DAYS) throw bad(`Mỗi lần xem tối đa ${MAX_RANGE_DAYS} ngày.`)
  const minVnd = wholeNumber(query.min, 'Số tiền từ')
  const maxVnd = wholeNumber(query.max, 'Số tiền đến')
  if (minVnd !== null && maxVnd !== null && minVnd > maxVnd) throw bad('Số tiền từ phải nhỏ hơn hoặc bằng số tiền đến.')
  const status = query.status === undefined ? null : PROPOSAL_STATUSES.find((known) => known === query.status)
  if (status === undefined) throw bad('Trạng thái không hợp lệ.')
  return {
    since: new Date(since), before: new Date(last + DAY_MS), minVnd, maxVnd, status, unknownAmount: query.unknown === '1',
    sender: query.sender === ANONYMOUS_SENDER ? ANONYMOUS_SENDER : wholeNumber(query.sender, 'Người gửi'),
  }
}

spendingRouter.get('/proposals', async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  const { status, ...filter } = filterOf(request)
  const [proposals, senders, bot] = await Promise.all([listProposals(actor, filter), listSenders(actor), botStatus(actor)])
  response.json({
    items: status === null ? proposals : proposals.filter((proposal) => proposal.status === status),
    totals: totalsOf(proposals), senders, bot,
  })
})

spendingRouter.get('/proposals/:id', async (request, response) => {
  response.json(await readProposal(requireAuthenticatedActor(request), positiveId(request.params.id)))
})

spendingRouter.get('/proposals/:id/receipts/:receiptId', async (request, response) => {
  const { contentType, bytes } = await readReceipt(
    requireAuthenticatedActor(request), positiveId(request.params.id), positiveId(request.params.receiptId))
  response.json({ receipt: { contentType, dataBase64: bytes.toString('base64') } })
})

const invalid = (message: string) => new AppError(422, 'INVALID_SPENDING_INPUT', message)

function versionOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw invalid('Thiếu phiên bản đang xem.')
  return value
}

spendingRouter.patch(
  '/proposals/:id/amount', requirePermission('spending.amount.edit'), requireCsrfProtection,
  async (request, response) => {
    const { amountVnd, expectedVersion } = objectOf(request.body, ['amountVnd', 'expectedVersion'])
    if (typeof amountVnd !== 'number' || !Number.isSafeInteger(amountVnd) || amountVnd < 1 || amountVnd > MAX_AMOUNT_VND) {
      throw invalid('Số tiền phải là số nguyên từ 1 đ đến 100 tỷ.')
    }
    await setProposalAmount(requireAuthenticatedActor(request), positiveId(request.params.id), {
      amountVnd, expectedVersion: versionOf(expectedVersion),
    })
    response.json({ ok: true })
  },
)

spendingRouter.get('/people', requirePermission('spending.people.manage'), async (request, response) => {
  response.json({ people: await listPeople(requireAuthenticatedActor(request)) })
})

spendingRouter.patch(
  '/people/:telegramUserId', requirePermission('spending.people.manage'), requireCsrfProtection,
  async (request, response) => {
    const { canApprove, canPay, expectedVersion } = objectOf(request.body, ['canApprove', 'canPay', 'expectedVersion'])
    if (typeof canApprove !== 'boolean' || typeof canPay !== 'boolean') throw invalid('Quyền phải là bật hoặc tắt.')
    await setPersonRoles(requireAuthenticatedActor(request), positiveId(request.params.telegramUserId), {
      canApprove, canPay, expectedVersion: versionOf(expectedVersion),
    })
    response.json({ ok: true })
  },
)
