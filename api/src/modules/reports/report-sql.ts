/**
 * Bàn đang ngồi; lượt đã đóng thì là các bàn từng ngồi. Cùng luật với `readSeating` của bill.
 *
 * Mã bàn là cột ASCII. MySQL 8.0 và 8.4 (máy chủ chạy 8.0) báo lỗi 1267 khi ghép nó với chữ có dấu, nên đổi sang utf8mb4 ở đây.
 */
export function tableCodesSql(visit: string): string {
  return `(SELECT CONVERT(GROUP_CONCAT(DISTINCT dt.code ORDER BY dt.code SEPARATOR ',') USING utf8mb4)
     FROM table_allocations AS ta
     JOIN dining_tables AS dt ON dt.venue_id = ta.venue_id AND dt.id = ta.table_id
     WHERE ta.venue_id = ${visit}.venue_id AND ta.visit_id = ${visit}.id AND ta.kind = 'USAGE'
       AND (ta.released_at IS NULL OR NOT EXISTS (SELECT 1 FROM table_allocations AS open_ta
         WHERE open_ta.venue_id = ta.venue_id AND open_ta.visit_id = ta.visit_id
           AND open_ta.kind = 'USAGE' AND open_ta.released_at IS NULL)))`
}
