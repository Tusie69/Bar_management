# Tự gửi báo cáo cuối ca vào nhóm Zalo: thiết kế

> 26/12/2026. Người dùng đã duyệt ngày 26/12/2026. Người dùng đã chọn Zalo Bot; đã gửi thử thành công một tin vào nhóm thử ngày 26/12/2026.
> Điểm ghi *(đề xuất)* là lựa chọn của Claude, được duyệt cùng cả bản; riêng nhóm nhận và giờ gửi còn chờ quản lý.

## Vì sao
Yêu cầu gốc: sau mỗi ca, hệ thống tự tổng hợp chi tiêu/doanh thu và gửi vào nhóm Zalo theo mẫu chuẩn, không ai phải gõ
hay chép tay. Bản trả lời Q46 chọn gửi link Google Sheet; tin này có cả số chính lẫn link.

## Mục tiêu
- Mỗi quán một tin mỗi ngày kinh doanh, vào đúng nhóm của quán đó.
- Số trong tin bằng trang Báo cáo của Admin và Google Sheet cho cùng quán, cùng ngày, tại lúc gửi.
- Đọc tin biết ngay ca đó còn gì chưa xong (bill chưa thu, tiền lệch).

## Ngoài phạm vi
Báo cáo giữa ca; hỏi đáp với bot; text booking của Lễ tân (nút sao chép giữ nguyên); màn hình cài đặt trong Admin; nhập
khoản chi ngoài két; nhập iPOS.

## Không được xảy ra
- Gửi số của quán này vào nhóm quán khác.
- Có tên khách, số điện thoại hay chi tiết từng bill trong tin.
- Ghi doanh thu 0đ khi thật ra là chưa có bill trên app.
- Gọi khoản chi từ két là tổng chi của quán.
- Zalo hoặc mạng lỗi làm ảnh hưởng việc bán hàng.
- Bot Token nằm trong git, log, database hay thông báo lỗi (địa chỉ gọi Zalo có chứa mã).

## Các cách đã cân nhắc
| Cách | Được | Mất |
|---|---|---|
| **Zalo Bot (đã chọn)** | Có gói miễn phí, đã gửi thử được vào nhóm | Tính năng nhóm còn Beta. Gói miễn phí được 3 nhóm và 3.000 tin/tháng, theo nguồn ngoài Zalo |
| Zalo OA | Dịch vụ chính thức, ổn định hơn | Từ 2.500.000đ/năm, cần OA đã xác thực, có sẵn 1 nhóm |
| Giả lập tài khoản cá nhân | Không giới hạn nhóm | Tài khoản có thể bị khoá. Loại |

Nơi chạy: **một tác vụ riêng trên VPS**, cùng kiểu với báo cáo Google Sheet, tách khỏi app bán hàng. *(đề xuất)*

## Nội dung tin *(đề xuất)*
```
BÁO CÁO CA 26/12 - MID9
Doanh thu: 45.200.000đ (18 bill)
Tiền mặt 12.000.000 | CK 30.200.000 | Thẻ 3.000.000
Chi từ két: 850.000đ
Khách: 74 (Việt 51, nước ngoài 23)
Lưu ý: 1 bill chưa thu (1.200.000đ)
Chi tiết: <link Google Sheet>
```
| Dòng | Cách lấy |
|---|---|
| Doanh thu, bill | Bill đã thu của ngày kinh doanh, cùng luật với trang Báo cáo |
| Cách trả | Tiền đã thu theo từng cách; chỉ in cách có phát sinh, kể cả `Ghi nợ` |
| Trả nợ cũ | Tiền khách trả nợ cũ trong ca, in riêng, không cộng vào doanh thu. Không có thì bỏ dòng |
| Chi từ két | Tổng khoản chi Thu ngân ghi ở két của ngày. Quán không dùng két thì bỏ dòng |
| Khách | Cùng luật với Google Sheet. Phần Việt/nước ngoài chỉ in khi đã có khách được phân loại |
| Lưu ý | Bill chưa thu, bill đã huỷ, tiền lệch, khách chưa phân loại. Không có gì thì bỏ dòng |
| Chi tiết | Link Google Sheet nếu đã cấu hình. Ai mở được file thấy cả ba quán; quyền xem do Google quản lý |

- Có khách nhưng chưa có bill: dòng doanh thu ghi `Chưa có bill trên app`.
- Ngày không có cả khách lẫn bill: không gửi.
- Tin luôn dưới giới hạn 2.000 ký tự của Zalo.

## Gửi lúc nào
- 05:10 sáng, sau khi ca đóng lúc 05:00 *(đề xuất, chờ quản lý xác nhận)*. Giờ đổi được trong cấu hình.
- Lỗi rõ ràng (mất mạng trước khi gửi, Zalo bảo trì): thử lại 10 phút một lần tới 09:00.
- Không rõ Zalo đã nhận hay chưa (đứt giữa chừng): gửi lại một lần, đầu tin ghi `(Gửi lại)`. Trùng một tin có ghi chú tốt
  hơn mất báo cáo. *(đề xuất)*
- Sai mã, sai nhóm, hết hạn mức: dừng, không thử liên tục.
- Bill sửa sau khi đã gửi: không gửi lại; Google Sheet luôn có số mới nhất.
- Mỗi lần gửi được ghi vào database theo quán + ngày, có khoá chống hai tiến trình cùng gửi. Chỉ ghi trạng thái, giờ gửi và mã
  lỗi, không ghi mã bí mật. Cần một migration thêm bảng mới, không đổi bảng cũ.
- Có lệnh chạy tay: xem trước nội dung (không gửi), gửi lại một ngày, và tìm mã nhóm.

## Cấu hình và bảo mật
- Bot Token để trong một tệp trên VPS, chỉ dịch vụ này đọc được, do người dùng tự đặt.
- Mỗi quán một mã nhóm riêng. Quán chưa khai mã nhóm thì không gửi. Hai quán khai trùng mã nhóm là lỗi cấu hình và dừng.
- Mặc định tắt, kể cả trên bản Dev.

## Việc người dùng cần làm
1. Hỏi quản lý: nhóm nhận của từng quán và giờ gửi.
2. Gửi link mời bot vào các nhóm đó, trưởng nhóm bấm xác nhận.
3. Gỡ bot khỏi nhóm thử, vì gói miễn phí có thể chỉ được 3 nhóm.
4. Đặt Bot Token lên VPS và chạy lệnh tìm mã nhóm, theo hướng dẫn đi kèm.

## Nghiệm thu
- Với bộ dữ liệu thử của ba quán, từng số trong tin bằng trang Báo cáo và đối soát cuối ngày.
- Ca qua nửa đêm; ngày có bill huỷ, ghi nợ, trả nợ cũ, thu chung; ngày không có bill; ngày không có gì.
- Zalo giả trả từng loại lỗi: đúng số lần thử, không gửi thừa, mã bí mật không xuất hiện ở log.
- Hai tiến trình chạy cùng lúc: nhóm chỉ nhận một tin.
- Chạy thật với nhóm thử trước khi nối nhóm của quán.

## Để người làm quyết định
Cấu trúc module, tên bảng và biến cấu hình, cách dùng lại phần đọc số của `sheet-report` và `reports`, dạng tệp dịch vụ trên VPS.
