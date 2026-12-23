-- migrate:up transaction:false
-- Việc 106 (chốt 24/12/2026) — "Xóa hẳn" phải giữ booking trong database kèm người xóa và giờ xóa, nhưng không hiện ở màn nào.
--
--   `purged_entries`: mỗi lần xóa hẳn một dòng (ai, lúc nào, quán nào, booking / lượt khách nào, bàn nào).
--   `purged_entry_rows`: nguyên từng dòng đã gỡ khỏi bảng vận hành, dạng JSON theo tên cột. Cột nhị phân ghi dạng hex, nên
--   số điện thoại vẫn mã hóa y như ở bảng gốc.
--
--   Không API nào đọc hai bảng này. Chỉ thêm bảng mới, không đổi bảng cũ: API bản trước vẫn chạy bình thường trên DB này.
--   Khoá ngoại tới `users` để xóa cứng tài khoản tự chuyển người xóa sang "Tài khoản đã xoá" như mọi bảng khác.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE purged_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  venue_id BIGINT UNSIGNED NOT NULL,
  reservation_id BIGINT UNSIGNED NULL,
  visit_id BIGINT UNSIGNED NULL,
  business_date DATE NOT NULL,
  table_codes JSON NOT NULL,
  purged_by_user_id BIGINT UNSIGNED NOT NULL,
  purged_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  KEY ix_purged_entries_venue_time (organization_id, venue_id, purged_at),
  KEY ix_purged_entries_user (purged_by_user_id),
  CONSTRAINT fk_purged_entries_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_purged_entries_user FOREIGN KEY (purged_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_purged_entries_target CHECK (reservation_id IS NOT NULL OR visit_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE purged_entry_rows (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  purge_id BIGINT UNSIGNED NOT NULL,
  source_table VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- NULL khi bảng gốc không có cột `id` (`reservation_referrers`).
  source_id BIGINT UNSIGNED NULL,
  row_data JSON NOT NULL,
  PRIMARY KEY (id),
  KEY ix_purged_entry_rows_source (source_table, source_id),
  KEY ix_purged_entry_rows_purge (purge_id),
  CONSTRAINT fk_purged_entry_rows_purge FOREIGN KEY (purge_id) REFERENCES purged_entries (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
