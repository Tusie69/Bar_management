-- migrate:up transaction:false
-- 31/12/2026 (Lương Tuấn Hưng): sơ đồ 21GAM trên bản Dev phải trùng khít bản chính.
--
-- Bản Dev chạy migration trước rồi mới nạp `seeds/demo.sql`, mà file đó còn toạ độ của migration 0055. Vì vậy 0065
-- (dời Khu B, Khu C) không có tác dụng ở Dev: 10 bàn nằm lệch so với Production. File seed đã sửa; migration này dời
-- các bàn đang nằm sai trong database Dev đã có sẵn.
--
-- Chỉ dời bàn còn ĐÚNG vị trí và cỡ của 0055. Production đã qua 0065 nên không dòng nào khớp, không đổi gì.
-- Toạ độ khớp `web/src/domain/venue-layout/venue-1.ts`.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE dining_tables AS dt
JOIN venues AS v ON v.organization_id = dt.organization_id AND v.id = dt.venue_id AND v.code = '21GAM'
JOIN (
  SELECT 'B3' AS code, 163 AS old_x, 144 AS old_y, 55 AS old_w, 41 AS old_h, 181 AS new_x, 144 AS new_y, 55 AS new_w, 41 AS new_h
  UNION ALL SELECT 'B4', 163, 200, 55, 41, 181, 200, 55, 41
  UNION ALL SELECT 'B21', 257, 127, 55, 41, 267, 127, 55, 41
  UNION ALL SELECT 'B22', 257, 174, 55, 41, 267, 174, 55, 41
  UNION ALL SELECT 'B11', 257, 223, 55, 41, 267, 223, 55, 41
  UNION ALL SELECT 'B12', 257, 270, 55, 41, 267, 270, 55, 41
  UNION ALL SELECT 'C4', 168, 27, 48, 38, 131, 28, 58, 40
  UNION ALL SELECT 'C5', 168, 71, 48, 38, 131, 74, 58, 40
  UNION ALL SELECT 'C1', 220, 27, 48, 38, 201, 28, 58, 40
  UNION ALL SELECT 'C2', 272, 27, 48, 38, 271, 28, 58, 40
) AS moved ON moved.code = dt.code
SET dt.pos_x = moved.new_x, dt.pos_y = moved.new_y, dt.width = moved.new_w, dt.height = moved.new_h, dt.version = dt.version + 1
WHERE dt.kind = 'TABLE'
  AND dt.pos_x = moved.old_x AND dt.pos_y = moved.old_y AND dt.width = moved.old_w AND dt.height = moved.old_h;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
