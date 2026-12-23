# Bảng đối chiếu Thu ngân, đợt 1 (cho Agent 4)

Số liệu do `api/test/bill-cashier-flow.mysql.test.ts` đọc lại từ DB thử sau từng ca, VAT cấu hình 8%, mỗi món 100.000đ. Đơn vị: đồng.

- **Tiền món, VAT, Đã thu, Bill còn mở**: cộng các bill còn hiệu lực của lượt, không tính bill đã bị thay.
- **Món chưa lên bill**: tiền món chưa gồm VAT của những món còn hiệu lực chưa nằm trên bill nào.
- **Trạng thái bàn**: "Đang giữ" nghĩa là lượt chưa đóng.

| Ca thử | Tiền món | VAT | Đã thu | Bill còn mở | Món chưa lên bill | Trạng thái bàn |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 21GAM: xuất bill, chưa thu | 100.000 | 8.000 | 0 | 108.000 | 0 | Đang giữ A1 |
| 21GAM: thu tiền mặt | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| MID9: xuất bill, chưa thu | 100.000 | 8.000 | 0 | 108.000 | 0 | Đang giữ A1 |
| MID9: thu tiền mặt | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| BLANK: xuất bill, chưa thu | 100.000 | 8.000 | 0 | 108.000 | 0 | Đang giữ A1 |
| BLANK: thu tiền mặt | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| Ba lần gọi, một món huỷ | 300.000 | 24.000 | 0 | 324.000 | 0 | Đang giữ A2 |
| Huỷ món sau khi xuất bill, đã tính lại | 100.000 | 8.000 | 0 | 108.000 | 0 | Đang giữ A1 |
| Huỷ món, tính lại rồi thu | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| Chuyển khoản giả lập sau khi tính lại | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| Huỷ hết món sau khi xuất bill | 0 | 0 | 0 | 0 | 0 | Đang giữ A1 |
| Hai máy cùng thu | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |
| MID9 nhóm A: gọi 2 lần, thu 1 bill | 200.000 | 16.000 | 216.000 | 0 | 0 | Đã trả bàn |
| MID9 nhóm B: còn mở | 0 | 0 | 0 | 0 | 100.000 | Đang giữ SOCIAL |
| MID9 chuyển sang A2: đã thu bill 1, còn món mới | 100.000 | 8.000 | 108.000 | 0 | 100.000 | Đang giữ A2 |
| MID9 chuyển sang A2: thu đủ | 200.000 | 16.000 | 216.000 | 0 | 0 | Đã trả bàn |
| Cắt ca: bàn A1 còn 1 bill và 1 món | 100.000 | 8.000 | 0 | 108.000 | 100.000 | Đã trả bàn |
| Cắt ca: thu bù đủ | 200.000 | 16.000 | 216.000 | 0 | 0 | Đã trả bàn |
| Cắt ca: nhóm đứng trả bù | 100.000 | 8.000 | 108.000 | 0 | 0 | Đã trả bàn |

Tạo lại bảng: đặt `RUN_MYSQL_INTEGRATION=1`, DB thử có tên kết thúc `_test`, và `RECON_OUT=<đường dẫn tệp>` rồi chạy tệp test trên.

## Lưu ý khi đối chiếu

- Tiền thu muộn tính vào ngày kinh doanh của lượt khách, không phải ngày thu.
- `GET /api/v1/bills/outstanding` liệt kê lượt đã đóng còn nợ, gồm cả món chưa lên bill. Báo cáo chỉ cộng bill mở sẽ thiếu phần món chưa lên bill.
- Bill bị tính lại chuyển sang trạng thái không còn hiệu lực và không cộng vào doanh thu.
