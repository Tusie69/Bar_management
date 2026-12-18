-- migrate:up transaction:false
-- 17/12/2026 (Lương Tuấn Hưng chốt, thiết kế lại sơ đồ Lễ tân theo Design System), cơ sở 21GAM:
--   Khu B: cột B3/B4 dời phải 18, cột B21–B12 dời phải 10 để hai khe giữa các cột Khu B đều nhau
--          (~29 px) mà vẫn cách dọc nút bên phải ≥ 20 px trên màn 360–430 px.
--   Khu C: ô 48 x 38 -> 58 x 40, giãn sang chỗ trống bên trái, vẫn hình chữ L nằm ngang
--          (C4 – C1 – C2 một hàng, C5 dưới C4).
-- Toạ độ khớp `web/src/domain/venue-layout/venue-1.ts`.
--
-- Chỉ dời bàn còn ĐÚNG vị trí và cỡ của migration 0055: bàn nào đã được chỉnh tay thì giữ nguyên.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE dining_tables SET pos_x = 181, version = version + 1
WHERE code = 'B3' AND kind = 'TABLE' AND pos_x = 163 AND pos_y = 144 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 181, version = version + 1
WHERE code = 'B4' AND kind = 'TABLE' AND pos_x = 163 AND pos_y = 200 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 267, version = version + 1
WHERE code = 'B21' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 127 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 267, version = version + 1
WHERE code = 'B22' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 174 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 267, version = version + 1
WHERE code = 'B11' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 223 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 267, version = version + 1
WHERE code = 'B12' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 270 AND width = 55 AND height = 41;
UPDATE dining_tables SET pos_x = 131, pos_y = 28, width = 58, height = 40, version = version + 1
WHERE code = 'C4' AND kind = 'TABLE' AND pos_x = 168 AND pos_y = 27 AND width = 48 AND height = 38;
UPDATE dining_tables SET pos_x = 131, pos_y = 74, width = 58, height = 40, version = version + 1
WHERE code = 'C5' AND kind = 'TABLE' AND pos_x = 168 AND pos_y = 71 AND width = 48 AND height = 38;
UPDATE dining_tables SET pos_x = 201, pos_y = 28, width = 58, height = 40, version = version + 1
WHERE code = 'C1' AND kind = 'TABLE' AND pos_x = 220 AND pos_y = 27 AND width = 48 AND height = 38;
UPDATE dining_tables SET pos_x = 271, pos_y = 28, width = 58, height = 40, version = version + 1
WHERE code = 'C2' AND kind = 'TABLE' AND pos_x = 272 AND pos_y = 27 AND width = 48 AND height = 38;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
