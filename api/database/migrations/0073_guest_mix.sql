-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — đếm khách theo tệp: Việt, Nga, Âu, Á, nước ngoài chưa rõ.
--
--   1. Năm cột trên booking, lượt khách và mục chờ. Cả năm NULL = chưa phân loại; dữ liệu cũ giữ NULL, không suy đoán.
--   2. CHECK: hoặc cả năm NULL, hoặc đủ cả năm và cộng lại đúng bằng số khách của chính dòng đó.
--   3. Mục chờ gắn booking (`ADVANCE_RESERVATION`) có party_size NULL nên năm cột cũng NULL: tệp đọc từ booking.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  ADD COLUMN guests_local SMALLINT UNSIGNED NULL AFTER party_size,
  ADD COLUMN guests_russian SMALLINT UNSIGNED NULL AFTER guests_local,
  ADD COLUMN guests_european SMALLINT UNSIGNED NULL AFTER guests_russian,
  ADD COLUMN guests_asian SMALLINT UNSIGNED NULL AFTER guests_european,
  ADD COLUMN guests_foreign_unknown SMALLINT UNSIGNED NULL AFTER guests_asian,
  ADD CONSTRAINT ck_reservations_guest_mix CHECK (
    (guests_local IS NULL AND guests_russian IS NULL AND guests_european IS NULL
      AND guests_asian IS NULL AND guests_foreign_unknown IS NULL) OR
    (guests_local IS NOT NULL AND guests_russian IS NOT NULL AND guests_european IS NOT NULL
      AND guests_asian IS NOT NULL AND guests_foreign_unknown IS NOT NULL
      AND guests_local + guests_russian + guests_european + guests_asian + guests_foreign_unknown = party_size));

ALTER TABLE visits
  ADD COLUMN guests_local SMALLINT UNSIGNED NULL AFTER guest_count,
  ADD COLUMN guests_russian SMALLINT UNSIGNED NULL AFTER guests_local,
  ADD COLUMN guests_european SMALLINT UNSIGNED NULL AFTER guests_russian,
  ADD COLUMN guests_asian SMALLINT UNSIGNED NULL AFTER guests_european,
  ADD COLUMN guests_foreign_unknown SMALLINT UNSIGNED NULL AFTER guests_asian,
  ADD CONSTRAINT ck_visits_guest_mix CHECK (
    (guests_local IS NULL AND guests_russian IS NULL AND guests_european IS NULL
      AND guests_asian IS NULL AND guests_foreign_unknown IS NULL) OR
    (guests_local IS NOT NULL AND guests_russian IS NOT NULL AND guests_european IS NOT NULL
      AND guests_asian IS NOT NULL AND guests_foreign_unknown IS NOT NULL
      AND guests_local + guests_russian + guests_european + guests_asian + guests_foreign_unknown = guest_count));

ALTER TABLE waitlist_entries
  ADD COLUMN guests_local SMALLINT UNSIGNED NULL AFTER party_size,
  ADD COLUMN guests_russian SMALLINT UNSIGNED NULL AFTER guests_local,
  ADD COLUMN guests_european SMALLINT UNSIGNED NULL AFTER guests_russian,
  ADD COLUMN guests_asian SMALLINT UNSIGNED NULL AFTER guests_european,
  ADD COLUMN guests_foreign_unknown SMALLINT UNSIGNED NULL AFTER guests_asian,
  ADD CONSTRAINT ck_waitlist_entries_guest_mix CHECK (
    (guests_local IS NULL AND guests_russian IS NULL AND guests_european IS NULL
      AND guests_asian IS NULL AND guests_foreign_unknown IS NULL) OR
    (party_size IS NOT NULL AND guests_local IS NOT NULL AND guests_russian IS NOT NULL AND guests_european IS NOT NULL
      AND guests_asian IS NOT NULL AND guests_foreign_unknown IS NOT NULL
      AND guests_local + guests_russian + guests_european + guests_asian + guests_foreign_unknown = party_size));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
