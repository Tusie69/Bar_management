-- migrate:up transaction:false
-- Đợt 3, Việc 3 (Q57) — tiền đầu ca, chi từ két, đếm két cuối ca và bàn giao.
--
-- Tiền phải có = đầu ca + tiền mặt đã thu − tiền mặt đã hoàn − tiền thừa trả khách − chi từ két (+ khách trả nợ, 0097).
-- Mỗi khoản tiền mặt ghi thẳng `cash_shift_id` của lần mở két lúc đó, nên khoản thu sau 05:00 cho ca trước vẫn vào đúng két
-- đang giữ tiền, và số đã đếm không đổi khi có khoản thu sau.
--
-- Chỉ thêm bảng và cột có thể trống: code cũ vẫn chạy được trên schema này.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE cash_shifts (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      BIGINT UNSIGNED NOT NULL,
  venue_id             BIGINT UNSIGNED NOT NULL,
  business_date        DATE NOT NULL,
  status               VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'OPEN',
  opening_vnd          BIGINT UNSIGNED NOT NULL,
  opened_by_user_id    BIGINT UNSIGNED NOT NULL,
  opened_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- Ba số chốt lúc đếm. `expected_vnd` có dấu: chi nhiều hơn số đã ghi vào két thì ra số âm.
  counted_vnd          BIGINT UNSIGNED NULL,
  expected_vnd         BIGINT NULL,
  difference_vnd       BIGINT AS (CAST(counted_vnd AS SIGNED) - expected_vnd) STORED,
  difference_reason    VARCHAR(200) NULL,
  counted_by_user_id   BIGINT UNSIGNED NULL,
  counted_at           DATETIME(3) NULL,
  received_by_user_id  BIGINT UNSIGNED NULL,
  received_at          DATETIME(3) NULL,
  -- Mỗi quán chỉ có một két đang mở.
  open_venue_slot      BIGINT UNSIGNED AS (IF(status = 'OPEN', venue_id, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cash_shifts_venue_id (venue_id, id),
  UNIQUE KEY uq_cash_shifts_open (open_venue_slot),
  KEY fx_cash_shifts_venue (organization_id, venue_id),
  KEY fx_cash_shifts_opener (opened_by_user_id),
  KEY fx_cash_shifts_counter (counted_by_user_id),
  KEY fx_cash_shifts_receiver (received_by_user_id),
  KEY ix_cash_shifts_date (venue_id, business_date, id),
  CONSTRAINT fk_cash_shifts_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_cash_shifts_opener FOREIGN KEY (opened_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_cash_shifts_counter FOREIGN KEY (counted_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_cash_shifts_receiver FOREIGN KEY (received_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_cash_shifts_status CHECK (status IN ('OPEN','COUNTED','RECEIVED')),
  CONSTRAINT ck_cash_shifts_counted CHECK (
    (status = 'OPEN') = (counted_vnd IS NULL) AND (counted_vnd IS NULL) = (expected_vnd IS NULL)
    AND (counted_vnd IS NULL) = (counted_by_user_id IS NULL) AND (counted_vnd IS NULL) = (counted_at IS NULL)),
  CONSTRAINT ck_cash_shifts_received CHECK (
    (status = 'RECEIVED') = (received_by_user_id IS NOT NULL) AND (received_by_user_id IS NULL) = (received_at IS NULL)),
  -- Lệch thì phải có lý do. Người đếm không tự nhận ca của mình.
  CONSTRAINT ck_cash_shifts_reason CHECK (
    counted_vnd IS NULL OR CAST(counted_vnd AS SIGNED) = expected_vnd OR difference_reason IS NOT NULL),
  CONSTRAINT ck_cash_shifts_receiver CHECK (received_by_user_id IS NULL OR received_by_user_id <> counted_by_user_id),
  CONSTRAINT ck_cash_shifts_ceiling CHECK (opening_vnd <= 4950000000000 AND IFNULL(counted_vnd, 0) <= 4950000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Khoản chi từ két. Phiên Kế toán đọc bảng này: chỉ tính dòng có `voided_at IS NULL`.
CREATE TABLE cash_drawer_expenses (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      BIGINT UNSIGNED NOT NULL,
  venue_id             BIGINT UNSIGNED NOT NULL,
  cash_shift_id        BIGINT UNSIGNED NOT NULL,
  -- Ngày của lần mở két, chép lại để cộng theo ngày không phải nối bảng.
  business_date        DATE NOT NULL,
  -- Nhóm chi; danh sách mã ở `api/src/modules/bills/cash-drawer.repository.ts`.
  category_code        VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_vnd           BIGINT UNSIGNED NOT NULL,
  reason               VARCHAR(200) NOT NULL,
  recorded_by_user_id  BIGINT UNSIGNED NOT NULL,
  recorded_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- Ghi nhầm thì bỏ kèm lý do, không xoá dòng và không sửa số.
  voided_by_user_id    BIGINT UNSIGNED NULL,
  voided_at            DATETIME(3) NULL,
  void_reason          VARCHAR(200) NULL,
  PRIMARY KEY (id),
  KEY fx_cash_drawer_expenses_venue (organization_id, venue_id),
  KEY fx_cash_drawer_expenses_shift (venue_id, cash_shift_id),
  KEY fx_cash_drawer_expenses_recorder (recorded_by_user_id),
  KEY fx_cash_drawer_expenses_voider (voided_by_user_id),
  KEY ix_cash_drawer_expenses_date (venue_id, business_date, category_code, id),
  CONSTRAINT fk_cash_drawer_expenses_venue FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id),
  CONSTRAINT fk_cash_drawer_expenses_shift FOREIGN KEY (venue_id, cash_shift_id) REFERENCES cash_shifts (venue_id, id),
  CONSTRAINT fk_cash_drawer_expenses_recorder FOREIGN KEY (recorded_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_cash_drawer_expenses_voider FOREIGN KEY (voided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_cash_drawer_expenses_amount CHECK (amount_vnd BETWEEN 1 AND 4950000000000),
  CONSTRAINT ck_cash_drawer_expenses_void CHECK (
    (voided_at IS NULL) = (voided_by_user_id IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Két đang mở lúc thu tiền mặt, hoặc lúc trả lại tiền thừa của lần chuyển khoản. Trống khi quán không dùng két.
ALTER TABLE bill_payments
  ADD COLUMN cash_shift_id BIGINT UNSIGNED NULL,
  ADD KEY fx_bill_payments_cash_shift (venue_id, cash_shift_id),
  ADD CONSTRAINT fk_bill_payments_cash_shift FOREIGN KEY (venue_id, cash_shift_id) REFERENCES cash_shifts (venue_id, id);

-- Két đã trả tiền hoàn cho khách.
ALTER TABLE bill_voids
  ADD COLUMN cash_shift_id BIGINT UNSIGNED NULL,
  ADD KEY fx_bill_voids_cash_shift (venue_id, cash_shift_id),
  ADD CONSTRAINT fk_bill_voids_cash_shift FOREIGN KEY (venue_id, cash_shift_id) REFERENCES cash_shifts (venue_id, id);

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('cash_drawer.manage', 'Mở két, ghi chi từ két, đếm két và nhận bàn giao', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'cash_drawer.manage'
WHERE r.code IN ('OWNER', 'ADMIN', 'CASHIER');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
