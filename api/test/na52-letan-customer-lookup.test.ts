/**
 * NA-52 — phần không cần database: phân loại từ khoá và chốt cổng đăng nhập.
 *
 * Hai hàm này quyết định "tra theo đường nào" và "ai được gọi", nên chúng được
 * giữ riêng ở đây để một lỗi phân loại không phải chờ cả bộ integration mới lộ.
 */
import type { Request } from 'express'
import { describe, expect, it } from 'vitest'

import { attachAuthentication, type AuthenticatedSession } from '../src/auth/authenticated-actor.js'
import type { AuthPortal } from '../src/auth/auth-portal.js'
import { env } from '../src/config/env.js'
import { parseLookupPhone, parseLookupQuery } from '../src/modules/visits/receptionist-customer-lookup.repository.js'
import { parsePage, requireLookupPortal } from '../src/modules/visits/receptionist-customer-lookup.route.js'

const phoneKeysConfigured = env.phone.activeEncryptionKeyId !== undefined && env.phone.activeHmacKeyId !== undefined

function requestAtPortal(portal: AuthPortal | undefined): Request {
  const request = {} as Request
  attachAuthentication(request, {
    actor: { userId: 1, membershipId: 1, organizationId: 1, venueId: 1, ...(portal ? { portal } : {}) },
    username: 'someone', displayName: 'Someone', sessionToken: 'token',
    portal: portal ?? 'receptionist', mustChangePassword: false,
  } satisfies AuthenticatedSession)
  return request
}

function callPortalGuard(portal: AuthPortal | undefined): string {
  let passed = false
  try {
    requireLookupPortal(requestAtPortal(portal), {} as never, () => { passed = true })
  } catch (error) {
    return (error as { code?: string }).code ?? 'UNKNOWN'
  }
  return passed ? 'passed' : 'NO_NEXT'
}

describe('NA-52 lookup query classification', () => {
  it('reads three digits as the last three of a phone number', () => {
    expect(parseLookupQuery('678')).toEqual({ kind: 'last3', last3: '678' })
    expect(parseLookupQuery(' 678 ')).toEqual({ kind: 'last3', last3: '678' })
  })

  it('folds a name to the accent-free, lower-case form the search column stores', () => {
    expect(parseLookupQuery('Tùng')).toEqual({ kind: 'name', pattern: '%tung%' })
    expect(parseLookupQuery('ANH TÙNG')).toEqual({ kind: 'name', pattern: '%anh tung%' })
    expect(parseLookupQuery('Đặng')).toEqual({ kind: 'name', pattern: '%dang%' })
  })

  it.runIf(phoneKeysConfigured)('turns a full phone number into an HMAC, never a ciphertext probe', () => {
    const criteria = parseLookupQuery('0901234678')
    expect(criteria.kind).toBe('phone')
    // Cùng một số, viết hai cách, phải cho cùng một HMAC: nếu không thì tra cứu
    // theo số đầy đủ sẽ phụ thuộc vào cách người dùng gõ dấu cách.
    const spaced = parseLookupQuery('090 123 4678')
    expect(spaced.kind === 'phone' && criteria.kind === 'phone' && spaced.hmac.equals(criteria.hmac)).toBe(true)
  })

  it('refuses an empty, over-long or half-typed numeric query', () => {
    expect(() => parseLookupQuery('')).toThrowError(/Cần nhập tên hoặc số/)
    expect(() => parseLookupQuery('   ')).toThrowError(/Cần nhập tên hoặc số/)
    expect(() => parseLookupQuery('a'.repeat(121))).toThrowError(/tối đa 120/)
    expect(() => parseLookupQuery('09012')).toThrowError(/3 số cuối hoặc đủ 10 số/)
    expect(() => parseLookupQuery('1234567890')).toThrowError(/3 số cuối hoặc đủ 10 số/)
    expect(() => parseLookupQuery('a')).toThrowError(/ít nhất 2 ký tự/)
  })
})

describe('21/12/2026 — ô số điện thoại riêng', () => {
  it('reads three digits as the last three and spells every separator the same way', () => {
    expect(parseLookupPhone(' 678 ')).toEqual({ kind: 'last3', last3: '678' })
    expect(parseLookupPhone('6.7 8')).toEqual({ kind: 'last3', last3: '678' })
  })

  it.runIf(phoneKeysConfigured)('turns a full number into the same HMAC as the shared search box', () => {
    const own = parseLookupPhone('090 123 4678')
    const shared = parseLookupQuery('0901234678')
    expect(own.kind === 'phone' && shared.kind === 'phone' && own.hmac.equals(shared.hmac)).toBe(true)
  })

  it('never falls back to a name search', () => {
    for (const value of ['tung', '09012', '1234567890', '+84901234678', '']) {
      expect(() => parseLookupPhone(value)).toThrowError(/3 số cuối hoặc đủ 10 số/)
    }
  })
})

describe('NA-52 page parsing', () => {
  it('defaults to the first page and accepts a positive integer', () => {
    expect(parsePage(undefined)).toBe(1)
    expect(parsePage('')).toBe(1)
    expect(parsePage('3')).toBe(3)
  })

  it('refuses zero, negatives, fractions and anything past the offset ceiling', () => {
    for (const value of ['0', '-1', '1.5', 'abc', '501', {}]) {
      expect(() => parsePage(value)).toThrowError(/page phải là số nguyên dương/)
    }
  })
})

describe('NA-52 portal gate', () => {
  it('lets the receptionist and admin portals through', () => {
    expect(callPortalGuard('receptionist')).toBe('passed')
    expect(callPortalGuard('admin')).toBe('passed')
  })

  it('refuses every other portal, including a session with no portal at all', () => {
    for (const portal of ['cashier', 'waiter', 'customer-care', 'preparation'] as const) {
      expect(callPortalGuard(portal)).toBe('PERMISSION_DENIED')
    }
    expect(callPortalGuard(undefined)).toBe('PERMISSION_DENIED')
  })
})
