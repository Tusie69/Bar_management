-- migrate:up transaction:false
-- Đợt 3, Việc 1 (Q29, Q58, Q59, Q69) — ảnh chuyển khoản gắn vào bill và tài khoản nhận tiền dự phòng.
--
-- Ảnh nằm trong MySQL, không nằm ở thư mục trên máy chủ: bản sao lưu hằng ngày (`deploy/scripts/backup-mysql.sh`) chỉ gồm một lần mysqldump,
-- nên file để ngoài database sẽ mất khi khôi phục. Bảng riêng để đọc `bill_payments` không bao giờ kéo theo ảnh.
--
-- Chỉ thêm bảng và cột có thể trống: code cũ vẫn chạy được trên schema này.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE bill_transfer_proofs (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      BIGINT UNSIGNED NOT NULL,
  venue_id             BIGINT UNSIGNED NOT NULL,
  bill_id              BIGINT UNSIGNED NOT NULL,
  content_type         VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byte_size            INT UNSIGNED NOT NULL,
  -- Gửi lại đúng ảnh cũ (mạng chập) thì không thành ảnh thứ hai.
  sha256               CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- Đã bỏ EXIF, vị trí và mọi phần chú thích trước khi lưu.
  image                MEDIUMBLOB NOT NULL,
  uploaded_by_user_id  BIGINT UNSIGNED NOT NULL,
  uploaded_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_transfer_proofs_image (venue_id, bill_id, sha256),
  KEY fx_bill_transfer_proofs_venue (organization_id, venue_id),
  KEY fx_bill_transfer_proofs_uploader (uploaded_by_user_id),
  CONSTRAINT fk_bill_transfer_proofs_venue FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id),
  CONSTRAINT fk_bill_transfer_proofs_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_bill_transfer_proofs_uploader FOREIGN KEY (uploaded_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bill_transfer_proofs_type CHECK (content_type IN ('image/jpeg', 'image/png')),
  CONSTRAINT ck_bill_transfer_proofs_size CHECK (byte_size BETWEEN 1 AND 716800)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE bill_payments
  -- Tài khoản đã nhận tiền chuyển khoản. Trống ở tiền mặt và ở giao dịch có trước đợt này.
  ADD COLUMN receiving_account VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
  -- Lý do không có ảnh khi quán bắt buộc ảnh.
  ADD COLUMN proof_skip_reason VARCHAR(200) NULL,
  -- Phần khách chuyển thừa, đã trả lại bằng tiền mặt từ két.
  ADD COLUMN overpaid_vnd BIGINT UNSIGNED NULL,
  ADD CONSTRAINT ck_bill_payments_account CHECK (
    receiving_account IS NULL OR (method = 'BANK_TRANSFER' AND receiving_account IN ('PRIMARY', 'BACKUP'))),
  ADD CONSTRAINT ck_bill_payments_overpaid CHECK (
    overpaid_vnd IS NULL OR (method = 'BANK_TRANSFER' AND overpaid_vnd BETWEEN 1 AND 4950000000000));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
