-- migrate:up transaction:false
-- Yêu cầu 21/12/2026 — bật/tắt tự đếm cho TỪNG số trong cửa sổ "Đếm khách", và cổ đông theo từng quán.
--
--   1. Công tắc nằm ở `venue_settings` khoá 'auto_counts' (JSON {"bookedTables":false,...}); thiếu khoá = bật.
--      Bàn out / Bàn hủy chưa có trong đó thì theo công tắc chung cũ 'auto_out_cancel_count' (0069).
--   2. Số nào tắt tự đếm thì Lễ tân tự điền: bảy cột dưới đây giữ số gõ tay theo ngày, cạnh hai cột của 0069.
--      Không dùng lại booked_tables/booked_guests/returning_guests/new_guests: chúng còn số gõ tay trước 10/12/2026.
--   3. Quyền `guest_count.auto.configure`: Chủ quán, Admin, Lễ tân.
--   4. Danh sách cổ đông nay sửa được qua API (quyền `booking.referrer.manage` đã có), nên chỉ đổi mô tả quyền.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reception_guest_counts
  ADD COLUMN manual_booked_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_cancelled_tables,
  ADD COLUMN manual_booked_guests INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_booked_tables,
  ADD COLUMN manual_returning_guests INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_booked_guests,
  ADD COLUMN manual_new_guests INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_returning_guests,
  ADD COLUMN manual_walk_in_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_new_guests,
  ADD COLUMN manual_reserved_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_walk_in_tables,
  ADD COLUMN manual_in_use_tables INT UNSIGNED NOT NULL DEFAULT 0 AFTER manual_reserved_tables;

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('guest_count.auto.configure', 'Bật, tắt tự đếm từng số trong cửa sổ Đếm khách', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'guest_count.auto.configure'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

UPDATE permissions
SET description = 'Thêm, sửa danh sách cổ đông và nhân viên làm tag phụ của nguồn đặt bàn'
WHERE code = 'booking.referrer.manage';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
