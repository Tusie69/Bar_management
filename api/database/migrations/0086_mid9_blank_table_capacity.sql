-- migrate:up transaction:false
-- Đầu việc 113 (Lương Tuấn Hưng chốt 22/12/2026): MID9 khu V, D 4 -> 5 chỗ; Blank khu S 2 -> 6, khu B và N 4 -> 6.
-- Khớp `database/venues/venue-11.json` và `venue-12.json`. Dùng migration thay cho `venue:provision` vì lệnh đó ghi đè
-- cả giờ chọn nhanh, khung giờ nhận đặt, thứ tự khu và tên bàn mà quán có thể đã chỉnh.
--
-- Chỉ đổi bàn còn ĐÚNG sức chứa cũ: bàn quán đã chỉnh sang số khác và bàn RETIRED giữ nguyên. DB chưa có hai quán thì
-- không khớp dòng nào. Vị trí B1/B2 của Blank không nằm ở đây: web vẽ theo file sơ đồ, không theo `pos_x`, `pos_y`.
--
-- Một câu lệnh cho cả hai bảng để không dở dang giữa chừng: `version` của bàn tăng như các migration trước,
-- `change_seq` của quán tăng một lần (chỉ quán có bàn đổi) để máy Lễ tân đang mở tải lại sơ đồ.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE dining_tables AS dt
  JOIN venues AS v ON v.organization_id = dt.organization_id AND v.id = dt.venue_id
   SET dt.capacity = CASE v.code WHEN 'MID9' THEN 5 ELSE 6 END,
       dt.version = dt.version + 1,
       dt.updated_at = UTC_TIMESTAMP(3),
       v.change_seq = v.change_seq + 1,
       v.version = v.version + 1,
       v.updated_at = UTC_TIMESTAMP(3)
 WHERE dt.kind = 'TABLE'
   AND dt.status <> 'RETIRED'
   AND (
     (v.code = 'MID9' AND dt.capacity = 4
       AND dt.code IN ('V1','V2','V3','V4','V5','V6','V7','D1','D2','D3','D4','D5','D6'))
     OR (v.code = 'BLANK' AND dt.capacity = 2 AND dt.code IN ('S1','S2','S3','S4','S5','S6'))
     OR (v.code = 'BLANK' AND dt.capacity = 4 AND dt.code IN ('B1','B2','N1','N2','N3','N4'))
   );

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
