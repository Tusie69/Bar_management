-- migrate:up transaction:false
-- Việc 505 (chốt 25/12/2026) — sổ kho riêng từng quán, vai Thủ kho và cổng Kho.
--
-- Sổ kho chỉ ghi việc CÓ THẬT: hàng về, hàng hao, hàng đếm được. Không có bảng "tồn hiện tại": tồn luôn được tính lại từ
-- lần đếm gần nhất cộng trừ các phiếu sau đó (`api/src/modules/inventory/stock-balance.ts`), nên không có hai con số để
-- lệch nhau. Module này không ghi gì vào bảng của đơn, phiếu chế biến hay bill.
--
-- Số lượng lưu bằng PHẦN NGHÌN của đơn vị gốc (1 ml = 1000), kiểu số nguyên. Trần 1e14 còn nằm trong khoảng nguyên chính
-- xác của JavaScript.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE stock_items (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id     BIGINT UNSIGNED NOT NULL,
  venue_id            BIGINT UNSIGNED NOT NULL,
  -- Mã hàng: cùng mã ở ba quán là cùng một mặt hàng trên màn Tổng kho.
  code                VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name                VARCHAR(160) NOT NULL,
  category            VARCHAR(80) NOT NULL,
  base_unit           VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  -- "Chai" 700 ml: unit_name = 'Chai', base_unit = 'ML', unit_content = 700.
  unit_name           VARCHAR(30) NOT NULL,
  unit_content        INT UNSIGNED NOT NULL,
  counts_tenths       TINYINT(1) NOT NULL DEFAULT 0,
  count_cycle         VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'WEEK',
  min_quantity_milli  BIGINT UNSIGNED NULL,
  is_active           TINYINT(1) NOT NULL DEFAULT 1,
  version             INT UNSIGNED NOT NULL DEFAULT 1,
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_items_venue_code (venue_id, code),
  UNIQUE KEY uq_stock_items_venue_id (venue_id, id),
  KEY ix_stock_items_list (organization_id, venue_id, is_active, category, name),
  CONSTRAINT fk_stock_items_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_stock_items_user FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_stock_items_unit CHECK (base_unit IN ('ML','G','PIECE')),
  CONSTRAINT ck_stock_items_content CHECK (unit_content BETWEEN 1 AND 1000000),
  CONSTRAINT ck_stock_items_cycle CHECK (count_cycle IN ('SHIFT','WEEK')),
  CONSTRAINT ck_stock_items_flags CHECK (is_active IN (0,1) AND counts_tenths IN (0,1)),
  CONSTRAINT ck_stock_items_min CHECK (min_quantity_milli IS NULL OR min_quantity_milli <= 100000000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Phiếu nhập, hao, xuất khác. Phiếu đã lưu không sửa: sai thì huỷ (giữ nguyên dòng) rồi lập phiếu mới.
CREATE TABLE stock_documents (
  id                        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id           BIGINT UNSIGNED NOT NULL,
  venue_id                  BIGINT UNSIGNED NOT NULL,
  kind                      VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  business_date             DATE NOT NULL,
  supplier_name             VARCHAR(160) NULL,
  reason                    VARCHAR(200) NULL,
  created_by_user_id        BIGINT UNSIGNED NOT NULL,
  created_by_membership_id  BIGINT UNSIGNED NOT NULL,
  created_at                DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  voided_at                 DATETIME(3) NULL,
  voided_by_user_id         BIGINT UNSIGNED NULL,
  void_reason               VARCHAR(200) NULL,
  version                   INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_documents_venue_id (venue_id, id),
  KEY ix_stock_documents_list (organization_id, venue_id, id),
  CONSTRAINT fk_stock_documents_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_stock_documents_user FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_stock_documents_membership FOREIGN KEY (created_by_membership_id) REFERENCES memberships (id),
  CONSTRAINT fk_stock_documents_voided_by FOREIGN KEY (voided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_stock_documents_kind CHECK (kind IN ('RECEIPT','WASTE','OTHER_OUT')),
  CONSTRAINT ck_stock_documents_reason CHECK (kind = 'RECEIPT' OR reason IS NOT NULL),
  CONSTRAINT ck_stock_documents_void CHECK (
    (voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason IS NULL)
    OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND void_reason IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE stock_document_lines (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id        BIGINT UNSIGNED NOT NULL,
  document_id     BIGINT UNSIGNED NOT NULL,
  line_no         SMALLINT UNSIGNED NOT NULL,
  item_id         BIGINT UNSIGNED NOT NULL,
  -- Luôn dương; chiều cộng hay trừ do `stock_documents.kind` quyết định.
  quantity_milli  BIGINT UNSIGNED NOT NULL,
  -- Thành tiền TRƯỚC VAT của cả dòng, chỉ có ở phiếu nhập. 0 là hàng tặng.
  amount_vnd      BIGINT UNSIGNED NULL,
  -- Lúc hàng thật sự vào hay ra so với các lần đếm. Bằng `counted_at` của một lần đếm nghĩa là hàng đã nằm trong lần đếm
  -- đó. Nằm ở dòng chứ không ở phiếu vì mỗi mặt hàng có lần đếm gần nhất khác nhau.
  effective_at    DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_document_lines_no (document_id, line_no),
  KEY ix_stock_document_lines_item (venue_id, item_id, effective_at),
  CONSTRAINT fk_stock_document_lines_document FOREIGN KEY (venue_id, document_id) REFERENCES stock_documents (venue_id, id),
  CONSTRAINT fk_stock_document_lines_item FOREIGN KEY (venue_id, item_id) REFERENCES stock_items (venue_id, id),
  CONSTRAINT ck_stock_document_lines_quantity CHECK (quantity_milli BETWEEN 1 AND 100000000000000),
  CONSTRAINT ck_stock_document_lines_amount CHECK (amount_vnd IS NULL OR amount_vnd <= 1000000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE stock_counts (
  id                        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id           BIGINT UNSIGNED NOT NULL,
  venue_id                  BIGINT UNSIGNED NOT NULL,
  business_date             DATE NOT NULL,
  counted_at                DATETIME(3) NOT NULL,
  note                      VARCHAR(200) NULL,
  counted_by_user_id        BIGINT UNSIGNED NOT NULL,
  counted_by_membership_id  BIGINT UNSIGNED NOT NULL,
  voided_at                 DATETIME(3) NULL,
  voided_by_user_id         BIGINT UNSIGNED NULL,
  void_reason               VARCHAR(200) NULL,
  version                   INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_counts_venue_id (venue_id, id),
  KEY ix_stock_counts_list (organization_id, venue_id, counted_at),
  CONSTRAINT fk_stock_counts_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT fk_stock_counts_user FOREIGN KEY (counted_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_stock_counts_membership FOREIGN KEY (counted_by_membership_id) REFERENCES memberships (id),
  CONSTRAINT fk_stock_counts_voided_by FOREIGN KEY (voided_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_stock_counts_void CHECK (
    (voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason IS NULL)
    OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND void_reason IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE stock_count_lines (
  id                       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id                 BIGINT UNSIGNED NOT NULL,
  count_id                 BIGINT UNSIGNED NOT NULL,
  item_id                  BIGINT UNSIGNED NOT NULL,
  full_units               INT UNSIGNED NOT NULL,
  open_tenths              TINYINT UNSIGNED NOT NULL DEFAULT 0,
  quantity_milli           BIGINT UNSIGNED NOT NULL,
  -- Chụp lại lúc Admin bấm "Đã xem". Số lệch đang hiện luôn được tính lại, nên giữ con số người duyệt đã nhìn thấy.
  reviewed_at              DATETIME(3) NULL,
  reviewed_by_user_id      BIGINT UNSIGNED NULL,
  reviewed_variance_milli  BIGINT NULL,
  review_note              VARCHAR(200) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_count_lines_item (count_id, item_id),
  KEY ix_stock_count_lines_item (venue_id, item_id, count_id),
  CONSTRAINT fk_stock_count_lines_count FOREIGN KEY (venue_id, count_id) REFERENCES stock_counts (venue_id, id),
  CONSTRAINT fk_stock_count_lines_item FOREIGN KEY (venue_id, item_id) REFERENCES stock_items (venue_id, id),
  CONSTRAINT fk_stock_count_lines_reviewer FOREIGN KEY (reviewed_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_stock_count_lines_tenths CHECK (open_tenths <= 9),
  CONSTRAINT ck_stock_count_lines_quantity CHECK (quantity_milli <= 100000000000000),
  CONSTRAINT ck_stock_count_lines_review CHECK ((reviewed_at IS NULL) = (reviewed_by_user_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO roles (code, name, is_system) VALUES ('WAREHOUSE', 'Thủ kho', 1);

INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('stock.read', 'Xem mặt hàng, phiếu và lần đếm của kho', 0),
  ('stock.write', 'Lập phiếu nhập, hao, xuất và gửi lần đếm', 0),
  ('stock.item.manage', 'Thêm, sửa, ẩn mặt hàng trong kho', 0),
  ('stock.variance.read', 'Xem tồn ước tính và số lệch của kho', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p
  ON p.code IN ('stock.read', 'stock.write', 'stock.item.manage')
WHERE r.code IN ('WAREHOUSE', 'OWNER', 'ADMIN');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'stock.variance.read'
WHERE r.code IN ('OWNER', 'ADMIN');

ALTER TABLE auth_sessions
  DROP CHECK ck_auth_sessions_portal,
  ADD CONSTRAINT ck_auth_sessions_portal CHECK (portal IS NULL OR portal IN
    ('admin','receptionist','customer-care','cashier','waiter','preparation','warehouse'));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
