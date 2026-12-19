import { spawn } from 'node:child_process'
import { expect, it } from 'vitest'

// Lệnh chạy một lần (tạo admin, đặt lại mật khẩu, nhập menu) chỉ gọi `databasePool.end()` rồi chờ Node tự thoát.
// Kho kết nối phụ không được giữ bộ hẹn giờ nào, nếu không lệnh làm xong vẫn treo.
it('đóng databasePool thì tiến trình tự thoát', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    "const { databasePool } = await import('./src/database/pool.ts'); await databasePool.end()"], { stdio: 'ignore' })
  const code = await new Promise<number | 'TREO' | null>((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve('TREO') }, 15_000)
    child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode) })
  })
  expect(code).toBe(0)
}, 20_000)
