# Báo cáo vận hành tự cập nhật lên Google Sheet: thiết kế

> 25/12/2026. **Đã duyệt 25/12/2026.** Người dùng đã chốt: đích là Google Sheet, đủ ba quán (21GAM, MID9, Blank), chỉ dùng dữ
> liệu có trong hệ thống mới, ba quán chung một file. Điểm ghi *(đề xuất)* là lựa chọn của Claude, đã được duyệt cùng bản thiết kế.

## Vì sao
Báo cáo ngày đang được gõ tay vào file "Báo cáo vận hành hàng ngày - 234 Bạch Đằng". File mẫu có số không khớp: Blank
ngày 03/12 ghi 23 bill MKT trên tổng 12 bill, và 8/20 ngày của Blank tháng 12 có tổng bill khác MKT + CĐT + NV. App đã
có phần lớn số này, nên số phải tự lên sheet.

## Mục tiêu
- Mỗi quán một dòng mỗi ngày kinh doanh, tự cập nhật trong ca và tự đúng lại khi bill được sửa sau.
- Doanh thu, số bill, số khách trên sheet bằng đúng trang Báo cáo của Admin cho cùng quán, cùng ngày.
- Nhìn vào biết ngay: số cập nhật lúc nào, ngày nào thiếu hoặc không khớp.

## Ngoài phạm vi
Nhập iPOS; nạp số cũ từ file mẫu; phiếu thu chi, đếm tiền mặt, công nợ; lấy review từ Google; gửi Zalo.

## Không được xảy ra
- Ghi đè ô người nhập tay (Khách mời, Review, Note).
- Ghi 0 khi thật ra là không có dữ liệu.
- Đưa tên khách, SĐT hay chi tiết từng bill lên sheet. Chỉ có số tổng.
- Sheet hoặc mạng lỗi làm ảnh hưởng việc bán hàng.

## Các cách đã cân nhắc
| Cách | Được | Mất |
|---|---|---|
| **A. Một tác vụ riêng trên VPS, chạy theo lịch *(đề xuất)*** | Tách khỏi app bán hàng. Một tiến trình ghi cho cả ba quán nên không tranh nhau. Cùng kiểu với tác vụ sao lưu đang có. | Thêm một dịch vụ phải cài trên VPS. |
| B. Chạy bên trong API | Không phải cài thêm dịch vụ. | Mỗi quán là một API riêng, nên ba tiến trình cùng ghi; lỗi nằm chung với app bán hàng. |
| C. Script trong Google Sheet tự kéo số | Không cần tài khoản Google cho hệ thống. | Phải mở đường đọc doanh thu ra Internet, mã truy cập nằm trong sheet; khó kiểm thử. |

## File Google Sheet
- Tạo file mới, bắt đầu sạch; file cũ giữ làm lưu trữ. *(đề xuất)*
- **Một file chung cho ba quán** (người dùng chốt 25/12/2026, đã biết rằng ai có file đều thấy cả ba quán, kể cả
  21GAM). Google Sheet không ẩn được tab với riêng một người.
- Mỗi quán một tab mỗi tháng, tên theo mẫu cũ: `T12.2026 Blank`. Tab tháng mới được tự tạo.
- Tab `Tổng hợp`: các dòng như mẫu cũ, có từng quán, và tổng ba quán. Công thức cộng từ tab tháng.
- Tổng theo tuần tính theo ngày thật (thứ Hai đến Chủ nhật), mọi cột cùng khoảng ngày. *(đề xuất)*

## Cách tính từng cột
"Lượt khách" bỏ các lượt nhập nhầm, dùng cùng luật đếm với trang Báo cáo. Ngày là ngày kinh doanh, cắt lúc 05:00.

| Cột | Cách lấy |
|---|---|
| Date | Ngày kinh doanh |
| Doanh thu, Tổng bill | Bill đã thu, gồm VAT và làm tròn. Không tính bill chưa thu, đã huỷ, đã thay thế |
| Bill CĐT, Doanh thu CĐT | Bill của lượt đặt bàn có nguồn Cổ đông |
| Bill NV, Doanh thu NV | Bill của lượt đặt bàn có nguồn Nhân viên |
| Bill MKT, Doanh thu MKT | Mọi bill còn lại (walk-in, hotline, page, Zalo, khác), nên MKT + CĐT + NV luôn bằng tổng |
| Tổng khách | Tổng khách của các lượt |
| CĐT, Nhân sự | Khách của lượt có nguồn Cổ đông, Nhân viên |
| Booking | Khách của lượt đặt trước còn lại |
| Walkin | Khách không đặt trước, gồm khách từ danh sách chờ *(đề xuất)* |
| Khách sớm, Khách muộn | Theo giờ vào thật so với mốc của quán: Blank 21:30, MID9 22:30, 21GAM 21:30. Vào đúng mốc tính là muộn. Không dùng số lễ tân gõ tay ở ô Đếm khách, để hai cột luôn cộng đúng tổng *(đề xuất)* |
| Khách quen (O), Khách lạ (N) | Số khách của lượt có booking được Lễ tân chọn O / N. Walk-in và booking không chọn thì không vào cột nào, nên O + N nhỏ hơn Tổng khách. Chưa booking nào chọn thì để trống |
| Khách Á, Khách Âu, Khách Nga | Theo nhóm Lễ tân nhập; cộng lại bằng Khách Foreigner. Khách nhập "Chưa rõ" vẫn nằm trong Foreigner và được báo ở Kiểm tra |
| Khách local, Khách Foreigner | Theo nhóm khách lễ tân nhập; Foreigner gồm Nga, Âu, Á và chưa rõ |
| Doanh thu Foreigner | Tiền bill × tỉ lệ khách nước ngoài của lượt đó, làm tròn đồng *(đề xuất)* |
| Khách mời, Review, Note | Nhập tay. Khách mời là số "trong đó", không cộng vào tổng nguồn khách |
| Kiểm tra (cột mới) | Các cảnh báo bên dưới |

Một lượt khách có thể gắn với hơn một booking (database không cấm). Khi đó lấy nguồn của booking tạo sớm nhất, và không
được đếm lượt hay bill đó hai lần.

Cột giống nhau ở cả ba quán. MID9 vì thế có thêm các cột nguồn khách mà mẫu cũ không có.

**21GAM mặc định tắt đếm khách theo nhóm**. Khi còn tắt, ba cột local, Foreigner và Doanh thu Foreigner của 21GAM để trống. Bật tính
năng này trong Cài đặt thì cột tự có số từ ngày đó.

## Ô trống và cảnh báo
- Ngày chưa tới, hoặc ngày không có cả lượt khách lẫn bill: để trống cả dòng.
- Ngày có khách nhưng chưa có bill đã thu: các cột tiền và bill để trống, Kiểm tra ghi "Chưa có bill trên app". Việc này
  tránh hiểu nhầm doanh thu bằng 0 khi quán vẫn thu ngoài app.
- Kiểm tra còn ghi: số bill chưa thu và số tiền; số khách chưa phân loại; tiền thu lệch bill. Ô có nội dung thì tô màu.
- App không biết được bill nào chỉ bấm bên iPOS. Quán chạy song song hai nơi thì doanh thu trên sheet chỉ là phần của
  app; mỗi quán có ngày bắt đầu riêng trong cấu hình, mặc định là ngày đầu có dữ liệu.

## Cập nhật
- 15 phút một lần, cả ngày. Lần chạy sau 05:00 là số chốt ca.
- Mỗi lần ghi lại toàn bộ tháng hiện tại, và cả tháng trước cho đến hết ngày 5. Vì vậy bill sửa muộn, VPS tắt hay mạng
  lỗi đều tự được bù ở lần chạy sau. (Rộng hơn mức "ba ngày gần nhất" đã nói trước đó.)
- Có lệnh chạy tay theo khoảng ngày, dùng để nạp từ ngày bắt đầu và sửa tháng đã qua.
- Ghi theo tên cột ở dòng tiêu đề. Thiếu hoặc đổi tên một cột tự động thì dừng tab đó và báo lỗi, không ghi lệch cột.
- Người sửa tay vào cột tự động sẽ bị ghi đè ở lần sau. Các cột này được đặt cảnh báo khi sửa.
- `Tổng hợp` ghi "Cập nhật lúc". Quá 1 giờ không cập nhật thì ô đổi đỏ.
- Một quán lỗi không chặn phần còn lại; lần chạy vẫn kết thúc báo lỗi để có dấu vết trên VPS.

## Kết nối Google và bảo mật
- Dùng một tài khoản dịch vụ Google (service account), chỉ được mời vào đúng file báo cáo, quyền Người chỉnh sửa.
- Khoá của tài khoản do người dùng tạo và đặt trên VPS, không vào git, không vào log.
- Tác vụ chỉ đọc database, không ghi.
- Bản Dev mặc định tắt; muốn thử thì dùng file sheet thử riêng.

## Việc người dùng cần làm khi triển khai
1. Tạo tài khoản dịch vụ trong Google Cloud, bật Google Sheets API, tải khoá và đặt lên VPS theo hướng dẫn đi kèm.
2. Tạo một file Google Sheet trống và chia sẻ quyền Người chỉnh sửa cho email của tài khoản đó.

## Nghiệm thu
- Với bộ dữ liệu thử của ba quán, từng ô bằng số tính tay, và doanh thu, bill, khách bằng trang Báo cáo Admin.
- MKT + CĐT + NV = tổng bill và tổng tiền; Booking + Walkin + CĐT + Nhân sự = sớm + muộn = tổng khách.
- Ca qua nửa đêm, giao tháng, bill huỷ rồi xuất lại, lượt nhiều bill, bàn khách lẫn, khách chưa phân loại.
- Chạy hai lần liên tiếp cho kết quả y hệt; Khách mời, Review, Note còn nguyên.
- Google trả lỗi hoặc hết hạn mức: app bán hàng không ảnh hưởng, lần sau tự bù.
- Số của mỗi quán chỉ nằm ở tab của quán đó và cột của quán đó trong `Tổng hợp`.

## Để người làm quyết định
Cách gọi API Google (thư viện hay gọi thẳng), cấu trúc module, dạng file cấu hình, cách dựng công thức `Tổng hợp`, màu sắc.
Nên theo mẫu dịch vụ sao lưu trong `deploy/systemd` và dùng lại luật đếm của `api/src/modules/reports`.

## Bổ sung 25/12/2026 (anh Hưng)
- Thêm cột Khách quen (O), Khách lạ (N), Khách Á, Khách Âu, Khách Nga vào tab tháng và Tổng hợp. Các tab đã có được chèn cột
  một lần bằng tay; tab tháng mới tự có đủ cột.
- Tab `Quy tắc đếm` giải thích luật đếm theo thao tác của Lễ tân và có cột cho quản lý xác nhận. Hệ thống không ghi vào tab này:
  đổi luật đếm trong code thì phải sửa cả tab.
