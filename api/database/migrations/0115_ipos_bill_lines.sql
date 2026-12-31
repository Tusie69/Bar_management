-- 0115 - Món của từng bill iPOS, cho phần Món đã bán của trang Báo cáo.
-- Không giữ ghi chú, tên nhân viên hay thông tin khách. Không có khoá ngoại tới ipos_bills vì gỡ lần nhập có xoá bill:
-- báo cáo luôn JOIN ipos_bills theo cả mã lẫn tổng tiền, nên bill đã gỡ hoặc đã đổi tiền ở lần nhập D07 sau thì món cũ tự hết được tính.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE ipos_bill_lines (
  venue_id          BIGINT UNSIGNED NOT NULL,
  bill_code         VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  line_no           SMALLINT UNSIGNED NOT NULL,
  organization_id   BIGINT UNSIGNED NOT NULL,
  -- Tổng bill lúc lưu món.
  bill_total_vnd    BIGINT UNSIGNED NOT NULL,
  -- Trống khi nguồn là file chi tiết: file đó không có mã món.
  item_code         VARCHAR(64) NOT NULL,
  item_name         VARCHAR(160) NOT NULL,
  group_name        VARCHAR(120) NULL,
  unit              VARCHAR(40) NULL,
  quantity          INT UNSIGNED NOT NULL,
  unit_price_vnd    BIGINT UNSIGNED NOT NULL,
  -- Đã trừ giảm giá riêng của món, chưa trừ giảm giá cả bill.
  amount_vnd        BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (venue_id, bill_code, line_no),
  KEY fx_ipos_bill_lines_venue (organization_id, venue_id),
  CONSTRAINT fk_ipos_bill_lines_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
