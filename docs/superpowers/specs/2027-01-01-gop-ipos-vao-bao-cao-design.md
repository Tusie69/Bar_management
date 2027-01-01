# Gộp số iPOS cũ vào báo cáo

Ngày 01/01/2027. Trạng thái: **người dùng đã duyệt cả hai giai đoạn** ngày 01/01/2027. Chưa có code.

Bản này thay một điểm của [thiết kế nhập iPOS](2026-12-31-nhap-ipos-doi-chieu-design.md): ở đó số iPOS không được vào doanh thu, Google Sheet.
Từ bản này thì được, theo luật chọn nguồn bên dưới. Két, đối soát, kho và tin Zalo vẫn không đụng tới số iPOS.

## Vì sao

MID9 và Blank bán trên iPOS từ tháng 9/2026, app chưa có bill nào. Chủ quán mở Báo cáo thấy doanh thu 0 dù bill iPOS đã nằm trong database.
Cần xem doanh thu và món bán liền mạch từ tháng 9, và không gãy khi quán chuyển hẳn sang app.

## Đã chốt với người dùng (01/01/2027)

- Gộp vào báo cáo, sheet và món bán, giữ nhãn iPOS. Không tạo bill giả trong bảng `bills`.
- Doanh thu iPOS **gồm 10% phí dịch vụ**: lấy `total_vnd`, đúng số tiền iPOS đã thu.
- Chưa có ngày chuyển sang app thì **tạm lấy số iPOS**.

## Các cách đã xét

| Cách | Được | Mất |
|---|---|---|
| A. Chuyển thành bill thật của app | Mọi màn tự có số | Phải bịa số khách, lượt gọi món, mã QR chuyển khoản; tổng tiền lẻ không vào được; khó gỡ |
| **B. Báo cáo đọc thêm bảng iPOS, mỗi đêm một nguồn (đã chọn)** | Khớp iPOS từng đồng, gỡ được, không có số bịa | Phải sửa từng báo cáo |
| C. Chỉ thêm tab iPOS riêng trên sheet | Làm nhanh | Báo cáo trong app vẫn 0 |

## Luật chọn nguồn

Mỗi quán có một **ngày bắt đầu lấy số app** (`appFrom`), lưu trong cấu hình `ipos` của quán. Mỗi đêm lấy trọn một nguồn, không bao giờ cộng hai bên.

| Đêm | Nguồn |
|---|---|
| Quán không khai iPOS (21GAM) | App, như hiện nay |
| Chưa đặt `appFrom`, hoặc đêm trước `appFrom` | iPOS |
| Từ `appFrom` trở đi | App |

- Đêm thuộc iPOS mà **chưa có file**: để trống và ghi "Chưa có file iPOS", không ghi 0. "Có file" là đêm nằm trong khoảng của một lần nhập chưa gỡ.
  Chỉ ghi câu này cho đêm đã qua, tính từ đêm iPOS đầu tiên của quán.
- Đêm thuộc iPOS mà **app cũng có bill**: vẫn lấy iPOS, và hiện cảnh báo "App có N bill, chưa tính vào doanh thu". Nhờ vậy quán bắt đầu thu trên app
  mà quên đặt ngày thì thấy ngay.
- Chủ quán và Admin đặt hoặc bỏ ngày ở trang Đối chiếu iPOS. Màn hình cho xem doanh thu trước và sau khi đổi rồi mới lưu. Có ghi nhật ký.
- Đêm iPOS (15:00 đến 14:59 hôm sau) dùng thẳng làm ngày kinh doanh. Vài bill iPOS trả sau 05:00 vẫn thuộc đêm trước.
- Bill iPOS 0 đồng không tính vào số bill, như màn đối chiếu.

## Từng chỗ hiện số

Luật chọn nguồn nằm ở **một chỗ** trong module `ipos`; các báo cáo gọi chung, không tự viết lại.

### Báo cáo của admin
- Doanh thu, số bill, bill trung bình và biểu đồ theo ngày gồm cả đêm iPOS. Biểu đồ và bảng phân biệt đêm iPOS bằng nhãn, không chỉ bằng màu.
- Có một dòng ghi rõ: "Gồm X đồng từ iPOS, Y bill".
- Phần "chưa thuế" của đêm iPOS là tổng trừ VAT, gồm phí dịch vụ. iPOS của hai quán để VAT 0.
- **Chi tiêu mỗi khách chỉ tính trên những đêm có cả doanh thu lẫn số khách.** iPOS không có số khách, còn app có số khách của hai quán từ giữa tháng 12.
  Lấy tổng chia tổng sẽ ra số quá cao. Áp dụng cả khi xem gộp ba quán, theo từng quán từng đêm.
- Lượt ghé, khách, lượt bàn, nguồn đặt: vẫn từ app.

### Khu Kế toán
- Thẻ Doanh thu và file Excel có thêm cột Nguồn, Giảm giá, Phí dịch vụ. Đêm iPOS có đủ các hình thức trả, gồm cả hình thức khác.
- Thẻ Bill có cả bill iPOS với cột Nguồn, để cộng các bill lại vẫn đúng bằng doanh thu của ngày. Bill iPOS không có người chốt và người thu.
- Thẻ Đối soát giữ nguyên: chỉ là tiền thu trên app.

### Google Sheet
- Cột Doanh thu và Tổng bill có số iPOS. Bill và doanh thu của MKT, CĐT, NV, NNN để trống ở đêm iPOS, vì iPOS không phân loại. Số khách vẫn từ app.
- Cột Kiểm tra ghi "Số iPOS", "Chưa có file iPOS", hoặc cảnh báo app có bill.
- `SHEET_REPORT_START_DATES` chỉ chặn số chạy thử của app, không chặn số iPOS.
- Dựng thêm tab tháng 9 và 10. Khối của hai tháng này phải chèn **đúng thứ tự tháng** trong tab Tổng hợp; code hiện tại chỉ biết nối vào cuối.
- "Chi tiêu TB/Khách hàng" ở Tổng hợp đổi sang chỉ tính ngày có cả hai số, gồm cả các khối đã dựng. Ô người dùng nhập tay không bị đụng.
- Nhập hoặc gỡ file của tháng cũ thì lần cập nhật kế tiếp ghi lại cả tháng đó, không chỉ tháng đang chạy.
- File này dùng chung ba quán: ai mở được sẽ thấy doanh thu cũ của MID9 và Blank. Người dùng đã được báo.

### Tin Zalo
Zalo đang lấy số bằng cùng hàm với sheet, nên phải tách ra để **giữ nguyên số của app**. Tin gửi lúc hết ca, khi đó chưa thể có file iPOS của đêm.

### Món đã bán (mới)
App chưa có báo cáo này. Thêm phần **Món đã bán** trong trang Báo cáo: tên món, nhóm, số lượng, tiền món, nguồn; sắp theo tiền hoặc số lượng; xuất Excel.
- Cùng luật chọn nguồn. Món app lấy từ dòng của bill đã thu, trừ phần đã hoàn.
- Gộp món hai bên khi tên giống nhau sau khi bỏ khác biệt hoa thường và khoảng trắng. Không đoán món gần giống: để hai dòng.
- Một mã iPOS đổi tên qua thời gian thì dùng tên mới nhất. Trừ mã từng dùng cho hai món khác nhau: khai trong `reusedItemCodes` của cấu hình `ipos` để tách theo tên.
- Tiền món là trước giảm giá cả bill và phí dịch vụ nên không bằng doanh thu. Màn hình nói rõ câu này.
- Đêm có bill iPOS nhưng chưa có món thì báo số đêm thiếu, không lặng lẽ cho tổng thấp.

## Dữ liệu món của iPOS

Bảng mới `ipos_bill_lines`: quán, mã hoá đơn, số dòng, mã món, tên, nhóm, đơn vị, số lượng, đơn giá, thành tiền.
**Không lưu** ghi chú món, tên nhân viên, thông tin người lấy hoá đơn VAT.

- **Dữ liệu cũ:** nạp một lần bằng lệnh trên máy chủ, từ file gốc đang ở máy người dùng. File không vào repo.
- **Đêm sau này:** cùng nút tải file, nhận thêm bản xuất "chi tiết hoá đơn" của iPOS (có Tên hàng, Số lượng, Đơn giá). Tải D07 trước; bill chưa có thì từ chối và nói rõ.
  File này chỉ có 5 ký tự cuối của mã hoá đơn, nên nối bằng mã đó cùng đêm và tổng tiền; không ra đúng một bill thì từ chối.
- Món thêm (topping) trong dữ liệu cũ đều 0 đồng. Lưu thành dòng riêng để đếm số lượng.
- Chỉ nhận khi mỗi bill khớp: tổng dòng (đã trừ giảm giá riêng của món) + phí dịch vụ − giảm giá cả bill = tổng bill, sai số làm tròn dưới 2 đồng. Lệch thì từ chối cả file.
  Đã thử trên dữ liệu gốc: mọi bill của hai quán đều khớp.
- Bill bị gỡ hoặc thay ở lần nhập D07 thì món của nó không còn được tính.

## Chia giai đoạn

1. **Doanh thu:** luật chọn nguồn, ngày chuyển, Báo cáo, Kế toán, Google Sheet; khoá Zalo ở số app.
2. **Món đã bán:** bảng món, nạp dữ liệu cũ, tải file chi tiết, màn Món đã bán.

Mỗi giai đoạn lên quán riêng. Giai đoạn 1 dùng được mà không cần giai đoạn 2.

## Kiểm trước khi lên quán

- Tổng doanh thu và số bill iPOS trong Báo cáo, Kế toán, Google Sheet bằng nhau, và bằng tổng các bill iPOS khác 0 đồng đã nhập.
- Đặt, đổi, bỏ `appFrom`: mỗi đêm chỉ có một nguồn, kể cả đêm có bill ở cả hai bên.
- 21GAM: mọi số trước và sau bằng nhau. Đối soát, két, kho, Zalo của cả ba quán không đổi.
- Test cũ chứng minh "nhập iPOS không đổi doanh thu" được thay bằng test của luật mới, không xoá trơn.
- Sheet: chạy trên bản sao của file trước, rồi mới chạy trên file thật.
- Chạy trên MySQL 8.4.

## Không làm

- Tạo bill, lượt khách hoặc khách hàng giả. Chuyển tồn kho iPOS.
- Đoán số khách, tệp khách hay nhóm MKT/CĐT/NV từ ghi chú.

## Quyết định của người viết, sửa được khi duyệt

1. Đêm chưa có file iPOS thì để trống, không lấy tạm số app.
2. Bill iPOS 0 đồng không tính vào số bill (PO chưa trả lời câu này).
3. Zalo giữ số app.
4. Hai giai đoạn, doanh thu trước.
