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
- Agent 3 đọc `GET /api/v1/bills/session/702` hoặc `GET /api/v1/bills?businessDate=2030-10-24`. Danh sách lọc đúng ngày gốc, mở ngày 25 sẽ không tự thấy khoản ngày 24. Từ bản ghép `44ec6f1`, người có quyền `payment.collect` tra `GET /api/v1/bills/outstanding` để thấy cả lượt còn mở từ ngày trước. Báo cáo ca sau liệt kê riêng trong `earlierOpen`. Khi nhiều nhóm cùng số thứ tự qua đêm, dùng mã lượt để phân biệt.
- Agent 4 kiểm `items[].visitId`, `orderCount`, `unpaidBillCount`, `dueTotalVnd`. Truy `visits.id` qua `sales_orders.visit_id`, `bills.visit_id` và `bill_payments.bill_id` trong cùng tổ chức và quán. Không cộng lặp tiền khi một lượt có nhiều đơn và nhiều bill.
- Tái hiện bằng ca 05:00 trong `api/test/social.mysql.test.ts`. Hai lần quét liên tiếp giữ hai lượt chưa thu, một lượt có hai đơn SERVING, một lượt đã chuyển bàn có bill AWAITING_PAYMENT. Chỉ nhóm trống đóng ở lần đầu, không có dòng thu tiền. Ca 30 lượt kiểm tổng 60 khách, còn 28 nhóm đứng sau khi một nhóm về và một nhóm sang bàn. Tổng khách trong ca vẫn 60, chỉ một bàn thật.

## Migration và kiểm thử

Chạy `0081_customers_per_venue.sql` sau 0079, trước API mới. Kiểm lại số thứ tự khi tích hợp. Dừng ghi trong lúc chuyển schema. Các lệnh tạo khách phải ghi cả `organization_id` và `venue_id`. Khóa duy nhất mới gồm hai trường này và `phone_hmac`.

Nếu lệnh tạo khách không gửi `venue_id`, cột lấy mặc định bằng `organization_id`, vì cả ba quán có hai mã trùng nhau (1/1, 11/11, 12/12). Nhờ vậy bản API cũ vẫn lưu được khách khi phải lùi code. Quán có hai mã khác nhau thì khóa ngoại chặn. `venue_id` đứng sau `phone_hmac` trong khóa duy nhất và có chỉ mục riêng: nếu không, MySQL bỏ qua kiểm tra quán khi khách không có số điện thoại.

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

Đã chạy lại riêng ca 05:00 sau khi thêm kiểm tra truy cập đơn và bill bằng ID của quán khác. Không cộng lại bài này. Đã chạy migration từ DB trống và thử riêng 0081 với bảng mô phỏng có dữ liệu cũ, gồm ca bị chặn do có hai quán. Chưa thử trên bản sao đầy đủ của DB lịch sử.

## Kiểm tra lại khi ghép bốn nhóm

- API nhánh riêng qua 1.865 bài trong 132 tệp. Hai tệp cần cờ riêng gồm 13 bài no-show và 1 bài ghép/tách ngẫu nhiên đều qua khi chạy độc lập. Tổng cộng 1.879 bài API.
- Web nhánh riêng qua 2.342 bài trong 186 tệp. Test Admin mô phỏng phiên của từng quán kể cả khi cờ cũ vẫn bật. Trên bản sao `86a11a6` có bổ sung thay đổi của Agent 1, 190 bài web liên quan đã qua. Typecheck API và web qua trên cả hai bản.
- Bản sao `b39345e` còn 15 lỗi trong 128 bài liên nhóm. Bản `44ec6f1` qua 129/129 khi chạy `dot1-flow.mysql`, `reconciliation.mysql`, `bill-cashier-flow.mysql` và `waiter-order-adjustment.mysql`. Đã kiểm hai nhóm MID9 gọi xen kẽ, chuyển bàn, huỷ món trên bill chưa thu, khoản tồn sau 05:00, cách ly ID và đối soát. Cần giữ bản sửa của Phục vụ và Thu ngân trong nhánh tích hợp để các luồng này hoạt động cùng nhau.
- Đồng bộ dữ liệu mẫu và test chạy lại 0058 từ `86a11a6`. Lần chạy trước gặp lỗi thiếu `venue_id` vì 0058 giả định cấu trúc trước 0081. Chạy riêng `customer-profile-every-entry.mysql` sau sửa qua 13/13. Giữ nguyên SQL lịch sử.
- Playwright với API và MySQL thử qua C1 (19), C2 (14), TU-50/TU-51 (6) và thao tác bàn Phục vụ. C1 kiểm xác nhận bàn sơ cua và cho phép ghép khác khu theo AC07 ngày 19/12. TU-51 kiểm cụm CLAIM của một booking và cụm LAYOUT đều xuất một dòng. Các phép thử nhiều máy dùng hai phiên trình duyệt độc lập trên cùng máy.
- Chạy `pnpm -C web exec node e2e/standing-guests.mjs` với Chromium hoặc đặt `PW_CHROMIUM_PATH`. Kịch bản tự chạy Vite với dữ liệu mô phỏng. Đã qua cả 6 tổ hợp trên nhánh riêng và bản sao ghép (MID9, Blank, 21GAM ở 390 và 1280 px). MID9 thêm hai nhóm rồi đóng riêng nhóm A. Hai quán còn lại không hiện nút dù dữ liệu mô phỏng vẫn bật cờ. Các kiểm tra quyền, dữ liệu và tiền dùng MySQL riêng.
- Các kịch bản mô phỏng `mobile-layout`, `reception-search-keyboard` và `late-confirm` đã qua. Bộ ghép/tách ngẫu nhiên chạy 10 hạt giống × 60 bước, không ghi nhận lỗi.

### Xác minh trực tiếp với MID9

Trong bản sao thử của `86a11a6`, chạy thêm hai ca Playwright với API HTTP và MySQL thật trên máy thử. Dùng phiên Lễ tân, tổ chức và quán 11, khu V/D và bàn ảo SOCIAL. Đọc lại `/tables` sau khi tạo hai nhóm rồi đóng A. Cả 390 và 1280 px đều còn đúng một nhóm B, một khách. Dữ liệu thử ban đầu dùng mã khu A/B của 21GAM khiến giao diện không nạp được danh mục MID9. Kịch bản HTTP này dùng bản sao tạm của fixture, tệp `standing-guests.mjs` trong nhánh chạy độc lập với dữ liệu mô phỏng.

### Giới hạn của các bộ E2E cũ

Các bộ sau chưa qua trọn vẹn. Chưa kết luận tất cả là lỗi ứng dụng. Không đổi hành vi ngoài 001, 002, 110 để khớp các kịch bản này.

- `phase2b` mở lịch theo tháng của máy. Khi đồng bộ thời gian trình duyệt với API trong bản thử đã chọn được 04/11, sau đó không tìm thấy nút chọn giờ bằng con lăn.
- `sprint2` chưa ghi được kết quả cuộc gọi thử trên máy tính. Sau khi bấm Ghi kết quả, Playwright không thấy nút Không nghe máy.
- `booking-edit` đã qua kiểm tra kích thước nút Xem số sau sửa. Booking B4 có nguồn Cổ đông nhưng thiếu người giới thiệu, nên nút lưu vẫn bị khóa.
- `reception-ui-refinement` thử nhập tổng khách đang tính tự động. `na50-floor-readability` và `flows` còn báo lỗi kích thước, màu, nhãn quầy bar và điều khiển sơ đồ. Chưa xác nhận toàn bộ hiển thị trên thiết bị thật.
- `waiter-order` và `preparation-queue` chưa tìm thấy tiêu đề hoặc vùng thao tác trên nhánh riêng. Hai giao diện này thuộc Phục vụ. Luồng liên nhóm trên API được kiểm riêng.
