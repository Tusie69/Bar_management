# Thao tác nhanh trên sơ đồ bàn (13/12/2026)

## Mục đích

Tối giản mọi khâu của Lễ tân trên sơ đồ, trừ khâu nhập liệu. Các việc hay làm trong một tối
(đổi bàn, ghép bàn, check-in) phải xong bằng một cử chỉ trên chính ô bàn, không qua cửa sổ bàn,
màn chọn bàn hay hộp xác nhận. Bấm nhầm thì sửa bằng một chạm "Hoàn tác".

## Bộ thao tác

| Bàn | Chạm 1 lần | Chạm đúp | Nhấn giữ 0,3 giây rồi kéo |
|---|---|---|---|
| Trống | Mở cửa sổ bàn (như cũ) | Bật chế độ Ghép bàn, bàn này chọn sẵn | Thả lên bàn trống khác: ghép ngay hai bàn (cả nhóm nếu bàn đã thuộc nhóm) |
| Đã đặt, khách chưa tới | Mở cửa sổ bàn | Check-in ngay | Thả lên bàn trống: đổi bàn ngay. Thả lên bàn đã đặt khác: đổi chỗ ngay |
| Đang có khách | Mở cửa sổ bàn | Không làm gì | Thả lên bàn trống: đổi bàn ngay |

Sau mỗi thao tác "ngay" hiện một thông báo khoảng 6 giây, ví dụ `Đã đổi B7 → B3 · Hoàn tác`.

Thêm: **đặt bàn xong** (form Đặt bàn trên sơ đồ) thì form đóng, sơ đồ hiện lại và **nhấp nháy bàn vừa đặt**
khoảng 2 giây. Walk-in mở bàn xong cũng nhấp nháy như vậy.

## Quy tắc

- **Chạm 1 lần không chậm đi.** Chạm đầu mở cửa sổ bàn ngay như hiện nay. Chạm thứ hai trên cùng bàn
  trong 300 ms thì đóng cửa sổ đó và làm thao tác chạm đúp. Chuột: nhấp đúp tương đương.
- **Giữ để kéo: 0,3 giây** trên màn cảm ứng (hiện là 0,45 giây; người dùng chọn 0,3). Chuột vẫn kéo được ngay, không cần giữ.
- **Kéo được cả ở ngày đang xem trước**, không chỉ hôm nay. Chạm đúp check-in chỉ chạy với booking của
  ngày làm việc hiện tại (máy chủ đã có kiểm tra `validateBookingCheckInDate`); ngày khác thì báo lý do.
- Quyền giữ như nút tương ứng: đổi bàn khách đang ngồi `visit.move`, đổi bàn booking `table.assign`,
  ghép `table.group.manage`, check-in `visit.checkin`. Thiếu quyền thì cử chỉ không chạy (không kéo lên được,
  chạm đúp chỉ như chạm thường).
- Mọi kiểm tra máy chủ (sức chứa, bàn còn trống vào giờ hẹn, khác ngày…) vẫn chạy. Lỗi hiện thành thông báo
  ngay khi thả; sơ đồ giữ nguyên.
- Không chạy cử chỉ khi đang mở form Đặt bàn/Walk-in hay đang ở chế độ chọn bàn (như hiện nay).
- Đổi bàn cần chọn nhiều bàn đích (khách đông) vẫn làm qua nút Đổi bàn trong cửa sổ bàn; kéo chỉ là một bàn đích
  (hoặc cả nhóm của bàn đích).

## Hoàn tác

| Thao tác | Cách hoàn tác |
|---|---|
| Đổi bàn (booking hoặc khách đang ngồi) | Hoàn tác của máy chủ, cùng cơ chế nút ↶ (`RESERVATION_TABLES_REASSIGNED`, `VISIT_TABLES_MOVED`) |
| Đổi chỗ hai booking | Gọi đổi chỗ thêm lần nữa với phiên bản mới của hai booking |
| Ghép hai bàn trống | Tách cụm vừa tạo (`dissolveTableGroup`) |
| Check-in | **Chờ 5 giây rồi mới gửi.** Bàn hiện ngay là đã có khách; bấm Hoàn tác trong 5 giây thì không gửi gì. Hết 5 giây mới gọi `checkIn`. Rời trang hoặc đóng app trong lúc chờ thì gửi ngay (`pagehide`), để không mất lượt check-in |

Hoàn tác thất bại (ví dụ bàn đã có người dùng) thì báo lý do, không tự sửa gì thêm.

## Cách làm đã cân nhắc

- **Hoàn tác check-in:** (a) chờ 5 giây rồi mới gửi, chỉ sửa web; (b) thêm hoàn tác check-in trên máy chủ,
  phải xử lý khách đã gọi món và bàn đã bị dùng, sửa cả máy chủ lẫn cơ sở dữ liệu. **Chọn (a).**
- **Thả là đổi luôn** thay cho mở màn Đổi bàn có chọn sẵn và bấm xác nhận: bớt một chạm mỗi lần kéo, đổi lại
  máy chủ đổi thật ngay lúc thả. Người dùng chọn.
- **Chạm đúp bàn trống:** từng đề xuất mở form Đặt bàn; người dùng chọn bật chế độ Ghép bàn.

## Phạm vi

- Cả hai màn có sơ đồ: màn Sơ đồ bàn (`floor-page.tsx`) và sơ đồ của giao diện Lễ tân trên điện thoại
  (`mobile/map.tsx`). Cử chỉ nằm trong `floor-canvas.tsx`; màn gọi quyết định làm gì.
- Không làm đợt này: nhả bàn bỏ hộp xác nhận, nút trên thông báo khách trễ, kéo khách từ Bàn chờ vào bàn.
- Không sửa máy chủ.

## Để người làm tự quyết

- Kiểu thông báo Hoàn tác (dùng `toast` có nút hành động sẵn có).
- Cách hiển thị bàn đang chờ gửi check-in (màu "đã có khách" kèm dấu đang chờ là đủ).
- Hiệu ứng nhấp nháy dùng lại kiểu nhấp nháy của Đổi bàn (commit ca3d9c1), tôn trọng `prefers-reduced-motion`.
- Cập nhật e2e cho các luồng kéo thả đang chờ màn Đổi bàn.
