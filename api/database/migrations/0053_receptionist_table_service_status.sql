-- migrate:up transaction:false
-- Feedback 04/12/2026 (a Lương Tuấn Hưng), chốt 05/12: "coi bàn 21 là một bàn bình thường
-- giống bao bàn khác, Lễ tân bật/tắt sơ cua và mở lại phục vụ tùy ý".
--
-- Trước đây đổi trạng thái phục vụ của bàn phải có `venue.configure` — quyền của riêng Chủ quán,
-- và là quyền cấu hình CẢ QUÁN (sơ đồ, mốc thời gian, danh mục). Không thể cấp nó cho Lễ tân chỉ
-- để họ mở lại một cái bàn. Vì vậy tách ra một permission riêng, đúng bằng việc cần làm, theo
-- đúng cách `table.spare.configure` đã làm ở migration 0026.
--
-- `venue.configure` vẫn mở được bàn: route nhận một trong hai quyền, nên Chủ quán không mất gì.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT INTO permissions (code, description, is_sensitive)
VALUES ('table.service_status', 'Ngưng phục vụ hoặc mở lại phục vụ một bàn', 0);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM permissions AS p
CROSS JOIN roles AS r
WHERE p.code = 'table.service_status'
  AND r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
