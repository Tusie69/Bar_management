# Phân công 4 nhóm triển khai song song cho 3 quán

[Chi tiết từng mã và phạm vi theo quán](ke-hoach-3-quan-2026-12-23.md) · Mốc a1852a3

## Đợt 1 · Phục vụ → Bar/Bếp → Thu ngân

Mục tiêu là chạy được một lượt từ khi có khách đến khi thu đủ và trả bàn trên ba quán. Dùng dữ liệu thử biệt lập. Phần cần dữ liệu thật để trống, không chờ quán gửi file. Giữ toàn bộ 50 mã để theo dõi. Đợt 1 tập trung vào 14 mã, một số chỉ làm phần cần thiết cho luồng bán hàng. 36 mã còn lại và phần mở rộng của 14 mã chuyển sang đợt sau.

**Quyết định mới nhất của chủ dự án** áp dụng trước mô tả cũ trong Excel. Số Q dưới đây thuộc danh sách 32 câu hỏi trao đổi sau khi đọc Excel. Các đề xuất chưa được trả lời vẫn là đề xuất.

- **Q12 · 105** — Mọi vai trò liên quan đến quản lý cổ đông được sửa thông tin trong quán được phân quyền. Áp dụng đồng nhất trên giao diện và API. Không tự mở thêm quyền xoá hoặc ẩn. Thực hiện khi quay lại phần cổ đông.
- **Q19 · 202** — Mọi vai trò liên quan đến xử lý món được trực tiếp huỷ món trong phạm vi quán, không cần cấp khác duyệt. Đồng bộ trạng thái cho Phục vụ, Bar/Bếp và Thu ngân. Đề xuất ghi người huỷ, thời điểm và lý do. Quyền huỷ món không bao gồm huỷ bill đã thu hay hoàn tiền.
- **Q23 · 210** — Khách đứng MID9 gọi món là chuyển ngay đến Bar/Bếp. Khách có thể thanh toán sau tại Thu ngân. Giữ riêng từng nhóm và theo dõi món chưa thu. Đề xuất gộp các lần gọi chưa thu cùng nhóm khi chốt, vẫn lưu từng đơn. Thanh toán sau trong lượt không tự tạo công nợ 506.
- **Q30 · 507** — Để trống nhà cung cấp hoá đơn điện tử. Hoãn tích hợp.

| Nhóm | Mã đợt 1 | Việc có thể khởi động ngay |
|---|---|---|
| 1 · Lượt khách | 002, 001, 110 | Kiểm cách ly ba quán, dùng check-in sẵn có, cung cấp lượt bàn thật và hai nhóm đứng MID9. Chỉ xử lý phần cờ Social của 001. |
| 2 · Phục vụ | 202, 302, 301, 203, 208, 304 | Dùng menu thử có món Bar và Bếp, làm gửi, gọi thêm, huỷ trực tiếp, đổi bàn, nhận trạng thái và gộp tạm tính. Hiện đúng tên quán. |
| 3 · Thu ngân | 401, 210, 403, 404 | Dùng đơn mẫu để làm tạm tính, chốt bill, thu tiền mặt hoặc ghi nhận chuyển khoản thử, thanh toán sau cho nhóm đứng. Dùng tên quán và mức thuế thử. |
| 4 · Kiểm thử và đối soát | 503 + kiểm thử liên nhóm | Tạo ca thử và kiểm tra quyền, chạy nhiều máy, mô phỏng mất mạng, gửi trùng, thu đồng thời và lệch tiền. Đối chiếu bill mở, đã thu và món huỷ. |

## Phối hợp khi làm song song

Tạo bốn nhánh từ cùng mốc, mỗi nhóm có cơ sở dữ liệu thử riêng. Thống nhất mã quán, lượt, đơn, dòng món, trạng thái huỷ và số tiền đã thu trong vòng đầu. Dùng cùng kịch bản mẫu để phát triển độc lập, sau đó ghép các module trên môi trường thử.

Nhóm 1 sở hữu lượt và chuyển bàn. Nhóm 2 sở hữu đơn, huỷ món và phiếu Bar/Bếp. Nhóm 3 sở hữu tạm tính, chốt và thu tiền. Nhóm 4 sở hữu bộ kiểm thử liên nhóm, quyền và đối soát. Khi cần sửa file chung, nhóm phụ trách module thực hiện thay đổi. Mỗi mã chỉ có một đầu mối nghiệm thu.

## Điều kiện nghiệm thu đợt 1

| Tình huống | Kết quả cần đạt |
|---|---|
| Bàn thường tại từng quán | Check-in, gọi ba lần có món ở cả hai trạm, nhận thông báo hoàn thành, xuất tạm tính. Với tiền món 100.000đ, tạm tính không hiện VAT, bill Thu ngân 108.000đ ở mức thử 8%. Thu đủ một lần, bàn trống ở mọi máy. |
| Huỷ trực tiếp | Thử từng vai trò liên quan, huỷ trước khi thu không phải đợi duyệt. Món huỷ biến mất khỏi tiền phải thu, các máy nhận trạng thái mới. Từ chối tài khoản ngoài phạm vi quán. Nếu bill đã thu, giữ nguyên giao dịch. |
| Khách đứng MID9 | Hai nhóm cùng mở, một nhóm gọi hai lần khi chưa trả. Mỗi đơn tới đúng trạm ngay. Thu sau đúng món của nhóm đó, nhóm kia vẫn mở. Khi chuyển sang bàn thật hoặc qua giờ cắt ca, tiền chưa thu vẫn truy được. |
| 21GAM và Blank | Không hiện Social. Bàn Đứng của Blank chạy như bàn vật lý. Không lẫn tên, đơn, bàn hay tiền giữa các quán. |
| Xung đột | Hai máy đổi bàn, gửi lại đơn, huỷ trong lúc chốt hoặc cùng bấm thu. Không mất đơn, trùng phiếu, thu hai lần hay giải phóng bàn khi còn tiền chưa thu. |
| Đối soát | Tiền đã thu theo phương thức khớp giao dịch thử, khoản chưa thu còn hiển thị riêng. Cố ý tạo sai lệch trên bản sao để kiểm cảnh báo. |

## Nhóm 1 · Lượt khách, Lễ tân và sơ đồ (17 mã)

| Mã | Dòng Excel | Ưu tiên gốc | Phạm vi | Công việc | Giai đoạn |
|---|---|---|---|---|---|
| 002 | 2 | P1 | Chung | Tách danh sách khách theo từng quán | Đợt 1 |
| 001 | 14 | P1 | Chung, cấu hình riêng | Bật/tắt tính năng theo từng quán | Đợt 1 |
| 110 | 29 | P1 | Riêng MID9 | Bàn ảo Khách đứng (khu Social) | Đợt 1 |
| 106 | 34 | P2 | Chung | Huỷ booking kiểu ẩn hoàn toàn khỏi app | Để sau |
| 104 | 17 | P1 | Chung, cấu hình riêng | Danh sách nhân viên tự thêm, sửa, ẩn | Để sau |
| 105 | 18 | P1 | Chung, cấu hình riêng | Danh sách cổ đông riêng từng quán | Để sau |
| 107 | 3 | P1 | Chung | Đổi số điện thoại sau khi đã chốt đặt bàn | Để sau |
| 108 | 4 | P1 | Chung | Tự điền thông tin khách cũ khi đặt bàn | Để sau |
| 102 | 16 | P1 | Chung, cấu hình riêng | Lưu số khách theo 4 nhóm: Việt, Nga, Châu Âu, Châu Á | Để sau |
| 101 | 15 | P1 | Chung, cấu hình riêng | Form đặt bàn thêm số khách nước ngoài: Nga, Châu Âu, Châu Á | Để sau |
| 103 | 43 | P2 | Chung, cấu hình riêng | Thêm 2 dòng khách Việt, khách nước ngoài vào text Zalo | Để sau |
| 109 | 50 | P2 | Riêng MID9 | Icon bàn to và tên đậm cho B10 | Để sau |
| 111 | 30 | P1 | Riêng MID9 | Đưa khách đứng vào Đếm khách và text Zalo | Để sau |
| 112 | 26 | P1 | Riêng Blank | Đổi vị trí B1 và B2 trên sơ đồ | Để sau |
| 113 | 44 | P2 | Chung, cấu hình riêng | Sức chứa bàn và thông báo vượt chỗ | Để sau |
| 114 | 31 | P1 | Riêng MID9 | Chạy thử và nghiệm thu Lễ tân tại MID9 | Để sau |
| 115 | 27 | P1 | Riêng Blank | Chạy thử và nghiệm thu Lễ tân tại Blank | Để sau |

## Nhóm 2 · Phục vụ, Bar/Bếp, menu và CRM (14 mã)

| Mã | Dòng Excel | Ưu tiên gốc | Phạm vi | Công việc | Giai đoạn |
|---|---|---|---|---|---|
| 202 | 5 | P1 | Chung | Luồng Phục vụ: sơ đồ, gọi món, gọi thêm, huỷ món trực tiếp | Đợt 1 |
| 302 | 21 | P1 | Chung, cấu hình riêng | Chia món về Bartender hoặc Đầu bếp | Đợt 1 |
| 301 | 7 | P1 | Chung | Hàng đợi phiếu pha chế và báo món xong | Đợt 1 |
| 203 | 35 | P2 | Chung | Phục vụ đổi, ghép, tách bàn | Đợt 1 |
| 208 | 20 | P1 | Chung, cấu hình riêng | Hiện đúng tên quán trên màn Phục vụ, logo bổ sung sau | Đợt 1 |
| 304 | 37 | P2 | Chung | Luồng phiếu điện tử từ gọi món đến bill | Đợt 1 |
| 201 | 19 | P1 | Chung, cấu hình riêng | Khảo sát cách phục vụ gọi món tại MID9 và Blank | Để sau |
| 204 | 6 | P1 | Chung | Công cụ nạp thực đơn nhận file của từng quán | Để sau |
| 205 | 32 | P1 | Riêng MID9 | Thực đơn và giá MID9 | Để sau |
| 206 | 28 | P1 | Riêng Blank | Thực đơn và giá Blank | Để sau |
| 207 | 45 | P2 | Chung, cấu hình riêng | Nhóm món mở sẵn và ghi chú nhanh theo quán | Để sau |
| 303 | 46 | P2 | Chung, cấu hình riêng | Bartender gọi món cho khách ngồi quầy | Để sau |
| 209 | 36 | P2 | Chung | Lưu lịch sử gọi món vào hồ sơ khách | Để sau |
| 603 | 42 | P2 | Chung | CRM: tổng chi tiêu và lọc theo tệp khách | Để sau |

## Nhóm 3 · Thu ngân và thanh toán (9 mã)

| Mã | Dòng Excel | Ưu tiên gốc | Phạm vi | Công việc | Giai đoạn |
|---|---|---|---|---|---|
| 401 | 8 | P1 | Chung | Luồng bill: tạm tính, chốt, thu tiền, bàn về Trống | Đợt 1 |
| 210 | 33 | P1 | Riêng MID9 | Khách đứng gọi món ngay, được thanh toán sau | Đợt 1 |
| 403 | 23 | P1 | Chung, cấu hình riêng | Mẫu hoá đơn theo quán | Đợt 1 |
| 404 | 9 | P1 | Chung | Đổi VAT tạm từ 10% sang 8% | Đợt 1 |
| 402 | 22 | P1 | Chung, cấu hình riêng | Tài khoản nhận tiền và nội dung chuyển khoản | Để sau |
| 405 | 38 | P2 | Chung | Giảm giá, tách bill, trả nhiều cách, huỷ bill đã thu | Để sau |
| 508 | 40 | P2 | Chung | VAT riêng cho từng sản phẩm | Để sau |
| 507 | 13 | P1 | Chung | Hoá đơn điện tử | Để sau |
| 506 | 51 | P3 | Chung | Công nợ khách | Để sau |

## Nhóm 4 · Kiểm thử, đối soát, Admin và Kế toán (10 mã)

| Mã | Dòng Excel | Ưu tiên gốc | Phạm vi | Công việc | Giai đoạn |
|---|---|---|---|---|---|
| 503 | 12 | P1 | Chung | Đối soát cuối ngày | Đợt 1 |
| 501 | 24 | P1 | Chung, cấu hình riêng | Khảo sát việc của Kế toán ở ba quán | Để sau |
| 502 | 11 | P1 | Chung | Vai Kế toán, tách theo từng quán | Để sau |
| 601 | 25 | P1 | Chung, cấu hình riêng | Cấp tài khoản Admin tổng cho anh Bằng | Để sau |
| 505 | 49 | P2 | Chung, cấu hình riêng | Quản lý kho | Để sau |
| 406 | 39 | P2 | Chung | Nhập file bán hàng từ iPOS (tạm thời) | Để sau |
| 504 | 48 | P2 | Chung, cấu hình riêng | Đối chiếu với sao kê ngân hàng | Để sau |
| 407 | 10 | P1 | Chung | Báo cáo cuối ca tự tổng hợp | Để sau |
| 408 | 47 | P2 | Chung, cấu hình riêng | Tự gửi báo cáo vào nhóm Zalo | Để sau |
| 602 | 41 | P2 | Chung | Báo cáo từng quán và gộp ba quán | Để sau |

