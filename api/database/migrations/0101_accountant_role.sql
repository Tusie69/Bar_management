-- migrate:up transaction:false
-- Q47, Q48 (PO trả lời 25/12/2026): mỗi quán một Kế toán, mặc định chỉ xem và xuất số liệu của quán mình.
--
-- Vai này không có quyền ghi nào. Cần thêm gì thì Admin tích cho từng người ở trang Tài khoản.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT INTO roles (code, name, is_system) VALUES ('ACCOUNTANT', 'Kế toán', 1);

-- Quyền riêng, không dùng lại `report.read`: quyền đó còn mở danh sách lượt khách và hồ sơ khách trùng.
INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('accounting.read', 'Xem và xuất doanh thu, bill, đối soát, phiếu nhập kho', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'accounting.read'
WHERE r.code IN ('OWNER', 'ADMIN', 'ACCOUNTANT');

-- Để xem mức VAT của hàng và món còn thiếu. Tồn ước tính và số lệch vẫn cần `stock.variance.read`.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'stock.read'
WHERE r.code = 'ACCOUNTANT';

ALTER TABLE auth_sessions
  DROP CHECK ck_auth_sessions_portal,
  ADD CONSTRAINT ck_auth_sessions_portal CHECK (portal IS NULL OR portal IN
    ('admin','receptionist','customer-care','cashier','waiter','preparation','warehouse','accountant'));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
