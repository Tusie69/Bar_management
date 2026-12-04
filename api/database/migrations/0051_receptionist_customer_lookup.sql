-- migrate:up transaction:false
-- NA-52: trích một phần chức năng Khách hàng của Admin sang cho Lễ tân.
--
-- Lễ tân được tra cứu tên + SĐT ĐẦY ĐỦ + lịch sử đặt/đến của khách ở MỌI ngày.
-- Đây là quyền nhạy cảm (is_sensitive = 1): nó là mã quyền DUY NHẤT cho phép
-- Lễ tân thấy số thật, và mọi lần trả số đều ghi `operation_log`.
--
-- Cố ý KHÔNG cấp `customer.phone.reveal` cho Lễ tân: mã đó mở số ở nhiều
-- đường khác (booking `phone:reveal`, đơn chờ, lượt ghé) và theo BD-07/R-25
-- chỉ OWNER/ADMIN được giữ. Một mã riêng giữ phạm vi nới quyền đúng bằng hai
-- endpoint của NA-52.
--
-- Sơ đồ bàn và các màn khác không đổi: chúng vẫn dùng `customer.view_masked`
-- và chỉ hiện 3 số cuối.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('customer.directory.lookup', 'Tra cứu khách: tên, SĐT đầy đủ, lịch sử đặt/đến', 1);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'customer.directory.lookup'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- Không thêm chỉ mục nào: `customers` đã có `ix_customers_org_name`
-- (organization_id, name_search), `ix_customers_org_last3`,
-- `uq_customers_org_phone` (organization_id, phone_hmac) và
-- `uq_customers_org_id` cho bước sắp xếp. Ba đường tra cứu của NA-52 không
-- cần gì thêm.

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
