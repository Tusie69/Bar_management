-- migrate:up transaction:false
-- 26/12/2026 — Phục vụ báo tính tiền cho Thu ngân ngay trong app.
--
-- Theo mẫu 0042: hai cột trên `visits` đi chung vòng đời của lượt khách, nên đổi hay ghép bàn không làm mất báo và không
-- ai phải dọn. Cũng như 0042, đây KHÔNG phải lịch sử: bị xoá khi bỏ báo, khi bàn gọi thêm món và khi bàn đã trả tiền.
--
-- Chỉ thêm cột cho phép trống, nên bản API đang chạy vẫn dùng được với database mới.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE visits
  ADD COLUMN bill_requested_at          DATETIME(3) NULL AFTER ordering_by_user_id,
  ADD COLUMN bill_requested_by_user_id  BIGINT UNSIGNED NULL AFTER bill_requested_at;

-- Thu ngân đọc "Lan báo tính tiền 21:40": có giờ mà không có người, hay ngược lại, đều là dữ liệu hỏng.
ALTER TABLE visits
  ADD CONSTRAINT ck_visits_bill_request
    CHECK ((bill_requested_at IS NULL) = (bill_requested_by_user_id IS NULL));

ALTER TABLE visits
  ADD CONSTRAINT fk_visits_bill_requested_by FOREIGN KEY (bill_requested_by_user_id) REFERENCES users (id);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
