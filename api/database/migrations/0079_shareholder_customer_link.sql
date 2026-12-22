-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — một danh sách cổ đông duy nhất cho mỗi quán.
--
-- Trước đây trang Cổ đông (menu ☰) đọc `customers.is_shareholder` (chung cả tổ chức, có SĐT), còn nút chọn trong
-- form đặt bàn đọc `booking_referrers` (riêng từng quán, chỉ có tên). Từ nay cả hai đọc `booking_referrers`;
-- `customer_id` nối một cổ đông với hồ sơ khách để có SĐT và số lượt đến. NULL = cổ đông chỉ có tên.
-- `customers.is_shareholder` còn là nhãn 💎 trên hồ sơ khách; khách được đánh dấu 💎 tự vào danh sách của quán.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE booking_referrers
  ADD COLUMN customer_id BIGINT UNSIGNED NULL DEFAULT NULL AFTER staff_role_key,
  ADD KEY ix_booking_referrers_customer (customer_id),
  ADD CONSTRAINT fk_booking_referrers_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL;

-- Khách 💎 đang có: vào danh sách của quán đã đánh dấu họ (booking 💎, hoặc quán nơi hồ sơ được đánh dấu).
-- Không tìm ra quán nào thì vào quán đầu tiên của tổ chức, để không mất ai đang hiện trên trang Cổ đông.
-- Trùng tên trong một quán (hai booking "Hạnh" không SĐT) thành một người, ưu tiên hồ sơ có SĐT.
INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order, customer_id)
SELECT ranked.organization_id, ranked.venue_id, 'SHAREHOLDER', ranked.name, 1000, ranked.customer_id
FROM (
  SELECT marked.organization_id, marked.venue_id, marked.customer_id, named.name,
         ROW_NUMBER() OVER (PARTITION BY marked.venue_id, named.name
                            ORDER BY named.has_phone DESC, marked.customer_id) AS position
  FROM (
    SELECT r.organization_id, r.venue_id, r.customer_id
    FROM reservations AS r
    WHERE r.is_shareholder = 1 AND r.customer_id IS NOT NULL
    UNION
    SELECT o.organization_id, o.venue_id, o.entity_id
    FROM operation_log AS o
    WHERE o.action = 'CUSTOMER_PROFILE_UPDATED' AND o.entity_type = 'customer' AND o.venue_id IS NOT NULL
      AND JSON_CONTAINS(o.changes, 'true', '$[0].isShareholder')
    UNION
    SELECT c.organization_id, (SELECT MIN(v.id) FROM venues AS v WHERE v.organization_id = c.organization_id), c.id
    FROM customers AS c
    WHERE c.is_shareholder = 1
      AND NOT EXISTS (SELECT 1 FROM reservations AS r WHERE r.customer_id = c.id AND r.is_shareholder = 1)
      AND NOT EXISTS (SELECT 1 FROM operation_log AS o
                      WHERE o.organization_id = c.organization_id AND o.entity_type = 'customer' AND o.entity_id = c.id
                        AND o.action = 'CUSTOMER_PROFILE_UPDATED' AND o.venue_id IS NOT NULL
                        AND JSON_CONTAINS(o.changes, 'true', '$[0].isShareholder'))
  ) AS marked
  JOIN (
    SELECT c.id, c.phone_hmac IS NOT NULL AS has_phone,
           COALESCE(NULLIF(TRIM(LEFT(TRIM(c.display_name), 60)), ''), CONCAT('Khách ·', CONVERT(c.phone_last3 USING utf8mb4))) AS name
    FROM customers AS c
    WHERE c.is_shareholder = 1 AND c.status = 'ACTIVE'
  ) AS named ON named.id = marked.customer_id
  WHERE named.name IS NOT NULL
) AS ranked
WHERE ranked.position = 1
ON DUPLICATE KEY UPDATE
  customer_id = COALESCE(booking_referrers.customer_id, VALUES(customer_id)),
  is_active = 1,
  version = booking_referrers.version + 1,
  updated_at = UTC_TIMESTAMP(3);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
