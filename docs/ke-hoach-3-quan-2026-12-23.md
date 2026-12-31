# Kế hoạch triển khai 21GAM, MID9 và Blank

**Mốc kiểm tra** · 23/12/2026 · [feat/khach-viet-nuoc-ngoai-social · a1852a3](https://github.com/Tusie69/Bar_management/tree/a1852a3a5aa1d6961966e4fc90be515cd9ca62fe). Git pull --ff-only báo đã đồng bộ. Đối chiếu 5 sheet của “Đầu việc 3 quán 21GAM, MID9, Blank.xlsx” gồm cả Dropdown options ẩn. Công thức Tổng quan đếm dòng 2–51 theo phạm vi và đợt. Đếm lại từ dữ liệu cho 22 việc chung, 19 chung cấu hình riêng, 6 MID9, 3 Blank. Theo đợt gốc lần lượt 2, 15, 9, 4, 9, 8 và 3 Admin. Có 32 P1, 17 P2, 1 P3. File ghi 002 đang làm, 49 việc chưa làm. Đây là kế hoạch, chưa thay đổi phần mềm hay dữ liệu quán.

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

## Điều kiện nghiệm thu đợt 1

| Tình huống | Kết quả cần đạt |
|---|---|
| Bàn thường tại từng quán | Check-in, gọi ba lần có món ở cả hai trạm, nhận thông báo hoàn thành, xuất tạm tính. Với tiền món 100.000đ, tạm tính không hiện VAT, bill Thu ngân 108.000đ ở mức thử 8%. Thu đủ một lần, bàn trống ở mọi máy. |
| Huỷ trực tiếp | Thử từng vai trò liên quan, huỷ trước khi thu không phải đợi duyệt. Món huỷ biến mất khỏi tiền phải thu, các máy nhận trạng thái mới. Từ chối tài khoản ngoài phạm vi quán. Nếu bill đã thu, giữ nguyên giao dịch. |
| Khách đứng MID9 | Hai nhóm cùng mở, một nhóm gọi hai lần khi chưa trả. Mỗi đơn tới đúng trạm ngay. Thu sau đúng món của nhóm đó, nhóm kia vẫn mở. Khi chuyển sang bàn thật hoặc qua giờ cắt ca, tiền chưa thu vẫn truy được. |
| 21GAM và Blank | Không hiện Social. Bàn Đứng của Blank chạy như bàn vật lý. Không lẫn tên, đơn, bàn hay tiền giữa các quán. |
| Xung đột | Hai máy đổi bàn, gửi lại đơn, huỷ trong lúc chốt hoặc cùng bấm thu. Không mất đơn, trùng phiếu, thu hai lần hay giải phóng bàn khi còn tiền chưa thu. |
| Đối soát | Tiền đã thu theo phương thức khớp giao dịch thử, khoản chưa thu còn hiển thị riêng. Cố ý tạo sai lệch trên bản sao để kiểm cảnh báo. |

Các mục A–J bên dưới phân loại theo nghiệp vụ. Thứ tự làm theo bảng đợt 1 và [phân công bốn nhóm](phan-cong-4-nhom-3-quan.md). P1–P3 giữ theo Excel.

## Đối chiếu mã nguồn theo từng giai đoạn

| Mã | Bằng chứng từ mã nguồn | Quyết định đề xuất |
|---|---|---|
| 002, 507 | api/src/modules/visits/customer-directory.repository.ts dòng 113–139 và 246 lọc theo organization_id ở một số truy vấn. web/src/domain/venue-layout/venue-data.ts dòng 53–55 tách tổ chức 11 và 12. | Xác minh ánh xạ thực tế của cả ba. Dùng cấu hình pháp nhân riêng cho hoá đơn. Nếu một tổ chức có nhiều quán, phải bổ sung phạm vi quán cho hồ sơ, khoá duy nhất và truy vấn trước khi mở. |
| 106 · Q3 | api/src/modules/visits/entry-purge.repository.ts dòng 395, 458–478 xoá reservations, visits và ghi ENTRY_PURGED. Thiết kế trong repo cho Admin xem dấu vết. | Tạm khoá đường xoá vật lý khi chuyển đổi. Thêm cờ và người, giờ ẩn, lọc tập trung. Giữ chặn khi có món hoặc bill đến khi có quy trình xử lý giao dịch. Bản ghi đã xoá không tự phục hồi bằng migration. |
| 105 · Q4 | api/src/modules/referrers/referrer.route.ts và visits/receptionist-customer-lookup.route.ts có quyền quản lý và đường sửa qua hồ sơ. Migration 0077–0079 đã liên kết cổ đông. | Theo Q12 mới, kiểm quyền sửa của tất cả vai trò liên quan trên cả hai đường cập nhật. |
| 001, 101–103 · Q2, Q16 | 0073, web/src/domain/guest-mix.ts có foreignUnknown và unclassified khác nhau. booking-sheet.tsx dòng 354 dùng GuestMixInput. api/src/modules/bookings/booking-export.ts dòng 522–527 ghép một dòng. | Bốn nhóm nhập mới. Giữ Chưa rõ trong tổng nước ngoài cũ, tách Chưa phân loại khỏi hai tổng. Khi có dữ liệu cũ, hiển thị số chưa phân loại để giải thích chênh lệch, cần duyệt ngoại lệ này. |
| 109, 112, 113 | booking-export.ts dòng 409 dùng 🍾. venue-12.ts dòng 46–47 xếp B1 trên B2. waitlist.repository.ts dòng 512, operation.repository.ts dòng 224 và reservations-page.tsx dòng 372 đang chặn vượt sức chứa. | Đổi nhãn, toạ độ và điều kiện riêng. Giữ nguyên kiểm tra bàn bận và quyền. |
| 110, 111, 210 · Q6–7, Q17 | api/src/modules/social/social.repository.ts theo dõi OPEN/PAID theo lượt. api/test/social.mysql.test.ts dòng 532 mô tả đóng ngày kể cả chưa thu. booking-export.ts dòng 841 đã loại nhóm chuyển bàn. | Dùng lại lượt để đếm. Theo Q23 mới, gửi phiếu ngay khi gọi và cho phép trả sau. Khi cắt ca, giữ giao dịch chưa xử lý trong đối soát. |
| 204, 208, 401–404 | api/src/modules/menu/import-mapping.ts dòng 337 suy trạm từ nhóm. waiter-shell.tsx dòng 47, waiter-invoice-views.tsx dòng 185, 220, 361, 414 và payment/bill-pane.tsx dòng 786, 825, 916 còn nhãn cố định. api/src/modules/bills/bill.repository.ts dòng 427 tính theo quán. | Một nguồn cấu hình thương hiệu, thanh toán, VAT. Dữ liệu tạm tính chỉ hiển thị tiền trước thuế, số thu và QR dùng tổng cuối. Chuẩn bị lưu từng dòng cho 508 từ G. |
| 503, 602, 603 | api/src/modules/reports/report.repository.ts có dailyReconciliation, combined-report.ts có báo cáo gộp. web/src/features/admin/pages/customer-profile.tsx dòng 175–176 để trống chi tiêu. | Tái sử dụng báo cáo và kiểm bằng cùng bộ bill mẫu. Tách lượt khách khỏi người chịu chi, chốt quy tắc gán bill nhóm trước khi cộng CRM. |

## Cấu hình và bộ kiểm thử hồi quy

| Mục | 21GAM | MID9 | Blank |
|---|---|---|---|
| Nhóm khách / Khách đứng | Tắt / Tắt | Bật / Bật | Bật / Tắt |
| Mở ca · nhận đặt · chia K | 17:00 · 19:00–01:00 · 21:30 | 19:30 · 19:30–23:30 · 22:30 | 17:00 · 17:00–23:30 · 21:30 |
| Điểm thả huỷ | Khung khách quầy bar | Dưới D1 | Bếp mở |
| Sức chứa | Giữ hiện tại | Bar 1–9 mỗi ghế 1, B10 là 10, V/D nâng lên 5, E/G 3–5, đứng không giới hạn | Đôi và nhóm 2–6, cảnh báo trên 6 theo 113, VIP 6, Đứng 3+3+4 |
| Admin Edit anh Bằng | Không | Có | Có |

## Danh sách thực hiện theo mã Excel

Cột dòng trỏ vào sheet Đầu việc. “Kiểm chứng” là có luồng chính trong code, “Vận hành” cần dữ liệu hoặc xác nhận thực địa. “Mới” là chưa tìm thấy luồng hoàn chỉnh tương ứng trong nhánh đã kiểm tra.

### A · Nền tảng và quyền

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **002** · 2 | P1 · Tách danh sách khách theo từng quán | Kiểm chứng | Tú kiểm tra ánh xạ tổ chức–quán. Tạo cùng SĐT ở ba nơi, thử tìm, xem chi tiết, xuất, đơn và bill bằng tài khoản MID9. Chỉ trả dữ liệu MID9, kể cả khi đổi ID trực tiếp. |
| **001** · 14 | P1 · Bật/tắt tính năng theo từng quán | Sửa | Bổ sung cờ nhóm khách dùng ở API, form, báo cáo và xuất text. Giới hạn bật Social theo quán. Kiểm cả hai cờ theo bảng cấu hình, tải lại và chuyển quán không giữ cờ cũ. |
| **601** · 25 | P1 · Cấp tài khoản Admin tổng cho anh Bằng | Vận hành | Dùng màn phân quyền nhiều quán sau 002. Kiểm bằng tài khoản thử tương đương anh Bằng, sửa được MID9 và Blank, không thấy hoặc ghi vào 21GAM. Chỉ bàn giao tài khoản thật qua kênh được duyệt. |

### B · Hồ sơ và bảo toàn dữ liệu

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **106** · 34 | P2 · Huỷ booking kiểu ẩn hoàn toàn khỏi app | Đổi thiết kế | Thay thao tác xoá vật lý bằng ẩn trong giao dịch, lưu người và thời điểm. Giải phóng bàn, loại khỏi mọi truy vấn kể cả nhật ký Admin, gợi ý, CRM, xuất, thống kê, hoàn tác và bộ nhớ đệm. Hồ sơ chỉ có lượt ẩn biến mất, hồ sơ chung giữ lượt hợp lệ. Kiểm DB vẫn còn booking. |
| **104** · 17 | P1 · Danh sách nhân viên tự thêm, sửa, ẩn | Vận hành | Nạp danh sách từng quán. Thử thêm, sửa, ẩn từ Lễ tân và Admin. Tên mới chọn được ngay, nhân viên ẩn không còn trong lựa chọn, booking cũ giữ tên. |
| **105** · 18 | P1 · Danh sách cổ đông riêng từng quán | Sửa | Cho tất cả vai trò liên quan thêm theo quyền hiện có và sửa thông tin cổ đông theo Q12, kể cả đường hồ sơ 💎. Kiểm cập nhật trên form, chống trùng và từ chối sửa chéo quán. Dữ liệu thật để sau. |
| **107** · 3 | P1 · Đổi số điện thoại sau khi đã chốt đặt bàn | Sửa | Thêm trường thay SĐT vào bản nháp sửa trên điện thoại, chỉ gửi khi đổi. Kiểm quyền, xung đột phiên bản, liên kết hồ sơ, ba số cuối mới trên hai máy và nhật ký che số. |
| **108** · 4 | P1 · Tự điền thông tin khách cũ khi đặt bàn | Sửa | Dùng tra cứu theo tên hoặc SĐT trong form sau 002 và 106. Chọn đúng người giữa hai tên trùng, tự điền theo quyền, không lộ số đầy đủ qua gợi ý, không tạo hồ sơ trùng. |

### C · Lễ tân theo quán

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **102** · 16 | P1 · Lưu số khách theo 4 nhóm: Việt, Nga, Châu Âu, Châu Á | Sửa | Giữ dữ liệu 0073 và khách cũ chưa phân loại. Đối chiếu booking, chờ, lượt và báo cáo. Kiểm tổng bằng các nhóm khi tạo mới, từ chối số âm và tổng sai, bảo toàn dữ liệu Chưa rõ cũ. |
| **101** · 15 | P1 · Form đặt bàn thêm số khách nước ngoài: Nga, Châu Âu, Châu Á | Sửa | Sau 001 và 102, thống nhất bốn bộ đếm ở đặt, sửa, walk-in, chờ và check-in. Thử 2 Việt + 2 Nga, đổi, ghép, tách rồi mở lại vẫn đủ 4. So giao diện 21GAM trước và sau. |
| **103** · 43 | P2 · Thêm 2 dòng khách Việt, khách nước ngoài vào text Zalo | Sửa | Sửa đồng thời API và bản mô phỏng. Ngay dưới tổng ghi hai dòng Tổng khách Việt và Tổng khách nước ngoài kèm Nga, Châu Âu, Châu Á. Kiểm ca toàn Việt, ca hỗn hợp và ca có dữ liệu cũ. Giữ nguyên mẫu 21GAM. |
| **109** · 50 | P2 · Icon bàn to và tên đậm cho B10 | Sửa | Giữ icon bàn và chữ đậm hiện có, đổi text thành 🪑 B10. Thử bàn trống, có khách, ghép bàn và dán vào Zalo. |
| **110** · 29 | P1 · Bàn ảo Khách đứng (khu Social) | Sửa | Dùng lại bàn Social, hiển thị Khách đứng riêng với nguồn Social. Chỉ MID9, thêm 30 lượt liên tiếp không giới hạn tổng theo số ghế, chạm xem đúng tên và số người, không áp giờ cứng 23h. |
| **111** · 30 | P1 · Đưa khách đứng vào Đếm khách và text Zalo | Sửa | Sau 110, xuất số lượt, tên và tổng khách đứng. Thử sửa nhóm, chuyển sang bàn thật, khách đã về, ẩn nhập nhầm. Mỗi khách hợp lệ tính một lần, bàn ảo không tăng số bàn thật. |
| **112** · 26 | P1 · Đổi vị trí B1 và B2 trên sơ đồ | Sửa | Đảo toạ độ B1 và B2 trong venue-12, giữ mã và ID. Xuất lại dữ liệu, so chênh lệch trước khi nạp ngoài giờ. Kiểm ảnh sơ đồ với quản lý Blank và booking có sẵn. |
| **113** · 44 | P2 · Sức chứa bàn và thông báo vượt chỗ | Sửa | Sửa ngưỡng và thay ba chặn bằng cảnh báo ở bàn chờ, danh sách đặt và hoàn tác. Gắn cảnh báo vào form. Thử 7 khách vào bàn 5 vẫn lưu, bàn bận và sai phiên bản vẫn bị chặn. |

### D · Nghiệm thu ca

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **114** · 31 | P1 · Chạy thử và nghiệm thu Lễ tân tại MID9 | Vận hành | MID9 chạy 001–002, 101–111 và 113. Quan sát, đào tạo, diễn tập ca đông có B10, khách đứng, ca qua đêm. Quản lý ký nhật ký ca sau khi xử lý lỗi chặn. |
| **115** · 27 | P1 · Chạy thử và nghiệm thu Lễ tân tại Blank | Vận hành | Blank chạy 001–002, 101–108, 112–113. Kiểm B1/B2, Bếp mở, tách ba bàn Đứng, không có Social. Đào tạo và ký biên bản ca như MID9. |

### E · Phục vụ

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **201** · 19 | P1 · Khảo sát cách phục vụ gọi món tại MID9 và Blank | Vận hành | Quan sát một ca mỗi quán mới. Ghi người, máy, điểm chuyển giao, gọi thêm, huỷ và thanh toán. Quản lý xác nhận bảng khác biệt với 21GAM. |
| **204** · 6 | P1 · Công cụ nạp thực đơn nhận file của từng quán | Sửa | Thêm mẫu Excel chung có mã món, nhóm, biến thể, đơn vị, giá và nơi làm BAR/KITCHEN. Xem trước lỗi theo dòng, chặn nơi làm sai, nhập lại không trùng, không đổi quán khác. |
| **205** · 32 | P1 · Thực đơn và giá MID9 | Vận hành | Nạp file MID9 sau 204, đối chiếu từng món, giá, ly/chai, trạng thái bán và trạm nhận. Quản lý ký danh sách chênh lệch đã xử lý. |
| **206** · 28 | P1 · Thực đơn và giá Blank | Vận hành | Làm như 205 bằng file Blank, xác nhận món chuyển đúng Bar hoặc Bếp mở, so dữ liệu 21GAM trước và sau. |
| **207** · 45 | P2 · Nhóm món mở sẵn và ghi chú nhanh theo quán | Sửa | Sau 205–206, cấu hình nhóm mở đầu và ghi chú nhanh theo quán. Giữ Signature Cocktails ở 21GAM, thử nhóm bị ẩn thì mở nhóm đang bán. |
| **208** · 20 | P1 · Hiện đúng tên và logo quán trên màn Phục vụ | Sửa | Đợt 1 hiển thị tên quán, logo bổ sung sau cho khung Phục vụ và màn gọi món. Mở cả ba trên điện thoại, không còn nhãn sai khi đổi quán hoặc thiếu logo. |
| **202** · 5 | P1 · Luồng Phục vụ: sơ đồ, gọi món, gọi thêm, huỷ món trực tiếp | Kiểm chứng | Dùng menu thử, gọi món và gọi thêm trên cả ba sơ đồ. Mọi vai trò liên quan được huỷ trực tiếp theo Q19. Kiểm API, phiếu hai trạm, tiền tạm tính và thao tác lặp. Khảo sát 201 làm sau. |
| **203** · 35 | P2 · Phục vụ đổi, ghép, tách bàn | Kiểm chứng | Sau 202, cho Lễ tân và Phục vụ đổi, ghép, tách cùng lúc. Máy thua xung đột tải lại đúng bàn, không mất món hoặc nhân đôi khách. |
| **209** · 36 | P2 · Lưu lịch sử gọi món vào hồ sơ khách | Sửa | Liên kết lượt và dòng món vào lịch sử hồ sơ. Kiểm hai lần đến, chuyển bàn, món huỷ và lượt ẩn. Chỉ thấy món đúng lần và đúng quán. |

### F · Bartender và Bếp

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **302** · 21 | P1 · Chia món về Bartender hoặc Đầu bếp | Sửa | Đợt 1 dùng món mẫu khai sẵn trạm. Một đơn hỗn hợp chuyển đúng hai máy, mỗi dòng đúng một trạm, không rơi món khi gửi lại. Nối file menu ở đợt sau. |
| **301** · 7 | P1 · Hàng đợi phiếu pha chế và báo món xong | Kiểm chứng | Sau 202 và 302, xác nhận phiếu trên máy Bar và Bếp, chuyển đang làm rồi xong. Phục vụ nhận báo đúng bàn, tải lại không mất hàng đợi. |
| **303** · 46 | P2 · Bartender gọi món cho khách ngồi quầy | Kiểm chứng | Sau 301, thử 21 ghế 21GAM, 9 ghế MID9 và B10 là bàn lớn. Blank không có ghế bar, kiểm quyền gọi theo bàn nếu quản lý yêu cầu. |
| **304** · 37 | P2 · Luồng phiếu điện tử từ gọi món đến bill | Kiểm chứng | Chạy điện tử ba lần gọi qua hai trạm, hoàn tất rồi gộp. Kiểm phiếu với 301, chỉ đóng mục khi 401 chứng minh tạm tính đủ ba đơn và bill cuối cộng VAT, làm tròn đúng. |

### G · Thu ngân cơ bản

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **402** · 22 | P1 · Tài khoản nhận tiền và nội dung chuyển khoản | Sửa | Cấu hình tài khoản và tiền tố chuyển khoản riêng qua kênh bảo mật. Bỏ mặc định 21GAM ở API và web. Quét QR thử cả ba, đối chiếu chủ tài khoản, số tiền cuối và mã bill. Thiếu cấu hình thì không phát QR sai. |
| **403** · 23 | P1 · Mẫu hoá đơn theo quán | Sửa | Đợt 1 hiển thị tên quán đúng trên tạm tính, bill cuối và in lại. Bỏ nhãn 21GAM mặc định ở quán khác. Để trống logo và địa chỉ đến khi có dữ liệu. |
| **404** · 9 | P1 · Đổi VAT tạm từ 10% sang 8% | Sửa | Cho cấu hình mức tạm theo quán và ngày hiệu lực, bỏ nhãn VAT 10% cố định. Dùng dữ liệu thử 8% cho ba nơi, 100.000 ra 8.000 VAT, phí và phụ thu vẫn khoá. Lưu mức đã áp dụng. |
| **401** · 8 | P1 · Luồng bill: tạm tính, chốt, thu tiền, bàn về Trống | Sửa | Dùng lượt và đơn thử, tách tạm tính không VAT khỏi bill chốt. Ví dụ 100.000 → 108.000 khi thử 8%. Thu tiền mặt hoặc ghi nhận chuyển khoản thử đúng một lần, giải phóng bàn sau thu. Không cần QR thật hoặc nghiệm thu tại quán để chạy thử. |
| **210** · 33 | P1 · Gọi món và tính tiền cho khách đứng | Sửa | Chuyển từng đơn ngay khi gọi dù chưa thanh toán. Thu ngân có thể thu sau theo nhóm, không thu lại các món đã trả. Kiểm gọi thêm, huỷ, chuyển bàn, mất mạng và cắt ca. Không áp dụng cho Bàn Đứng Blank. |

### H · Mở rộng và tích hợp

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **405** · 38 | P2 · Giảm giá, tách bill, trả nhiều cách, huỷ bill đã thu | Mới | Sau 401 và luật anh Luân duyệt, làm giảm giá, chia bill, thanh toán kết hợp và đảo giao dịch đã thu. Kiểm phân bổ VAT và đồng lẻ, tổng bill con khớp, lưu người duyệt giảm và huỷ, tiền hoàn khớp báo cáo. |
| **406** · 39 | P2 · Nhập file bán hàng từ iPOS (tạm thời) | Mới | Nhập Excel/CSV theo quán và ngày từ ba mẫu iPOS, kiểm dòng lỗi, chống trùng, so tổng ngày thật. Tách nguồn đối chiếu khỏi doanh thu nội bộ. Không làm API iPOS. **31/12:** giai đoạn 1 (D07, theo bill) đã làm ở nhánh `feat/doi-chieu-ipos` cho MID9 và Blank, chưa lên develop. Còn D08 (theo món, chờ thực đơn thật) và file của 21GAM. |
| **407** · 10 | P1 · Báo cáo cuối ca tự tổng hợp | Sửa | Theo mẫu anh Bằng, xác định nguồn chi, thêm nhập khoản chi có người ghi nếu thiếu. Tổng hợp theo ca sau 401, đối chiếu 503, thử ca qua nửa đêm và hoàn tiền. |
| **408** · 47 | P2 · Tự gửi báo cáo vào nhóm Zalo | Mới | Sau 407, cấu hình nhóm theo quán, ghi hàng đợi gửi có khoá quán + ca + loại báo cáo. Thử mạng lỗi, gửi lại và hai tiến trình cùng chạy. Xác minh nhóm nhận đúng một tin, giữ nút sao chép. |

### I · Kế toán

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **501** · 24 | P1 · Khảo sát việc của Kế toán ở ba quán | Vận hành | Khởi động từ A. Phỏng vấn từng Kế toán về phần mềm, biểu mẫu, ngày ghi nhận, thu chi, thuế, kho và hoá đơn. Lấy ba bộ mẫu đã che dữ liệu nhạy cảm và người xác nhận. |
| **502** · 11 | P1 · Vai Kế toán, tách theo từng quán | Mới | Sau 501, bổ sung vai Kế toán, đăng nhập, quyền API và menu Admin theo ma trận đã duyệt. Mỗi quán một tài khoản, thử URL và truy vấn trực tiếp sang hai quán còn lại phải bị từ chối. |
| **503** · 12 | P1 · Đối soát cuối ngày | Kiểm chứng | Dựng ca thử ngay, ghép với 401 để kiểm phải thu, đã thu, bill mở và chênh lệch. Thử ngày thật vào giai đoạn sau. |
| **504** · 48 | P2 · Đối chiếu với sao kê ngân hàng | Mới | Sau 406 và 503, nhập sao kê, ghép theo mã, tiền, thời gian. Tách thiếu, trùng, lệch và giao dịch qua ngày. Kiểm ba nguồn một ngày thật, truy về từng dòng sai. |
| **505** · 49 | P2 · Quản lý kho | Mới | Sau 502, kiểm tra nhánh khác với Tú và Nam. Thiết kế kho từng quán, đơn vị quy đổi, nhập, xuất, kiểm kê, điều chỉnh và định mức nếu dùng. Kiểm tồn đầu + nhập − xuất ± điều chỉnh = tồn cuối một ngày thật. |
| **508** · 40 | P2 · VAT riêng cho từng sản phẩm | Mới | Sau 404, 505 và danh mục Kế toán, cấu hình VAT từng món tại Kho. Chốt thuế từng dòng, quy tắc làm tròn và phân bổ giảm giá. Thử 100.000 × 8% + 100.000 × 10% ra 18.000 VAT, bill cũ giữ nguyên. |
| **507** · 13 | P1 · Hoá đơn điện tử | Mới | Để trống nhà cung cấp theo Q30. Khi triển khai sau, dùng chung pháp nhân, phân nguồn quán, chống gửi trùng và kiểm một hoá đơn thử mỗi quán trước khi bỏ iPOS. |
| **506** · 51 | P3 · Công nợ khách | Mới | Chờ anh Luân duyệt quyền, hạn mức, hạn trả, thu một phần và xử lý nợ. Lập sổ theo khách và quán, thử ghi nợ, trả dần, tất toán, đảo bút toán và đối chiếu dư nợ. |

### J · Báo cáo và CRM

| Mã · dòng | Đầu việc | Đánh giá | Cách làm và nghiệm thu |
|---|---|---|---|
| **602** · 41 | P2 · Báo cáo từng quán và gộp ba quán | Kiểm chứng | Sau 401 và 503, so báo cáo cùng kỳ với ba tổng riêng bằng tài khoản đủ quyền. Anh Bằng chỉ có tổng hai quán. Kiểm hoàn tiền và nguồn iPOS không cộng trùng. |
| **603** · 42 | P2 · CRM: tổng chi tiêu và lọc theo tệp khách | Sửa | Sau 102, 106, 209 và 401, tính chi tiêu từ bill đã thu trừ hoàn, tránh nhân bản khi nối dòng món. Lọc lượt có khách Nga ở MID9, không suy quốc tịch cá nhân từ nhóm. Kiểm ca hỗn hợp và khách cùng số ở quán khác. |

## Dữ liệu và tích hợp để sau

Để trống menu thật, logo, địa chỉ, nhân viên, cổ đông, tài khoản nhận tiền, báo cáo ca, file iPOS, sao kê, mẫu kho, định lượng, VAT từng món, mẫu hoá đơn và nhà cung cấp. Không tự điền dữ liệu sản xuất. Dùng menu giả lập trong môi trường thử, không tạo QR nhận tiền thật. Mức 8% chỉ dùng cho ví dụ kiểm thử.

Đợt sau xét tiếp các mục Lễ tân còn lại, khảo sát và nạp dữ liệu, QR, CRM, báo cáo Zalo, kho, kế toán, công nợ, thanh toán nâng cao và hoá đơn điện tử. Lịch triển khai để mở.

## Kiểm chứng và triển khai

**Đã chạy tại máy phát triển** · pnpm typecheck qua cả api và web. Vitest qua 115 test API trong 7 file và 68 test web trong 10 file. API gồm guest-mix, table-capacity, menu-import-mapping, bill-total, booking-export, tu51-export-text, export-from-floor-layout. Web lọc guest-mix, social, purge-entry. Node 25.8.0 có cảnh báo vì dự án yêu cầu Node 24. Các bài này kiểm hành vi hiện tại, kể cả hành vi khác Excel.

**Chưa chạy** · Toàn bộ bộ test, MySQL, trình duyệt đa máy, máy chủ quán và giao dịch thật. Thứ tự đề xuất cho lần triển khai đầu tiên như sau.

1. Dùng Node 24 và MySQL thử riêng có tên kết thúc bằng _test, bật RUN_MYSQL_INTEGRATION=1. Chạy migration mới từ DB trống và từ bản sao trước 0073. Chạy multi-venue-isolation, cross-venue-session, multi-venue-accounts, venue-settings, guest-mix, entry-purge, social và menu-import-idempotency. Kiểm số bài thực chạy, không tính bài bị bỏ qua.
2. Đợt 1 ưu tiên các ca nghiệm thu phía trên. Khi làm 106 ở đợt sau, viết test tái hiện trước khi sửa. Bổ sung trường ẩn bằng migration mới, kiểm truy vấn đọc, báo cáo, idempotency và đường hoàn tác. Thử tài khoản ít quyền ở cả ba quán. Với 002 và 106, bất kỳ lộ dữ liệu hoặc mất booking đều chặn phát hành.
3. Chạy lint, typecheck, toàn bộ test, build và các luồng e2e:mobile, e2e:waiter-tables, e2e:waiter-order, e2e:preparation, e2e:tu50. Bổ sung kịch bản đa máy từ đặt bàn tới thu tiền thử, khách đứng và đóng ca. Thử mất mạng, gửi trùng, ca qua đêm. Ghi kết quả theo mã, quán, commit và vai trò.
4. Khi triển khai thật, sao lưu và thử phục hồi trước khi nạp sơ đồ, menu hoặc đổi dữ liệu. Bật từng quán, đề xuất MID9 trước để kiểm Social rồi Blank, giữ 21GAM làm mốc hồi quy. Khi sai số tiền, lẫn quán hoặc mất dữ liệu, dừng luồng mới, tắt cờ, giữ giao dịch để đối soát và quay về phiên bản tương thích. Không phục hồi đè lên giao dịch phát sinh.
5. Khi chuẩn bị thay iPOS, chạy song song iPOS theo ngày, chỉ định một nguồn phát hành hoá đơn cho mỗi giao dịch. Chỉ ngừng iPOS từng quán khi đã khớp tiền, xử lý chênh lệch, Kế toán xác nhận VAT và hoá đơn thử, quản lý ký nghiệm thu, có phương án dự phòng. Tiếp tục theo dõi các mã còn mở đến khi đủ 50 biên bản hoặc kết quả nghiệm thu tương ứng.
