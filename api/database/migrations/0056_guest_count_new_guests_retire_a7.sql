-- migrate:up transaction:false
-- Feedback 08/12/2026 (a Lương Tuấn Hưng):
--   1. Cửa sổ "Đếm khách" thêm ô "Chưa từng đặt bàn" (N), Lễ tân nhập tay như ô "Đã từng đặt
--      bàn" (O). Bộ đếm cũ chưa có số này nên mặc định 0.
--   2. Bỏ bàn A7 khỏi sơ đồ: chuyển sang RETIRED (sơ đồ, danh mục và text xuất đều bỏ qua bàn
--      RETIRED; giữ dòng dữ liệu để lịch sử booking/lượt khách cũ vẫn trỏ đúng). Cấu hình đặc biệt
--      "A6 dài (A6 + A7)" (A6L) không còn ý nghĩa nên tắt luôn.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reception_guest_counts
  ADD COLUMN new_guests INT UNSIGNED NOT NULL DEFAULT 0 AFTER returning_guests;

UPDATE dining_tables SET status = 'RETIRED', version = version + 1
WHERE code = 'A7' AND kind = 'TABLE' AND status <> 'RETIRED';

UPDATE table_combinations SET is_active = 0, version = version + 1
WHERE code = 'A6L' AND is_active = 1;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
