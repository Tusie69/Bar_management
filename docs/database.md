# Thiết kế cơ sở dữ liệu prototype 21GAM

> Trạng thái: đây là schema prototype Sprint 0 đã có trước khi nhận tài liệu “Danh mục bảng & Hướng dẫn cài đặt MySQL 9.7.2”. Nó chưa phải schema GAM-APP Database v1.2 gồm 26 bảng. Không triển khai schema này lên database dev chính thức.

## Nguyên tắc

Database mục tiêu dùng MySQL 9.7.2 LTS và InnoDB. Docker chỉ là một cách chạy MySQL; API kết nối bằng các biến `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`. Không dùng XAMPP/MariaDB cho schema chính thức vì khác engine và hành vi constraint/collation.

Ngày nghiệp vụ khác ngày dương lịch: ca bắt đầu 17:00 và kết thúc 05:00 hôm sau. Mọi booking và trạng thái bàn đều mang `business_date`.

## Hai trục trạng thái

`bookings.status` mô tả hành trình của khách:

```text
PENDING_ASSIGNMENT → RESERVED → CONTACTED → LATE → NO_SHOW
                                      ↘ SEATED → COMPLETED
Mọi trạng thái phù hợp có thể chuyển sang CANCELLED bằng thao tác thủ công.
```

`table_daily_states.state` chỉ mô tả tài nguyên bàn:

```text
AVAILABLE → RESERVED → IN_USE → AVAILABLE
AVAILABLE → IN_USE → AVAILABLE
```

`is_backup` là cờ Bàn sơ cua. Cờ này chỉ được bật khi bàn đang `AVAILABLE`.

## Các nhóm bảng

- Tài khoản: `roles`, `users`.
- Sơ đồ: `areas`, `tables`, `table_combinations`, `table_combination_members`.
- Khách và booking: `customers`, `bookings`, `booking_tables`.
- Trạng thái theo ca: `table_daily_states`, `booking_status_history`, `table_state_history`.
- Nghiệp vụ mở rộng đã yêu cầu: `waiting_list_entries`, `action_logs`, `business_settings`.

## Vì sao không lưu trạng thái ngay trong `tables`

Một bàn có trạng thái khác nhau theo từng ngày nghiệp vụ. Nếu lưu `status` trực tiếp trong `tables`, khi chuyển ngày sẽ mất lịch sử hoặc phải reset toàn bộ bàn. Khóa chính `(business_date, table_id)` của `table_daily_states` giải quyết việc này và cho phép xem trước booking của ngày tương lai.

## Ghép bàn

Một booking liên kết nhiều bàn thông qua `booking_tables`. Các tổ hợp thường dùng như `A6 + A7` và `B11 + B12` được lưu riêng để giao diện gợi ý, nhưng booking vẫn tham chiếu từng bàn vật lý. Cách này giúp kiểm tra xung đột chính xác và không cần tạo mã bàn giả cho mỗi tổ hợp.

## Bảo mật số điện thoại

Database tách `phone_encrypted` và `phone_last3`. Lễ tân chỉ tìm/xem ba số cuối; API Admin mới được giải mã số đầy đủ. Khóa mã hóa không được lưu trong database hoặc commit vào Git.

## Undo và Redo

`action_logs` lưu thiết bị, người thao tác, dữ liệu trước/sau và thời điểm hoàn tác. Mỗi thiết bị chỉ hoàn tác thao tác do chính nó tạo, lần lượt từ thao tác mới nhất, tối đa 20 bước liên tiếp (15/12/2026). Index `ix_oplog_session` (migration 0064) phục vụ việc đọc nhật ký theo phiên đăng nhập.

## Chạy migration

```powershell
pnpm --filter @21gam/api db:migrate
```

Migration được chạy theo thứ tự tên file và ghi nhận trong bảng `schema_migrations`. Không sửa migration đã chạy; thay đổi schema bằng migration mới.

### Khi chain bị chặn: `Migration đã bị thay đổi sau khi chạy`

`db:migrate` dừng ở migration đầu tiên có checksum khác lúc chạy, và không nói còn bao nhiêu file chưa chạy. Xem toàn cảnh trước khi quyết định:

```powershell
pnpm --filter @21gam/api db:migrate:status
```

Lệnh này chỉ đọc. Nó in số migration đã chạy, danh sách còn chờ, và mọi file lệch checksum kèm cả hai giá trị. Khác kiểu xuống dòng (CRLF/LF) không bị coi là lệch, giống hệt `db:migrate`.

Nguyên nhân thường gặp: ai đó chạy một bản nháp của migration trên máy mình, rồi sửa file trước khi commit. Database giữ checksum của bản nháp.

Hai cách xử lý, theo thứ tự ưu tiên:

1. **Dựng lại database.** Đúng cho mọi database dùng một lần — integration test, máy dev: `DROP DATABASE`, tạo lại, rồi `db:migrate`. Không có bước nào phải tin vào phán đoán của con người.
2. **Ghi lại checksum**, chỉ khi database có dữ liệu không dựng lại được. Trước khi chạy, phải tự xác nhận schema thật đã khớp với nội dung file hiện tại:

```powershell
pnpm --filter @21gam/api db:migrate:status -- --repair=0031_x.sql --reason="chay ban nhap trước khi commit"
```

`--repair` KHÔNG chạy một câu SQL nào; nó chỉ cập nhật một dòng trong `schema_migrations`, và bắt buộc có `--reason`. Nếu schema thật sự khác file, sửa checksum là giấu đi sự khác nhau đó — lúc đó phải viết một migration mới để đưa schema về đúng, không phải repair.

Không bao giờ áp dụng một migration bằng script riêng rồi tự chèn dòng vào `schema_migrations`: cách đó bỏ qua thứ tự chạy và không để lại dấu vết nào cho người sau.

### Khi `0076_social_table.sql` dừng giữa chừng

File này có ba `ALTER`, MySQL lưu từng câu ngay khi xong, còn `schema_migrations` chỉ ghi khi cả file xong. Chạy lại sau khi dừng giữa chừng sẽ báo `Duplicate column name 'shared_table'` (hoặc `'social_no'`). Không sửa file, không tự ghi `schema_migrations`. Giữ API bản mới tắt, bỏ phần đã chạy rồi chạy lại `db:migrate`; lúc này chưa có nhóm Social nào nên không mất dữ liệu.

1. Xem câu nào đã xong: `SHOW COLUMNS FROM table_allocations LIKE 'shared_table'` và `SHOW COLUMNS FROM visits LIKE 'social_no'`. `ALTER` đầu tiên (`dining_tables`) chạy lại được, không cần bỏ.
2. Có `visits.social_no` thì chạy:

```sql
ALTER TABLE visits DROP KEY uq_visits_social_no, DROP COLUMN social_no;
```

3. Có `table_allocations.shared_table` thì chạy (dựng lại bảng, chặn ghi vài giây):

```sql
ALTER TABLE table_allocations
  DROP CHECK ck_alloc_shared,
  MODIFY COLUMN active_usage_table_key BIGINT UNSIGNED
    AS (IF(kind = 'USAGE' AND released_at IS NULL, table_id, NULL)) STORED,
  MODIFY COLUMN open_claim_table_key BIGINT UNSIGNED
    AS (IF(released_at IS NULL AND planned_until IS NULL, table_id, NULL)) STORED,
  DROP COLUMN shared_table;
```

4. Chạy lại `db:migrate`.


### Khi `0103_visit_bill_request.sql` dừng giữa chừng

File này có ba `ALTER` trên `visits`, chỉ thêm hai cột cho phép trống, nên bản API cũ vẫn chạy được. Dừng giữa chừng rồi chạy lại sẽ báo `Duplicate column name 'bill_requested_at'`. Không sửa file, không tự ghi `schema_migrations`. Bỏ phần đã chạy rồi chạy lại `db:migrate`; mất tối đa là các lần báo tính tiền đang chờ.

1. Xem phần nào đã xong: `SHOW CREATE TABLE visits`.
2. Có `fk_visits_bill_requested_by` thì `ALTER TABLE visits DROP FOREIGN KEY fk_visits_bill_requested_by, DROP KEY fk_visits_bill_requested_by;`
3. Có `ck_visits_bill_request` thì `ALTER TABLE visits DROP CHECK ck_visits_bill_request;`
4. Có hai cột thì `ALTER TABLE visits DROP COLUMN bill_requested_at, DROP COLUMN bill_requested_by_user_id;`

### Khi `0105_guest_asian_countries.sql` dừng giữa chừng

File có ba `ALTER`, lần lượt trên `reservations`, `visits`, `waitlist_entries`, mỗi bảng thêm bốn cột cho phép trống, nên bản API cũ vẫn chạy được. Dừng giữa chừng rồi chạy lại sẽ báo `Duplicate column name 'guests_chinese'`. Không sửa file, không tự ghi `schema_migrations`.

1. Xem bảng nào đã có cột `guests_chinese`: `SHOW COLUMNS FROM reservations LIKE 'guests_%'`, làm tương tự với `visits` và `waitlist_entries`.
2. Bảng nào đã có thì `ALTER TABLE <bảng> DROP COLUMN guests_chinese, DROP COLUMN guests_indian, DROP COLUMN guests_japanese, DROP COLUMN guests_korean;` Chỉ làm khi bản API mới chưa chạy, lúc đó bốn cột còn trống.
3. Chạy lại `db:migrate`.

## Quốc tịch khách (migration 0073 và 0105)

- `reservations`, `visits`, `waitlist_entries` có `guests_local`, `guests_russian`, `guests_european`, `guests_asian`, `guests_foreign_unknown`: cả năm NULL là chưa phân loại. `guests_asian` là TỔNG khách Á.
- Từ 0105 thêm `guests_chinese`, `guests_indian`, `guests_japanese`, `guests_korean`. Á khác = `guests_asian` trừ bốn số. Cả bốn NULL là chưa tách nước.
- Không có CHECK ràng bốn cột với `guests_asian`, để lùi code được: bản cũ sửa `guests_asian` mà không biết cột mới. Tổng kiểm ở `modules/visits/guest-mix.ts`; đọc thấy tổng chi tiết lớn hơn `guests_asian` thì coi là chưa tách.
- Từ 27/12/2026 lượt chỉ có tên để `customer_id` NULL và tên ở `contact_name`. Hồ sơ chỉ có tên đã tạo trước đó giữ nguyên.

## Leader duyệt đơn (migration 0107)

Chỉ thêm bảng, thêm cột cho phép NULL và nới CHECK, nên bản code cũ chạy được trên database mới.

- `service_teams`, `service_team_members`: nhóm, leader, thành viên. Một người ở một nhóm.
- `service_zone_weeks`: chỉ lưu tuần quản lý sửa tay. Tuần không có dòng thì tính bằng cách xoay từ tuần gần nhất đã lưu.
- `service_zone_covers`: người giữ khu thay trong một ngày kinh doanh. `service_table_assignments`: ai phụ trách bàn nào trong ngày.
- `pending_orders`, `pending_order_lines`: đơn chờ leader. Tách khỏi `sales_orders` để bill, kho, phiếu và báo cáo không thể đọc nhầm món chưa duyệt.
- `sales_orders.approval_kind`: `LEADER` là có người thứ hai duyệt, `SELF` là leader hoặc quản lý tự lên, NULL là đơn lên lúc tắt.
- `sales_order_cancellations.return_kind`: món trả đang ra sao. NULL là hủy món theo luật cũ.

## Gộp và tách bill (migration 0109)

Chỉ thêm cột có mặc định và thêm bảng, nên bản code cũ chạy được trên database mới.

- `bills.is_split`, `split_from_bill_id`, `split_note`: phần khách trả trước. Phần còn lại là bill thường.
- `bill_merges`: tờ chung, bàn đứng ra trả (`payer_visit_id`) và nhóm thu sau khi đã thu (`collection_group_id`).
- `bill_merge_members`: bill nào vào nhóm lúc nào, ai gộp. Rời nhóm thì ghi `removed_at`; khoá duy nhất trên `active_slot` giữ mỗi bill chỉ ở một nhóm.

## Hoàn tiền từng món (migration 0110)

Chỉ thêm bảng và nới một ràng buộc. Bản code cũ vẫn chạy, nhưng không biết trừ tiền hoàn: lùi code sau khi đã có lần hoàn thì báo cáo và huỷ bill tính dư phần đó.

- `bill_refunds`: một lần hoàn trên một bill: số tiền tách theo món, VAT và làm tròn, cách hoàn, ca đang chạy (`business_date`), két đang mở, người hoàn, lý do.
- `bill_refund_lines`: món nào của bill, dòng đơn nào, mấy phần, món đang ra sao, và yêu cầu trả đồ đi kèm.
- `bill_voids` cho phép hoàn 0đ: bill trong lần thu chung có thể đã được hoàn hết từ trước.

`bill_line_sources.quantity` vẫn là số lúc xuất bill. Muốn biết món còn nằm trên bill bao nhiêu thì dùng `billedQuantitySql`; muốn doanh thu thì dùng `netBillSql` hoặc `netCapturedSql` (`api/src/modules/bills/refund-sql.ts`), đừng cộng thẳng `bills.total_vnd`.

## In phiếu Bar/Bếp (migration 0111)

- `print_agents`: mỗi dòng là một máy tính ở quán chạy chương trình in. Chỉ lưu bản băm của mã; mã thật hiện một lần lúc tạo.
- `station_printers`: máy in của Bar và Bếp. `enabled_at` là lúc bật gần nhất, phiếu tạo trước đó không bao giờ tự in. Không có dòng nào thì quán chạy như trước.
- `preparation_print_outbox`: thêm loại `PRINT_CANCEL` (phiếu HUỶ) và `PRINT_TEST` (in thử), cột giữ việc `lease_id`, `lease_until`, và `print_count` là số lần giấy đã hoặc có thể đã ra. `revised` là số lượng đã đổi sau khi giấy ra. Trạng thái `SKIPPED` là tới lúc in thì không còn món nào, hoặc quầy đã làm xong theo màn hình.

## Bảng lưu trữ của "Xóa hẳn" (migration 0084)

"Xóa hẳn" gỡ lượt nhập nhầm khỏi các bảng vận hành, nên mọi màn và mọi con số như chưa từng nhập. Trong cùng transaction, nguyên từng dòng được chép sang hai bảng lưu trữ. Từ 25/12/2026 (Q42) trang Nhật ký đọc được chúng:

- `purged_entries`: mỗi lần xóa một dòng: `purged_by_user_id`, `purged_at` (UTC), quán, `reservation_id`, `visit_id`, `business_date`, `table_codes`.
- `purged_entry_rows`: từng dòng gốc: `source_table`, `source_id`, `row_data` (JSON theo tên cột). Cột nhị phân ghi hex, nên `phone_ciphertext` và `phone_hmac` vẫn mã hóa như bảng gốc.

Chỉ `operations/purged-entry.repository.ts` được đọc hai bảng này; `api/test/entry-purge.mysql.test.ts` chặn mọi nơi khác. Hồ sơ khách bị gỡ theo cũng nằm ở đây. Các lượt xóa hẳn trước khi có 0084 đã mất thật, không khôi phục được. Tra một quán:

```sql
SELECT p.purged_at, u.display_name AS nguoi_xoa, p.table_codes, r.row_data->>'$.contact_name' AS ten_khach,
       r.row_data->>'$.party_size' AS so_khach, r.row_data->>'$.expected_at' AS gio_den_utc
FROM purged_entries p
JOIN users u ON u.id = p.purged_by_user_id
JOIN purged_entry_rows r ON r.purge_id = p.id AND r.source_table = 'reservations'
WHERE p.organization_id = ? AND p.venue_id = ?
ORDER BY p.purged_at DESC;
```

Lượt walk-in không có booking thì đọc `source_table = 'visits'`.
