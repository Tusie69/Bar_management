-- migrate:up transaction:false
-- 29/12/2026 — Leader duyệt đơn (đợt 4, phiên B): nhóm phục vụ, lịch xoay khu, đơn chờ, loại trả đồ.
-- Thiết kế: docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md, Phần 1 và 2.
--
-- Chỉ thêm bảng, thêm cột cho phép trống và nới CHECK, nên bản API đang chạy vẫn dùng được với database mới. Tính năng tắt
-- mặc định: công tắc là `venue_settings.leader_orders`, không có dòng nào nghĩa là tắt.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Một nhóm gồm một leader và các phục vụ. Leader cũng có một dòng trong `service_team_members`, nên khoá chính của bảng đó
-- giữ luôn luật "mỗi người một nhóm trong một quán" cho cả leader.
CREATE TABLE service_teams (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id       BIGINT UNSIGNED NOT NULL,
  venue_id              BIGINT UNSIGNED NOT NULL,
  name                  VARCHAR(60) NOT NULL,
  leader_membership_id  BIGINT UNSIGNED NULL,
  sort_order            SMALLINT NOT NULL DEFAULT 0,
  is_active             TINYINT(1) NOT NULL DEFAULT 1,
  version               INT UNSIGNED NOT NULL DEFAULT 1,
  created_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_service_teams_venue_id (venue_id, id),
  KEY fx_service_teams_venue (organization_id, venue_id),
  KEY fx_service_teams_leader (organization_id, leader_membership_id),
  CONSTRAINT fk_service_teams_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_service_teams_leader FOREIGN KEY (organization_id, leader_membership_id)
    REFERENCES memberships (organization_id, id),
  CONSTRAINT ck_service_teams_active CHECK (is_active IN (0,1)),
  CONSTRAINT ck_service_teams_version CHECK (version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE service_team_members (
  venue_id         BIGINT UNSIGNED NOT NULL,
  membership_id    BIGINT UNSIGNED NOT NULL,
  organization_id  BIGINT UNSIGNED NOT NULL,
  team_id          BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (venue_id, membership_id),
  KEY fx_service_team_members_team (venue_id, team_id),
  KEY fx_service_team_members_membership (organization_id, membership_id),
  CONSTRAINT fk_service_team_members_team FOREIGN KEY (venue_id, team_id) REFERENCES service_teams (venue_id, id),
  CONSTRAINT fk_service_team_members_membership FOREIGN KEY (organization_id, membership_id)
    REFERENCES memberships (organization_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Chỉ tuần do quản lý lưu mới có dòng; tuần khác tính từ tuần đã lưu gần nhất rồi xoay A → B → C → Bar.
-- `is_manual` = 1: khu bị đổi khác với lịch tự xoay.
CREATE TABLE service_zone_weeks (
  venue_id            BIGINT UNSIGNED NOT NULL,
  week_start          DATE NOT NULL,
  zone_code           VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  organization_id     BIGINT UNSIGNED NOT NULL,
  team_id             BIGINT UNSIGNED NULL,
  is_manual           TINYINT(1) NOT NULL DEFAULT 0,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, week_start, zone_code),
  KEY fx_service_zone_weeks_zone (venue_id, zone_code),
  KEY fx_service_zone_weeks_team (venue_id, team_id),
  KEY fx_service_zone_weeks_user (updated_by_user_id),
  CONSTRAINT fk_service_zone_weeks_zone FOREIGN KEY (venue_id, zone_code) REFERENCES zones (venue_id, code),
  CONSTRAINT fk_service_zone_weeks_team FOREIGN KEY (venue_id, team_id) REFERENCES service_teams (venue_id, id),
  CONSTRAINT fk_service_zone_weeks_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_service_zone_weeks_monday CHECK (WEEKDAY(week_start) = 0),
  CONSTRAINT ck_service_zone_weeks_manual CHECK (is_manual IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Leader nghỉ: giao khu cho người khác, chỉ trong một ngày kinh doanh.
CREATE TABLE service_zone_covers (
  venue_id            BIGINT UNSIGNED NOT NULL,
  business_date       DATE NOT NULL,
  zone_code           VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  organization_id     BIGINT UNSIGNED NOT NULL,
  membership_id       BIGINT UNSIGNED NOT NULL,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, business_date, zone_code),
  KEY fx_service_zone_covers_zone (venue_id, zone_code),
  KEY fx_service_zone_covers_membership (organization_id, membership_id),
  KEY fx_service_zone_covers_user (updated_by_user_id),
  CONSTRAINT fk_service_zone_covers_zone FOREIGN KEY (venue_id, zone_code) REFERENCES zones (venue_id, code),
  CONSTRAINT fk_service_zone_covers_membership FOREIGN KEY (organization_id, membership_id)
    REFERENCES memberships (organization_id, id),
  CONSTRAINT fk_service_zone_covers_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Ai lo bàn nào trong ngày. Chỉ để biết: phục vụ khác vẫn gọi món cho bàn đó được.
CREATE TABLE service_table_assignments (
  venue_id            BIGINT UNSIGNED NOT NULL,
  business_date       DATE NOT NULL,
  table_id            BIGINT UNSIGNED NOT NULL,
  organization_id     BIGINT UNSIGNED NOT NULL,
  membership_id       BIGINT UNSIGNED NOT NULL,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, business_date, table_id),
  KEY fx_service_table_assignments_table (venue_id, table_id),
  KEY fx_service_table_assignments_membership (organization_id, membership_id),
  KEY fx_service_table_assignments_user (updated_by_user_id),
  CONSTRAINT fk_service_table_assignments_table FOREIGN KEY (venue_id, table_id) REFERENCES dining_tables (venue_id, id),
  CONSTRAINT fk_service_table_assignments_membership FOREIGN KEY (organization_id, membership_id)
    REFERENCES memberships (organization_id, id),
  CONSTRAINT fk_service_table_assignments_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Đơn chờ leader. Nằm riêng, KHÔNG phải một trạng thái của `sales_orders`: bill, kho, báo cáo, Bar/Bếp và máy in không đọc
-- bảng này, nên không có truy vấn nào quên lọc mà để lọt món chưa duyệt.
CREATE TABLE pending_orders (
  id                        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id           BIGINT UNSIGNED NOT NULL,
  venue_id                  BIGINT UNSIGNED NOT NULL,
  visit_id                  BIGINT UNSIGNED NOT NULL,
  business_date             DATE NOT NULL,
  status                    VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'WAITING',
  ordered_by_user_id        BIGINT UNSIGNED NOT NULL,
  ordered_by_membership_id  BIGINT UNSIGNED NOT NULL,
  submitted_at              DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- Người duyệt, huỷ hoặc rút. EXPIRED là hệ thống tự huỷ nên để trống.
  decided_by_user_id        BIGINT UNSIGNED NULL,
  decided_at                DATETIME(3) NULL,
  reason                    VARCHAR(200) NULL,
  -- Đơn thật sinh ra khi duyệt.
  order_id                  BIGINT UNSIGNED NULL,
  idempotency_key           VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  version                   INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pending_orders_venue_id (venue_id, id),
  UNIQUE KEY uq_pending_orders_order (venue_id, order_id),
  KEY ix_pending_orders_queue (venue_id, status, submitted_at, id),
  KEY ix_pending_orders_visit (venue_id, visit_id, status),
  KEY fx_pending_orders_venue (organization_id, venue_id),
  KEY fx_pending_orders_orderer (ordered_by_user_id),
  KEY fx_pending_orders_membership (ordered_by_membership_id),
  KEY fx_pending_orders_decider (decided_by_user_id),
  CONSTRAINT fk_pending_orders_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_pending_orders_visit FOREIGN KEY (venue_id, visit_id) REFERENCES visits (venue_id, id),
  CONSTRAINT fk_pending_orders_order FOREIGN KEY (venue_id, order_id) REFERENCES sales_orders (venue_id, id),
  CONSTRAINT fk_pending_orders_orderer FOREIGN KEY (ordered_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_pending_orders_membership FOREIGN KEY (ordered_by_membership_id) REFERENCES memberships (id),
  CONSTRAINT fk_pending_orders_decider FOREIGN KEY (decided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_pending_orders_status CHECK (status IN ('WAITING','APPROVED','CANCELLED','WITHDRAWN','EXPIRED')),
  CONSTRAINT ck_pending_orders_order CHECK ((status = 'APPROVED') = (order_id IS NOT NULL)),
  CONSTRAINT ck_pending_orders_decision CHECK ((status = 'WAITING') = (decided_at IS NULL)),
  CONSTRAINT ck_pending_orders_decider CHECK ((status IN ('WAITING','EXPIRED')) = (decided_by_user_id IS NULL)),
  CONSTRAINT ck_pending_orders_reason CHECK (status NOT IN ('CANCELLED','EXPIRED') OR reason IS NOT NULL),
  CONSTRAINT ck_pending_orders_version CHECK (version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Ảnh chụp đúng những gì phục vụ đã gửi. `quantity` không bao giờ đổi; `approved_quantity` là số leader cho qua (0 = bỏ món).
CREATE TABLE pending_order_lines (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id              BIGINT UNSIGNED NOT NULL,
  pending_order_id      BIGINT UNSIGNED NOT NULL,
  line_no               SMALLINT UNSIGNED NOT NULL,
  menu_item_variant_id  BIGINT UNSIGNED NOT NULL,
  price_id              BIGINT UNSIGNED NOT NULL,
  price_version         INT UNSIGNED NOT NULL,
  item_name             VARCHAR(255) NOT NULL,
  variant_display_name  VARCHAR(120) NOT NULL,
  unit_code             VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  preparation_station   VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  unit_price_vnd        BIGINT UNSIGNED NOT NULL,
  quantity              SMALLINT UNSIGNED NOT NULL,
  approved_quantity     SMALLINT UNSIGNED NULL,
  drop_reason           VARCHAR(200) NULL,
  note                  VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pending_order_lines_no (pending_order_id, line_no),
  KEY fx_pending_order_lines_order (venue_id, pending_order_id),
  KEY fx_pending_order_lines_variant (venue_id, menu_item_variant_id),
  KEY fx_pending_order_lines_price (venue_id, price_id),
  CONSTRAINT fk_pending_order_lines_order FOREIGN KEY (venue_id, pending_order_id) REFERENCES pending_orders (venue_id, id),
  CONSTRAINT fk_pending_order_lines_variant FOREIGN KEY (venue_id, menu_item_variant_id)
    REFERENCES menu_item_variants (venue_id, id),
  CONSTRAINT fk_pending_order_lines_price FOREIGN KEY (venue_id, price_id) REFERENCES menu_variant_prices (venue_id, id),
  CONSTRAINT ck_pending_order_lines_station CHECK (preparation_station IN ('BAR','KITCHEN')),
  CONSTRAINT ck_pending_order_lines_quantity CHECK (quantity BETWEEN 1 AND 99),
  CONSTRAINT ck_pending_order_lines_approved CHECK (approved_quantity IS NULL OR approved_quantity <= quantity),
  CONSTRAINT ck_pending_order_lines_dropped CHECK (
    approved_quantity IS NULL OR approved_quantity = quantity OR drop_reason IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Trống = đơn gửi thẳng lúc quán chưa bật, hoặc đơn khách đứng. SELF = leader hay quản lý tự lên đơn, để rà sau ca.
ALTER TABLE sales_orders
  ADD COLUMN approval_kind        VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER submitted_at,
  ADD COLUMN approved_by_user_id  BIGINT UNSIGNED NULL AFTER approval_kind,
  ADD CONSTRAINT ck_sales_orders_approval CHECK (
    (approval_kind IS NULL AND approved_by_user_id IS NULL)
    OR (approval_kind IN ('LEADER','SELF') AND approved_by_user_id IS NOT NULL)),
  ADD CONSTRAINT fk_sales_orders_approved_by FOREIGN KEY (approved_by_user_id) REFERENCES users (id);

-- Người quyết phải nói rõ món đang ra sao. Trống = yêu cầu huỷ theo cách cũ.
ALTER TABLE sales_order_cancellations
  ADD COLUMN return_kind VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER policy,
  ADD CONSTRAINT ck_sales_order_cancellations_return_kind CHECK (
    return_kind IS NULL OR return_kind IN ('NOT_MADE','UNOPENED','MADE','VENUE_FAULT'));

ALTER TABLE staff_notifications
  ADD COLUMN pending_order_id BIGINT UNSIGNED NULL AFTER order_id,
  DROP CHECK ck_staff_notifications_kind,
  DROP CHECK ck_staff_notifications_decision,
  ADD CONSTRAINT ck_staff_notifications_kind CHECK (kind IN ('CANCELLATION_DECIDED','PENDING_ORDER_DECIDED')),
  ADD CONSTRAINT ck_staff_notifications_decision CHECK (
    decision IS NULL OR decision IN ('APPROVED','REJECTED','APPROVED_PARTIAL','CANCELLED','EXPIRED')),
  ADD CONSTRAINT fk_staff_notifications_pending_order FOREIGN KEY (venue_id, pending_order_id)
    REFERENCES pending_orders (venue_id, id);

INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('service_team.manage', 'Khai nhóm phục vụ, leader và lịch khu', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'service_team.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
