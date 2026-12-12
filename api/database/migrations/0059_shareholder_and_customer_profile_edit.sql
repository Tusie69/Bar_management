-- migrate:up transaction:false
-- Yêu cầu 12/12/2026:
--   1. Khách cổ đông. Lễ tân chọn "Cổ đông" khi đặt bàn (cờ trên booking, như ⭐ Sếp đặt và
--      📌 Chỉ định) và đánh dấu được hồ sơ khách nào là cổ đông khi sửa hồ sơ ở màn Tìm khách.
--      Booking chọn Cổ đông thì hồ sơ khách của booking đó cũng thành cổ đông.
--   2. Lễ tân sửa thông tin khách cũ (tên, SĐT, cổ đông) ở màn Tìm khách. Quyền riêng
--      `customer.profile.update`, cấp cho OWNER, ADMIN, RECEPTIONIST — cùng ba vai đã có quyền
--      tra cứu `customer.directory.lookup`.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  ADD COLUMN is_shareholder TINYINT(1) NOT NULL DEFAULT 0 AFTER is_designated,
  ADD CONSTRAINT ck_reservations_shareholder CHECK (is_shareholder IN (0,1));

ALTER TABLE customers
  ADD COLUMN is_shareholder TINYINT(1) NOT NULL DEFAULT 0 AFTER phone_last3,
  ADD CONSTRAINT ck_customers_shareholder CHECK (is_shareholder IN (0,1));

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('customer.profile.update', 'Sửa hồ sơ khách: tên, SĐT, khách cổ đông', 1);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'customer.profile.update'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
