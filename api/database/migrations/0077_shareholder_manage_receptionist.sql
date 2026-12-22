-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 (tối) — Lễ tân lại được thêm, sửa, ẩn cổ đông ngay trong form đặt bàn ("Sửa danh sách").
--
--   Cấp `booking.shareholder.manage` (0072, đang chỉ Chủ quán và Admin) cho thêm Lễ tân. Quyền vẫn tách riêng khỏi
--   `booking.referrer.manage` để đổi lại được mà không động tới danh sách nhân sự.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'booking.shareholder.manage'
WHERE r.code = 'RECEPTIONIST';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
