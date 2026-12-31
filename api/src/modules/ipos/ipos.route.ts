/** API đối chiếu iPOS trong khu Kế toán (mã 406). Xem cần `accounting.read`; nhập và gỡ cần thêm `ipos.import`. */
import express, { Router, type ErrorRequestHandler, type Request } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { dateOf, rangeOf } from '../accounting/date-range.js'
import { positiveId } from '../inventory/inventory.model.js'
import { parseAppFrom, previewAppFrom, setAppFrom } from './app-from.js'
import { compareDifferences, compareNight, compareNights } from './comparison.repository.js'
import { readIposConfig } from './ipos-config.js'
import { importD07, listImports, previewImport, requireIposConfig, undoLatestImport } from './ipos-import.repository.js'
import { importDetail, previewDetail } from './detail-import.repository.js'
import { fileTooLarge } from './xlsx-reader.js'

export const iposRouter: Router = Router()

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

iposRouter.use(requireAuthentication, requirePermission('accounting.read'), (_request, response, next) => {
  response.setHeader('Cache-Control', 'private, no-store')
  next()
})

/** Kiểm quyền xong mới nhận thân yêu cầu, nên người không có quyền không bắt máy chủ giữ 2 MB. */
const canImport = [requirePermission('ipos.import'), requireCsrfProtection]
const receiveFile = express.raw({ type: XLSX_TYPE, limit: '2mb' })

function fileOf(request: Request): { bytes: Buffer; fileName: string } {
  const bytes: unknown = request.body
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new AppError(422, 'IPOS_FILE_UNREADABLE', 'Hãy chọn file .xlsx vừa xuất từ iPOS.')
  let fileName = ''
  try {
    fileName = decodeURIComponent(request.get('X-File-Name') ?? '')
  } catch { /* Tên hỏng thì coi như không có tên: chỉ mất gợi ý khoảng ngày. */ }
  return { bytes, fileName }
}

iposRouter.get('/status', async (request, response) => {
  const config = await readIposConfig(requireAuthenticatedActor(request))
  response.json({ enabled: config !== null, appFrom: config?.appFrom ?? null })
})

iposRouter.get('/app-from/preview', async (request, response) => {
  const next = request.query.date === undefined ? null : dateOf(request.query.date, 'Ngày bắt đầu')
  response.json(await previewAppFrom(requireAuthenticatedActor(request), next))
})

iposRouter.put('/app-from', requirePermission('venue.settings.manage'), requireCsrfProtection, async (request, response) => {
  const { appFrom, expected } = parseAppFrom(request.body)
  await setAppFrom(requireAuthenticatedActor(request), appFrom, expected)
  response.status(204).end()
})

iposRouter.get('/imports', async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  await requireIposConfig(actor)
  response.json({ imports: await listImports(actor) })
})

iposRouter.get('/nights', async (request, response) => {
  response.json({ nights: await compareNights(requireAuthenticatedActor(request), rangeOf(request.query)) })
})

iposRouter.get('/differences', async (request, response) => {
  response.json({ nights: await compareDifferences(requireAuthenticatedActor(request), rangeOf(request.query)) })
})

iposRouter.get('/nights/:date', async (request, response) => {
  response.json(await compareNight(requireAuthenticatedActor(request), dateOf(request.params.date, 'Đêm')))
})

iposRouter.post('/preview', ...canImport, receiveFile, async (request, response) => {
  const { bytes, fileName } = fileOf(request)
  const asked = request.query.from === undefined && request.query.to === undefined ? undefined : rangeOf(request.query)
  response.json(await previewImport(requireAuthenticatedActor(request), bytes, fileName, asked))
})

function previewedSha(request: Request): string {
  const { sha256 } = request.query
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new AppError(422, 'IPOS_PREVIEW_REQUIRED', 'Hãy xem trước file rồi mới nhập.')
  return sha256
}

iposRouter.post('/lines/preview', ...canImport, receiveFile, async (request, response) => {
  response.json(await previewDetail(requireAuthenticatedActor(request), fileOf(request).bytes))
})

iposRouter.post('/lines', ...canImport, receiveFile, async (request, response) => {
  const sha256 = previewedSha(request)
  response.status(201).json(await importDetail(requireAuthenticatedActor(request), fileOf(request).bytes, sha256))
})

iposRouter.post('/imports', ...canImport, receiveFile, async (request, response) => {
  const sha256 = previewedSha(request)
  const { bytes, fileName } = fileOf(request)
  const result = await importD07(requireAuthenticatedActor(request), bytes, fileName, rangeOf(request.query), sha256)
  response.status(result.importId === null ? 200 : 201).json(result)
})

iposRouter.post('/imports/:id/undo', ...canImport, async (request, response) => {
  await undoLatestImport(requireAuthenticatedActor(request), positiveId(request.params.id, 'Lần nhập'))
  response.status(204).end()
})

const tooLarge: ErrorRequestHandler = (error, _request, _response, next) => {
  next((error as { type?: unknown }).type === 'entity.too.large' ? fileTooLarge() : error)
}
iposRouter.use(tooLarge)
