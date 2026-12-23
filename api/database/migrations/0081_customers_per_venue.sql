-- Run while writes are stopped. Fail BEFORE altering customers if a legacy profile
-- has multiple venues, or has no activity and its organization has no unique venue.
CREATE TEMPORARY TABLE customer_venue_map (
  customer_id BIGINT UNSIGNED PRIMARY KEY,
  venue_id BIGINT UNSIGNED NOT NULL,
  CONSTRAINT ck_customer_venue_unambiguous CHECK (venue_id > 0)
);

INSERT INTO customer_venue_map (customer_id, venue_id)
SELECT c.id, CASE
  WHEN a.first_venue <> a.last_venue THEN 0
  WHEN a.first_venue IS NOT NULL THEN a.first_venue
  WHEN org.venue_count = 1 THEN org.only_venue
  ELSE 0 END
FROM customers c
LEFT JOIN (
  SELECT organization_id, customer_id, MIN(venue_id) first_venue, MAX(venue_id) last_venue
  FROM (
    SELECT organization_id, customer_id, venue_id FROM visits WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM reservations WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM waitlist_entries WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM booking_referrers WHERE customer_id IS NOT NULL
  ) activity GROUP BY organization_id, customer_id
) a ON a.organization_id = c.organization_id AND a.customer_id = c.id
LEFT JOIN (
  SELECT organization_id, COUNT(*) venue_count, MIN(id) only_venue FROM venues GROUP BY organization_id
) org ON org.organization_id = c.organization_id;

ALTER TABLE customers ADD COLUMN venue_id BIGINT UNSIGNED NULL AFTER organization_id;
UPDATE customers c JOIN customer_venue_map m ON m.customer_id = c.id SET c.venue_id = m.venue_id;
-- Mặc định theo tổ chức để bản API cũ (không gửi venue_id) vẫn lưu được khách trong lúc cập nhật hoặc khi phải lùi code.
-- Cả ba quán có mã tổ chức trùng mã quán (1/1, 11/11, 12/12); lệch thì khoá ngoại bên dưới chặn, không ghi nhầm quán.
-- venue_id đứng SAU phone_hmac trong khoá duy nhất, và có chỉ mục riêng (organization_id, venue_id): nếu khoá ngoại dùng nhờ
-- khoá duy nhất có cột cuối phone_hmac thì MySQL bỏ qua kiểm tra quán khi khách không có số điện thoại.
ALTER TABLE customers
  MODIFY venue_id BIGINT UNSIGNED NOT NULL DEFAULT (organization_id),
  DROP INDEX uq_customers_org_phone,
  ADD KEY ix_customers_org_venue (organization_id, venue_id),
  ADD UNIQUE KEY uq_customers_venue_phone (organization_id, phone_hmac, venue_id),
  ADD CONSTRAINT fk_customers_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id);
DROP TEMPORARY TABLE customer_venue_map;
