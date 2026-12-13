/**
 * 13/12/2026 — sơ đồ cụm bàn theo từng ngày (docs/superpowers/specs/2026-12-13-day-scoped-table-clusters-design.md).
 *
 * SQL: cụm `g` có hiện trên sơ đồ ngày `?` không. Ngày đã có sơ đồ riêng (table_group_day_plans) thì chỉ các cụm
 * của ngày đó; chưa có thì các cụm mặc định. Hai tham số `?`, cùng là ngày kinh doanh cần xét.
 *
 * Tách riêng khỏi table-layout-group.repository để sơ đồ, xuất text và đếm lượt dùng được mà không vòng import.
 */
export function layoutGroupOnDate(g: string): string {
  return `(${g}.origin = 'LAYOUT' AND ${g}.dissolved_at IS NULL AND (
    ${g}.day_business_date = ?
    OR (${g}.day_business_date IS NULL AND NOT EXISTS (
      SELECT 1 FROM table_group_day_plans AS gdp
      WHERE gdp.venue_id = ${g}.venue_id AND gdp.business_date = ?))))`
}
