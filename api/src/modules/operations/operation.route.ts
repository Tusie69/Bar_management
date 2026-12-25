import { Router } from 'express'

import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { AppError } from '../../errors/app-error.js'
import { idempotent, idempotencyTransaction } from '../../middleware/idempotency.js'
import { listRoles, getAdminAccessLevel } from '../../auth/auth.service.js'
import { compensateOperation, getUndoState } from './operation.repository.js'
import {
  accessLevelKey,
  AUDIT_FILTERS,
  canExportAudit,
  isAuditFilterType,
} from './audit-actions.js'
import { getAuditConfig, listAuditEntries } from './audit.repository.js'
import { toCsv } from './audit-csv.js'
import { listPurgedEntries, revealPurgedPhone } from './purged-entry.repository.js'
import { assertPhoneDisclosureAllowed, phoneDisclosureLimiter } from '../bookings/phone-rate-limit.js'
import { applicationNow, realNow } from '../../time/application-clock.js'
import { parseCursor, parseIncidentBatch, parseInstant } from './incident-log.js'
import { getIncidentContext, listIncidents, listIncidentStaff, recordIncidents } from './incident-log.repository.js'

export const operationRouter: Router = Router()

function operationId(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new AppError(400, 'INVALID_OPERATION_ID', 'Mã thao tác không hợp lệ.')
  return parsed
}

operationRouter.get(
  '/undo-state',
  requireAuthentication,
  requirePermission('operation.undo'),
  async (request, response) => response.json(await getUndoState(requireAuthenticatedActor(request))),
)

for (const mode of ['undo', 'redo'] as const) {
  operationRouter.post(
    `/${mode}`,
    requireAuthentication,
    requireCsrfProtection,
    requirePermission('operation.undo'),
    idempotent(`operation.${mode}`),
    async (request, response) => {
      const body = request.body as Record<string, unknown> | null
      response.json(await compensateOperation(
        requireAuthenticatedActor(request),
        operationId(body?.operationId),
        mode,
        idempotencyTransaction(response),
      ))
    },
  )
}

/* ---------------- TU-35: Nhật ký thao tác ---------------- */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function dateParameter(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new AppError(400, 'INVALID_DATE', `Tham số ${name} phải có dạng YYYY-MM-DD.`)
  }
  return value
}

function typesParameter(value: unknown): string[] {
  if (value === undefined || value === '') return []
  const raw: unknown[] = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : [])
  const types = raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
  for (const type of types) {
    if (!isAuditFilterType(type)) throw new AppError(400, 'INVALID_AUDIT_TYPE', `Loại thao tác "${type}" không hợp lệ.`)
  }
  return types
}

function limitParameter(value: unknown): number {
  if (value === undefined) return 50
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new AppError(400, 'INVALID_LIMIT', 'limit phải là số nguyên dương.')
  return parsed
}

function queryOf(request: { query: Record<string, unknown> }) {
  return {
    ...(dateParameter(request.query.from, 'from') ? { from: dateParameter(request.query.from, 'from')! } : {}),
    ...(dateParameter(request.query.to, 'to') ? { to: dateParameter(request.query.to, 'to')! } : {}),
    types: typesParameter(request.query.types),
  }
}

/**
 * Danh sách nhóm lọc. Tách khỏi dữ liệu để màn hình không phải tự biết nhóm
 * nào đã có hành động thật và nhóm nào còn trống.
 */
operationRouter.get(
  '/audit/filters',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const [config, roles, accessLevel] = await Promise.all([
      getAuditConfig(actor), listRoles(actor), getAdminAccessLevel(actor),
    ])
    response.json({
      filters: AUDIT_FILTERS.map((filter) => ({
        type: filter.type,
        label: filter.label,
        supported: filter.actions.length > 0,
        ...(filter.unsupportedNote ? { note: filter.unsupportedNote } : {}),
      })),
      retentionDays: config.retentionDays,
      canExport: canExportAudit(accessLevelKey(roles, accessLevel), config.exportLevels),
    })
  },
)

operationRouter.get(
  '/audit',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const before = request.query.before === undefined ? undefined : Number(request.query.before)
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) {
      throw new AppError(400, 'INVALID_CURSOR', 'Tham số before không hợp lệ.')
    }
    response.json(await listAuditEntries(actor, {
      ...queryOf(request),
      limit: limitParameter(request.query.limit),
      ...(before === undefined ? {} : { beforeId: before }),
    }))
  },
)

/**
 * Xuất file. File này là dữ liệu nhạy cảm nên ngoài `audit.read` còn phải nằm
 * trong danh sách cấp được xuất, đọc từ cấu hình (câu C3 chưa chốt).
 */
operationRouter.get(
  '/audit/export',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const [config, roles, accessLevel] = await Promise.all([
      getAuditConfig(actor), listRoles(actor), getAdminAccessLevel(actor),
    ])
    if (!canExportAudit(accessLevelKey(roles, accessLevel), config.exportLevels)) {
      throw new AppError(403, 'AUDIT_EXPORT_DENIED', 'Tài khoản không được phép xuất file nhật ký.')
    }
    const page = await listAuditEntries(actor, { ...queryOf(request), limit: 5000 })
    const stamp = applicationNow().toISOString().slice(0, 10)
    response.setHeader('Content-Type', 'text/csv; charset=utf-8')
    response.setHeader('Content-Disposition', `attachment; filename="nhat-ky-thao-tac-${stamp}.csv"`)
    response.send(toCsv(page.entries))
  },
)

/* ---------------- Q42: booking đã xóa hẳn ---------------- */

operationRouter.get(
  '/purged-entries',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const before = request.query.before === undefined ? undefined : operationId(request.query.before)
    response.set('Cache-Control', 'no-store, private, max-age=0').json(await listPurgedEntries(requireAuthenticatedActor(request), {
      ...queryOf(request),
      limit: limitParameter(request.query.limit),
      ...(before === undefined ? {} : { beforeId: before }),
    }))
  },
)

/** Cùng quyền và hạn mức với `POST /bookings/:id/phone:reveal`, cộng thêm quyền đọc Nhật ký. */
operationRouter.post(
  '/purged-entries/:id/phone:reveal',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('audit.read'),
  requirePermission('booking.phone.reveal'),
  requirePermission('customer.phone.reveal'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const id = operationId(request.params.id)
    const reason = (request.body as Record<string, unknown> | null)?.reason
    if (typeof reason !== 'string') throw new AppError(422, 'INVALID_REVEAL_REASON', 'Cần chọn lý do xem số.')
    assertPhoneDisclosureAllowed(phoneDisclosureLimiter, actor.userId, `p${id}`)
    const phoneNumber = await revealPurgedPhone(actor, id, reason)
    response.set('Cache-Control', 'no-store, private, max-age=0').set('Pragma', 'no-cache').json({ phoneNumber })
  },
)

/* ---------------- Nhật ký sự cố (tự xoá sau 48 giờ) ---------------- */

/**
 * Máy nhân viên gửi dấu vết thao tác theo lô. Không đòi quyền riêng: mọi tài khoản đăng nhập đều được ghi.
 * Dùng giờ thật, không dùng đồng hồ giả lập của bản Dev — hạn 48 giờ là thời gian thật.
 */
operationRouter.post('/incidents', requireAuthentication, requireCsrfProtection, async (request, response) => {
  await recordIncidents(requireAuthenticatedActor(request), parseIncidentBatch(request.body, realNow()))
  response.status(204).end()
})

operationRouter.get(
  '/incidents',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const { userId, from, to, errors, before, limit } = request.query
    const user = userId === undefined ? undefined : Number(userId)
    if (user !== undefined && (!Number.isSafeInteger(user) || user <= 0)) {
      throw new AppError(400, 'INVALID_USER_ID', 'Tham số userId không hợp lệ.')
    }
    const fromAt = parseInstant(from, 'from')
    const toAt = parseInstant(to, 'to')
    const cursor = parseCursor(before)
    response.json(await listIncidents(requireAuthenticatedActor(request), {
      errorsOnly: errors === '1',
      limit: Math.min(limitParameter(limit), 200),
      ...(user === undefined ? {} : { userId: user }),
      ...(fromAt ? { from: fromAt } : {}),
      ...(toAt ? { to: toAt } : {}),
      ...(cursor ? { before: cursor } : {}),
    }, realNow()))
  },
)

operationRouter.get(
  '/incidents/staff',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    response.json(await listIncidentStaff(requireAuthenticatedActor(request), realNow()))
  },
)

operationRouter.get(
  '/incidents/:id/context',
  requireAuthentication,
  requirePermission('audit.read'),
  async (request, response) => {
    const id = Number(request.params.id)
    if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, 'INVALID_INCIDENT_ID', 'Mã dòng nhật ký không hợp lệ.')
    response.json(await getIncidentContext(requireAuthenticatedActor(request), id, realNow()))
  },
)
