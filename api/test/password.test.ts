import { describe, expect, it } from 'vitest'

import {
  hashPassword, PASSWORD_MAX, PASSWORD_MIN, passwordPolicyIssue, verifyPassword,
} from '../src/auth/password.js'

describe('scrypt password storage', () => {
  it('uses a random salt and verifies only the matching password', async () => {
    const first = await hashPassword('A-secure-test-password')
    const second = await hashPassword('A-secure-test-password')

    expect(first).toMatch(/^\$scrypt\$v=1\$ln=16,r=8,p=1\$/)
    expect(second).not.toBe(first)
    await expect(verifyPassword('A-secure-test-password', first)).resolves.toBe(true)
    await expect(verifyPassword('wrong-password', first)).resolves.toBe(false)
  })

  it.each(['plain text', '!', '!DEMO_NO_LOGIN', '$scrypt$invalid'])('rejects legacy or malformed hash %s', async (stored) => {
    await expect(verifyPassword('anything', stored)).resolves.toBe(false)
  })
})

describe('luật mật khẩu tự nhập', () => {
  it('chỉ cần tối thiểu 8 ký tự', () => {
    expect(PASSWORD_MIN).toBe(8)
    expect(passwordPolicyIssue('abcdefgh')).toBeNull()
    expect(passwordPolicyIssue('1234567')).toContain('8')
  })

  it.each(['abcdefgh', 'ABCDEFGH', '12345678', 'matkhau1', 'chi co chu thuong'])(
    'không đòi chữ hoa, chữ số hay ký tự đặc biệt: %s',
    (password) => {
      expect(passwordPolicyIssue(password)).toBeNull()
    },
  )

  it('từ chối chuỗi rỗng, quá dài hoặc không phải chuỗi', () => {
    expect(passwordPolicyIssue('')).not.toBeNull()
    expect(passwordPolicyIssue('a'.repeat(PASSWORD_MAX + 1))).not.toBeNull()
    expect(passwordPolicyIssue(undefined)).not.toBeNull()
  })
})
