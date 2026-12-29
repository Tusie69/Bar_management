-- migrate:up transaction:false
-- Yêu cầu 29/12/2026 — 21GAM bật, tắt được hai bàn C3 và A7 trên sơ đồ.
--
--   1. C3 là bàn mới, dưới C2 và ngang hàng C5, chép khu từ C2. Thêm ở trạng thái RETIRED nên chưa màn nào thấy.
--   2. A7 (bỏ ở migration 0056) về đúng chỗ cũ ngay trên A6. Không đổi trạng thái, không bật lại cấu hình "A6L".
--
-- Bật, tắt là đổi RETIRED <-> ACTIVE (`tables/optional-tables.repository.ts`); mọi màn đã bỏ qua bàn RETIRED.
-- Toạ độ khớp `web/src/domain/venue-layout/venue-1.ts`. Chỉ thêm, chạy lại không đổi gì.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT INTO dining_tables
  (organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, status, pos_x, pos_y, width, height)
SELECT c2.organization_id, c2.venue_id, c2.zone_id, 'C3', 'Bàn C3', 'TABLE', 4, 0, 'RETIRED', 271, 74, 58, 40
FROM dining_tables AS c2
JOIN venues AS v ON v.organization_id = c2.organization_id AND v.id = c2.venue_id AND v.code = '21GAM'
WHERE c2.code = 'C2' AND c2.kind = 'TABLE'
  AND NOT EXISTS (SELECT 1 FROM dining_tables AS c3 WHERE c3.venue_id = c2.venue_id AND c3.code = 'C3');

UPDATE dining_tables AS dt
JOIN venues AS v ON v.organization_id = dt.organization_id AND v.id = dt.venue_id AND v.code = '21GAM'
SET dt.pos_x = 44, dt.pos_y = 319, dt.width = 56, dt.height = 34, dt.version = dt.version + 1
WHERE dt.code = 'A7' AND dt.kind = 'TABLE'
  AND NOT (dt.pos_x <=> 44 AND dt.pos_y <=> 319 AND dt.width <=> 56 AND dt.height <=> 34);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
