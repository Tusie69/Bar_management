-- migrate:up transaction:false
-- Yêu cầu 27/12/2026 — tách khách Á theo nước: Trung, Ấn, Nhật, Hàn.
--
--   1. Bốn cột trên booking, lượt khách và mục chờ. `guests_asian` vẫn là TỔNG khách Á; Á khác = tổng trừ bốn số.
--   2. Cả bốn NULL = chưa tách nước. Dữ liệu cũ giữ NULL, không suy đoán.
--   3. Cố ý không có CHECK ràng bốn cột với `guests_asian`: khi lùi code, bản cũ sửa `guests_asian` mà không biết cột mới.
--      Tổng được kiểm ở tầng ứng dụng (`modules/visits/guest-mix.ts`).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  ADD COLUMN guests_chinese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_indian SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_japanese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_korean SMALLINT UNSIGNED NULL;

ALTER TABLE visits
  ADD COLUMN guests_chinese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_indian SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_japanese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_korean SMALLINT UNSIGNED NULL;

ALTER TABLE waitlist_entries
  ADD COLUMN guests_chinese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_indian SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_japanese SMALLINT UNSIGNED NULL,
  ADD COLUMN guests_korean SMALLINT UNSIGNED NULL;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
