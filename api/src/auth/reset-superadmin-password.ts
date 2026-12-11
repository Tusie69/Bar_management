/**
 * `pnpm auth:reset-password --username <ten>`: đặt lại mật khẩu SuperAdmin
 * (OWNER) khi không còn SuperAdmin nào đăng nhập được. Luật nằm trong
 * `superadmin-password-reset.ts`; file này chỉ hỏi và xác nhận.
 */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'

import { env } from '../config/env.js'
import { databasePool } from '../database/pool.js'
import { hiddenQuestion } from './cli-prompt.js'
import { hashPassword, PASSWORD_MIN, passwordPolicyIssue } from './password.js'
import { resetSuperAdminPassword } from './superadmin-password-reset.js'

const index = process.argv.indexOf('--username')
const username = (index >= 0 ? process.argv[index + 1] : undefined)?.trim()
if (!username || username.startsWith('--') || username.length > 80) throw new Error('Thiếu hoặc sai tham số --username')

const prompts = createInterface({ input: stdin, output: stdout })
const confirmation = await prompts.question(`Nhập lại chính xác "${username}" để đặt lại mật khẩu SuperAdmin: `)
prompts.close()
if (confirmation !== username) throw new Error('Xác nhận không khớp. Không có dữ liệu nào được ghi.')

const password = await hiddenQuestion(`Mật khẩu mới (tối thiểu ${PASSWORD_MIN} ký tự): `)
const passwordConfirmation = await hiddenQuestion('Nhập lại mật khẩu: ')
const passwordIssue = passwordPolicyIssue(password)
if (passwordIssue) throw new Error(passwordIssue)
if (password !== passwordConfirmation) throw new Error('Mật khẩu nhập lại không khớp.')

const connection = await databasePool.getConnection()
try {
  const result = await resetSuperAdminPassword(connection, {
    organizationId: env.organizationId,
    username,
    passwordHash: await hashPassword(password),
  })
  stdout.write(`Đã đặt lại mật khẩu cho ${username} và thu hồi ${result.revokedSessions} phiên đang đăng nhập.\n`)
} finally {
  connection.release()
  await databasePool.end()
}
