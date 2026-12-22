-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — xóa hẳn lượt nhập nhầm: khách vào xem rồi về, chưa gọi món, thì xóa sạch booking / lượt khách,
-- không tính vào Bàn Huỷ hay báo cáo; nhật ký chỉ giữ một dòng `ENTRY_PURGED` không có tên và số điện thoại.
--
--   Quyền mới `booking.purge`: Chủ quán, Admin, Lễ tân.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('booking.purge', 'Xóa hẳn booking hoặc lượt khách nhập nhầm trong ngày, chưa gọi món', 1);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'booking.purge'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
