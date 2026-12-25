-- migrate:up transaction:false
-- Việc 505, đợt 2 — công thức món và trừ hàng đã bán khi tính tồn.
--
-- Không có bảng "đã trừ bao nhiêu": số đã dùng luôn được tính lại từ đơn đã gửi nhân công thức
-- (`api/src/modules/inventory/sales-usage.ts`). Kho vẫn không ghi gì vào bảng của đơn, phiếu chế biến hay bill.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Chỉ thêm, không sửa, không xóa. Đơn gửi lúc T dùng công thức có `effective_from` mới nhất mà <= T; hai dòng cùng
-- `effective_from` thì dòng `id` lớn hơn là bản sửa của dòng trước. Công thức không có dòng nào nghĩa là "món này không
-- dùng hàng trong kho", khác với món chưa khai.
CREATE TABLE stock_recipes (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  venue_id            BIGINT UNSIGNED NOT NULL,
  variant_id          BIGINT UNSIGNED NOT NULL,
  effective_from      DATETIME(3) NOT NULL,
  created_by_user_id  BIGINT UNSIGNED NOT NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_recipes_venue_id (venue_id, id),
  KEY ix_stock_recipes_lookup (venue_id, variant_id, effective_from, id),
  -- Khoá ngoại kèm quán: món của quán này không dùng được hàng của quán khác.
  CONSTRAINT fk_stock_recipes_variant FOREIGN KEY (venue_id, variant_id) REFERENCES menu_item_variants (venue_id, id),
  CONSTRAINT fk_stock_recipes_user FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE stock_recipe_lines (
  venue_id        BIGINT UNSIGNED NOT NULL,
  recipe_id       BIGINT UNSIGNED NOT NULL,
  item_id         BIGINT UNSIGNED NOT NULL,
  -- Phần nghìn đơn vị gốc cho MỘT phần bán ra (45 ml = 45000).
  quantity_milli  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (recipe_id, item_id),
  KEY ix_stock_recipe_lines_item (venue_id, item_id),
  CONSTRAINT fk_stock_recipe_lines_recipe FOREIGN KEY (venue_id, recipe_id) REFERENCES stock_recipes (venue_id, id),
  CONSTRAINT fk_stock_recipe_lines_item FOREIGN KEY (venue_id, item_id) REFERENCES stock_items (venue_id, id),
  CONSTRAINT ck_stock_recipe_lines_quantity CHECK (quantity_milli BETWEEN 1 AND 1000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Không có dòng hoặc `sales_from` NULL = chưa trừ hàng đã bán. Là một MỐC chứ không phải công tắc bật/tắt: quán chuyển từ
-- phần mềm khác sang thì các lần đếm trước mốc này không bị coi là thiếu hàng.
CREATE TABLE stock_venue_settings (
  venue_id            BIGINT UNSIGNED NOT NULL,
  sales_from          DATETIME(3) NULL,
  version             INT UNSIGNED NOT NULL DEFAULT 1,
  updated_by_user_id  BIGINT UNSIGNED NOT NULL,
  updated_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (venue_id),
  CONSTRAINT fk_stock_venue_settings_venue FOREIGN KEY (venue_id) REFERENCES venues (id),
  CONSTRAINT fk_stock_venue_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO permissions (code, description, is_sensitive) VALUES
  ('stock.recipe.manage', 'Khai công thức món và bật trừ hàng đã bán', 1);

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles AS r JOIN permissions AS p ON p.code = 'stock.recipe.manage'
WHERE r.code IN ('OWNER', 'ADMIN');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
