-- migrate:up transaction:false
-- Yêu cầu 30/12/2026 — MID9 thêm bàn G4, V8; Blank thêm N5, N6. Ít dùng nên bật, tắt được như C3 và A7 của 21GAM (0106).
--
-- Thêm ở trạng thái RETIRED nên chưa màn nào thấy. Khu và sức chứa chép từ bàn cùng dãy (G3, V7, N4).
-- Toạ độ khớp `web/src/domain/venue-layout/venue-11.ts` và `venue-12.ts`; web vẽ theo hai file đó.
-- Chỉ thêm, chạy lại không đổi gì.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT INTO dining_tables
  (organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, status, pos_x, pos_y, width, height)
SELECT near.organization_id, near.venue_id, near.zone_id, added.code, CONCAT('Bàn ', added.code), 'TABLE', near.capacity, 0,
       'RETIRED', added.pos_x, added.pos_y, added.width, added.height
FROM (
  SELECT 'MID9' AS venue_code, 'G3' AS near_code, 'G4' AS code, 330 AS pos_x, 677 AS pos_y, 66 AS width, 46 AS height
  UNION ALL SELECT 'MID9', 'V7', 'V8', 277, 37, 70, 46
  UNION ALL SELECT 'BLANK', 'N4', 'N5', 150, 681, 108, 41
  UNION ALL SELECT 'BLANK', 'N4', 'N6', 265, 681, 108, 41
) AS added
JOIN venues AS v ON v.code = added.venue_code
JOIN dining_tables AS near
  ON near.organization_id = v.organization_id AND near.venue_id = v.id AND near.code = added.near_code AND near.kind = 'TABLE'
WHERE NOT EXISTS (SELECT 1 FROM dining_tables AS own WHERE own.venue_id = v.id AND own.code = added.code);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
