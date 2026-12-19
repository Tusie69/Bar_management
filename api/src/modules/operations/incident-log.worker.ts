import { realNow } from '../../time/application-clock.js'
import { purgeExpiredIncidents } from './incident-log.repository.js'

const INTERVAL_MS = 10 * 60_000

/** Xoá nhật ký sự cố quá 48 giờ: chạy ngay khi khởi động rồi mỗi 10 phút. */
export function startIncidentLogWorker(): () => void {
  let running = false
  const sweep = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await purgeExpiredIncidents(realNow())
    } catch (error) {
      console.error('Không dọn được nhật ký sự cố; sẽ thử lại ở lượt sau.', error)
    } finally {
      running = false
    }
  }
  void sweep()
  const timer = setInterval(() => void sweep(), INTERVAL_MS)
  timer.unref()
  return () => clearInterval(timer)
}
