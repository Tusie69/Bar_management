-- migrate:up transaction:false
-- Yêu cầu 13/12/2026: Lễ tân được xem đủ số điện thoại khách, và text Xuất Zalo in đủ SĐT
-- ngay sau giờ tới của từng booking.
--
-- Đảo lại chính sách BD-07/R-25 (0005 thu hồi `booking.phone.reveal`, 0051 cố ý không cấp
-- `customer.phone.reveal`). Cả hai mã vẫn là quyền nhạy cảm: mỗi lần mở số ở booking vẫn ghi
-- `operation_log` như cũ, và mỗi lần xuất text có SĐT ghi một dòng `CUSTOMER_PHONE_EXPORT`.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code IN ('customer.phone.reveal', 'booking.phone.reveal')
WHERE r.code = 'RECEPTIONIST';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
