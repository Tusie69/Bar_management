-- migrate:up transaction:false
-- Yêu cầu 21/12/2026 — bật/tắt bộ đếm "Bàn out" và "Bàn hủy" trong Cài đặt.
--
-- Công tắc nằm ở `venue_settings` khoá 'auto_out_cancel_count' (true/false); không có dòng = bật, đúng cách
-- đang chạy từ 17/12/2026, nên migration này không ghi cấu hình nào.
-- Khi tắt, Lễ tân tự điền hai số trong cửa sổ "Đếm khách": hai cột dưới đây giữ số gõ tay theo ngày. Chưa điền là 0,
-- giống mọi ô gõ tay khác của bộ đếm.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reception_guest_counts
  ADD COLUMN manual_out_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER new_guests,
  ADD COLUMN manual_cancelled_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_out_tables;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
