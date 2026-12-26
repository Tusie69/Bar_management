-- migrate:up transaction:false
-- Đợt 3, Việc 6 (Q28, Q70) — ghi nhận khách quẹt thẻ.
--
-- Nhân viên quẹt trên máy của ngân hàng rồi ghi mã giao dịch in trên phiếu. Hệ thống không nối máy thẻ và không lưu số thẻ:
-- API từ chối mọi chuỗi có 13–19 chữ số liền nhau.
--
-- Chỉ thêm cột có thể trống và NỚI một CHECK: code cũ vẫn ghi được mọi cách trả cũ.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE bill_payments
  ADD COLUMN card_reference VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
  DROP CHECK ck_bill_payments_method,
  ADD CONSTRAINT ck_bill_payments_method CHECK (method IN ('CASH','BANK_TRANSFER','CREDIT','CARD')),
  -- Thẻ thu xong ngay lúc ghi: không có trạng thái chờ.
  ADD CONSTRAINT ck_bill_payments_card CHECK (
    (method = 'CARD') = (card_reference IS NOT NULL)
    AND (method <> 'CARD' OR status IN ('CAPTURED', 'REFUNDED')));

-- Khách trả nợ cũ bằng thẻ. Bảng này đã nhận 'CARD' từ 0097.
ALTER TABLE customer_debt_payments
  ADD COLUMN card_reference VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD CONSTRAINT ck_customer_debt_payments_card CHECK ((method = 'CARD') = (card_reference IS NOT NULL));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
