-- migrate:up transaction:false
-- Hai mã món iPOS của MID9 từng dùng cho hai món khác nhau: nước suối đổi từ Premium Lavie sang Satori Water, và món bò
-- Black Angus với Wagyu Flank. Báo cáo Món đã bán tách các mã này theo tên. Chỉ MID9: ở Blank cùng mã vẫn là một món.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE venue_settings AS s JOIN venues AS v ON v.id = s.venue_id
SET s.`value` = JSON_SET(s.`value`, '$.reusedItemCodes', JSON_ARRAY('T2.SOFTDRINK05', 'T1.BIGGERPLATE01'))
WHERE v.code = 'MID9' AND s.`key` = 'ipos';

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
