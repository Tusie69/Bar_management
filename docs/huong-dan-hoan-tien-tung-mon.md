# Hướng dẫn: hoàn tiền từng món trên bill đã thu

Chỉ có ở quán đã bật **Leader duyệt đơn**, và chỉ quản lý có quyền huỷ bill mới làm được. Phục vụ, leader và Thu ngân gặp món đã thu tiền thì báo quản lý.

## 1. Món nào được hoàn

| Món đang ra sao   | Khách          | Quán                                      |
| ----------------- | -------------- | ----------------------------------------- |
| Chưa pha          | Được hoàn tiền | Không trừ kho, không tính hao hụt         |
| Chai còn nguyên   | Được hoàn tiền | Cất chai về kho                           |
| Lỗi của quán      | Được hoàn tiền | Ghi hao hụt                               |
| Đã pha hoặc đã mở | Vẫn trả tiền   | Không hoàn, nên app không có lựa chọn này |

## 2. Cách làm

1. Mở **Bill đã thu** (trong Sổ thu ngân, hoặc Trang Quản trị, trang Thu ngân). Bill của ngày khác thì chọn ngày.
2. Ở bill cần hoàn, bấm **Hoàn món**.
3. Bấm dấu cộng cho món và số phần khách trả, rồi chọn món đang ra sao. Quầy đã nhận mà chọn **Chưa pha** thì phải tích xác nhận đã hỏi quầy.
4. Chọn cách hoàn tiền, ghi lý do. App hiện số tiền trả cho khách, đã gồm VAT và làm tròn.
5. Đọc số cho khách nghe, bấm **Hoàn tiền …**.

Bàn còn khách ngồi thì làm được từ trang **Duyệt hủy món** của Trang Quản trị: chọn bàn, mở đơn, bấm **Trả đồ** ở món đó, chọn món đang ra sao và gửi. App báo bill đã thu thì bấm **Mở hoàn tiền**.

App chỉ ghi sổ. Tiền mặt, chuyển khoản hay máy thẻ vẫn do người làm trả cho khách.

## 3. Hoàn xong thì số ở đâu

- **Bill:** vẫn là đã thu, tờ bill giữ nguyên. Bên dưới ghi hoàn món gì, bao nhiêu tiền, ai hoàn, lúc nào.
- **Doanh thu:** trừ vào ngày của bill, kể cả khi hôm sau mới hoàn. Báo cáo, Google Sheet, trang Kế toán và tin cuối ca cùng một số.
- **Két:** hoàn tiền mặt thì trừ vào két đang mở. Chưa mở két thì khoản đó không nằm trong két nào, nên mở két trước khi hoàn.
- **Đối soát:** có bảng **Hoàn tiền từng món** ở cả ngày của bill và ngày hoàn.
- **Bill ghi nợ:** app giảm khoản nợ, không trả tiền.

## 4. Khi app không cho hoàn

- **Bill của ca trước:** chỉ Chủ quán hoặc Admin có quyền sửa mới hoàn được, giống huỷ bill.
- **Số tiền vừa thay đổi:** máy khác vừa hoàn món trên bill này. Xem lại số mới rồi bấm lại.
- **Bill ghi nợ đã trả gần hết:** nợ còn lại ít hơn số cần hoàn. Huỷ lần trả nợ ở mục Công nợ trước, rồi hoàn.
- **Hoàn nhầm:** không lấy lại được. Món đó phải gọi lại và thu lại.
- **Huỷ bill sau khi đã hoàn vài món:** app chỉ trả phần tiền còn lại. Bill đã hoàn hết thì không còn gì để huỷ.
