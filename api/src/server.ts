import { resetFloorChangeStream } from './modules/tables/floor-change-stream.js'
import { app } from './app.js'
import { env } from './config/env.js'
import { databasePool } from './database/pool.js'
import { startNoShowWorker } from './modules/bookings/no-show.worker.js'
import { startBusinessDayEndWorker } from './modules/visits/business-day.worker.js'
import { startIncidentLogWorker } from './modules/operations/incident-log.worker.js'
import { loadDevClock } from './modules/dev/dev-clock.repository.js'

// TU-42: nạp độ lệch đã lưu TRƯỚC khi nhận request và trước khi worker chạy,
// để không có khoảnh khắc nào bản Dev trả lời theo giờ thật giữa buổi demo.
await loadDevClock()

const server = app.listen(env.port, () => {
  console.log(`21GAM API đang chạy tại http://localhost:${env.port}`)
})
const stopNoShowWorker = startNoShowWorker()
const stopBusinessDayEndWorker = startBusinessDayEndWorker()
const stopIncidentLogWorker = startIncidentLogWorker()

function shutdown(signal: string): void {
  console.log(`Nhận ${signal}, đang dừng API...`)

  stopNoShowWorker()
  stopBusinessDayEndWorker()
  stopIncidentLogWorker()
  // Kết thúc luồng SSE để thiết bị tự kết nối lại, tránh chờ systemd hết hạn dừng.
  resetFloorChangeStream()
  server.close(() => {
    void databasePool.end().finally(() => process.exit(0))
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

