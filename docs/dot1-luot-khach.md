# Đợt 1 · Lượt khách, bàn và Khách đứng

Nhánh `codex/dot1-luot-khach` từ `a1852a3`. Mã 002, phần Social của 001 và mã 110. Dữ liệu dưới đây hoàn toàn giả lập. Không cần thông tin quán thật.

## Ghép với Phục vụ

Đọc `GET /api/v1/tables/service?date=2030-10-24` bằng phiên của quán. Lễ tân dùng `GET /api/v1/tables?date=2030-10-24`. Các đoạn JSON chỉ trích trường cần chọn lượt.

```json
{
  "tables": [
    {"tableId": 101, "tableCode": "A1", "claim": {"visitId": 701, "partySize": 3}},
    {"tableId": 102, "tableCode": "A2", "claim": null}
  ],
  "social": {
    "tableId": 199, "groupCount": 2, "guestCount": 6,
    "groups": [
      {"visitId": 702, "version": 1, "socialNo": 1, "label": "Nhóm A", "partySize": 4, "payment": "OPEN"},
      {"visitId": 703, "version": 1, "socialNo": 2, "label": "Khách lẻ #2", "partySize": 2, "payment": "NONE"}
    ]
  }
}
```

- Chọn bàn thường theo `tables[].claim.visitId`. Chọn nhóm theo `social.groups[].visitId`. Mọi đơn dùng đúng `visitId`. Bàn 199 dùng chung, `socialNo` đánh lại theo ngày và tên có thể trùng.
- Chỉ MID9 được bật bằng `PUT /api/v1/settings/social` với `{"enabled":true}`. Khi tắt hoặc ngoài MID9, `social` là `null`. Blank dùng ba bàn vật lý DUNG1–DUNG3. Nguồn booking SOCIAL vẫn độc lập.
- Tạo nhóm bằng `POST /api/v1/social/groups` với `{"guestName":"Nhóm A","partySize":4}`. Mỗi lần tạo mới dùng một Idempotency-Key khác nhau, gửi lại cùng yêu cầu thì giữ khóa. API trả `visitId`. Dùng CSRF như các lệnh ghi hiện có.
- Đưa nhóm A sang bàn A2 bằng `POST /api/v1/visits/702/move` với `{"version":1,"tableIds":[102]}`. Tải lại sơ đồ và phiên bản. Không tạo lượt thay thế.

```json
{
  "tables": [
    {"tableId": 101, "tableCode": "A1", "claim": {"visitId": 701, "partySize": 3}},
    {"tableId": 102, "tableCode": "A2", "claim": {"visitId": 702, "partySize": 4}}
  ],
  "social": {
    "tableId": 199, "groupCount": 1, "guestCount": 2,
    "groups": [{"visitId": 703, "socialNo": 2, "label": "Khách lẻ #2", "partySize": 2, "payment": "NONE"}]
  }
}
```

## Thu ngân và đối soát

`payment` bằng `NONE` khi không còn món tính tiền và chưa có bill đã thu, `OPEN` khi còn món chưa lên bill hoặc bill chưa thu, `PAID` khi đã thu hết và có bill đã thu. Khi chuyển sang bàn thật, tra theo cùng `visitId`. Cờ `visits.social_no` lưu nguồn gốc, không đủ để xác định nhóm đang đứng. Phân biệt bằng allocation chưa giải phóng có `shared_table = 1`.

- Khi còn khoản mở, đóng tay trả 409 với `SOCIAL_GROUP_UNPAID` cho lượt xuất phát từ Khách đứng hoặc `VISIT_UNPAID` cho bàn thường. Cắt ca bỏ qua lượt đó, giữ bàn và ngày gốc. Không ghi thanh toán tự động.
- Agent 3 đọc `GET /api/v1/bills/session/702` hoặc `GET /api/v1/bills?businessDate=2030-10-24`. Danh sách lọc đúng ngày gốc, mở ngày 25 sẽ không tự thấy khoản ngày 24. Cần ghép hiển thị khoản tồn qua ngày ở Thu ngân và báo cáo. Khi nhiều nhóm cùng số thứ tự qua đêm, dùng mã lượt để phân biệt.
- Agent 4 kiểm `items[].visitId`, `orderCount`, `unpaidBillCount`, `dueTotalVnd`. Truy `visits.id` qua `sales_orders.visit_id`, `bills.visit_id` và `bill_payments.bill_id` trong cùng tổ chức và quán. Không cộng lặp tiền khi một lượt có nhiều đơn và nhiều bill.
- Tái hiện bằng ca 05:00 trong `api/test/social.mysql.test.ts`. Hai lần quét liên tiếp giữ hai lượt chưa thu, một lượt có hai đơn SERVING, một lượt đã chuyển bàn có bill AWAITING_PAYMENT. Chỉ nhóm trống đóng ở lần đầu, không có dòng thu tiền. Ca 30 lượt kiểm tổng 60 khách, còn 28 nhóm đứng sau khi một nhóm về và một nhóm sang bàn. Tổng khách trong ca vẫn 60, chỉ một bàn thật.

## Migration và kiểm thử

Chạy `0080_customers_per_venue.sql` sau 0079, trước API mới. Kiểm lại số thứ tự khi tích hợp. Dừng ghi trong lúc chuyển schema. Các lệnh tạo khách phải ghi cả `organization_id` và `venue_id`. Khóa duy nhất mới gồm hai trường này và `phone_hmac`.

Migration suy quán từ lượt, đặt bàn, danh sách chờ và liên kết cổ đông. Hồ sơ chưa có liên kết chỉ tự gán khi tổ chức có đúng một quán. Nếu một hồ sơ liên quan nhiều quán hoặc thiếu căn cứ, ràng buộc `ck_customer_venue_unambiguous` chặn trước ALTER. Cần đối chiếu và tách hồ sơ cũ trước khi chạy lại. Không chạy ngược khóa SĐT cũ khi đã có hai quán dùng chung số.

Dùng Node 24, pnpm 11.25.0 và MySQL thử biệt lập. Với `RUN_MYSQL_INTEGRATION=1`, dùng `gam21_platform_it_test` cho danh bạ, cách ly và Social. Bộ `manual-no-show.mysql` dùng riêng `RUN_MANUAL_NO_SHOW_INTEGRATION=1` và `gam21_platform_test` với cờ MySQL chung tắt. Không chạy hai tiến trình cùng sửa fixture một DB.

## Kết quả kiểm tra cục bộ

Node 24.24.0, pnpm 11.25.0, MySQL 9.7.2. Typecheck API và web qua. ESLint API và Oxlint web qua trên các tệp thay đổi.

| Bộ lọc Vitest | Số bài qua |
|---|---:|
| API · customer-directory.mysql, customer-history.mysql, customer-profile-edit.mysql, na52-letan-customer-lookup.mysql, shareholder-one-list.mysql, multi-venue-isolation, cross-venue-session, multi-venue-accounts, venue-settings, guest-mix, entry-purge, business-day | 146 |
| API · social.mysql, gồm nguồn đặt Social | 61 |
| API · table-turn, future-floor-projection, waiter-floor-projection | 103 |
| API · manual-no-show.mysql | 13 |
| Web · social, guest-mix | 67 |

Đã chạy lại riêng ca 05:00 sau khi thêm kiểm tra truy cập đơn và bill bằng ID của quán khác. Không cộng lại bài này. Đã chạy migration từ DB trống và thử riêng 0080 với bảng mô phỏng có dữ liệu cũ, gồm ca bị chặn do có hai quán. Chưa thử trên bản sao đầy đủ của DB lịch sử, chưa chạy toàn bộ repo hay E2E đa máy và chưa ghép nhánh các nhóm khác.
