import type { RequestHandler } from 'express'

import { isAdminHub, venueToken } from './admin-hub.js'
import { AppError } from '../errors/app-error.js'
import { env } from '../config/env.js'
import {
  attachAuthentication,
  getAuthentication,
  requireAuthenticatedActor,
} from './authenticated-actor.js'
import { hasPermission, inspectSession } from './auth.service.js'
import { readSessionCookie, requireCsrfHeader } from './session-security.js'
import { touchSessionActivity } from './session-directory.js'

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS'])

export const requireTrustedOrigin: RequestHandler = (request, _response, next) => {
  if (safeMethods.has(request.method)) {
    next()
    return
  }
  const origin = request.header('origin')
  if (origin !== (isAdminHub(request) ? env.adminOrigin : env.webOrigin)) {
    throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Nguồn gửi yêu cầu không được phép.')
  }
  next()
}

/**
 * Xác thực phiên và gắn vào request. Không quan tâm mật khẩu tạm.
 */
async function authenticate(request: Parameters<RequestHandler>[0]): Promise<void> {
  const token = readSessionCookie(request)
  if (!token) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Vui lòng đăng nhập để tiếp tục.')
  const hub = isAdminHub(request)
  const inspection = await inspectSession(hub ? venueToken(token, env) : token)
  if (!inspection.ok) throw new AppError(401, inspection.code, inspection.message)
  if ((hub && inspection.authentication.portal !== 'admin')
    || (env.adminOrigin && !hub && inspection.authentication.portal === 'admin')) {
    throw new AppError(401, 'SESSION_INVALID', 'Vui lòng đăng nhập đúng cổng.')
  }
  attachAuthentication(request, inspection.authentication)
  // TU-33: mốc hoạt động cuối cho danh sách thiết bị. Không await: đây là
  // thông tin phụ trợ cho một màn hình quản trị, nó không được phép thêm một
  // lượt đi-về database vào độ trễ của mọi request nghiệp vụ. Hàm này tự tiết
  // lưu (mặc định 60 giây) và tự nuốt lỗi, nên nó không tạo điểm ghi nóng và
  // không làm thất bại request. Trạng thái xác thực vẫn do revoked_at và
  // expires_at quyết định, không do cột này.
  const sessionId = inspection.authentication.actor.authSessionId
  if (sessionId !== undefined) void touchSessionActivity(sessionId)
}

/**
 * TU-34: phiên hợp lệ nhưng tài khoản còn mật khẩu tạm.
 *
 * Dùng cho đúng những chỗ người dùng PHẢI làm được trước khi đổi mật khẩu:
 * đọc phiên của mình, đổi mật khẩu, và đăng xuất. Mọi endpoint nghiệp vụ khác
 * đi qua `requireAuthentication` và bị chặn — mặc định là chặn, nên quên gắn
 * middleware ở một route mới sẽ không mở ra lỗ hổng.
 */
export const requireAuthenticationPendingPassword: RequestHandler = async (request, _response, next) => {
  await authenticate(request)
  next()
}

export const requireAuthentication: RequestHandler = async (request, _response, next) => {
  await authenticate(request)
  if (getAuthentication(request)?.mustChangePassword) {
    throw new AppError(
      403,
      'PASSWORD_CHANGE_REQUIRED',
      'Tài khoản đang dùng mật khẩu tạm. Hãy đổi mật khẩu trước khi tiếp tục.',
    )
  }
  next()
}

export const requireCsrfProtection: RequestHandler = (request, _response, next) => {
  const authentication = getAuthentication(request)
  if (!authentication) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Vui lòng đăng nhập để tiếp tục.')
  requireCsrfHeader(request, authentication.sessionToken)
  next()
}

export function requirePermission(permissionCode: string): RequestHandler {
  return async (request, _response, next) => {
    const actor = requireAuthenticatedActor(request)
    if (!await hasPermission(actor, permissionCode)) {
      throw new AppError(403, 'PERMISSION_DENIED', 'Tài khoản không có quyền thực hiện thao tác này.')
    }
    next()
  }
}

/**
 * Passes when the account holds any one of these permissions.
 *
 * Used where a capability gained its own permission code but clients already
 * shipped against an older one: the new code is the one to grant, and the older
 * ones keep working instead of locking a device out mid-shift.
 */
export function requireAnyPermission(...permissionCodes: string[]): RequestHandler {
  return async (request, _response, next) => {
    const actor = requireAuthenticatedActor(request)
    for (const code of permissionCodes) {
      if (await hasPermission(actor, code)) {
        next()
        return
      }
    }
    throw new AppError(403, 'FORBIDDEN', 'Tài khoản không có quyền thực hiện thao tác này.')
  }
}
