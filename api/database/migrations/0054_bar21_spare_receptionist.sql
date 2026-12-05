-- migrate:up transaction:false
-- Feedback 05/12/2026 (a Lương Tuấn Hưng), sau khi deploy bản LT-0512: "Bàn 21 vẫn bị ngưng phục vụ".
-- Lễ tân đăng nhập phải đặt Ghế Bar 21 thành Sơ cua và hủy Sơ cua như mọi bàn khác.
--
-- Nguyên nhân: dữ liệu mẫu (seeds/demo.sql) tạo BAR21 ở trạng thái OUT_OF_SERVICE ("Ngưng phục vụ"),
-- không phải Sơ cua. Ở trạng thái đó nút "Sơ cua" bị khoá và chỉ còn "Mở lại phục vụ", cần quyền
-- `table.service_status` (migration 0053). Tài khoản nào chưa có quyền đó thì kẹt.
--
-- Bản này:
--   1. Cấp lại (idempotent) `table.service_status` và `table.spare.configure` cho OWNER, ADMIN,
--      RECEPTIONIST. INSERT IGNORE nên chạy lại hay đã có sẵn đều không lỗi.
--   2. Đưa BAR21 về đúng cách Lễ tân gọi nó — "Bàn 21 sơ cua": ACTIVE + is_spare = 1. Từ đây Lễ tân
--      bấm "Bỏ sơ cua" / "Sơ cua" như bàn A10. Chỉ đụng tới BAR21 còn đang OUT_OF_SERVICE: nếu ai đã
--      mở lại hoặc cố ý ngưng phục vụ bàn khác thì không bị đè.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES
  ('table.service_status', 'Ngưng phục vụ hoặc mở lại phục vụ một bàn', 0),
  ('table.spare.configure', 'Đặt hoặc bỏ trạng thái bàn sơ cua', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code IN ('table.service_status', 'table.spare.configure')
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

UPDATE dining_tables
SET status = 'ACTIVE', is_spare = 1, version = version + 1
WHERE code = 'BAR21' AND kind = 'BAR_SEAT' AND status = 'OUT_OF_SERVICE';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
