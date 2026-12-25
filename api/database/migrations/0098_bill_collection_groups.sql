-- migrate:up transaction:false
-- Đợt 3, Việc 5 (Q65) — thu một lần cho nhiều bill của nhiều bàn không ghép.
--
-- Bill gốc giữ nguyên: mỗi bill vẫn có đúng một lần thu của riêng nó, làm tròn riêng. Bảng này chỉ nối các lần thu đã làm cùng
-- lúc, và giữ những thứ chỉ có ở mức cả lần: khách đưa bao nhiêu, thối bao nhiêu. Báo cáo vẫn cộng `bill_payments`, không cộng
-- bảng này.
--
-- Chỉ thêm bảng và cột có thể trống: code cũ vẫn chạy được trên schema này.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE bill_collection_groups (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id       BIGINT UNSIGNED NOT NULL,
  venue_id              BIGINT UNSIGNED NOT NULL,
  -- Ca đang chạy lúc thu. Từng bill vẫn giữ ngày của chính nó.
  business_date         DATE NOT NULL,
  method                VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status                VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'CAPTURED',
  bill_count            SMALLINT UNSIGNED NOT NULL,
  total_vnd             BIGINT UNSIGNED NOT NULL,
  tendered_vnd          BIGINT UNSIGNED NULL,
  change_vnd            BIGINT UNSIGNED AS (IFNULL(tendered_vnd, total_vnd) - total_vnd) STORED,
  collected_by_user_id  BIGINT UNSIGNED NOT NULL,
  collected_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_collection_groups_venue_id (venue_id, id),
  KEY fx_bill_collection_groups_venue (organization_id, venue_id),
  KEY fx_bill_collection_groups_collector (collected_by_user_id),
  CONSTRAINT fk_bill_collection_groups_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_bill_collection_groups_collector FOREIGN KEY (collected_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bill_collection_groups_method CHECK (method IN ('CASH','BANK_TRANSFER','CARD')),
  CONSTRAINT ck_bill_collection_groups_status CHECK (status IN ('CAPTURED','REFUNDED')),
  CONSTRAINT ck_bill_collection_groups_count CHECK (bill_count >= 2),
  CONSTRAINT ck_bill_collection_groups_total CHECK (total_vnd BETWEEN 1 AND 4950000000000),
  CONSTRAINT ck_bill_collection_groups_tendered CHECK (
    (method = 'CASH') = (tendered_vnd IS NOT NULL) AND (tendered_vnd IS NULL OR tendered_vnd >= total_vnd))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE bill_payments
  ADD COLUMN collection_group_id BIGINT UNSIGNED NULL,
  ADD KEY fx_bill_payments_group (venue_id, collection_group_id),
  ADD CONSTRAINT fk_bill_payments_group FOREIGN KEY (venue_id, collection_group_id)
    REFERENCES bill_collection_groups (venue_id, id);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
