-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — khu "Social": sau 23h quán dọn ghế, nhận nhiều nhóm khách đứng không có bàn cố định.
--
-- Mô hình: MỘT bàn ảo mã `SOCIAL` (kind SOCIAL) cho mỗi quán, chứa không giới hạn nhóm. Mỗi nhóm là một `visits` riêng
-- với đơn và bill riêng, giữ bàn ảo bằng một allocation USAGE có `shared_table = 1`.
--
--   1. Hai khoá duy nhất của 0001 / 0052 (`uq_alloc_one_active_usage`, `uq_alloc_one_open_claim`) GIỮ NGUYÊN. Hai cột sinh
--      làm khoá trả NULL khi `shared_table = 1`, nên chỉ allocation Social được trùng bàn; bàn thường có `shared_table = 0`
--      và biểu thức cho ra đúng giá trị cũ. Ứng dụng chỉ đặt cờ này cho bàn kind SOCIAL.
--      Đổi biểu thức cột STORED buộc MySQL dựng lại bảng và chặn ghi trong lúc chạy; bảng chỉ có vài trăm dòng mỗi ngày
--      nên mất cỡ giây. Gộp một ALTER để chỉ dựng lại một lần. Chạy ngoài giờ mở cửa.
--   2. `visits.social_no`: số thứ tự nhóm trong ngày kinh doanh, giữ lại cả khi nhóm đã chuyển sang bàn thật.
--      Khoá duy nhất là lưới an toàn cho hai máy thêm nhóm cùng lúc.
--   3. Quyền `venue.social.configure` (bật, tắt Social): Chủ quán, Admin, Lễ tân.
--
-- Mặc định TẮT: migration không tạo bàn. Lần bật đầu tiên mới tạo khu và bàn SOCIAL; tắt thì bàn thành RETIRED.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE dining_tables
  DROP CHECK ck_dining_tables_kind,
  ADD CONSTRAINT ck_dining_tables_kind CHECK (kind IN ('TABLE', 'BAR_SEAT', 'SOCIAL'));

ALTER TABLE table_allocations
  ADD COLUMN shared_table TINYINT(1) NOT NULL DEFAULT 0,
  MODIFY COLUMN active_usage_table_key BIGINT UNSIGNED
    AS (IF(kind = 'USAGE' AND released_at IS NULL AND shared_table = 0, table_id, NULL)) STORED,
  MODIFY COLUMN open_claim_table_key BIGINT UNSIGNED
    AS (IF(released_at IS NULL AND planned_until IS NULL AND shared_table = 0, table_id, NULL)) STORED,
  ADD CONSTRAINT ck_alloc_shared CHECK (shared_table = 0 OR (shared_table = 1 AND kind = 'USAGE' AND group_id IS NULL));

ALTER TABLE visits
  ADD COLUMN social_no SMALLINT UNSIGNED NULL,
  ADD UNIQUE KEY uq_visits_social_no (venue_id, business_date, social_no);

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('venue.social.configure', 'Bật, tắt khu Social cho khách đứng', 0);
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'venue.social.configure'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
