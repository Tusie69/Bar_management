-- migrate:up transaction:false
-- Q27 (chốt 25/12/2026) — ngày sự kiện, khách phải gọi tối thiểu số chai rượu đã khai.
--
-- Chỉ thêm hai bảng. Quán chưa khai ngày nào thì không có gì đổi, nên đây cũng là công tắc theo quán, mặc định tắt.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE bottle_events (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  -- Ngày của ca: 02:00 sáng 01/01 vẫn thuộc sự kiện 31/12.
  business_date       DATE NOT NULL,
  name                VARCHAR(120) NOT NULL,
  min_bottles         TINYINT UNSIGNED NOT NULL DEFAULT 1,
  -- Mã nhóm món được tính là rượu chai. Lưu mã vì nhập lại menu đổi được tên nhóm nhưng không đổi mã.
  category_codes      JSON NOT NULL,
  version             INT UNSIGNED NOT NULL DEFAULT 1,
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_bottle_events_date (venue_id, business_date),
  CONSTRAINT fk_bottle_events_venue FOREIGN KEY (venue_id) REFERENCES venues (id),
  CONSTRAINT fk_bottle_events_user FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bottle_events_min CHECK (min_bottles BETWEEN 1 AND 20)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Mỗi lần nhân viên cho xem tạm tính dù bàn chưa đủ chai. Chép lại tên và mức của sự kiện vì Admin có thể sửa hoặc xoá nó sau đó.
CREATE TABLE bottle_waivers (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  visit_id            BIGINT UNSIGNED NOT NULL,
  business_date       DATE NOT NULL,
  event_name          VARCHAR(120) NOT NULL,
  required_bottles    TINYINT UNSIGNED NOT NULL,
  ordered_bottles     SMALLINT UNSIGNED NOT NULL,
  reason              VARCHAR(200) NOT NULL,
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  KEY ix_bottle_waivers_visit (venue_id, visit_id),
  KEY ix_bottle_waivers_date (venue_id, business_date, id),
  CONSTRAINT fk_bottle_waivers_venue FOREIGN KEY (venue_id) REFERENCES venues (id),
  CONSTRAINT fk_bottle_waivers_visit FOREIGN KEY (visit_id) REFERENCES visits (id),
  CONSTRAINT fk_bottle_waivers_user FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
