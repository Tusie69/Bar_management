-- migrate:up transaction:false
-- 30/12/2026 — Hoàn tiền từng món trên bill đã thu (đợt 4, phiên D).
-- Thiết kế: docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md, Phần 2.
--
-- Bill gốc, dòng bill và lần thu giữ nguyên số. Mỗi lần hoàn là một dòng `bill_refunds`; báo cáo lấy số trên bill trừ các lần
-- hoàn, ở ngày của BILL. Chỉ thêm bảng và NỚI một CHECK, nên bản API đang chạy vẫn dùng được với database mới.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE bill_refunds (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      BIGINT UNSIGNED NOT NULL,
  venue_id             BIGINT UNSIGNED NOT NULL,
  bill_id              BIGINT UNSIGNED NOT NULL,
  payment_id           BIGINT UNSIGNED NOT NULL,
  -- Ca đang chạy lúc hoàn, khác ngày của bill khi hoàn sang ca sau. Tiền mặt ra khỏi két của ca này.
  business_date        DATE NOT NULL,
  -- 'DEBT_CANCEL': bill ghi nợ, chỉ giảm nợ chứ không trả tiền.
  method               VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- Phần giảm của từng số trên bill; amount = subtotal + vat + rounding. Phần làm tròn có thể tăng khi bớt món nên mang dấu.
  amount_vnd           BIGINT UNSIGNED NOT NULL,
  subtotal_vnd         BIGINT UNSIGNED NOT NULL,
  vat_vnd              BIGINT UNSIGNED NOT NULL,
  rounding_vnd         INT NOT NULL,
  cash_shift_id        BIGINT UNSIGNED NULL,
  reason               VARCHAR(200) NOT NULL,
  refunded_by_user_id  BIGINT UNSIGNED NOT NULL,
  refunded_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  idempotency_key      VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_refunds_venue_id (venue_id, id),
  UNIQUE KEY uq_bill_refunds_request (venue_id, bill_id, idempotency_key),
  KEY fx_bill_refunds_venue (organization_id, venue_id),
  KEY fx_bill_refunds_payment (venue_id, payment_id),
  KEY fx_bill_refunds_cash_shift (cash_shift_id),
  KEY fx_bill_refunds_user (refunded_by_user_id),
  KEY ix_bill_refunds_shift (venue_id, business_date, id),
  CONSTRAINT fk_bill_refunds_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_bill_refunds_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_bill_refunds_payment FOREIGN KEY (venue_id, payment_id) REFERENCES bill_payments (venue_id, id),
  CONSTRAINT fk_bill_refunds_cash_shift FOREIGN KEY (cash_shift_id) REFERENCES cash_shifts (id),
  CONSTRAINT fk_bill_refunds_user FOREIGN KEY (refunded_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bill_refunds_method CHECK (method IN ('CASH','BANK_TRANSFER','CARD','DEBT_CANCEL')),
  CONSTRAINT ck_bill_refunds_amount CHECK (amount_vnd BETWEEN 1 AND 4950000000000),
  CONSTRAINT ck_bill_refunds_parts CHECK (CAST(amount_vnd AS SIGNED) =
    CAST(subtotal_vnd AS SIGNED) + CAST(vat_vnd AS SIGNED) + rounding_vnd),
  CONSTRAINT ck_bill_refunds_cash CHECK (cash_shift_id IS NULL OR method = 'CASH'),
  CONSTRAINT ck_bill_refunds_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Món của lần hoàn. Một dòng đơn có thể nằm trên nhiều bill (đã tách), nên phải nhớ cả dòng bill lẫn dòng đơn.
-- Hao hụt và tình trạng món nằm ở `sales_order_cancellations`, cùng chỗ với trả đồ trước khi thu.
CREATE TABLE bill_refund_lines (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id         BIGINT UNSIGNED NOT NULL,
  refund_id        BIGINT UNSIGNED NOT NULL,
  bill_line_id     BIGINT UNSIGNED NOT NULL,
  order_line_id    BIGINT UNSIGNED NOT NULL,
  quantity         SMALLINT UNSIGNED NOT NULL,
  cancellation_id  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_refund_lines_cancellation (venue_id, cancellation_id),
  KEY fx_bill_refund_lines_refund (venue_id, refund_id),
  KEY ix_bill_refund_lines_source (bill_line_id, order_line_id, quantity),
  KEY fx_bill_refund_lines_order_line (order_line_id),
  CONSTRAINT fk_bill_refund_lines_refund FOREIGN KEY (venue_id, refund_id) REFERENCES bill_refunds (venue_id, id),
  CONSTRAINT fk_bill_refund_lines_bill_line FOREIGN KEY (bill_line_id) REFERENCES bill_lines (id),
  CONSTRAINT fk_bill_refund_lines_order_line FOREIGN KEY (order_line_id) REFERENCES sales_order_lines (id),
  CONSTRAINT fk_bill_refund_lines_cancellation FOREIGN KEY (venue_id, cancellation_id)
    REFERENCES sales_order_cancellations (venue_id, id),
  CONSTRAINT ck_bill_refund_lines_quantity CHECK (quantity BETWEEN 1 AND 99)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Huỷ cả lần thu chung chỉ trả phần còn lại, và phần còn lại của một bill trong nhóm có thể đã bằng 0.
ALTER TABLE bill_voids
  DROP CHECK ck_bill_voids_amount,
  ADD CONSTRAINT ck_bill_voids_amount CHECK (refund_amount_vnd BETWEEN 0 AND 4950000000000);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
