-- migrate:up transaction:false
-- Q35 (chốt 25/12/2026) — huỷ món đã làm xong phải có người duyệt.
--
-- Không đổi quyền của vai nào: `order.cancel.ready` từ 0040 vốn chỉ Chủ quán và Admin có, đúng người PO muốn mặc định được
-- duyệt; Admin chỉ xem bị lọc ở `read-only-permissions.ts`. Chỉ đổi câu mô tả vì quyền này nay còn là quyền duyệt.
-- Công tắc từng quán nằm ở `venue_settings`, khoá `order_cancellation`, chưa có dòng nào nghĩa là tắt.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE permissions
SET description = 'Huỷ và duyệt huỷ món đã làm xong (ghi hao hụt)'
WHERE code = 'order.cancel.ready';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
