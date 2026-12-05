-- migrate:up transaction:false
-- Feedback 05/12/2026 (a Lương Tuấn Hưng): chữ trong ô bàn khu B, C quá chật — icon đồng hồ và icon
-- góc chèn lên giờ khách đến. Phóng to ô bàn khu B và C khoảng 20%:
--   Khu B: 46 x 34 -> 55 x 41      Khu C: 40 x 32 -> 48 x 38
-- và dời tâm bàn để giữ đúng các khoảng hở cũ: ngang 4, dọc 6, giữa hai nhóm B1/B2 là 8 (huy hiệu
-- góc thò ra ngoài ô ~1,75 ngang và ~2,85 dọc, khung nhóm ghép cần chỗ cho viền). Cột phải (B21, B22,
-- B11, B12) nhích lên vào khoảng trống dưới nhãn Khu C để B12 không chạm vùng bấm của ghế bar 16–19. Bố cục mới đã đo trong trình duyệt ở màn
-- 375, 393, 430 và 1280 px: không ô nào chồng lên ô khác, lên nhãn khu/nhãn nhóm, ghế bar, quầy bar,
-- nút "Chờ", "Đếm khách", nút ngày hay nút chú giải.
--
-- Chỉ dời bàn còn ĐÚNG vị trí và cỡ của dữ liệu mẫu: bàn nào đã được chỉnh tay thì giữ nguyên.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE dining_tables SET pos_x = 66, pos_y = 144, width = 55, height = 41, version = version + 1
WHERE code = 'B7' AND kind = 'TABLE' AND pos_x = 63 AND pos_y = 147 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 37, pos_y = 191, width = 55, height = 41, version = version + 1
WHERE code = 'B8' AND kind = 'TABLE' AND pos_x = 39 AND pos_y = 187 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 96, pos_y = 191, width = 55, height = 41, version = version + 1
WHERE code = 'B6' AND kind = 'TABLE' AND pos_x = 89 AND pos_y = 187 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 66, pos_y = 238, width = 55, height = 41, version = version + 1
WHERE code = 'B5' AND kind = 'TABLE' AND pos_x = 63 AND pos_y = 227 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 163, pos_y = 144, width = 55, height = 41, version = version + 1
WHERE code = 'B3' AND kind = 'TABLE' AND pos_x = 163 AND pos_y = 147 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 163, pos_y = 200, width = 55, height = 41, version = version + 1
WHERE code = 'B4' AND kind = 'TABLE' AND pos_x = 163 AND pos_y = 203 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 257, pos_y = 127, width = 55, height = 41, version = version + 1
WHERE code = 'B21' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 147 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 257, pos_y = 174, width = 55, height = 41, version = version + 1
WHERE code = 'B22' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 189 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 257, pos_y = 223, width = 55, height = 41, version = version + 1
WHERE code = 'B11' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 231 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 257, pos_y = 270, width = 55, height = 41, version = version + 1
WHERE code = 'B12' AND kind = 'TABLE' AND pos_x = 257 AND pos_y = 273 AND width = 46 AND height = 34;
UPDATE dining_tables SET pos_x = 168, pos_y = 27, width = 48, height = 38, version = version + 1
WHERE code = 'C4' AND kind = 'TABLE' AND pos_x = 176 AND pos_y = 26 AND width = 40 AND height = 32;
UPDATE dining_tables SET pos_x = 168, pos_y = 71, width = 48, height = 38, version = version + 1
WHERE code = 'C5' AND kind = 'TABLE' AND pos_x = 176 AND pos_y = 64 AND width = 40 AND height = 32;
UPDATE dining_tables SET pos_x = 220, pos_y = 27, width = 48, height = 38, version = version + 1
WHERE code = 'C1' AND kind = 'TABLE' AND pos_x = 220 AND pos_y = 26 AND width = 40 AND height = 32;
UPDATE dining_tables SET pos_x = 272, pos_y = 27, width = 48, height = 38, version = version + 1
WHERE code = 'C2' AND kind = 'TABLE' AND pos_x = 264 AND pos_y = 26 AND width = 40 AND height = 32;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
