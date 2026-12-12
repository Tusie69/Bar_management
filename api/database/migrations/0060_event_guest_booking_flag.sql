-- migrate:up transaction:false
-- Yêu cầu 12/12/2026: Khách sự kiện — khách được áp dụng sự kiện. Lễ tân chọn khi đặt bàn,
-- cờ trên booking như ⭐ Sếp đặt, 💎 Khách cổ đông và 📌 Chỉ định. Chỉ gắn với lượt đặt bàn
-- đó, không lưu vào hồ sơ khách (giống 🎂 Sinh nhật).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE reservations
  ADD COLUMN is_event_guest TINYINT(1) NOT NULL DEFAULT 0 AFTER is_shareholder,
  ADD CONSTRAINT ck_reservations_event_guest CHECK (is_event_guest IN (0,1));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
