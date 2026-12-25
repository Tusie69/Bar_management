-- migrate:up transaction:false
-- Đợt 3, Việc 2 (Q38, Q61) — huỷ bill đã thu và hoàn tiền.
--
-- Bill chuyển sang 'VOIDED' (trạng thái đã có từ 0048) nên món trên bill quay về "chưa lên bill" theo đúng luật đang chạy.
-- Lần thu chuyển sang 'REFUNDED': vẫn giữ ai thu, thu lúc nào, vào tài khoản nào. Mọi báo cáo chỉ cộng 'CAPTURED' nên tự trừ.
--
-- Chỉ thêm bảng, thêm quyền và NỚI hai CHECK: code cũ vẫn ghi được mọi trạng thái cũ.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE bill_payments
  DROP CHECK ck_bill_payments_status,
  DROP CHECK ck_bill_payments_captured,
  ADD CONSTRAINT ck_bill_payments_status CHECK (status IN ('PENDING','CAPTURED','FAILED','CANCELLED','REFUNDED')),
  ADD CONSTRAINT ck_bill_payments_captured CHECK (
    (status IN ('CAPTURED','REFUNDED')) = (confirmed_at IS NOT NULL AND confirmed_by_user_id IS NOT NULL));

CREATE TABLE bill_voids (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id    BIGINT UNSIGNED NOT NULL,
  venue_id           BIGINT UNSIGNED NOT NULL,
  bill_id            BIGINT UNSIGNED NOT NULL,
  payment_id         BIGINT UNSIGNED NOT NULL,
  -- Bill thuộc lượt nào, bàn nào lúc huỷ. Chép lại vì bàn có thể đã có khách khác.
  visit_id           BIGINT UNSIGNED NOT NULL,
  table_label        VARCHAR(200) NOT NULL,
  -- `bills` bỏ trống hai cột này khi bill không còn ở trạng thái đã thu.
  paid_at            DATETIME(3) NOT NULL,
  paid_by_user_id    BIGINT UNSIGNED NOT NULL,
  -- Ca đang chạy lúc huỷ, khác ngày của bill khi huỷ sang ca sau. Tiền hoàn ra khỏi két của ca này.
  business_date      DATE NOT NULL,
  -- 'DEBT_CANCEL': bill ghi nợ, không có tiền để trả lại mà chỉ xoá khoản nợ (Việc 4). 'CARD': hoàn trên máy thẻ (Việc 6).
  refund_method      VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  refund_amount_vnd  BIGINT UNSIGNED NOT NULL,
  reason             VARCHAR(200) NOT NULL,
  -- Người huỷ cũng là người trả tiền lại cho khách.
  voided_by_user_id  BIGINT UNSIGNED NOT NULL,
  voided_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_voids_bill (venue_id, bill_id),
  UNIQUE KEY uq_bill_voids_payment (venue_id, payment_id),
  KEY fx_bill_voids_venue (organization_id, venue_id),
  KEY fx_bill_voids_visit (visit_id),
  KEY fx_bill_voids_voider (voided_by_user_id),
  KEY fx_bill_voids_payer (paid_by_user_id),
  KEY ix_bill_voids_shift (venue_id, business_date, id),
  CONSTRAINT fk_bill_voids_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_bill_voids_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_bill_voids_payment FOREIGN KEY (venue_id, payment_id) REFERENCES bill_payments (venue_id, id),
  CONSTRAINT fk_bill_voids_visit FOREIGN KEY (visit_id) REFERENCES visits (id),
  CONSTRAINT fk_bill_voids_voider FOREIGN KEY (voided_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_bill_voids_payer FOREIGN KEY (paid_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bill_voids_method CHECK (refund_method IN ('CASH','BANK_TRANSFER','CARD','DEBT_CANCEL')),
  CONSTRAINT ck_bill_voids_amount CHECK (refund_amount_vnd BETWEEN 1 AND 4950000000000),
  CONSTRAINT ck_bill_voids_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('payment.void', 'Huỷ bill đã thu và hoàn tiền cho khách', 1);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'payment.void'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
