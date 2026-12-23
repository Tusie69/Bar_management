-- migrate:up transaction:false
-- Chốt 24/12/2026 — Admin cũng sửa được cấu hình đợt 2 của quán mình: VAT, tính năng, tài khoản nhận tiền, địa chỉ trên
-- bill, màn gọi món.
--
-- Quyền riêng, KHÔNG mở `venue.configure`: quyền đó là ranh giới giữa cấp 1 và cấp 2, và còn mở đồng hồ Dev cùng xoá dữ
-- liệu Dev. Admin chỉ xem không có quyền này vì danh sách quyền đọc của họ nằm trong `read-only-permissions.ts`.
--
-- Chỉ thêm dòng, chạy lại không đổi gì. Code cũ không biết mã này nên vẫn chạy như trước.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('venue.settings.manage', 'Sửa VAT, tài khoản nhận tiền, địa chỉ trên bill, màn gọi món và tính năng của quán', 1);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'venue.settings.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
