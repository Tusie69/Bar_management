-- migrate:up transaction:false
-- 13/12/2026 — sơ đồ cụm bàn theo từng ngày (docs/superpowers/specs/2026-12-13-day-scoped-table-clusters-design.md).
--
-- Cụm mặc định: các cụm LAYOUT đang có (day_business_date IS NULL). Mỗi ngày tự dùng chúng.
-- Lễ tân sửa cụm trên sơ đồ ngày D lần đầu: ghi một dòng table_group_day_plans cho D và CHÉP mọi cụm mặc định
-- thành cụm riêng của D (day_business_date = D). Từ đó ghép / tách / thêm / bỏ bàn trên ngày D chỉ sửa cụm của D;
-- các ngày khác (kể cả tối nay khi đang xem ngày mai) giữ nguyên.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE table_group_day_plans (
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  business_date       DATE NOT NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (venue_id, business_date),
  KEY ix_group_day_plan_org_venue (organization_id, venue_id),
  CONSTRAINT fk_group_day_plan_venue FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id),
  CONSTRAINT fk_group_day_plan_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Ký hiệu: cụm mặc định giữ khoá toàn địa điểm như cũ; cụm của ngày D chỉ cần khác nhau trong ngày D
-- (bản chép của G11 vẫn là G11).
ALTER TABLE table_groups
  ADD COLUMN day_business_date DATE NULL AFTER business_date,
  ADD COLUMN day_source_group_id BIGINT UNSIGNED NULL AFTER day_business_date,
  MODIFY COLUMN active_symbol TINYINT UNSIGNED
    AS (IF(dissolved_at IS NULL AND day_business_date IS NULL, symbol_no, NULL)) STORED,
  MODIFY COLUMN active_layout_symbol TINYINT UNSIGNED
    AS (IF(origin = 'LAYOUT' AND dissolved_at IS NULL AND day_business_date IS NULL, symbol_no, NULL)) STORED,
  ADD COLUMN active_day_symbol TINYINT UNSIGNED
    AS (IF(day_business_date IS NOT NULL AND dissolved_at IS NULL, symbol_no, NULL)) STORED,
  ADD UNIQUE KEY uq_table_groups_active_day_symbol (venue_id, day_business_date, active_day_symbol),
  ADD KEY ix_table_groups_day (venue_id, day_business_date, dissolved_at),
  ADD CONSTRAINT ck_table_groups_day_layout CHECK (day_business_date IS NULL OR origin = 'LAYOUT');

-- Một bàn thuộc tối đa một cụm mặc định, và tối đa một cụm trong mỗi ngày có sơ đồ riêng.
ALTER TABLE table_group_members
  ADD COLUMN day_business_date DATE NULL AFTER group_id,
  MODIFY COLUMN active_table_key BIGINT UNSIGNED
    AS (IF(left_at IS NULL AND day_business_date IS NULL, table_id, NULL)) STORED,
  ADD COLUMN active_day_table_key BIGINT UNSIGNED
    AS (IF(left_at IS NULL AND day_business_date IS NOT NULL, table_id, NULL)) STORED,
  ADD UNIQUE KEY uq_group_member_active_day (venue_id, day_business_date, active_day_table_key);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
