import { randomBytes } from 'node:crypto'

// Không kế thừa cổng admin production trong các test đăng nhập cùng origin.
process.env.ADMIN_ORIGIN = ''

// Loaded before application imports. Never borrow deployment phone keys for tests.
if (process.env.RUN_MYSQL_INTEGRATION === '1') {
  if (!['gam21_platform_it_test', 'gam21_platform_module4_test', 'gam21_dot4b_test', 'gam21_dot4b2_test', 'gam21_dot4b3_test', 'gam21_dot4f_test', 'gam21_dot4f2_test', 'gam21_dot4f3_test', 'gam21_dot4d_test', 'gam21_dot4d2_test', 'gam21_dot4d3_test', 'gam21_dot4d4_test', 'gam21_dot4e_test', 'gam21_dot4e2_test', 'gam21_dot4e3_test'].includes(process.env.DB_NAME ?? '')) {
    throw new Error('MySQL integration tests require an approved isolated integration database')
  }
  process.env.PHONE_ENCRYPTION_KEYS = `1:${randomBytes(32).toString('base64')}`
  process.env.PHONE_HMAC_KEYS = `1:${randomBytes(32).toString('base64')}`
  process.env.PHONE_ACTIVE_ENCRYPTION_KEY_ID = '1'
  process.env.PHONE_ACTIVE_HMAC_KEY_ID = '1'
  process.env.PHONE_REVEAL_RATE_LIMIT_MAX = '3'
  process.env.PHONE_REVEAL_RATE_LIMIT_WINDOW_MS = '60000'
  process.env.NO_SHOW_WORKER_ENABLED = 'false'
}
