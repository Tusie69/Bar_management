-- migrate:up transaction:false
-- Đợt 4, Phần 5: đề xuất chi gửi trong nhóm Telegram của từng quán.
-- Thiết kế: docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md
--
-- Chỉ thêm bảng và quyền. Không bảng nào ở đây được cộng vào doanh thu hay két. Mã bot không nằm trong database.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Mọi nhóm bot từng thấy. `venue_id` trống: chưa gắn quán, bot chỉ ghi tên nhóm.
CREATE TABLE telegram_chats (
  chat_id              BIGINT NOT NULL,
  title                VARCHAR(255) NOT NULL,
  organization_id      BIGINT UNSIGNED NULL,
  venue_id             BIGINT UNSIGNED NULL,
  -- Telegram đổi mã nhóm khi nâng nhóm thành supergroup. Đề xuất cũ vẫn mang mã cũ, vì mã tin ở nhóm mới đếm lại từ đầu.
  migrated_to_chat_id  BIGINT NULL,
  first_seen_at        DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (chat_id),
  UNIQUE KEY uq_telegram_chats_venue (venue_id),
  KEY fx_telegram_chats_venue (organization_id, venue_id),
  CONSTRAINT fk_telegram_chats_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT ck_telegram_chats_venue CHECK ((organization_id IS NULL) = (venue_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Người đã nhắn trong nhóm của quán. Nhận diện bằng mã tài khoản, tên chỉ để hiện.
CREATE TABLE telegram_people (
  venue_id          BIGINT UNSIGNED NOT NULL,
  telegram_user_id  BIGINT NOT NULL,
  organization_id   BIGINT UNSIGNED NOT NULL,
  display_name      VARCHAR(200) NOT NULL,
  can_approve       TINYINT(1) NOT NULL DEFAULT 0,
  can_pay           TINYINT(1) NOT NULL DEFAULT 0,
  version           INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (venue_id, telegram_user_id),
  KEY fx_telegram_people_venue (organization_id, venue_id),
  CONSTRAINT fk_telegram_people_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT ck_telegram_people_flags CHECK (can_approve IN (0,1) AND can_pay IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE spending_proposals (
  id                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id        BIGINT UNSIGNED NOT NULL,
  venue_id               BIGINT UNSIGNED NOT NULL,
  -- Số dùng trong `/duyệt 123`, tăng dần theo quán.
  code                   INT UNSIGNED NOT NULL,
  chat_id                BIGINT NOT NULL,
  message_id             BIGINT NOT NULL,
  -- Trống khi người gửi ẩn danh.
  sender_telegram_id     BIGINT NULL,
  sender_name            VARCHAR(200) NOT NULL,
  content                TEXT NOT NULL,
  -- Trống là "Chưa rõ số tiền".
  amount_vnd             BIGINT UNSIGNED NULL,
  -- Số tiền đã được sửa trên web: tin sửa sau đó không ghi đè.
  amount_is_manual       TINYINT(1) NOT NULL DEFAULT 0,
  status                 VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'PENDING',
  sent_at                DATETIME(3) NOT NULL,
  decided_telegram_id    BIGINT NULL,
  decided_name           VARCHAR(200) NULL,
  decided_at             DATETIME(3) NULL,
  reject_reason          TEXT NULL,
  paid_telegram_id       BIGINT NULL,
  paid_name              VARCHAR(200) NULL,
  paid_at                DATETIME(3) NULL,
  paid_before_approval   TINYINT(1) NOT NULL DEFAULT 0,
  edited_after_decision  TINYINT(1) NOT NULL DEFAULT 0,
  version                INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_spending_proposals_code (venue_id, code),
  -- Telegram gửi lại một tin thì không thành đề xuất thứ hai.
  UNIQUE KEY uq_spending_proposals_message (chat_id, message_id),
  UNIQUE KEY uq_spending_proposals_venue_id (venue_id, id),
  KEY ix_spending_proposals_sent (venue_id, sent_at),
  KEY ix_spending_proposals_status (venue_id, status),
  KEY fx_spending_proposals_venue (organization_id, venue_id),
  CONSTRAINT fk_spending_proposals_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_spending_proposals_chat FOREIGN KEY (chat_id) REFERENCES telegram_chats (chat_id),
  CONSTRAINT ck_spending_proposals_status CHECK (status IN ('PENDING','APPROVED','REJECTED','PAID')),
  CONSTRAINT ck_spending_proposals_amount CHECK (amount_vnd IS NULL OR amount_vnd BETWEEN 1 AND 100000000000),
  CONSTRAINT ck_spending_proposals_paid CHECK ((status = 'PAID') = (paid_at IS NOT NULL)),
  CONSTRAINT ck_spending_proposals_decided CHECK (
    (status = 'PENDING' AND decided_at IS NULL) OR (status IN ('APPROVED','REJECTED') AND decided_at IS NOT NULL)
    OR (status = 'PAID' AND (decided_at IS NULL) = (paid_before_approval = 1)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Mọi lần đổi, và mọi lần gõ lệnh không có tác dụng (`proposal_id` có thể trống).
CREATE TABLE spending_events (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id   BIGINT UNSIGNED NOT NULL,
  venue_id          BIGINT UNSIGNED NOT NULL,
  proposal_id       BIGINT UNSIGNED NULL,
  kind              VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  occurred_at       DATETIME(3) NOT NULL,
  actor_name        VARCHAR(200) NOT NULL,
  telegram_user_id  BIGINT NULL,
  -- Người sửa trên web; trống khi việc xảy ra trong nhóm.
  user_id           BIGINT UNSIGNED NULL,
  chat_id           BIGINT NULL,
  message_id        BIGINT NULL,
  detail            JSON NOT NULL,
  PRIMARY KEY (id),
  KEY ix_spending_events_proposal (venue_id, proposal_id, id),
  KEY ix_spending_events_message (chat_id, message_id),
  KEY fx_spending_events_venue (organization_id, venue_id),
  KEY fx_spending_events_user (user_id),
  CONSTRAINT fk_spending_events_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_spending_events_proposal FOREIGN KEY (venue_id, proposal_id) REFERENCES spending_proposals (venue_id, id),
  CONSTRAINT fk_spending_events_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT ck_spending_events_kind CHECK (kind IN
    ('PROPOSED','EDITED','EDITED_LATE','APPROVED','REJECTED','PAID','RECEIPT','AMOUNT_SET','DENIED','IGNORED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Ảnh chuyển khoản. Dòng được ghi cùng lúc với "Đã chi"; `image` trống là chưa tải được, bot thử lại tới `next_attempt_at`.
CREATE TABLE spending_receipts (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id  BIGINT UNSIGNED NOT NULL,
  venue_id         BIGINT UNSIGNED NOT NULL,
  proposal_id      BIGINT UNSIGNED NOT NULL,
  chat_id          BIGINT NOT NULL,
  message_id       BIGINT NOT NULL,
  media_group_id   VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  file_id          VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sent_name        VARCHAR(200) NOT NULL,
  sent_at          DATETIME(3) NOT NULL,
  content_type     VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  byte_size        INT UNSIGNED NULL,
  -- Đã bỏ EXIF, vị trí và mọi phần chú thích trước khi lưu.
  image            MEDIUMBLOB NULL,
  attempts         INT UNSIGNED NOT NULL DEFAULT 0,
  last_code        VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
  -- Trống khi đã có ảnh hoặc đã thôi thử.
  next_attempt_at  DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_spending_receipts_message (chat_id, message_id),
  KEY ix_spending_receipts_proposal (venue_id, proposal_id, id),
  KEY ix_spending_receipts_album (chat_id, media_group_id),
  KEY ix_spending_receipts_retry (next_attempt_at),
  KEY fx_spending_receipts_venue (organization_id, venue_id),
  CONSTRAINT fk_spending_receipts_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_spending_receipts_proposal FOREIGN KEY (venue_id, proposal_id) REFERENCES spending_proposals (venue_id, id),
  CONSTRAINT ck_spending_receipts_type CHECK (content_type IS NULL OR content_type IN ('image/jpeg', 'image/png')),
  CONSTRAINT ck_spending_receipts_image CHECK (
    (image IS NULL AND content_type IS NULL AND byte_size IS NULL)
    OR (image IS NOT NULL AND content_type IS NOT NULL AND byte_size BETWEEN 1 AND 716800))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Đúng một dòng: bot đọc tới đâu, và lần cuối hỏi Telegram thành công.
CREATE TABLE telegram_state (
  id              TINYINT UNSIGNED NOT NULL,
  update_offset   BIGINT NULL,
  last_update_at  DATETIME(3) NULL,
  last_ok_at      DATETIME(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT ck_telegram_state_single CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
INSERT INTO telegram_state (id) VALUES (1);

INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('spending.read', 'Xem và xuất đề xuất chi gửi trong nhóm Telegram', 1),
  ('spending.amount.edit', 'Sửa số tiền của đề xuất chi', 1),
  ('spending.people.manage', 'Chọn người được duyệt và người ghi đã chi trong nhóm Telegram', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'spending.read'
WHERE r.code IN ('OWNER', 'ADMIN', 'ACCOUNTANT');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'spending.amount.edit'
WHERE r.code IN ('OWNER', 'ACCOUNTANT');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'spending.people.manage'
WHERE r.code = 'OWNER';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
