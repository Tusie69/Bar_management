import { Router } from 'express'

import { env } from '../config/env.js'
import { adminScopes, isAdminHub, venueToken } from './admin-hub.js'
import { AppError } from '../errors/app-error.js'
import { isAuthPortal } from './auth-portal.js'
import { attachAuthentication, getAuthentication, requireAuthenticatedActor } from './authenticated-actor.js'
import {
  requireAuthentication,
  requireAuthenticationPendingPassword,
  requireCsrfProtection,
  requirePermission,
} from './auth.middleware.js'
import { getAdminAccessLevel, listPermissions, listRoles, inspectSession, login, logoutSession } from './auth.service.js'
import { DEVICE_ID_HEADER } from './device-identity.js'
import { forceLogoutSession, listActiveSessions } from './session-directory.js'
import { readSessionCookie, clearSessionCookie, createCsrfToken, setSessionCookie } from './session-security.js'
import { recordAuthAudit } from './auth-audit.js'

export const authRouter: Router = Router()

const loginWindowMs = 15 * 60 * 1000
const maxLoginAttempts = 5
const attempts = new Map<string, { count: number; resetsAt: number }>()

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Dữ liệu gửi lên không hợp lệ.')
  }
  return value as Record<string, unknown>
}

function attemptKey(ip: string | undefined, username: string): string {
  return `${ip ?? 'unknown'}:${username.toLocaleLowerCase('en-US')}`
}

function assertLoginAllowed(key: string): void {
  const now = Date.now()
  const current = attempts.get(key)
  if (!current || current.resetsAt <= now) {
    attempts.set(key, { count: 0, resetsAt: now + loginWindowMs })
    return
  }
  if (current.count >= maxLoginAttempts) {
    throw new AppError(429, 'LOGIN_RATE_LIMITED', 'Đăng nhập thất bại quá nhiều lần. Vui lòng thử lại sau.')
  }
}

/**
 * Chỉ dùng trong test: bộ đếm nằm trong RAM của tiến trình nên dồn qua các test cùng file. REC-BUG-018 tính
 * cả lần sai cổng, nên test quét ma trận cấp × cổng phải xoá bộ đếm trước mỗi test.
 */
export function clearLoginAttemptsForTests(): void {
  attempts.clear()
}

function recordFailure(key: string): void {
  const current = attempts.get(key)
  const now = Date.now()
  if (!current || current.resetsAt <= now) {
    attempts.set(key, { count: 1, resetsAt: now + loginWindowMs })
    return
  }
  current.count += 1
}

async function authPayload(request: Parameters<typeof getAuthentication>[0]) {
  const authentication = getAuthentication(request)
  if (!authentication) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Vui lòng đăng nhập để tiếp tục.')
  const [permissions, roles, accessLevel] = await Promise.all([
    listPermissions(authentication.actor),
    listRoles(authentication.actor),
    getAdminAccessLevel(authentication.actor),
  ])
  return {
    user: {
      id: authentication.actor.userId,
      username: authentication.username,
      displayName: authentication.displayName,
      organizationId: authentication.actor.organizationId,
      venueId: authentication.actor.venueId,
      roles,
      accessLevel,
    },
    permissions,
    csrfToken: createCsrfToken(authentication.sessionToken),
    portal: authentication.portal,
    // TU-34: web dùng cờ này để bắt đổi mật khẩu tạm trước khi vào app. API
    // không tin cờ này — `requireAuthentication` mới là nơi chặn.
    mustChangePassword: authentication.mustChangePassword,
  }
}

authRouter.post('/login', async (request, response) => {
  const body = objectBody(request.body)
  if (typeof body.username !== 'string' || !body.username.trim() || body.username.length > 80) {
    throw new AppError(400, 'INVALID_USERNAME', 'Tên đăng nhập không hợp lệ.')
  }
  if (typeof body.password !== 'string' || !body.password || body.password.length > 1024) {
    throw new AppError(400, 'INVALID_PASSWORD', 'Mật khẩu không hợp lệ.')
  }
  if (!isAuthPortal(body.portal)) {
    await recordAuthAudit({ action: 'AUTH_LOGIN_FAILED', reasonCode: 'INVALID_PORTAL' })
    throw new AppError(400, 'INVALID_PORTAL', 'Cổng đăng nhập không hợp lệ.')
  }
  const hub = isAdminHub(request)
  if (env.adminOrigin && hub !== (body.portal === 'admin')) {
    throw new AppError(403, 'PORTAL_ACCESS_DENIED', 'Vui lòng đăng nhập đúng cổng.')
  }
  const username = body.username.trim()
  const key = attemptKey(request.ip, username)
  try {
    assertLoginAllowed(key)
  } catch (error) {
    if (error instanceof AppError && error.code === 'LOGIN_RATE_LIMITED') {
      await recordAuthAudit({ action: 'AUTH_LOGIN_FAILED', portal: body.portal, reasonCode: error.code })
    }
    throw error
  }
  try {
    const result = await login(
      username,
      body.password,
      body.portal,
      request.header('user-agent'),
      request.header(DEVICE_ID_HEADER),
      hub,
    )
    attempts.delete(key)
    setSessionCookie(response, result.cookieToken)
    attachAuthentication(request, result.authentication)
    response.json({
      ...(await authPayload(request)),
      ...(hub ? { venueIds: result.venueIds } : {}),
      expiresAt: result.expiresAt,
    })
  } catch (error) {
    // REC-BUG-018 (15/12/2026): sai cổng (403) cũng tính một lần thử. 403 chỉ trả khi mật khẩu ĐÚNG, nên không
    // tính thì kẻ đã đoán đúng mật khẩu thử tiếp các cổng không giới hạn để dò tài khoản thuộc vai trò nào.
    if (error instanceof AppError && (error.code === 'INVALID_CREDENTIALS' || error.code === 'PORTAL_ACCESS_DENIED')) {
      recordFailure(key)
    }
    throw error
  }
})

// /me và /logout dùng biến thể cho phép mật khẩu tạm: người dùng phải đọc
// được phiên của mình để biết cần đổi mật khẩu, và phải thoát ra được.
// Chỉ /me được tìm cơ sở thay thế khi mở tab mới. Các API nghiệp vụ luôn
// kiểm tra đúng phiên của cơ sở được yêu cầu, không tự đổi sang cơ sở khác.
authRouter.get('/me', async (request, response, next) => {
  const token = readSessionCookie(request)
  if (!isAdminHub(request) || !token) return next()
  const results = await Promise.all(adminScopes.map(scope => inspectSession(venueToken(token, scope), scope)))
  const sessions = results.flatMap(result =>
    result.ok && result.authentication.portal === 'admin' ? [result.authentication] : [])
  const selected = sessions.find(item => item.actor.venueId === env.venueId) ?? sessions[0]
  if (!selected) return next()
  attachAuthentication(request, selected)
  response.json({ ...(await authPayload(request)), venueIds: sessions.map(item => item.actor.venueId) })
}, requireAuthenticationPendingPassword, async (request, response) => {
  response.json(await authPayload(request))
})

authRouter.post('/logout', requireAuthenticationPendingPassword, requireCsrfProtection, async (request, response) => {
  await logoutSession(requireAuthenticatedActor(request), isAdminHub(request) ? readSessionCookie(request) ?? undefined : undefined)
  clearSessionCookie(response)
  response.status(204).end()
})

/**
 * TU-33 — các phiên đang hoạt động trong phạm vi organization.
 *
 * Quyền `session.read` tách riêng khỏi `session.revoke`: xem danh sách là chẩn
 * đoán, buộc đăng xuất là thao tác đẩy người ra khỏi hệ thống.
 *
 * Không trả token, không trả digest của token.
 */
authRouter.get(
  '/sessions',
  requireAuthentication,
  requirePermission('session.read'),
  async (request, response) => {
    const sessions = await listActiveSessions(requireAuthenticatedActor(request))
    response.set('Cache-Control', 'no-store')
    response.json({ sessions })
  },
)

/**
 * TU-33 — buộc đăng xuất một phiên.
 *
 * Thẩm quyền chi tiết nằm trong repository: OWNER không bị ai buộc đăng xuất,
 * ADMIN chỉ chạm được tài khoản nhân viên, và không ai buộc đăng xuất chính
 * mình qua đường này.
 */
authRouter.post(
  '/sessions/:id/revoke',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('session.revoke'),
  async (request, response) => {
    const sessionId = Number(request.params.id)
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
      throw new AppError(400, 'INVALID_SESSION_ID', 'Mã phiên không hợp lệ.')
    }
    response.json(await forceLogoutSession(requireAuthenticatedActor(request), sessionId))
  },
)
