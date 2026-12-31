-- migrate:up transaction:false
-- Mã 406, Q49 (PO chọn B): nhập file D07 của iPOS để đối chiếu với bill trong app lúc chạy song song.
--
-- Ba bảng này chỉ để đối chiếu. Doanh thu, két, kho, Google Sheet và tin Zalo KHÔNG đọc chúng. Không cột nào chứa tên khách, số
-- điện thoại, nhân viên hay ghi chú.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE ipos_imports (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id       BIGINT UNSIGNED NOT NULL,
  venue_id              BIGINT UNSIGNED NOT NULL,
  -- Khoảng đêm mà file phủ, kể cả đêm không có bill nào.
  period_from           DATE NOT NULL,
  period_to             DATE NOT NULL,
  file_sha256           BINARY(32) NOT NULL,
  bill_count            INT UNSIGNED NOT NULL,
  added_count           INT UNSIGNED NOT NULL,
  changed_count         INT UNSIGNED NOT NULL,
  removed_count         INT UNSIGNED NOT NULL,
  imported_by_user_id   BIGINT UNSIGNED NOT NULL,
  imported_at           DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  undone_by_user_id     BIGINT UNSIGNED NULL,
  undone_at             DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ipos_imports_venue_id (venue_id, id),
  KEY fx_ipos_imports_venue (organization_id, venue_id),
  KEY fx_ipos_imports_user (imported_by_user_id),
  KEY fx_ipos_imports_undone (undone_by_user_id),
  CONSTRAINT fk_ipos_imports_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_ipos_imports_user FOREIGN KEY (imported_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_ipos_imports_undone FOREIGN KEY (undone_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_ipos_imports_period CHECK (period_from <= period_to),
  CONSTRAINT ck_ipos_imports_undone CHECK ((undone_at IS NULL) = (undone_by_user_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE ipos_bills (
  venue_id          BIGINT UNSIGNED NOT NULL,
  -- `Mã hoá đơn` của iPOS. `Số hoá đơn` lặp lại trong tháng nên không lưu.
  code              VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  organization_id   BIGINT UNSIGNED NOT NULL,
  -- Đêm bán theo iPOS: 15:00 đến 14:59 hôm sau.
  night             DATE NOT NULL,
  opened_at         DATETIME(3) NULL,
  closed_at         DATETIME(3) NOT NULL,
  table_name        VARCHAR(60) NOT NULL,
  method            VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  gross_vnd         BIGINT UNSIGNED NOT NULL,
  discount_vnd      BIGINT UNSIGNED NOT NULL,
  service_fee_vnd   BIGINT UNSIGNED NOT NULL,
  tax_vnd           BIGINT UNSIGNED NOT NULL,
  total_vnd         BIGINT UNSIGNED NOT NULL,
  -- Có trong file trước nhưng vắng ở file sau của cùng khoảng ngày: không tính nữa, vẫn giữ để tra lại.
  removed_at        DATETIME(3) NULL,
  PRIMARY KEY (venue_id, code),
  KEY ix_ipos_bills_night (venue_id, night),
  KEY fx_ipos_bills_venue (organization_id, venue_id),
  CONSTRAINT fk_ipos_bills_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT ck_ipos_bills_method CHECK (method IN ('CASH','BANK_TRANSFER','CARD','OTHER'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Bill trông thế nào ngay trước một lần nhập, để gỡ được lần đó. `before_row` trống là bill mới.
CREATE TABLE ipos_bill_changes (
  venue_id    BIGINT UNSIGNED NOT NULL,
  import_id   BIGINT UNSIGNED NOT NULL,
  code        VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  before_row  JSON NULL,
  PRIMARY KEY (venue_id, import_id, code),
  CONSTRAINT fk_ipos_bill_changes_import FOREIGN KEY (venue_id, import_id) REFERENCES ipos_imports (venue_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('ipos.import', 'Nhập và gỡ file bán hàng iPOS để đối chiếu', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'ipos.import'
WHERE r.code IN ('OWNER', 'ADMIN', 'ACCOUNTANT');

-- Mã cửa hàng trên iPOS và cách đổi tên bàn, xem `modules/ipos/ipos-config.ts`. Quán không có khoá này thì không có màn đối chiếu.
INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`)
SELECT v.organization_id, v.id, 'ipos', added.value
FROM (
  SELECT 'MID9' AS venue_code,
         CAST('{"storeId":"168338","prefixes":{"VIP":"V"},"codes":{"BAR10":"B10"}}' AS JSON) AS value
  UNION ALL
  SELECT 'BLANK', CAST('{"storeId":"169638","prefixes":{},"codes":{"VIP1":"VIP"}}' AS JSON)
) AS added
JOIN venues AS v ON v.code = added.venue_code
WHERE NOT EXISTS (SELECT 1 FROM venue_settings AS own WHERE own.venue_id = v.id AND own.`key` = 'ipos');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
