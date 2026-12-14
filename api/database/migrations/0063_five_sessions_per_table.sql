-- migrate:up transaction:false
-- 14/12/2026 — một bàn nhận tối đa 5 phiên trong một ngày làm việc (trước đây 3, migration 0052).
--
-- Chỉ nới hai CHECK; cột, khoá `uq_alloc_one_open_claim` và index giữ nguyên, nên mọi luật khác của
-- phiên (hai chỗ giữ cùng số phiên trên một bàn/ngày bị chặn, một bàn chỉ một phiên đang sử dụng)
-- không đổi. Dữ liệu cũ đều nằm trong 1..3 nên không cần backfill.
--
-- An toàn khi chạy: DROP/ADD CHECK trên MySQL 8.0.16+ kiểm lại dữ liệu khi thêm ràng buộc; bảng
-- `reservations` và `table_allocations` của một venue chỉ vài nghìn dòng mỗi ngày.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  DROP CHECK ck_reservations_session,
  ADD CONSTRAINT ck_reservations_session CHECK (session_no BETWEEN 1 AND 5),
  MODIFY COLUMN session_no TINYINT UNSIGNED NOT NULL DEFAULT 1
    COMMENT 'Phiên 1..5 của bàn trong ngày. Nhãn, không phải thứ tự.';

ALTER TABLE table_allocations
  DROP CHECK ck_alloc_session,
  ADD CONSTRAINT ck_alloc_session CHECK (session_no BETWEEN 1 AND 5),
  MODIFY COLUMN session_no TINYINT UNSIGNED NOT NULL DEFAULT 1
    COMMENT 'Phiên 1..5, lấy từ reservation của hold. Walk-in tự lấy phiên trống.';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
