import { createHmac } from 'node:crypto'
import type { Request } from 'express'
import { env } from '../config/env.js'

export type VenueScope = Pick<typeof env, 'organizationId' | 'venueId'>
export const adminScopes: VenueScope[] = [1, 11, 12].map(id => ({ organizationId: id, venueId: id }))

export function isAdminHub(request: Request): boolean {
  return !!env.adminOrigin && request.headers.host === new URL(env.adminOrigin).host
}

// Một cookie HttpOnly, mỗi quán một phiên riêng có thể thu hồi độc lập.
export function venueToken(root: string, scope: VenueScope): string {
  return createHmac('sha256', root).update('admin:' + scope.organizationId + ':' + scope.venueId).digest('base64url')
}
