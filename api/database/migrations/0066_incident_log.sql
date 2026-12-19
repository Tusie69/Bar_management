-- migrate:up transaction:false
-- 19/12/2026 — Nhật ký sự cố: dấu vết thao tác trên máy nhân viên (mở màn, bấm nút, yêu cầu gửi đi, lỗi
-- hiện ra), để xem lại được chuyện gì đã xảy ra khi nhân viên không mô tả được lỗi.
--
-- Khác `operation_log`: bảng kia là bằng chứng truy trách nhiệm, chỉ ghi thêm và giữ lâu. Bảng này là dữ
-- liệu chẩn đoán do trình duyệt gửi lên, tự xoá sau 48 giờ (`incident-log.worker.ts`).
--
-- Cố ý không có khoá ngoại: ghi nhật ký không được khoá hay chặn việc xoá phiên / tài khoản, và dòng nào
-- cũng biến mất sau 48 giờ.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE incident_log (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id  BIGINT UNSIGNED NOT NULL,
  venue_id         BIGINT UNSIGNED NOT NULL,
  -- Giờ máy chủ, đã bù lệch đồng hồ của máy nhân viên.
  occurred_at      DATETIME(3) NOT NULL,
  -- NULL: thao tác xảy ra trước khi người đang gửi đăng nhập trên máy đó.
  user_id          BIGINT UNSIGNED NULL,
  auth_session_id  BIGINT UNSIGNED NULL,
  -- Mã do máy nhân viên sinh: gửi lại cả lô sau khi mất mạng thì không nhân đôi dòng.
  client_ref       VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind             VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  is_error         TINYINT(1) NOT NULL DEFAULT 0,
  screen           VARCHAR(160) NOT NULL DEFAULT '',
  label            VARCHAR(160) NOT NULL DEFAULT '',
  method           VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL,
  path             VARCHAR(200) NULL,
  status           SMALLINT UNSIGNED NULL,
  code             VARCHAR(64) NULL,
  message          VARCHAR(400) NULL,
  duration_ms      INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_incident_log_ref (venue_id, client_ref),
  KEY ix_incident_log_venue_time (venue_id, occurred_at, id),
  KEY ix_incident_log_session_time (auth_session_id, occurred_at, id),
  KEY ix_incident_log_expiry (occurred_at),
  CONSTRAINT ck_incident_log_kind
    CHECK (kind IN ('SCREEN','TAP','REQUEST','NOTICE','CRASH','FREEZE','NETWORK'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
