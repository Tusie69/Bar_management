-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — danh sách cổ đông chỉ Chủ quán và Admin sửa; Lễ tân chỉ chọn tên cổ đông khi đặt bàn.
--
--   1. Quyền mới `booking.shareholder.manage`: Chủ quán, Admin. Thêm, đổi tên, ẩn cổ đông.
--   2. `booking.referrer.manage` giữ Chủ quán, Admin, Lễ tân nhưng nay chỉ còn nghĩa là sửa danh sách nhân viên.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('booking.shareholder.manage', 'Thêm, sửa, ẩn danh sách cổ đông (tag phụ của nguồn đặt bàn)', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'booking.shareholder.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

UPDATE permissions
SET description = 'Thêm, sửa, ẩn danh sách nhân viên làm tag phụ của nguồn đặt bàn (không gồm cổ đông)'
WHERE code = 'booking.referrer.manage';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
