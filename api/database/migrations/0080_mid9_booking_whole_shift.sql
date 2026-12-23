-- migrate:up transaction:false
-- 24/12/2026 (Lương Tuấn Hưng chốt): MID9 nhận đặt bàn suốt ca, không dừng ở 23:30, để Lễ tân đặt được
-- cho khách gọi báo đến ngay. 04:55 là mốc 5 phút cuối trước giờ cắt ca 05:00.
-- Khớp `VENUE_META[11].bookingWindow` trong `web/src/domain/venue-layout/venue-data.ts`. Blank và 21GAM giữ nguyên.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE venue_settings SET `value` = JSON_OBJECT('start', '19:30', 'end', '04:55')
WHERE organization_id = 11 AND venue_id = 11 AND `key` = 'booking_window';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
