/** Việc 505 — API kho. Quán luôn lấy từ phiên đăng nhập, không bao giờ từ client. */
import { Router, type Request, type RequestHandler } from 'express'

import { adminScopes, isAdminHub, venueToken } from '../../auth/admin-hub.js'
import { requireAuthentication, requireAnyPermission, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { hasPermission, inspectSession } from '../../auth/auth.service.js'
import { requireAuthenticatedActor, type AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { readSessionCookie } from '../../auth/session-security.js'
import { AppError } from '../../errors/app-error.js'
import { idempotent, idempotencyTransaction } from '../../middleware/idempotency.js'
import { combineInventories } from './combined-inventory.js'
import {
  parseCount, parseDocument, parseReview, parseStockItem, parseStockItemUpdate, parseVoid, positiveId,
} from './inventory.model.js'
import {
  createStockDocument, createStockItem, getStockItem, listStockHistory, listStockItems, readVenueInventory, readVenueVariances, reviewStockVariance,
  submitStockCount, updateStockItem, vatDenied, voidStockEntry,
} from './inventory.repository.js'
import { parseRecipeEntries, parseSalesDeduction, readRecipeCatalog, saveRecipes, setSalesDeduction } from './recipe.repository.js'
import { parseVatEntries, readVatCatalog, saveVatEntries } from './vat.repository.js'

export const inventoryRouter: Router = Router()

const VARIANCE = 'stock.variance.read'
const VAT = 'stock.vat.manage'
const RECIPE = 'stock.recipe.manage'
const read: RequestHandler[] = [requireAuthentication, requirePermission('stock.read')]
const write = (...permissions: string[]): RequestHandler[] =>
  [requireAuthentication, requireCsrfProtection, ...permissions.map(requirePermission)]

/** Thiếu mã chống trùng thì bấm Lưu hai lần thành hai phiếu, nên ở đây mã là bắt buộc. */
const requireIdempotencyKey: RequestHandler = (request, _response, next) => {
  if (!request.get('Idempotency-Key')) throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Thiếu mã chống trùng.')
  next()
}

inventoryRouter.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'private, no-store')
  next()
})

const seesVariance = (request: Request) => hasPermission(requireAuthenticatedActor(request), VARIANCE)

inventoryRouter.get('/items', ...read, async (request, response) => {
  response.json(await listStockItems(requireAuthenticatedActor(request), await seesVariance(request)))
})

inventoryRouter.get('/items/:id', ...read, async (request, response) => {
  response.json(await getStockItem(
    requireAuthenticatedActor(request), positiveId(request.params.id, 'Mặt hàng'), await seesVariance(request)))
})

inventoryRouter.post('/items', ...write('stock.item.manage'), requireIdempotencyKey, idempotent('inventory.item.create'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const input = parseStockItem(request.body)
    if (typeof input.vatRateBasisPoints === 'number' && !await hasPermission(actor, VAT)) throw vatDenied()
    response.status(201).json(await createStockItem(actor, input, idempotencyTransaction(response)))
  })

inventoryRouter.put('/items/:id', ...write('stock.item.manage'), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  response.json(await updateStockItem(
    actor, positiveId(request.params.id, 'Mặt hàng'), parseStockItemUpdate(request.body), await hasPermission(actor, VAT)))
})

inventoryRouter.get('/vat', ...read, async (request, response) => {
  response.json(await readVatCatalog(requireAuthenticatedActor(request)))
})

inventoryRouter.put('/vat', ...write(VAT), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  await saveVatEntries(actor, parseVatEntries(request.body))
  response.json(await readVatCatalog(actor))
})

// Công thức pha chế không phải thứ mọi người xem kho đều cần thấy.
inventoryRouter.get('/recipes', ...read, requireAnyPermission(RECIPE, VARIANCE), async (request, response) => {
  response.json(await readRecipeCatalog(requireAuthenticatedActor(request), await seesVariance(request)))
})

inventoryRouter.put('/recipes', ...write(RECIPE), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  await saveRecipes(actor, parseRecipeEntries(request.body))
  response.json(await readRecipeCatalog(actor, await seesVariance(request)))
})

inventoryRouter.put('/sales-deduction', ...write(RECIPE), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  await setSalesDeduction(actor, parseSalesDeduction(request.body))
  response.json(await readRecipeCatalog(actor, await seesVariance(request)))
})

inventoryRouter.get('/history', ...read, async (request, response) => {
  response.json(await listStockHistory(requireAuthenticatedActor(request)))
})

inventoryRouter.post('/documents', ...write('stock.write'), requireIdempotencyKey, idempotent('inventory.document.create'),
  async (request, response) => {
    response.status(201).json(await createStockDocument(
      requireAuthenticatedActor(request), parseDocument(request.body), idempotencyTransaction(response)))
  })

inventoryRouter.post('/documents/:id/void', ...write('stock.write'), async (request, response) => {
  response.json(await voidStockEntry(
    requireAuthenticatedActor(request), 'document', positiveId(request.params.id, 'Phiếu'), parseVoid(request.body)))
})

inventoryRouter.post('/counts', ...write('stock.write'), requireIdempotencyKey, idempotent('inventory.count.submit'),
  async (request, response) => {
    response.status(201).json(await submitStockCount(
      requireAuthenticatedActor(request), parseCount(request.body), idempotencyTransaction(response)))
  })

// Hủy một lần đếm làm mất dấu số lệch, nên thủ kho không tự làm được: cần cả quyền xem số lệch.
inventoryRouter.post('/counts/:id/void', ...write('stock.write', VARIANCE), async (request, response) => {
  response.json(await voidStockEntry(
    requireAuthenticatedActor(request), 'count', positiveId(request.params.id, 'Lần đếm'), parseVoid(request.body)))
})

inventoryRouter.post('/count-lines/:id/review', ...write('stock.write', VARIANCE), async (request, response) => {
  response.json(await reviewStockVariance(
    requireAuthenticatedActor(request), positiveId(request.params.id, 'Dòng đếm'), parseReview(request.body)))
})

/** Những quán mà chính tài khoản này xem được số lệch. Quán không có quyền bị bỏ qua, không làm hỏng cả màn. */
async function visibleActors(request: Request, actor: AuthenticatedActor): Promise<AuthenticatedActor[]> {
  const token = readSessionCookie(request)
  if (request.query.scope !== 'all' || !isAdminHub(request) || !token || actor.portal !== 'admin') return [actor]
  const actors = await Promise.all(adminScopes.map(async (scope) => {
    const session = await inspectSession(venueToken(token, scope), scope)
    if (!session.ok || session.authentication.mustChangePassword || session.authentication.portal !== 'admin') return null
    const candidate = session.authentication.actor
    return candidate.userId === actor.userId && await hasPermission(candidate, 'stock.read') && await hasPermission(candidate, VARIANCE)
      ? candidate : null
  }))
  return actors.filter((candidate) => candidate !== null)
}

inventoryRouter.get('/overview', ...read, requirePermission(VARIANCE), async (request, response) => {
  const actors = await visibleActors(request, requireAuthenticatedActor(request))
  response.json(combineInventories(await Promise.all(actors.map(readVenueInventory))))
})

inventoryRouter.get('/variances', ...read, requirePermission(VARIANCE), async (request, response) => {
  const days = Number(request.query.days ?? 30)
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new AppError(422, 'INVALID_DAYS', 'Số ngày phải từ 1 đến 366.')
  const actors = await visibleActors(request, requireAuthenticatedActor(request))
  const venues = await Promise.all(actors.map((candidate) => readVenueVariances(candidate, days)))
  response.json({ days, venues: venues.map(({ venue }) => venue), rows: venues.flatMap(({ rows }) => rows) })
})
