# US-07 / TU-04 — Xuất text booking cho Zalo

## Luồng sử dụng

Trong trang Booking, chọn ngày nghiệp vụ rồi bấm **Xuất text Zalo**. Hộp thoại tải bản xem trước trực tiếp từ
`GET /api/v1/bookings/export`, tự cập nhật mỗi 15 giây khi đang mở và có nút **Cập nhật** thủ công. Nút **Sao chép**
gọi Clipboard API và chỉ báo thành công sau khi trình duyệt hoàn tất ghi clipboard. Website không mở hoặc gửi tin qua Zalo.

## Format đã xác nhận

- Tiêu đề lấy ngày kinh doanh, không lấy ngày local của thiết bị. TU-50: khi Lễ tân xuất text cho ca đang chạy,
  web không gửi `date` lên nữa — server tự xác định ngày kinh doanh bằng `getBusinessDate(now, shift)` và dùng đúng
  ngày đó cho cả tiêu đề lẫn truy vấn booking. Chỉ khi Lễ tân chủ động chọn một ngày khác thì ngày đó mới được gửi.
  Response mang header `X-Business-Date`.
- Khu cố định theo thứ tự A, B, C, Bar. TU-51: thứ tự Khu A là `A0 → A10 → A1 → A2 → …`; mã bàn ngoài danh sách
  (A7, A11…) xếp sau danh sách và theo số, không bị gom vào chỗ bàn một chữ số. Các khu khác giữ nguyên thứ tự.
- `BC (Bàn Chờ +n)` đếm entry `WAITING`, `CONTACTING`, `OFFERED` của đúng venue/ngày nghiệp vụ từ TU-03.
- TU-51: `Bàn Out` và `Bàn Huỷ` là **ô trống** cho Lễ tân tự điền. Formatter không in số nào ở hai mục đó, kể cả 0,
  và query không còn đọc bàn `OUT_OF_SERVICE`.
- 17/12/2026: `Bàn Out` và `Bàn Huỷ` tự đếm. 21/12/2026: Cài đặt có công tắc riêng cho từng số (`autoCounts`); số nào tắt
  thì text in số Lễ tân điền trong cửa sổ Đếm khách (chưa điền in 0). Mục này thay cho dòng TU-51 ở trên.
- Booking active là `BOOKED` hoặc `CHECKED_IN`. Tổng booking/khách đặt loại booking hủy và no-show.
- Feedback 04/12/2026 (a Hưng): `Tổng khách đã đến` cũng thành **ô trống**. Formatter không cộng `party_size` của booking
  `CHECKED_IN` nữa vì Lễ tân tự đếm khách trong quán; ba ô tự điền hiện tại là hai mốc 21:30 và ô này.
- TU-51: `Khách vào trước 21:30` và `Khách vào sau 21:30` cũng là **ô trống**. Không còn cộng `party_size` theo
  `expected_at`; mốc 21:30 chỉ còn là nhãn.
- O/N đếm theo booking, không theo allocation: `RETURNING` vào O, `NEW` vào N, còn `UNCLASSIFIED` được báo riêng.
  Booking nhiều bàn chỉ được đếm một lần, và một booking có nhiều cụm bàn cũng chỉ là một bàn đặt.
- TU-51: nhãn đổi thành `Bàn khách từng đặt bàn O` và `Bàn khách chưa từng đặt bàn N`. Cách xác định
  RETURNING/NEW không đổi — vẫn do Lễ tân chọn trên form.
- Yêu cầu 13/12/2026: SĐT đầy đủ (`0xxxxxxxxx`) in ngay sau giờ tới, trước nguồn booking:
  `-C4: Anh Tùng 4p 20h00 0901234567 (hotline) O`. Chỉ in khi người xuất có `customer.phone.reveal` — Lễ tân có quyền
  này từ migration `0061_receptionist_phone_reveal.sql`. Mỗi booking có số trong text ghi một dòng
  `CUSTOMER_PHONE_EXPORT` vào `operation_log` (không chứa số). Response mang `Cache-Control: no-store`.
- `preload=1` (web dùng để tải sẵn, 26/12/2026): text không có SĐT và không ghi `CUSTOMER_PHONE_EXPORT`. Bấm Xuất gọi không có tham số này.
- Feedback 04/12/2026: trên từng dòng bàn, ký hiệu khách là **chữ** chứ không còn emoji: `O` cho khách đã từng
  đặt bàn (`RETURNING`), `N` cho khách chưa từng (`NEW`). `UNCLASSIFIED` vẫn không in gì. Chú giải thành
  `O Khách từng đặt bàn` và `N Khách chưa từng đặt`; emoji 🔥 bỏ hẳn.

- 27/12/2026: khách theo quốc tịch. Dòng booking và Walk-in in ngay sau số khách khi có khách NNN:
  `-C4: Anh Tùng 5p (Local 2, NNN Nga 2, NNN Á 1: Hàn 1) 20h00 (hotline)`. Khách Á chưa tách nước chỉ in `NNN Á 1`; `Chưa rõ`
  của dữ liệu cũ vẫn in. Toàn khách Local hoặc chưa phân loại thì dòng chỉ có `5p`.
- 22/12/2026: ngay sau `Tổng khách đã đến` thêm
  `Local: 5 | Khách NNN: 7 (NNN Âu 1, NNN Nga 2, Chưa rõ 4, NNN Á 0) | Chưa phân loại: 3` (tên gọi từ 27/12/2026). `Chưa rõ` và `Chưa phân loại` chỉ in
  khi lớn hơn 0; cả ca chưa phân loại lượt nào thì không có dòng này. Dòng luôn tự đếm, trên cùng tập khách với
  `Tổng khách`: booking `BOOKED`/`CHECKED_IN` của ngày cộng mọi lượt Walk-in của ngày (kể cả đã trả bàn) trừ `ENTRY_ERROR`.
  Khi Lễ tân tự điền `Tổng khách đặt`, hai dòng có thể khác nhau vì số điền tay không chia theo tệp.
- 24/12/2026 (việc 103): MID9 và Blank (theo `venues.code`) không còn dòng gộp trên. Ngay dưới `Tổng bàn/ Tổng khách` luôn có
  `Tổng khách Local: 5` và `Tổng khách NNN: 7 (NNN Âu 1, NNN Nga 2, NNN Á 4: Trung 1, Hàn 3)` (tên gọi và chi tiết nước Á từ 27/12/2026). Khách chưa phân loại (dữ liệu cũ) in
  riêng `Khách chưa phân loại: 3`, không gộp vào Local. Tổng khách có số Lễ tân tự điền mà lệch với số đếm thì in thêm một
  dòng `Lưu ý: …`. Text 21GAM giữ nguyên từng ký tự.

## Text đi từ sơ đồ bàn (feedback 04/12/2026)

Yêu cầu của a Hưng: "Lễ tân tách bàn, ghép bàn, đặt bàn hay mở walk-in rồi bấm Xuất text thì
text phải ra đúng như sơ đồ". Trước đây text đi **từ booking**: query bắt đầu ở `reservations`
rồi suy ra dòng bàn từ allocation của booking. Vì vậy form không bao giờ đồng bộ được với sơ đồ.

Giờ text đi **từ sơ đồ**:

- **Nguồn dòng** là `dining_tables` của venue, join `zones`, cộng cụm `LAYOUT` chưa tách. Không
  lọc theo ngày, không lọc theo booking. Mỗi cụm đang hiệu lực là một dòng nối bằng `+`; bàn
  không ghép là một dòng riêng.
- **Thứ tự trong khu** theo vị trí của bàn đầu cụm. Cụm `A1+A2` in ở chỗ `A1` trong mẫu, không
  còn bị dồn xuống cuối khu — chính chỗ dồn này làm a Hưng thấy "nhóm bàn khu B, C bị mất".
- **Booking và lượt khách được gắn lên dòng**, không sinh ra dòng. Nhiều khách trên một dòng thì
  ngăn bằng ` / `, xếp trái sang phải theo giờ đến.
- **Ghế quầy** theo cụm ghép thật như mọi khu khác. `1+2`, `3+4`… không còn là danh sách cứng
  trong formatter mà là trạng thái ghép trên sơ đồ; Lễ tân ghép `2+3` thì text in `2+3`.
  Chốt 05/12/2026 (a Hưng) đúng là luật này: "danh sách các dòng là danh sách động dựa trên trạng
  thái của sơ đồ, không hard-code" — nên **không** ghép sẵn 10 cặp ghế quầy bằng migration.
- **Khách walk-in** (visit mở, không có reservation) cũng có dòng, in `(walk-in) ✅`. Walk-in
  không phải booking nên không vào `Tổng bàn đặt / Tổng khách đặt`.
- **Ngày hoàn toàn trống** vẫn in đủ sơ đồ và đủ quan hệ ghép, chỉ là mọi dòng đều là ô trống.

Bốn triệu chứng cũ được khoá bằng test: `api/test/export-from-floor-layout.test.ts` cho
formatter, `api/test/tu51-export-merge.mysql.test.ts` cho database thật.

Mock của web (`web/src/services/mock/booking-export.ts`) là bản port của cùng formatter, và mock
`server.ts` gửi lên cả sơ đồ lẫn danh sách walk-in. Bản xuất thật qua HTTP vẫn luôn do server sinh;
mock chỉ phục vụ dev và test.

Hai nửa sofa `B11`/`B12` vẫn in là `B1` (và `B21`/`B22` là `B2`) vì đó là **một vị trí vật lý**,
không phải ghép bàn — chúng không tách rời nhau được nên không phụ thuộc cụm nào.

## Bàn to nổi bật (22/12/2026)

MID9 có bàn to `B10`. Khoá `venue_settings.highlight_tables` (mảng JSON mã bàn, migration `0075` và provisioning ghi cho MID9)
làm nhãn của bàn đó in `🪑 B10`: `-🪑 B10: Anh Nam 6p ...`. Bàn trống cũng in nhãn này. Khi B10 ghép với bàn khác,
chỉ phần B10 đổi nhãn, thứ tự ghép giữ như cũ (ghế quầy trước: `9+🪑 B10`). So khớp theo đúng mã bàn trong khoá, và khoá
luôn đọc theo `organization_id` + `venue_id`. Quán không có khoá, hoặc khoá sai dạng, thì text không đổi và không lỗi. Mock
(`web/src/services/mock/booking-export.ts`) làm y hệt; sơ đồ vẽ icon cái bàn ở giữa mép trên ô B10 (`VenueLayout.highlightTables`).

## Khu Social (22/12/2026)

Nhóm khách đứng in thành một mục riêng sau các khu, ngay trước `_____`:

```
SOCIAL (3 nhóm, 9 khách)

-Anh Nam 4p (1 Việt, 3 Nga) 23h10

-Khách lẻ: 5p (2 nhóm)
```

Nhóm có tên mỗi nhóm một dòng theo số thứ tự, nhóm không tên gộp vào dòng `Khách lẻ` cuối mục. Mục gồm cả nhóm đã về, trừ
`ENTRY_ERROR` và nhóm đã chuyển sang bàn thật (nhóm đó in ở dòng bàn). Cả ngày không có nhóm nào thì không in mục này. Khách
Social có trong `Tổng khách` và dòng khách theo tệp, không có trong các dòng đếm bàn. Bàn SOCIAL không có dòng bàn.

## Phiên 1/2/3 trên một dòng bàn (feedback 04/12/2026)

Một bàn nhận tối đa ba phiên khách trong một tối. Trong text, các phiên của cùng một dòng bàn nằm
**trên chính dòng đó**, ngăn bằng ` / `, xếp trái sang phải **theo giờ khách báo sẽ đến** — số phiên
không quyết định thứ tự, vì 1/2/3 chỉ là nhãn: nhả phiên 1 thì phiên 2 vẫn là phiên 2.

Phiên 2 in `2️⃣`, phiên 3 in `3️⃣`, **phiên 1 không in ký hiệu nào**: hầu hết các dòng chỉ có một
phiên, nếu in `1️⃣` khắp nơi thì ký hiệu mất hết tác dụng báo hiệu.

Nguồn là `reservations.session_no` (migration `0052_booking_sessions.sql`). Database bảo đảm hai
việc: hai booking **cùng số phiên** trên cùng bàn/ngày bị chặn (`uq_alloc_one_open_claim` gồm cả
`session_no`), và một bàn chỉ **một phiên đang sử dụng** (`uq_alloc_one_active_usage`).

## Bàn ghép trong text (TU-51)

Dấu `+` chỉ nối những bàn thuộc **cùng một cụm ghép đang hoạt động**. Nguồn sự thật là cụm `origin = 'LAYOUT'`
của migration 0017 — theo quyết định C1 (anh Luân, họp 08/11/2026) một cụm bàn ghép là thực thể LAYOUT, tồn tại
trước khi có khách và sống đến khi Lễ tân Tách bàn. Đó cũng là cụm mà nút **Ghép bàn** tạo ra và sơ đồ bàn vẽ, nên
text và sơ đồ không thể lệch nhau. Điều kiện đọc: `table_groups.dissolved_at IS NULL` và
`table_group_members.left_at IS NULL`.

**Fix 13/12/2026 (Bar 15+16):** cụm `CLAIM` đang mở **cũng** sinh dấu `+`. Kéo bàn trống thả lên bàn có khách
(`POST /bookings/:id/merge`, `/visits/:id/merge`) tạo cụm CLAIM, và một booking giữ nhiều bàn cũng có cụm CLAIM; sơ đồ
vẽ cả hai thành khung ghép có mã cụm. Luật cũ bỏ qua CLAIM nên sơ đồ thấy `15+16` mà text in hai dòng rời — trái với
yêu cầu "text phải ra đúng như sơ đồ". Điều kiện đọc giống sơ đồ: allocation chưa nhả, HOLD của đúng ngày nghiệp vụ,
USAGE từ ngày đó trở về trước. Cụm LAYOUT và CLAIM chồng nhau thì gộp bắc cầu thành một dòng. Hệ quả:

| Trạng thái | Text |
| --- | --- |
| A5, A6 đang ghép trên sơ đồ | `A5+A6`, một dòng |
| A5, A6 cùng một booking (cụm CLAIM) | `A5+A6`, một dòng — như khung trên sơ đồ |
| A5, A6 từng ghép nhưng đã Tách bàn | `A5` và `A6`, hai dòng riêng |
| Một booking vừa có cụm A1+A2 vừa có bàn A5 | theo đúng khung sơ đồ vẽ: A5 cùng cụm CLAIM với A1+A2 thì `A1+A2+A5`, không thì `A1+A2` và `A5` |
| Cụm ghép liên khu | một dòng trong mục `LIÊN KHU` |

`table_group_members` là bảng append-only: Tách bàn chỉ đặt `left_at`, không xoá dòng. Lịch sử ghép vì vậy vẫn nằm
trong database nhưng không bao giờ sinh ra dấu `+` — có test integration trên MySQL thật cho đúng điểm này.

Từ feedback 04/12/2026, ghế quầy KHÔNG còn in theo ô cố định `1+2`, `3+4`… nữa: chúng theo đúng cụm ghép trên sơ
đồ như mọi khu khác. Hai nửa sofa `B11`/`B12` thì vẫn in là `B1` (và `B21`/`B22` là `B2`) — xem mục trên.

Cụm ghép không làm sai `Tổng bàn đặt`: số đó đếm booking, không đếm bàn vật lý và không đếm cụm. Một booking ngồi
hai bàn vẫn là một bàn đặt dù hiển thị thành một dòng ghép hay hai dòng rời.

## Emoji

| Emoji | Ý nghĩa | Nguồn hiện tại |
| --- | --- | --- |
| ⭐️ | Bàn sếp | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| `O` | Khách từng đặt bàn | `reservations.customer_classification = RETURNING` do lễ tân chọn thủ công |
| `N` | Khách chưa từng đặt bàn | `reservations.customer_classification = NEW` do lễ tân chọn thủ công |
| 📌 | Chỉ định | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| 🎂 | Sinh nhật | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| ✅ | Đã tới | `reservations.status = CHECKED_IN` |
| 2️⃣ / 3️⃣ | Bàn đặt phiên 2 / phiên 3 | `reservations.session_no` (migration 0052). Phiên 1 **không in gì**, để ngày thường nhìn y như cũ |

Không suy diễn emoji từ tên khách, ghi chú, số lần booking hoặc nhân viên tạo.

## Phân loại khách

Lễ tân chọn `RETURNING`, `NEW` hoặc `UNCLASSIFIED` trên form tạo/sửa booking. Không suy diễn từ SĐT, customer ID,
lịch sử hoặc tên. Migration `0004_reservation_customer_classification.sql` để `NULL` hợp lệ cho dữ liệu cũ; API đọc
`NULL` như `UNCLASSIFIED`. Booking tạo từ waitlist luôn bắt đầu ở `UNCLASSIFIED`. Classification thuộc reservation và
không sửa customer profile.

Migration được chạy đúng một lần qua `schema_migrations` và không backfill dữ liệu cũ. Khi rollout, ưu tiên
forward-fix vì code cũ có thể bỏ qua cột nullable. Chỉ được drop constraint/cột nếu chưa có booking nào ghi
classification; sau khi đã có dữ liệu O/N thì không rollback bằng cách drop cột vì sẽ mất dữ liệu nghiệp vụ.

## Giới hạn nguồn mẫu

Repository không có “Phụ lục file 03” hoặc mẫu anh Luân ngày 21/10. Vì vậy chưa thể chứng minh output khớp mẫu gốc.
Số 0 chỉ được xuất sau khi query database thành công và không có booking thuộc nhóm tương ứng — riêng bốn mục mà
TU-51 để trống thì không in số nào cả.

Đường dẫn cũ `GET /bookings/export?date=...` của client cũ vẫn chạy nguyên: `date` chỉ chuyển thành tuỳ chọn, không
bị bỏ. Nhánh legacy `POST /bookings/:id/merge` (`visit.combine`) tạo cụm CLAIM; web hiện tại không dùng nhánh đó
(`independentLayoutEnabled = true`), và theo quy ước ở trên cụm CLAIM không sinh ra dấu `+`.
