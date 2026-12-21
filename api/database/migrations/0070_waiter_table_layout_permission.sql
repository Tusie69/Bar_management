-- migrate:up transaction:false
-- Chốt 21/12/2026: Phục vụ đổi / ghép / tách bàn như Lễ tân, gồm cả ghép và tách cụm bàn TRỐNG.
--
-- KHÔNG cấp `table.group.manage` cho WAITER. Quyền đó còn sửa được sơ đồ cụm của ngày khác và tách
-- được cụm đang giữ cho booking chưa tới. Vì vậy tách ra một quyền hẹp, đúng bằng việc cần làm:
-- `table.group.service` chỉ mở bốn route cụm bàn (tạo, thêm bàn, bỏ bàn, giải tán), và máy chủ chỉ
-- nhận cụm trống của ngày kinh doanh hôm nay; xem `serviceOnly` ở
-- api/src/modules/tables/table-layout-group.repository.ts.
--
-- RECEPTIONIST không cần quyền này vì đã có quyền rộng hơn. BAR không được thêm quyền nào.
-- ADMIN Read-Only dùng chung bộ grant của ADMIN nhưng bị lọc ở
-- api/src/auth/read-only-permissions.ts, nên không nhận quyền ghi này.
--
-- `operation.undo` có từ 0001; máy chủ chỉ cho hoàn tác thao tác của chính phiên đăng nhập đó, nên
-- Phục vụ không hoàn tác được việc của Lễ tân.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Chạy lại được sau khi chạy dở: mỗi INSERT bỏ qua dòng đã có.
INSERT INTO permissions (code, description, is_sensitive)
SELECT 'table.group.service', 'Ghép / tách cụm bàn trống của hôm nay', 0
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'table.group.service');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM permissions AS p
CROSS JOIN roles AS r
WHERE p.code = 'table.group.service'
  AND r.code IN ('OWNER', 'ADMIN', 'WAITER')
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions AS rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM permissions AS p
CROSS JOIN roles AS r
WHERE p.code = 'operation.undo'
  AND r.code = 'WAITER'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions AS rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
