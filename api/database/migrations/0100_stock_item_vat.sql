-- migrate:up transaction:false
-- Q25, Q54 (PO trả lời 25/12/2026): mức VAT khai ở Kho, mỗi mặt hàng một mức.
--
-- Migration này CHỈ thêm chỗ khai. Không quán nào bị đổi mức VAT, không món nào được điền sẵn, và bill vẫn tính theo
-- `venues.vat_rate_basis_points` như trước: phần đọc các mức này lúc xuất bill làm sau, có công tắc riêng.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Điểm cơ bản, 800 = 8%. NULL = theo mức chung của quán. Khoảng 8% đến 10% mà PO chốt do API kiểm
-- (`api/src/modules/inventory/vat-rate.ts`); ở đây chỉ chặn số vô lý, để đổi khoảng không cần migration mới.
ALTER TABLE stock_items
  ADD COLUMN vat_rate_basis_points SMALLINT UNSIGNED NULL AFTER min_quantity_milli,
  ADD CONSTRAINT ck_stock_items_vat CHECK (vat_rate_basis_points IS NULL OR vat_rate_basis_points <= 2000);

-- Một biến thể món bán lấy VAT từ đâu: từ một mặt hàng trong kho (chai, lon bán nguyên) HOẶC từ mức khai riêng (cocktail,
-- món nhiều nguyên liệu). Cả hai trống = đã bỏ khai, theo mức chung; giữ lại dòng để `version` không quay về 1.
CREATE TABLE menu_variant_vat (
  venue_id               BIGINT UNSIGNED NOT NULL,
  variant_id             BIGINT UNSIGNED NOT NULL,
  stock_item_id          BIGINT UNSIGNED NULL,
  vat_rate_basis_points  SMALLINT UNSIGNED NULL,
  version                INT UNSIGNED NOT NULL DEFAULT 1,
  updated_by_user_id     BIGINT UNSIGNED NOT NULL,
  updated_at             DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id, variant_id),
  KEY ix_menu_variant_vat_item (venue_id, stock_item_id),
  KEY ix_menu_variant_vat_user (updated_by_user_id),
  -- Khoá ngoại kèm quán: món của quán này không trỏ được sang kho của quán khác.
  CONSTRAINT fk_menu_variant_vat_variant FOREIGN KEY (venue_id, variant_id)
    REFERENCES menu_item_variants (venue_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_menu_variant_vat_item FOREIGN KEY (venue_id, stock_item_id) REFERENCES stock_items (venue_id, id),
  CONSTRAINT fk_menu_variant_vat_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id),
  CONSTRAINT ck_menu_variant_vat_source CHECK (stock_item_id IS NULL OR vat_rate_basis_points IS NULL),
  CONSTRAINT ck_menu_variant_vat_rate CHECK (vat_rate_basis_points IS NULL OR vat_rate_basis_points <= 2000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Tách khỏi `stock.item.manage`: thủ kho sửa mặt hàng hằng ngày nhưng không tự đổi mức thuế.
INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('stock.vat.manage', 'Khai mức VAT cho hàng trong kho và món bán', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'stock.vat.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
