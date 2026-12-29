-- migrate:up transaction:false
-- 30/12/2026 — Gộp và tách bill (đợt 4, phiên F).
-- Thiết kế: docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md, Phần 6.
--
-- Chỉ thêm cột có mặc định và thêm bảng, nên bản API đang chạy vẫn dùng được với database mới. Tính năng tắt mặc định:
-- công tắc là khoá `splitMerge` trong `venue_settings.payment_features`.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- `is_split` = 1: phần khách trả trước, chỉ gồm các món được chọn. Phần còn lại là bill thường.
-- `split_from_bill_id`: tạm tính cũ bị thay khi tách; trống khi bàn chưa có tạm tính. Không đặt khoá ngoại tự trỏ: xoá trọn
-- bảng `bills` bằng một lệnh DELETE (dữ liệu thử) sẽ bị chính nó chặn.
ALTER TABLE bills
  ADD COLUMN is_split            TINYINT(1) NOT NULL DEFAULT 0 AFTER revision,
  ADD COLUMN split_from_bill_id  BIGINT UNSIGNED NULL AFTER is_split,
  ADD COLUMN split_note          VARCHAR(100) NULL AFTER split_from_bill_id,
  ADD CONSTRAINT ck_bills_is_split CHECK (is_split IN (0,1));

-- Một tờ bill chung của nhiều bàn. Từng bàn vẫn giữ bill riêng; bảng này chỉ nói những bill nào đang trả cùng nhau.
CREATE TABLE bill_merges (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      BIGINT UNSIGNED NOT NULL,
  venue_id             BIGINT UNSIGNED NOT NULL,
  -- Bàn đứng ra trả. Lưu lượt khách chứ không lưu bill: bill bị thay khi tính lại, lượt khách thì không.
  payer_visit_id       BIGINT UNSIGNED NOT NULL,
  status               VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'OPEN',
  collection_group_id  BIGINT UNSIGNED NULL,
  created_by_user_id   BIGINT UNSIGNED NOT NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  closed_at            DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_merges_venue_id (venue_id, id),
  KEY fx_bill_merges_venue (organization_id, venue_id),
  KEY fx_bill_merges_payer (venue_id, payer_visit_id),
  KEY fx_bill_merges_group (venue_id, collection_group_id),
  KEY ix_bill_merges_status (venue_id, status, id),
  KEY fx_bill_merges_creator (created_by_user_id),
  CONSTRAINT fk_bill_merges_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_bill_merges_payer FOREIGN KEY (venue_id, payer_visit_id) REFERENCES visits (venue_id, id),
  CONSTRAINT fk_bill_merges_group FOREIGN KEY (venue_id, collection_group_id)
    REFERENCES bill_collection_groups (venue_id, id),
  CONSTRAINT fk_bill_merges_creator FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_bill_merges_status CHECK (status IN ('OPEN','COLLECTED','DISSOLVED')),
  CONSTRAINT ck_bill_merges_collected CHECK ((status = 'COLLECTED') = (collection_group_id IS NOT NULL)),
  CONSTRAINT ck_bill_merges_closed CHECK ((status = 'OPEN') = (closed_at IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Bill rời nhóm thì ghi `removed_at`, không xoá dòng. `active_slot` là cột sinh NULL khi đã rời: khoá duy nhất trên nó giữ luật
-- "mỗi bill chỉ nằm trong một nhóm", kể cả khi hai máy cùng gộp.
CREATE TABLE bill_merge_members (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id           BIGINT UNSIGNED NOT NULL,
  merge_id           BIGINT UNSIGNED NOT NULL,
  bill_id            BIGINT UNSIGNED NOT NULL,
  merged_by_user_id  BIGINT UNSIGNED NOT NULL,
  merged_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  removed_at         DATETIME(3) NULL,
  active_slot        BIGINT UNSIGNED AS (IF(removed_at IS NULL, bill_id, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bill_merge_members_active (venue_id, active_slot),
  KEY fx_bill_merge_members_merge (venue_id, merge_id),
  KEY fx_bill_merge_members_bill (venue_id, bill_id),
  KEY fx_bill_merge_members_user (merged_by_user_id),
  CONSTRAINT fk_bill_merge_members_merge FOREIGN KEY (venue_id, merge_id) REFERENCES bill_merges (venue_id, id),
  CONSTRAINT fk_bill_merge_members_bill FOREIGN KEY (venue_id, bill_id) REFERENCES bills (venue_id, id),
  CONSTRAINT fk_bill_merge_members_user FOREIGN KEY (merged_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
