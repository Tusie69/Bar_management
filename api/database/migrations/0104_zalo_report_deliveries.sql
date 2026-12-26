-- migrate:up transaction:false
-- Sổ gửi báo cáo cuối ca vào nhóm Zalo: mỗi quán, mỗi ngày kinh doanh một dòng, để hai lần chạy không gửi hai tin.
-- Không lưu nội dung tin, mã nhóm hay Bot Token. Thiết kế: docs/superpowers/specs/2026-12-26-bao-cao-zalo-design.md
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- RETRY: chưa gửi hoặc Zalo chắc chắn chưa nhận, còn được thử. SENDING: một tiến trình đang gửi. SENT: đã gửi.
-- UNKNOWN: không rõ Zalo đã nhận chưa. FAILED: Zalo từ chối, cần người xử lý.
-- `is_resend`: đã có lần gửi không rõ kết quả, tin sau mang nhãn "(Gửi lại)" và chỉ được một lần như vậy.
CREATE TABLE zalo_report_deliveries (
  venue_id         BIGINT UNSIGNED NOT NULL,
  business_date    DATE NOT NULL,
  organization_id  BIGINT UNSIGNED NOT NULL,
  status           VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'RETRY',
  attempts         INT UNSIGNED NOT NULL DEFAULT 0,
  is_resend        TINYINT(1) NOT NULL DEFAULT 0,
  last_code        VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
  last_attempt_at  DATETIME(3) NULL,
  sent_at          DATETIME(3) NULL,
  PRIMARY KEY (venue_id, business_date),
  KEY fx_zalo_report_deliveries_venue (organization_id, venue_id),
  CONSTRAINT fk_zalo_report_deliveries_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id),
  CONSTRAINT ck_zalo_report_deliveries_status CHECK (status IN ('RETRY','SENDING','SENT','UNKNOWN','FAILED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
