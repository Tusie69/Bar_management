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
- Booking active là `BOOKED` hoặc `CHECKED_IN`. Tổng booking/khách đặt loại booking hủy và no-show.
- `Tổng khách đã đến` là tổng `party_size` của booking `CHECKED_IN`.
- TU-51: `Khách vào trước 21:30` và `Khách vào sau 21:30` cũng là **ô trống**. Không còn cộng `party_size` theo
  `expected_at`; mốc 21:30 chỉ còn là nhãn.
- O/N đếm theo booking, không theo allocation: `RETURNING` vào O, `NEW` vào N, còn `UNCLASSIFIED` được báo riêng.
  Booking nhiều bàn chỉ được đếm một lần, và một booking có nhiều cụm bàn cũng chỉ là một bàn đặt.
- TU-51: nhãn đổi thành `Bàn khách từng đặt bàn O` và `Bàn khách chưa từng đặt bàn N`; chú giải 🔥 thành
  `Khách từng đặt bàn`. Cách xác định RETURNING/NEW không đổi — vẫn do Lễ tân chọn trên form.
- Formatter dùng allowlist. Không truy vấn hoặc xuất SĐT, ba số cuối, ciphertext, HMAC, ghi chú hay customer ID.

## Bàn ghép trong text (TU-51)

Dấu `+` chỉ nối những bàn thuộc **cùng một cụm ghép đang hoạt động**. Nguồn sự thật là cụm `origin = 'LAYOUT'`
của migration 0017 — theo quyết định C1 (anh Luân, họp 08/11/2026) một cụm bàn ghép là thực thể LAYOUT, tồn tại
trước khi có khách và sống đến khi Lễ tân Tách bàn. Đó cũng là cụm mà nút **Ghép bàn** tạo ra và sơ đồ bàn vẽ, nên
text và sơ đồ không thể lệch nhau. Điều kiện đọc: `table_groups.dissolved_at IS NULL` và
`table_group_members.left_at IS NULL`.

Cụm `CLAIM` cố ý **không** được dùng: nó được sinh ra chỉ vì một booking giữ nhiều hơn một bàn, nên suy ra dấu `+`
từ nó đúng là "suy luận các bàn ghép chỉ vì chúng cùng booking". Hệ quả:

| Trạng thái | Text |
| --- | --- |
| A5, A6 đang ghép trên sơ đồ | `A5+A6`, một dòng |
| A5, A6 cùng một booking nhưng chưa ghép | `A5` và `A6`, hai dòng riêng |
| A5, A6 từng ghép nhưng đã Tách bàn | `A5` và `A6`, hai dòng riêng |
| Một booking vừa có cụm A1+A2 vừa có bàn A5 | `A1+A2` một dòng, `A5` một dòng |
| Cụm ghép liên khu | một dòng trong mục `LIÊN KHU` |

`table_group_members` là bảng append-only: Tách bàn chỉ đặt `left_at`, không xoá dòng. Lịch sử ghép vì vậy vẫn nằm
trong database nhưng không bao giờ sinh ra dấu `+` — có test integration trên MySQL thật cho đúng điểm này.

Hai nửa sofa `B11`/`B12` vẫn in là `B1` (và `B21`/`B22` là `B2`), các ghế quầy trong cùng một ô vẫn in theo ô cố
định `1+2`, `3+4`… Đó là **vị trí vật lý** của mẫu text, không phải ghép bàn, nên chúng không phụ thuộc cụm nào.

Cụm ghép không làm sai `Tổng bàn đặt`: số đó đếm booking, không đếm bàn vật lý và không đếm cụm. Một booking ngồi
hai bàn vẫn là một bàn đặt dù hiển thị thành một dòng ghép hay hai dòng rời.

## Emoji

| Emoji | Ý nghĩa | Nguồn hiện tại |
| --- | --- | --- |
| ⭐️ | Bàn sếp | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| 🔥 | Khách quen | `reservations.customer_classification = RETURNING` do lễ tân chọn thủ công |
| 📌 | Chỉ định | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| 🎂 | Sinh nhật | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |
| ✅ | Đã tới | `reservations.status = CHECKED_IN` |
| 1️⃣ / 2️⃣ | Lượt 1 / 2 | Formatter hỗ trợ; backend chưa có metadata chính thức nên production không tự gắn |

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
