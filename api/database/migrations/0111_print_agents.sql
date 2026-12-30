-- migrate:up transaction:false
-- 30/12/2026 — In phiếu Bar/Bếp (đợt 4, phiên E): chương trình in ở quán, máy in của từng trạm, phiếu HUỶ và giữ việc in.
-- Thiết kế: docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md, Phần 3.
--
-- Chỉ thêm bảng, thêm cột cho phép trống và nới CHECK, nên bản API đang chạy vẫn dùng được với database mới.
-- Quán chưa có dòng nào trong `station_printers` thì không có gì được in và màn Bar/Bếp y như cũ.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Mỗi dòng là một máy tính ở quán chạy chương trình in. Mã chỉ hiện một lần lúc tạo; ở đây chỉ có bản băm.
CREATE TABLE print_agents (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  name                VARCHAR(60) NOT NULL,
  token_sha256        CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  enabled_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  last_seen_at        DATETIME(3) NULL,
  revoked_at          DATETIME(3) NULL,
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_print_agents_token (token_sha256),
  UNIQUE KEY uq_print_agents_venue_id (venue_id, id),
  KEY fx_print_agents_venue (organization_id, venue_id),
  KEY fx_print_agents_user (created_by_user_id),
  CONSTRAINT fk_print_agents_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_print_agents_user FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- `enabled_at` là lúc bật gần nhất: phiếu tạo trước đó không bao giờ tự in.
CREATE TABLE station_printers (
  venue_id         BIGINT UNSIGNED NOT NULL,
  station          VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  organization_id  BIGINT UNSIGNED NOT NULL,
  agent_id         BIGINT UNSIGNED NULL,
  is_enabled       TINYINT(1) NOT NULL DEFAULT 0,
  enabled_at       DATETIME(3) NULL,
  paper_mm         SMALLINT UNSIGNED NOT NULL DEFAULT 58,
  address_kind     VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  address          VARCHAR(160) NOT NULL,
  last_error       VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at       DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, station),
  KEY fx_station_printers_venue (organization_id, venue_id),
  KEY fx_station_printers_agent (venue_id, agent_id),
  CONSTRAINT fk_station_printers_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_station_printers_agent FOREIGN KEY (venue_id, agent_id) REFERENCES print_agents (venue_id, id),
  CONSTRAINT ck_station_printers_station CHECK (station IN ('BAR','KITCHEN')),
  CONSTRAINT ck_station_printers_enabled CHECK (is_enabled = 0 OR (is_enabled = 1 AND enabled_at IS NOT NULL)),
  CONSTRAINT ck_station_printers_paper CHECK (paper_mm IN (58, 80)),
  CONSTRAINT ck_station_printers_kind CHECK (address_kind IN ('NETWORK','WINDOWS_SHARE'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- PRINT_CANCEL: phiếu HUỶ cho một lần bỏ món đã in. PRINT_TEST: phiếu thử từ trang Cấu hình, không thuộc phiếu nào.
-- SKIPPED: tới lúc in thì không còn gì để in.
-- `print_count` là số lần giấy ĐÃ hoặc CÓ THỂ đã ra; lớn hơn 0 thì lần in sau mang chữ IN LẠI.
-- `revised`: số lượng đã đổi sau khi phiếu ra giấy, nên tờ sau thay tờ trước chứ không phải tờ trùng.
-- `retry_requested_at` là lúc có người bấm In lại; phiếu cũ quá 2 giờ chỉ in khi có mốc này.
ALTER TABLE preparation_print_outbox
  MODIFY COLUMN ticket_id BIGINT UNSIGNED NULL,
  ADD COLUMN cancellation_id BIGINT UNSIGNED NULL AFTER ticket_id,
  ADD COLUMN lease_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER claimed_at,
  ADD COLUMN lease_until DATETIME(3) NULL AFTER lease_id,
  ADD COLUMN print_count SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER retry_request_count,
  ADD COLUMN revised TINYINT(1) NOT NULL DEFAULT 0 AFTER print_count,
  ADD COLUMN retry_requested_at DATETIME(3) NULL AFTER revised,
  DROP CHECK ck_preparation_print_outbox_event,
  DROP CHECK ck_preparation_print_outbox_status,
  DROP KEY uq_preparation_print_outbox_ticket,
  ADD UNIQUE KEY uq_preparation_print_outbox_job (ticket_id, event_type, (COALESCE(cancellation_id, 0))),
  ADD KEY ix_preparation_print_outbox_claim (venue_id, station, updated_at),
  ADD KEY fx_preparation_print_outbox_cancellation (venue_id, cancellation_id),
  ADD CONSTRAINT fk_preparation_print_outbox_cancellation FOREIGN KEY (venue_id, cancellation_id)
    REFERENCES sales_order_cancellations (venue_id, id),
  ADD CONSTRAINT ck_preparation_print_outbox_event CHECK (event_type IN ('PRINT_TICKET','PRINT_CANCEL','PRINT_TEST')),
  ADD CONSTRAINT ck_preparation_print_outbox_shape CHECK (
    (event_type = 'PRINT_TICKET' AND ticket_id IS NOT NULL AND cancellation_id IS NULL)
    OR (event_type = 'PRINT_CANCEL' AND ticket_id IS NOT NULL AND cancellation_id IS NOT NULL)
    OR (event_type = 'PRINT_TEST' AND ticket_id IS NULL AND cancellation_id IS NULL)),
  ADD CONSTRAINT ck_preparation_print_outbox_status CHECK (
    status IN ('PENDING','PROCESSING','DELIVERED','FAILED','SKIPPED'));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
