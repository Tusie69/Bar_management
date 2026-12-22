-- migrate:up transaction:false
-- Yêu cầu 22/12/2026 — bàn to B10 của MID9 nổi bật trên sơ đồ (icon cái bàn, mã đậm) và trong text Zalo (`🍾 B10 (BÀN TO)`).
--
--   Khoá `venue_settings` 'highlight_tables' là mảng JSON mã bàn nổi bật; thiếu khoá = quán không có bàn nổi bật.
--   Chỉ ghi cho cơ sở 11 khi nó tồn tại với mã MID9 (cơ sở dev/test chưa provisioning thì bỏ qua);
--   quán mới ghi khoá này qua provisioning (`highlightTables` trong file sơ đồ).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`)
SELECT v.organization_id, v.id, 'highlight_tables', CAST('["B10"]' AS JSON)
FROM venues AS v
WHERE v.id = 11 AND v.code = 'MID9'
ON DUPLICATE KEY UPDATE `value` = VALUES(`value`);

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
