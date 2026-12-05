-- migrate:up transaction:false
-- Feedback 04/12/2026 (a Hưng) — PHIÊN 1/2/3 trên cùng một bàn.
--
-- Yêu cầu: "một bàn đã đặt hoặc đang sử dụng vẫn phải nhận thêm được phiên khác, đầy đủ
-- chức năng, và không bắt phiên 2/3 phải đến sau phiên 1".
--
-- Chốt chặn hiện tại nằm ở đây (`0001_initial_schema.sql:681`):
--
--   UNIQUE KEY uq_alloc_one_open_claim (venue_id, business_date, open_claim_table_key)
--   open_claim_table_key = IF(released_at IS NULL AND planned_until IS NULL, table_id, NULL)
--
-- Vì USAGE cũng luôn có `planned_until IS NULL`, khoá này nói "một bàn chỉ được MỘT chỗ giữ
-- mở trong một ngày kinh doanh" — tức đúng thứ đang chặn phiên thứ hai.
--
-- Ngược lại `uq_alloc_one_active_usage (venue_id, active_usage_table_key)` vẫn giữ nguyên:
-- luật "một bàn chỉ một phiên ĐANG SỬ DỤNG" do database bảo đảm, không cần code canh.
--
-- Mô hình: MỘT PHIÊN = MỘT RESERVATION, mang `session_no` 1..3. Allocation lấy số phiên từ
-- reservation của hold (walk-in và các đường không phiên giữ mặc định 1). Số 1/2/3 là NHÃN,
-- không phải thứ tự: nhả phiên 1 thì phiên 2 vẫn là phiên 2, không bao giờ đánh số lại.
--
-- An toàn khi chạy: hai `ADD COLUMN ... DEFAULT 1` là ALGORITHM=INSTANT trên MySQL 8+/9.x
-- (cột thêm ở cuối, có default, không sinh lại bảng). Việc đổi UNIQUE KEY là INPLACE và chỉ
-- khoá ghi trong lúc rebuild index — bảng `table_allocations` của một venue chỉ vài nghìn
-- dòng mỗi ngày nên thời gian là mili giây. Không backfill: mọi dòng cũ là phiên 1, đúng
-- nghĩa nghiệp vụ "trước đây mỗi bàn chỉ có một phiên".

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  ADD COLUMN session_no TINYINT UNSIGNED NOT NULL DEFAULT 1
    COMMENT 'Phiên 1/2/3 của bàn trong ngày. Nhãn, không phải thứ tự.',
  ADD CONSTRAINT ck_reservations_session CHECK (session_no BETWEEN 1 AND 3);

ALTER TABLE table_allocations
  ADD COLUMN session_no TINYINT UNSIGNED NOT NULL DEFAULT 1
    COMMENT 'Phiên 1/2/3, lấy từ reservation của hold. Walk-in giữ 1.',
  ADD CONSTRAINT ck_alloc_session CHECK (session_no BETWEEN 1 AND 3);

-- Khoá mới gồm cả số phiên: hai phiên KHÁC số cùng tồn tại trên một bàn, còn hai chỗ giữ mở
-- CÙNG số phiên trên cùng bàn/ngày vẫn bị database chặn.
ALTER TABLE table_allocations
  DROP INDEX uq_alloc_one_open_claim,
  ADD UNIQUE KEY uq_alloc_one_open_claim (venue_id, business_date, open_claim_table_key, session_no);

-- Đọc "các phiên của một bàn trong ngày" là truy vấn mới của sơ đồ bàn và của xuất text.
ALTER TABLE table_allocations
  ADD KEY ix_alloc_table_session (venue_id, business_date, table_id, session_no);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
