-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — ba quán có ba danh sách cổ đông khác nhau.
--
--   0068 chèn cùng sáu tên (Mr Việt, Mr Bình, Mr Luân, Mr Lee Kung, Mr Quang, Mr Nam) cho MỌI quán, nhưng đó là cổ đông
--   của MID9. Gỡ sáu dòng này khỏi các quán khác; MID9 giữ nguyên. 21GAM và Blank tự nhập danh sách của mình.
--
--   - Chỉ đụng dòng do 0068 chèn (`created_by_user_id` NULL) và còn đúng tên gốc: tên quán tự thêm hoặc đã sửa giữ nguyên.
--   - Đã gắn vào booking thì chỉ ẩn (booking và báo cáo cũ giữ tên); chưa dùng lần nào thì xóa hẳn.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE booking_referrers AS b
JOIN venues AS v ON v.id = b.venue_id
SET b.is_active = 0, b.version = b.version + 1, b.updated_at = UTC_TIMESTAMP(3)
WHERE v.code <> 'MID9' AND b.kind = 'SHAREHOLDER' AND b.created_by_user_id IS NULL AND b.is_active = 1
  AND b.display_name COLLATE utf8mb4_0900_as_cs IN ('Mr Việt', 'Mr Bình', 'Mr Luân', 'Mr Lee Kung', 'Mr Quang', 'Mr Nam')
  AND EXISTS (SELECT 1 FROM reservation_referrers AS r WHERE r.referrer_id = b.id);

DELETE b FROM booking_referrers AS b
JOIN venues AS v ON v.id = b.venue_id
WHERE v.code <> 'MID9' AND b.kind = 'SHAREHOLDER' AND b.created_by_user_id IS NULL
  AND b.display_name COLLATE utf8mb4_0900_as_cs IN ('Mr Việt', 'Mr Bình', 'Mr Luân', 'Mr Lee Kung', 'Mr Quang', 'Mr Nam')
  AND NOT EXISTS (SELECT 1 FROM reservation_referrers AS r WHERE r.referrer_id = b.id);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
