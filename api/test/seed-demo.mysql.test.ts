/**
 * `db:migrate` rồi `db:seed` phải chạy được trên một database mới tinh.
 *
 * Migration 0067 tự tạo tài khoản giữ chỗ `#tai-khoan-da-xoa`, nên seed không được coi "đã có một user" là database
 * đang dùng, và không được đụng ID 1..9 của tài khoản demo. Lần seed thứ hai vẫn phải bị từ chối và không đổi gì.
 *
 * Test tự tạo và tự xoá một database riêng (`…_seed_test`), không đụng tới DB_NAME đang trỏ tới. Tài khoản của cổng
 * kiểm thử trên máy chủ chỉ có quyền trên các database đã cấp sẵn: ở đó test được bỏ qua, không chặn triển khai.
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'

import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const apiRoot = path.resolve(import.meta.dirname, '..')
const database = `gam21_${randomBytes(4).toString('hex')}_seed_test`

function runCli(script: 'migrate' | 'seed') {
  return promisify(execFile)(
    process.execPath, [path.join(apiRoot, 'node_modules/tsx/dist/cli.mjs'), `src/database/${script}.ts`],
    { cwd: apiRoot, env: { ...process.env, DB_NAME: database } },
  )
}

mysqlDescribe('seed demo trên database mới (MySQL)', () => {
  let connection: Connection
  let created = false

  beforeAll(async () => {
    connection = await mysql.createConnection({
      host: env.database.host, port: env.database.port, user: env.database.user, password: env.database.password,
    })
    try {
      await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DBACCESS_DENIED_ERROR') return
      throw error
    }
    created = true
    await connection.query(`USE \`${database}\``)
    await runCli('migrate')
  }, 120_000)

  afterAll(async () => {
    if (created) await connection.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await connection.end()
  })

  async function snapshot() {
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM reservations) AS reservations,
         (SELECT COUNT(*) FROM visits) AS visits, (SELECT COUNT(*) FROM customers) AS customers`)
    return rows[0]!
  }

  it('seed lần đầu chạy được; lần hai bị từ chối, dữ liệu giữ nguyên', async ({ skip }) => {
    skip(!created, 'Tài khoản MySQL không có quyền tạo database')
    await runCli('seed')
    const [users] = await connection.query<(RowDataPacket & { id: number; username: string; status: string })[]>(
      'SELECT id, username, status FROM users ORDER BY id')
    const placeholder = users.filter((user) => user.username === '#tai-khoan-da-xoa')
    expect(placeholder).toHaveLength(1)
    expect(placeholder[0]!.status).toBe('DISABLED')
    expect(users.filter((user) => user !== placeholder[0]).map((user) => Number(user.id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])

    const seeded = await snapshot()
    expect(Number(seeded.reservations)).toBeGreaterThan(0)
    await expect(runCli('seed')).rejects.toMatchObject({ stderr: expect.stringContaining('ck_gam_seed_guard') as string })
    expect(await snapshot()).toEqual(seeded)
  }, 60_000)
})
