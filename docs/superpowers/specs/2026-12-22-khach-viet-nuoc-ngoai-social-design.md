# Khách Việt / nước ngoài, bàn Social, xóa nhập nhầm, cổ đông, B10 — thiết kế

> 22/12/2026. Người dùng chốt từng điểm qua trao đổi rồi giao thẳng cho agent làm ("bạn tự chia việc cho
> subagent và bắt đầu làm"). Điểm ghi *(đề xuất)* là đề xuất của Claude đã nói với người dùng, chưa bị phản đối.
> Ngoài phạm vi: giảm giá, tách bill, máy in, nhập iPOS, gửi Zalo tự động, mở rộng Admin/CRM (thiết kế riêng sau).

## Vì sao
Quán sẽ gọi món và thu tiền trên app mới (bỏ iPOS). Lễ tân cần nhập đúng tệp khách và khách đứng, để anh Bằng
đọc được số liệu mỗi ca mà không ai phải tổng hợp tay.

## 1. Đếm khách theo tệp
- Đếm riêng từng nhóm: Việt, Nga, Âu, Á, và khách nước ngoài "Chưa rõ". Tổng số khách = tổng năm số, không nhập riêng.
- *(đề xuất)* Mỹ, Úc, phương Tây tính vào Âu; Hàn, Nhật, Trung và châu Á khác tính vào Á.
- Áp dụng cho đặt bàn, walk-in, bàn chờ; sửa lại được lúc check-in. Phần nước ngoài thu gọn khi bằng 0.
- Dữ liệu cũ giữ tổng, ghi là "chưa phân loại"; không suy đoán.
- Text Zalo: `5p (2 Việt, 2 Nga, 1 Á)`; bàn toàn khách Việt hoặc chưa phân loại in như cũ (`5p`). Cuối bản có dòng
  `Khách Việt: 86 | Nước ngoài: 34 (Nga 12, Âu 15, Á 7)`.
- Admin: số từng nhóm theo khoảng ngày và theo ngày.

## 2. Xóa hẳn lượt nhập nhầm
- Xóa booking / lượt walk-in / dữ liệu vừa nhập, kể cả hồ sơ khách nếu hồ sơ đó chỉ sinh ra từ lần nhập này.
  Khách cũ giữ nguyên hồ sơ và lịch sử.
- Chỉ khi chưa có món và chưa có bill. Không tính vào Bàn Huỷ hay báo cáo nào.
- Để lại đúng một dòng nhật ký: ai, lúc nào, bàn nào. Không tên, không SĐT. Chỉ Admin xem.
- Dấu vết xem/xuất SĐT đã có (không chứa thông tin khách, chỉ có mã) được giữ: xóa chúng là mở đường xem SĐT khách
  rồi phi tang. *(đề xuất)*

## 3. Cổ đông
*(đề xuất)* Lễ tân chỉ chọn tên. Chỉ Chủ quán/Admin thêm, sửa, ẩn. Danh sách nhân viên giữ như cũ (Lễ tân sửa được).

## 4. B10 (quán MID9)
Sơ đồ: icon cái bàn riêng và chữ mã bàn đậm. Text: `-🍾 B10 (BÀN TO): ...`.

## 5. Bàn ảo Social
- Một loại bàn riêng nhận nhiều nhóm cùng lúc, không giới hạn. Mỗi nhóm có bill riêng: Phục vụ chọn nhóm để gọi món,
  Thu ngân thu theo nhóm.
- Thêm nhanh khách lẻ không cần tên; sửa được số khách của nhóm.
- Nhóm còn món/bill chưa trả thì không đóng được. Xếp nhóm vào bàn thật thì bill đi theo.
- Chạm (điện thoại) hoặc di chuột (máy tính) vào Social: danh sách nhóm. Vào text Zalo.
- Bật/tắt theo quán trong Cài đặt, mặc định tắt. Tự về 0 lúc 05:00 theo cơ chế đóng ngày sẵn có.
- Phục vụ thấy tên nhóm Social (cần để chọn đúng nhóm), không bao giờ thấy SĐT.

## Cách đã chọn
Chia việc theo tính năng trọn vẹn (A) thay vì theo lớp máy chủ/giao diện (B): mỗi việc tự kiểm tra và dùng được ngay.
Social dùng lại lượt khách (`visits`) + một bàn loại mới, thay vì bảng riêng: gọi món, bill, đóng ngày, đổi bàn chạy
lại được nguyên vẹn.
