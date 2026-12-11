-- migrate:up
-- Yêu cầu 11/12/2026: Lễ tân nhập tên hay SĐT của khách thì đều phải thành hồ
-- sơ khách tra cứu được. Code mới (`customer-identity.ts`) làm việc đó cho mọi
-- booking, walk-in và khách chờ từ nay. Migration này bù cho dữ liệu ĐÃ nhập
-- trước đó, theo đúng quy tắc của code mới:
--
--   1. Booking có SĐT mà chưa gắn hồ sơ (trước đây: booking có cả tên + SĐT)
--      -> gắn vào hồ sơ của SĐT đó; chưa có thì tạo, lấy tên của booking mới
--      nhất. Hồ sơ đã có tên thì giữ tên cũ, chưa có tên thì điền.
--   2. Booking chỉ có tên -> mỗi booking một hồ sơ chỉ-tên.
--   3. Lượt đến từ booking -> nhận hồ sơ của booking.
--   4. Lượt walk-in / khách chờ có tên thật (không phải "Khách Walk-in") mà
--      chưa gắn hồ sơ -> mỗi lượt một hồ sơ chỉ-tên.
--
-- Không đổi `version`/`updated_at` của booking và lượt đến: `customer_id` không
-- phải trường Lễ tân sửa, và tăng version sẽ làm máy đang mở form báo xung đột.
-- Không giải mã SĐT: ciphertext và HMAC được chép nguyên từ booking.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

START TRANSACTION;

-- 1a. Hồ sơ cho mỗi SĐT trên booking chưa gắn hồ sơ (một dòng cho mỗi HMAC).
INSERT INTO customers
  (organization_id, display_name, name_search, phone_ciphertext, phone_key_id,
   phone_hmac, phone_hmac_key_id, phone_last3, created_by_user_id)
SELECT src.organization_id, src.contact_name, src.contact_name_search, src.phone_ciphertext, src.phone_key_id,
       src.phone_hmac, src.phone_hmac_key_id, src.phone_last3, src.created_by_user_id
FROM (
  SELECT r.organization_id, r.contact_name, r.contact_name_search, r.phone_ciphertext, r.phone_key_id,
         r.phone_hmac, r.phone_hmac_key_id, r.phone_last3, r.created_by_user_id
  FROM reservations AS r
  JOIN (
    SELECT organization_id, phone_hmac, MAX(id) AS id
    FROM reservations
    WHERE customer_id IS NULL AND phone_hmac IS NOT NULL
    GROUP BY organization_id, phone_hmac
  ) AS latest ON latest.id = r.id
) AS src
ON DUPLICATE KEY UPDATE
  display_name = IF(customers.status = 'ACTIVE', COALESCE(customers.display_name, src.contact_name), customers.display_name),
  name_search = IF(customers.status = 'ACTIVE', COALESCE(customers.name_search, src.contact_name_search), customers.name_search);

-- 1b. Gắn booking vào hồ sơ của SĐT; hồ sơ đã gộp thì gắn vào hồ sơ đích.
UPDATE reservations AS r
JOIN customers AS c ON c.organization_id = r.organization_id AND c.phone_hmac = r.phone_hmac
SET r.customer_id = IF(c.status = 'MERGED', c.merged_into_customer_id, c.id)
WHERE r.customer_id IS NULL AND r.phone_hmac IS NOT NULL AND c.status IN ('ACTIVE', 'MERGED');

-- 2. Booking chỉ có tên: một hồ sơ mỗi booking. `name_search` tạm giữ một
--    mốc riêng của booking để nối lại, rồi được đặt về tên đã chuẩn hoá.
INSERT INTO customers (organization_id, display_name, name_search, created_by_user_id)
SELECT r.organization_id, r.contact_name, CONCAT('#m0058:r', r.id), r.created_by_user_id
FROM reservations AS r
WHERE r.customer_id IS NULL AND r.phone_hmac IS NULL AND r.contact_name IS NOT NULL;

UPDATE reservations AS r
JOIN customers AS c ON c.organization_id = r.organization_id AND c.name_search = CONCAT('#m0058:r', r.id)
SET r.customer_id = c.id, c.name_search = COALESCE(r.contact_name_search, LOWER(r.contact_name))
WHERE r.customer_id IS NULL;

-- 3. Lượt đến từ booking nhận hồ sơ của booking.
UPDATE visits AS v
JOIN reservations AS r ON r.venue_id = v.venue_id AND r.visit_id = v.id
SET v.customer_id = r.customer_id
WHERE v.customer_id IS NULL AND r.customer_id IS NOT NULL;

-- 4. Walk-in / khách chờ có tên thật: một hồ sơ mỗi lượt. Lượt khai là nhập
--    sai không phải một lượt khách thật nên không tạo hồ sơ.
INSERT INTO customers (organization_id, display_name, name_search, created_by_user_id)
SELECT v.organization_id, v.contact_name, CONCAT('#m0058:v', v.id), v.created_by_user_id
FROM visits AS v
WHERE v.customer_id IS NULL AND v.contact_name IS NOT NULL AND TRIM(v.contact_name) <> ''
  AND v.contact_name <> 'Khách Walk-in'
  AND (v.end_reason IS NULL OR v.end_reason <> 'ENTRY_ERROR');

UPDATE visits AS v
JOIN customers AS c ON c.organization_id = v.organization_id AND c.name_search = CONCAT('#m0058:v', v.id)
SET v.customer_id = c.id, c.name_search = LOWER(TRIM(v.contact_name))
WHERE v.customer_id IS NULL;

COMMIT;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
