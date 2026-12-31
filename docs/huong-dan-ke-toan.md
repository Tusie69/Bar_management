# Hướng dẫn kế toán

Mở `/ketoan` và đăng nhập bằng tài khoản Kế toán của quán. Tài khoản chỉ thấy số liệu của quán mình, và không sửa được bill, giá, VAT hay tài khoản nhận tiền.

| Thẻ | Có gì |
| --- | --- |
| Doanh thu | Từng ngày: số bill, trước VAT, VAT, làm tròn, doanh thu, tiền theo hình thức. Chỉ tính bill đã thu |
| Bill | Mọi bill trong kỳ, kể cả chưa thu và đã hủy. Bấm **Xem** để thấy các món |
| Đối soát | Một ngày: phải thu, đã thu, bill lệch, bill chưa thu |
| Phiếu nhập | Từng dòng hàng nhập kho, thành tiền trước VAT |
| Đối chiếu iPOS | Chỉ quán đã khai cửa hàng iPOS mới có. Từng đêm khớp hay lệch giữa iPOS và app |
| Mức VAT | Mức của từng món và mặt hàng. Bấm **Chưa có mức** để xem món còn thiếu |

## Xuất file

1. Chọn kỳ: bấm sẵn Tháng này, Tháng trước, hoặc tự chọn hai ngày. Mỗi lần tối đa 92 ngày.
2. Bấm **Xuất Excel**.

File có đủ mọi dòng, kể cả khi màn hình chỉ hiện 200 dòng đầu. Ngày kinh doanh của một ca qua nửa đêm là ngày bắt đầu ca, nên bill thu lúc 1 giờ sáng vẫn thuộc hôm trước.

## Đối chiếu iPOS

1. Trên iPOS, mở **D07 - Bảng kê chi tiết hoá đơn bán hàng**, chọn khoảng ngày (tối đa 3 tháng), bấm **Xuất báo cáo**. Đêm vừa rồi thì xuất sau 15:00.
2. Trong app, mở thẻ **Đối chiếu iPOS**, bấm **Tải file D07**, chọn file. App cho xem trước, chưa lưu gì.
3. Kiểm khoảng ngày và số bill rồi bấm **Nhập**. Nếu app hỏi khoảng ngày, chọn đúng khoảng ngày đã chọn trên iPOS.
4. Đêm nào **Lệch** thì bấm **Xem** để thấy bill chỉ có một bên hoặc khác tiền.

Chủ quán và Admin xem cùng nội dung ở Trang Quản trị, mục **Tài chính → Đối chiếu iPOS**.

Nhầm file thì bấm **Gỡ** ở lần nhập gần nhất. Tải lại cùng một file không làm số tăng gấp đôi. Số iPOS chỉ để so, không cộng vào doanh thu.

App so tiền món trước giảm giá, phí và VAT. Cặp bill là gợi ý theo bàn, tiền và giờ, nên bill lệch cần người xem lại.

## Khai mức VAT

Mặc định tài khoản chỉ xem được mức VAT. Muốn khai, nhờ Admin tick quyền “Khai VAT hàng và món” cho mình. Khi đã có quyền: chọn các dòng cần đổi, ghi mức từ 8 đến 10, bấm **Lưu mức VAT**. Chai hoặc lon bán nguyên thì chọn mặt hàng tương ứng trong kho để lấy cùng mức.

Bill **chưa** dùng các mức này; mọi món vẫn tính theo mức chung của quán.
