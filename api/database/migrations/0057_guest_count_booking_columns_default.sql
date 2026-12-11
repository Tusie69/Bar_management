-- migrate:up transaction:false
-- Yêu cầu 10/12/2026: bốn ô khách đặt trong cửa sổ "Đếm khách" (Bàn đặt, Khách đặt, O, N) do hệ
-- thống tự đếm từ booking, API không còn ghi các cột này. Giữ cột cũ để không mất số đã lưu, nhưng
-- cho DEFAULT 0 để lệnh INSERT chỉ có ba số Lễ tân gõ tay không bị MySQL từ chối
-- (ER_NO_DEFAULT_FOR_FIELD 'booked_tables').

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reception_guest_counts
  MODIFY COLUMN booked_tables INT UNSIGNED NOT NULL DEFAULT 0,
  MODIFY COLUMN booked_guests INT UNSIGNED NOT NULL DEFAULT 0,
  MODIFY COLUMN returning_guests INT UNSIGNED NOT NULL DEFAULT 0;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
