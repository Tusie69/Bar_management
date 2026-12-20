-- migrate:up transaction:false
-- Yêu cầu nhân viên quán + Hưng chốt 20/12/2026 — "tag phụ" của Nguồn đặt bàn.
--
--   1. Nguồn "Cổ đông": Lễ tân BẮT BUỘC chọn ít nhất một tên cổ đông, được chọn nhiều người cùng lúc.
--      Danh sách cố định sáu người cho mỗi quán: Mr Việt, Mr Bình, Mr Luân, Mr Lee Kung, Mr Quang, Mr Nam.
--      Chọn nguồn Cổ đông thì booking tự là ⭐ Bàn sếp (`reservations.is_boss_table`, API ép).
--   2. Nguồn "Nhân sự": tag phụ là một nhân viên của quán, ghi "Tên - Vai" (vd. "Bằng - PV").
--      Danh sách nhân viên từng quán do Admin tổng và Lễ tân tự thêm/sửa (quyền `booking.referrer.manage`).
--
-- `booking_referrers` là danh mục người giới thiệu của từng quán. Không xoá cứng: nhân viên nghỉ thì
-- `is_active = 0` để báo cáo theo nguồn của các tháng trước vẫn đúng.
-- `reservation_referrers` gắn booking với người giới thiệu và GIỮ NHÃN lúc đặt (`label`), nên đổi
-- tên/vai một nhân viên sau này không đổi booking cũ.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE booking_referrers (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  kind                VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  display_name        VARCHAR(60) NOT NULL,
  staff_role          VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
  -- Cột sinh để UNIQUE chặn trùng cả khi staff_role NULL (cổ đông).
  staff_role_key      VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin
                        GENERATED ALWAYS AS (COALESCE(staff_role, '')) STORED,
  is_active           TINYINT(1) NOT NULL DEFAULT 1,
  sort_order          SMALLINT NOT NULL DEFAULT 0,
  version             INT UNSIGNED NOT NULL DEFAULT 1,
  created_by_user_id  BIGINT UNSIGNED NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_booking_referrers_name (venue_id, kind, display_name, staff_role_key),
  KEY ix_booking_referrers_venue (organization_id, venue_id, kind, is_active, sort_order),
  CONSTRAINT fk_booking_referrers_venue FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id),
  CONSTRAINT fk_booking_referrers_creator FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_booking_referrers_kind CHECK (kind IN ('SHAREHOLDER', 'STAFF')),
  CONSTRAINT ck_booking_referrers_role CHECK (
    (kind = 'SHAREHOLDER' AND staff_role IS NULL)
    OR (kind = 'STAFF' AND staff_role IN ('LT', 'PV', 'BAR', 'TN', 'KHO', 'QL'))),
  CONSTRAINT ck_booking_referrers_active CHECK (is_active IN (0, 1)),
  CONSTRAINT ck_booking_referrers_name CHECK (CHAR_LENGTH(TRIM(display_name)) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE reservation_referrers (
  reservation_id  BIGINT UNSIGNED NOT NULL,
  referrer_id     BIGINT UNSIGNED NOT NULL,
  kind            VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- Nhãn lúc đặt: "Mr Việt" hoặc "Bằng - PV".
  label           VARCHAR(80) NOT NULL,
  position        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (reservation_id, referrer_id),
  KEY ix_reservation_referrers_referrer (referrer_id),
  CONSTRAINT fk_reservation_referrers_reservation FOREIGN KEY (reservation_id)
    REFERENCES reservations (id) ON DELETE CASCADE,
  CONSTRAINT fk_reservation_referrers_referrer FOREIGN KEY (referrer_id) REFERENCES booking_referrers (id),
  CONSTRAINT ck_reservation_referrers_kind CHECK (kind IN ('SHAREHOLDER', 'STAFF'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Sáu cổ đông cố định cho mọi quán đã có (21GAM, MID9, Blank). Quán dựng sau đó nhận cùng danh sách qua
-- `provision-venue.ts`; DB dev dựng từ demo.sql nhận qua chính seed.
INSERT INTO booking_referrers (organization_id, venue_id, kind, display_name, sort_order)
SELECT v.organization_id, v.id, 'SHAREHOLDER', s.display_name, s.sort_order
FROM venues AS v
CROSS JOIN (
  SELECT 'Mr Việt' AS display_name, 0 AS sort_order
  UNION ALL SELECT 'Mr Bình', 1
  UNION ALL SELECT 'Mr Luân', 2
  UNION ALL SELECT 'Mr Lee Kung', 3
  UNION ALL SELECT 'Mr Quang', 4
  UNION ALL SELECT 'Mr Nam', 5
) AS s;

INSERT IGNORE INTO permissions (code, description, is_sensitive)
VALUES ('booking.referrer.manage', 'Thêm, sửa danh sách nhân viên làm tag phụ của nguồn đặt bàn', 0);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.code = 'booking.referrer.manage'
WHERE r.code IN ('OWNER', 'ADMIN', 'RECEPTIONIST');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
