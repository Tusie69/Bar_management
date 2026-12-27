# Quốc tịch khách, sửa số khách và nối lịch sử khách

Đã duyệt ngày 27/12/2026. Nhánh `feat/quoc-tich-va-gan-khach`, từ `origin/develop` f136016.

## Phạm vi

- Bắt buộc tên và quốc tịch, tách nước châu Á, nút "Sửa số khách": chỉ quán bật `features.guestMix` (mặc định MID9, Blank). 21GAM giữ form cũ.
- Gắn khách, "chỉ có tên thì để chờ", tên dòng báo cáo: cả ba quán.
- Ngoài phạm vi: khách quen/khách lạ cho walk-in; dọn hồ sơ chỉ có tên đã tạo trước đây.

## Dữ liệu (migration 0105, chỉ thêm)

`guests_chinese`, `guests_indian`, `guests_japanese`, `guests_korean` (SMALLINT UNSIGNED NULL) ở `reservations`, `visits`, `waitlist_entries`.

- `guests_asian` vẫn là tổng khách Á. Á khác = tổng trừ bốn số. Cả bốn NULL = chưa tách nước.
- Không có CHECK ràng với `guests_asian`: bản code cũ sửa được `guests_asian` mà không biết cột mới. Đọc thấy tổng bốn số lớn hơn `guests_asian`, hoặc thiếu một trong bốn số, thì coi là chưa tách.
- Không có khách Á thì lưu NULL, để bản cũ có thêm khách Á sau đó cũng không bị đọc nhầm thành "Á khác".
- Trong API: `guestMix.asianDetail = {chinese, indian, japanese, korean}`, vắng khi chưa tách. Tổng ca và báo cáo có `asianCountries` thêm `other` và `unsplit`.

## Quy tắc nhập (quán bật nhóm khách)

| Đường | Tên | Số khách và quốc tịch |
| --- | --- | --- |
| Đặt bàn, sửa booking | bắt buộc | bắt buộc |
| Walk-in, bàn chờ, khách đứng | tùy chọn | bắt buộc |
| Check-in booking cũ | không hỏi | mời phân loại, không chặn |

- Thiếu nhóm khách: 400 `GUEST_MIX_REQUIRED`, câu báo nhắc tải lại app. Thiếu tên: 400 `GUEST_NAME_REQUIRED`.
- "Chưa rõ" (`foreignUnknown`) không nhận khi tạo mới; sửa bản ghi cũ thì giữ được số cũ, không tăng thêm.
- Có nhóm nhưng không có `asianDetail`: nhận, ghi là chưa tách.
- Mọi ô bắt đầu từ 0.

## Sửa số khách

- `PATCH /visits/:id/guests` và `PATCH /bookings/:id/guests`, thân `{version, partySize, guestMix}`, quyền `reservation.update`.
- Lượt đang ngồi: khóa visits rồi reservations, cập nhật cả hai trong một giao dịch. Đã đóng: 409 `VISIT_ALREADY_CLOSED`.
- Booking: chỉ trạng thái Đã đặt, không kiểm giờ giữ chỗ. Không đụng bill.

## Gắn khách

- SĐT là khóa nhận dạng như cũ. Chỉ có tên: `customer_id = NULL`, tên ở `contact_name`, nhãn "Chưa gắn khách". Không tự gắn theo tên. Hồ sơ chỉ có tên cũ giữ nguyên.
- Mọi đường tạo nhận `customerId` (cần `customer.directory.lookup`): hồ sơ cùng quán, còn ACTIVE, đi theo hồ sơ đã gộp. SĐT gửi kèm không phải của hồ sơ đó: 409 `CUSTOMER_PHONE_MISMATCH`.
- `POST /bookings/:id/customer`, `POST /visits/:id/customer`, thân `{version, customerId | phoneNumber + name | detach, confirmTransfer}`, có Idempotency-Key, quyền `reservation.update` và `customer.directory.lookup`. Lượt đã đóng vẫn gắn được.
  - Lượt đang gắn hồ sơ chỉ có tên và nhập số chưa ai dùng: thêm số vào hồ sơ đó.
  - Số thuộc hồ sơ khác: 409 `CUSTOMER_TRANSFER_CONFIRM_REQUIRED`; xác nhận thì chỉ chuyển lượt này.
- `GET /le-tan/chua-gan-khach?ngay=&q=`: lượt và booking chưa gắn; có tên lên trước.
- O/N: client bỏ trống `classification` nghĩa là chưa ai chọn; máy chủ điền `RETURNING` khi hồ sơ từng có lượt hợp lệ trước đó, ngược lại `NEW`. Có gửi (kể cả `UNCLASSIFIED`) thì giữ. Gắn sau chỉ điền khi booking đang `UNCLASSIFIED`.
- Booking 💎 chưa gắn: icon ở booking; khi gắn mới bật nhãn cổ đông của hồ sơ theo luật quyền hiện có.

## Tên gọi trong báo cáo

- Local, Khách NNN, NNN Âu, NNN Nga, NNN Á, Doanh thu NNN, Chi tiêu TB NNN, Doanh thu Local. NNN Á gồm cả phần chưa tách nước.
- Dòng booking: `5p (Local 2, NNN Nga 2, NNN Á 1: Hàn 1)`; toàn Local thì `5p`.
- Google Sheet: nhận cả tiêu đề cũ lẫn mới, đổi chữ tại chỗ trong cùng lệnh ghi số. Không đổi vị trí cột, dòng hay công thức.
