# Phiên 2: Thu ngân

Đọc `quy-tac-chung.md` cùng thư mục trước.
**Nhánh:** `claude/dot3-thu-ngan` · **MySQL thử:** cổng 3412 · **Migration:** 0094–0099
**Phần được sửa:** `api/src/modules/bills`, trang Đối soát và phần tiền trong `reports`, `web/src/features/payment`, cấu hình tài khoản nhận tiền.
**Không sửa:** `orders`, `preparation` (Phiên 1), `inventory`, vai Kế toán, cách tính VAT (Phiên 3).

Làm lần lượt, mỗi việc một commit. Việc nào xong thì báo trước, không cần chờ hết sáu việc.
Giữ nguyên: giá chưa gồm VAT, cộng VAT ở bill cuối (Q26); cả ba quán làm tròn lên hàng nghìn (Q66); chưa trả đủ thì chưa đóng bill (Q59).

## Việc 1. Ảnh chuyển khoản và tài khoản dự phòng (Q29, Q58, Q59, Q69)
- Thu ngân lưu ảnh chuyển khoản vào bill, rồi mới bấm xác nhận sau khi thấy ngân hàng báo tiền về. Hệ thống chưa nối ngân hàng, nên không được ghi là "hệ thống đã xác nhận".
- Khi quán bật tính năng này thì ảnh là bắt buộc; nếu không chụp được thì phải ghi lý do.
- Repo chưa có phần tải ảnh. Chọn chỗ lưu có trong bản sao lưu; giới hạn loại file và dung lượng; bỏ thông tin vị trí trong ảnh; chỉ người có quyền xem bill của quán đó mở được. Ghi rõ cách lưu và dung lượng dự kiến trong báo cáo.
- Mỗi quán khai được tài khoản chính và tài khoản dự phòng ở trang Cấu hình. Lúc thu, Thu ngân chuyển sang tài khoản dự phòng được; bill ghi đã dùng tài khoản nào. Cả hai lỗi thì thu tiền mặt.
- Khách chuyển thừa: trả lại bằng tiền mặt và ghi vào két ở Việc 3.

## Việc 2. Huỷ bill đã thu (Q38, Q61)
- Người được tích quyền thì huỷ được, bắt buộc ghi lý do, lưu nhật ký.
- Bill huỷ vẫn ghi nó thuộc bàn nào, lượt nào. Bàn đã có khách mới thì đưa khoản cũ vào danh sách "chưa thu" riêng, không gắn lại vào bàn.
- Ghi cách hoàn (tiền mặt hoặc chuyển khoản), số tiền, người hoàn. Doanh thu và Đối soát phải trừ đúng, kể cả khi huỷ sang ca sau.
- PO chưa trả lời: được huỷ trong bao lâu. Tạm cho phép trong ca hiện tại; ca cũ thì chỉ Admin có quyền sửa hoặc Chủ quán.

## Việc 3. Tiền đầu ca và đếm két (Q57)
- Nhập tiền đầu ca, ghi các khoản chi từ két (lý do, nhóm chi), đếm tiền cuối ca, hệ thống báo lệch, người nhận ca xác nhận.
- Tiền phải có = đầu ca + tiền mặt đã thu − tiền mặt đã hoàn − chi từ két.
- Khoản thu sau 05:00 cho ca trước được ghi riêng như trang Đối soát đang làm.
- PO chưa cho mức lệch được chấp nhận: hiện số lệch và bắt ghi lý do khi khác 0, không chặn.
- Phiên 3 sẽ đọc các khoản chi này cho báo cáo, nên ghi rõ tên bảng và cột trong báo cáo.

## Việc 4. Ghi nợ (Q28, Q39, Q62)
Luật PO đã cho: khách ghi nợ phải gắn một nhân viên của quán đứng ra (ví dụ "Công - LT", "Khánh - Bar"), nhân viên đó có định mức.
- Dùng danh sách nhân viên có sẵn (`booking_referrers`, loại STAFF). Lưu tên khách, SĐT đã mã hoá theo cách hiện có, người đứng ra, người ghi, bill và số tiền.
- Định mức khai cho từng nhân viên; chưa khai thì không ghi nợ được. Vượt định mức thì chặn, trừ khi Admin có quyền sửa hoặc Chủ quán duyệt kèm lý do.
- Có danh sách nợ theo khách và theo nhân viên, ghi trả từng phần, lịch sử. Tiền trả nợ tính vào két của ca thu, không cộng doanh thu lần hai.
- Khách bỏ đi không trả: ghi nợ nếu có người đứng ra. Không có ai đứng ra thì giữ ở mục chưa thu, kèm ghi chú.
- **Không tự trừ lương.** Chỉ hiện danh sách khoản vượt định mức để quản lý quyết định. PO nói luồng này còn cần bàn thêm.
- Phương thức `CREDIT` đang bị khoá ở database, API và route; mở đủ cả ba lớp và chỉ khi quán bật.

## Việc 5. Thu chung nhiều bàn không ghép (Q65)
- Chọn nhiều bill của cùng quán để thu một lần. Bill tổng ghi rõ từng bill thuộc bàn nào.
- Giữ nguyên từng bill gốc và cách làm tròn của từng bill; tổng thu bằng tổng các bill.
- Thu một lần phải xong hết hoặc không bill nào được thu. Huỷ thì huỷ được cả lần thu.
- Dùng được cho nhóm khách đứng ở MID9.

## Việc 6. Ghi nhận quẹt thẻ (Q28, Q70)
- Thêm cách trả "Thẻ", tắt mặc định, bật cho quán có máy. Thu ngân quẹt trên máy của ngân hàng rồi ghi mã giao dịch vào bill. Không nhập và không lưu số thẻ.
- Đối soát tách riêng tiền mặt, chuyển khoản, thẻ, ghi nợ.

## Chưa làm, chờ PO
- Giảm giá, voucher (Q36); tách bill (Q37); đặt cọc (Q63); ngoại tệ (Q70).
- Quỹ hằng tháng cho cổ đông (Q64): PO nói khó, bàn thêm sau. Chỉ viết một trang đề xuất và các câu cần hỏi.
- Mẫu bill, logo, khổ giấy (Q33, Q34); thông tin hoá đơn công ty ghi ngoài hệ thống (Q67).
