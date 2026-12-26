-- migrate:up transaction:false
-- Đợt 3, Việc 4 (Q28, Q39, Q62) — ghi nợ có một nhân viên đứng ra.
--
-- Bill ghi nợ thành `PAID` với một lần thu `CREDIT`: doanh thu tính ở ngày của bill, đúng một lần. Khách trả nợ sau thì chỉ
-- ghi vào `customer_debt_payments`, không cộng doanh thu lần hai. Không bảng nào ở đây trừ lương ai.
--
-- `CREDIT` vẫn bị chặn ở API khi quán chưa bật. Ở database, một lần thu CREDIT phải có người đứng ra và phải thu xong
-- ngay, nên code cũ không ghi được dòng CREDIT nào.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE bill_payments
  ADD COLUMN credit_referrer_id BIGINT UNSIGNED NULL,
  ADD KEY fx_bill_payments_credit_referrer (credit_referrer_id),
  ADD CONSTRAINT fk_bill_payments_credit_referrer FOREIGN KEY (credit_referrer_id) REFERENCES booking_referrers (id),
  DROP CHECK ck_bill_payments_not_credit,
  ADD CONSTRAINT ck_bill_payments_credit CHECK (
    (method = 'CREDIT') = (credit_referrer_id IS NOT NULL)
    AND (method <> 'CREDIT' OR status IN ('CAPTURED', 'REFUNDED')));

-- Định mức nợ của từng nhân viên. Không có dòng = chưa khai = không đứng ra được.
CREATE TABLE staff_debt_limits (
  referrer_id         BIGINT UNSIGNED NOT NULL,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  limit_vnd           BIGINT UNSIGNED NOT NULL,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (referrer_id),
  KEY fx_staff_debt_limits_venue (organization_id, venue_id),
  KEY fx_staff_debt_limits_editor (updated_by_user_id),
  CONSTRAINT fk_staff_debt_limits_referrer FOREIGN KEY (referrer_id) REFERENCES booking_referrers (id),
  CONSTRAINT fk_staff_debt_limits_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_staff_debt_limits_editor FOREIGN KEY (updated_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_staff_debt_limits_amount CHECK (limit_vnd <= 4950000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Thu ngân xin duyệt vượt định mức cho một bill; Chủ quán hoặc Admin có quyền sửa duyệt kèm lý do.
CREATE TABLE debt_limit_requests (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id       BIGINT UNSIGNED NOT NULL,
  venue_id              BIGINT UNSIGNED NOT NULL,
  bill_id               BIGINT UNSIGNED NOT NULL,
  referrer_id           BIGINT UNSIGNED NOT NULL,
  amount_vnd            BIGINT UNSIGNED NOT NULL,
  request_reason        VARCHAR(200) NOT NULL,
  status                VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'PENDING',
  requested_by_user_id  BIGINT UNSIGNED NOT NULL,
  requested_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  decided_by_user_id    BIGINT UNSIGNED NULL,
  decided_at            DATETIME(3) NULL,
  decision_reason       VARCHAR(200) NULL,
  -- Mỗi bill và người đứng ra chỉ có một yêu cầu còn hiệu lực.
  open_slot             BIGINT UNSIGNED AS (IF(status IN ('PENDING', 'APPROVED'), bill_id, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_debt_limit_requests_open (open_slot, referrer_id),
  KEY fx_debt_limit_requests_venue (organization_id, venue_id),
  KEY fx_debt_limit_requests_bill (venue_id, bill_id),
  KEY fx_debt_limit_requests_referrer (referrer_id),
  KEY fx_debt_limit_requests_requester (requested_by_user_id),
  KEY fx_debt_limit_requests_decider (decided_by_user_id),
  KEY ix_debt_limit_requests_status (venue_id, status, id),
  CONSTRAINT fk_debt_limit_requests_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_debt_limit_requests_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_debt_limit_requests_referrer FOREIGN KEY (referrer_id) REFERENCES booking_referrers (id),
  CONSTRAINT fk_debt_limit_requests_requester FOREIGN KEY (requested_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_debt_limit_requests_decider FOREIGN KEY (decided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_debt_limit_requests_status CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'USED')),
  CONSTRAINT ck_debt_limit_requests_decision CHECK (
    (status = 'PENDING') = (decided_by_user_id IS NULL) AND (decided_by_user_id IS NULL) = (decided_at IS NULL)
    AND (decided_by_user_id IS NULL) = (decision_reason IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE customer_debts (
  id                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id        BIGINT UNSIGNED NOT NULL,
  venue_id               BIGINT UNSIGNED NOT NULL,
  bill_id                BIGINT UNSIGNED NOT NULL,
  payment_id             BIGINT UNSIGNED NOT NULL,
  -- Ngày của bill, để xem khoản nợ thuộc doanh thu ngày nào.
  business_date          DATE NOT NULL,
  referrer_id            BIGINT UNSIGNED NOT NULL,
  -- Nhãn lúc ghi, vd. "Công - LT": đổi tên hay đổi vai sau này không đổi khoản nợ cũ.
  referrer_label         VARCHAR(80) NOT NULL,
  customer_name          VARCHAR(120) NOT NULL,
  -- Số điện thoại mã hoá đúng cách của `customers` và `reservations`.
  phone_ciphertext       VARBINARY(128) NOT NULL,
  phone_key_id           SMALLINT UNSIGNED NOT NULL,
  phone_hmac             BINARY(32) NOT NULL,
  phone_hmac_key_id      SMALLINT UNSIGNED NOT NULL,
  phone_last3            CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_vnd             BIGINT UNSIGNED NOT NULL,
  repaid_vnd             BIGINT UNSIGNED NOT NULL DEFAULT 0,
  status                 VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'OPEN',
  recorded_by_user_id    BIGINT UNSIGNED NOT NULL,
  recorded_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- Có khi ghi vượt định mức.
  over_limit_vnd         BIGINT UNSIGNED NULL,
  approved_by_user_id    BIGINT UNSIGNED NULL,
  approval_reason        VARCHAR(200) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_debts_venue_id (venue_id, id),
  UNIQUE KEY uq_customer_debts_payment (venue_id, payment_id),
  KEY fx_customer_debts_venue (organization_id, venue_id),
  KEY fx_customer_debts_bill (venue_id, bill_id),
  KEY fx_customer_debts_referrer (referrer_id),
  KEY fx_customer_debts_recorder (recorded_by_user_id),
  KEY fx_customer_debts_approver (approved_by_user_id),
  KEY ix_customer_debts_open (venue_id, status, referrer_id, id),
  KEY ix_customer_debts_phone (venue_id, phone_hmac, id),
  CONSTRAINT fk_customer_debts_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_customer_debts_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_customer_debts_payment FOREIGN KEY (venue_id, payment_id) REFERENCES bill_payments (venue_id, id),
  CONSTRAINT fk_customer_debts_referrer FOREIGN KEY (referrer_id) REFERENCES booking_referrers (id),
  CONSTRAINT fk_customer_debts_recorder FOREIGN KEY (recorded_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_customer_debts_approver FOREIGN KEY (approved_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_customer_debts_amount CHECK (amount_vnd BETWEEN 1 AND 4950000000000 AND repaid_vnd <= amount_vnd),
  CONSTRAINT ck_customer_debts_status CHECK (
    (status = 'OPEN' AND repaid_vnd < amount_vnd) OR (status = 'PAID' AND repaid_vnd = amount_vnd)
    OR (status = 'CANCELLED' AND repaid_vnd = 0)),
  CONSTRAINT ck_customer_debts_approval CHECK (
    (over_limit_vnd IS NULL) = (approved_by_user_id IS NULL) AND (over_limit_vnd IS NULL) = (approval_reason IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE customer_debt_payments (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id       BIGINT UNSIGNED NOT NULL,
  venue_id              BIGINT UNSIGNED NOT NULL,
  debt_id               BIGINT UNSIGNED NOT NULL,
  -- Ngày của ca đã thu, không phải ngày của bill.
  business_date         DATE NOT NULL,
  method                VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_vnd            BIGINT UNSIGNED NOT NULL,
  cash_shift_id         BIGINT UNSIGNED NULL,
  collected_by_user_id  BIGINT UNSIGNED NOT NULL,
  collected_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- Ghi nhầm thì bỏ kèm lý do, không xoá dòng.
  voided_by_user_id     BIGINT UNSIGNED NULL,
  voided_at             DATETIME(3) NULL,
  void_reason           VARCHAR(200) NULL,
  PRIMARY KEY (id),
  KEY fx_customer_debt_payments_venue (organization_id, venue_id),
  KEY fx_customer_debt_payments_debt (venue_id, debt_id),
  KEY fx_customer_debt_payments_shift (venue_id, cash_shift_id),
  KEY fx_customer_debt_payments_collector (collected_by_user_id),
  KEY fx_customer_debt_payments_voider (voided_by_user_id),
  KEY ix_customer_debt_payments_date (venue_id, business_date, method, id),
  CONSTRAINT fk_customer_debt_payments_venue FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id),
  CONSTRAINT fk_customer_debt_payments_debt FOREIGN KEY (venue_id, debt_id) REFERENCES customer_debts (venue_id, id),
  CONSTRAINT fk_customer_debt_payments_shift FOREIGN KEY (venue_id, cash_shift_id) REFERENCES cash_shifts (venue_id, id),
  CONSTRAINT fk_customer_debt_payments_collector FOREIGN KEY (collected_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_customer_debt_payments_voider FOREIGN KEY (voided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_customer_debt_payments_method CHECK (method IN ('CASH', 'BANK_TRANSFER', 'CARD')),
  CONSTRAINT ck_customer_debt_payments_amount CHECK (amount_vnd BETWEEN 1 AND 4950000000000),
  CONSTRAINT ck_customer_debt_payments_void CHECK (
    (voided_at IS NULL) = (voided_by_user_id IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Khách bỏ đi mà không ai đứng ra: khoản nằm ở "chưa thu" kèm ghi chú của người trực.
CREATE TABLE visit_unpaid_notes (
  visit_id            BIGINT UNSIGNED NOT NULL,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  note                VARCHAR(200) NOT NULL,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, visit_id),
  KEY fx_visit_unpaid_notes_venue (organization_id, venue_id),
  KEY fx_visit_unpaid_notes_editor (updated_by_user_id),
  CONSTRAINT fk_visit_unpaid_notes_visit FOREIGN KEY (venue_id, visit_id) REFERENCES visits (venue_id, id),
  CONSTRAINT fk_visit_unpaid_notes_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_visit_unpaid_notes_editor FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('debt.limit.manage', 'Khai định mức nợ của từng nhân viên', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'debt.limit.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
