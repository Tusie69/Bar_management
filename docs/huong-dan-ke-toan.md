# Hướng dẫn kế toán

Mở `/ketoan` và đăng nhập bằng tài khoản Kế toán của quán. Tài khoản chỉ thấy số liệu của quán mình, và chỉ xem, không sửa được bill, giá, VAT hay tài khoản nhận tiền.

| Thẻ | Có gì |
| --- | --- |
| Doanh thu | Từng ngày: số bill, trước VAT, VAT, làm tròn, doanh thu, tiền theo hình thức. Chỉ tính bill đã thu |
| Bill | Mọi bill trong kỳ, kể cả chưa thu và đã hủy. Bấm **Xem** để thấy các món |
| Đối soát | Một ngày: phải thu, đã thu, bill lệch, bill chưa thu |
| Phiếu nhập | Từng dòng hàng nhập kho, thành tiền trước VAT |
| Mức VAT | Mức của từng món và mặt hàng. Bấm **Chưa có mức** để xem món còn thiếu |

## Xuất file

1. Chọn kỳ: bấm sẵn Tháng này, Tháng trước, hoặc tự chọn hai ngày. Mỗi lần tối đa 92 ngày.
2. Bấm **Xuất Excel**.

File có đủ mọi dòng, kể cả khi màn hình chỉ hiện 200 dòng đầu. Ngày kinh doanh của một ca qua nửa đêm là ngày bắt đầu ca, nên bill thu lúc 1 giờ sáng vẫn thuộc hôm trước.

## Khai mức VAT

Mặc định tài khoản chỉ xem được mức VAT. Muốn khai, nhờ Admin tick quyền “Khai VAT hàng và món” cho mình. Khi đã có quyền: chọn các dòng cần đổi, ghi mức từ 8 đến 10, bấm **Lưu mức VAT**. Chai hoặc lon bán nguyên thì chọn mặt hàng tương ứng trong kho để lấy cùng mức.

Bill **chưa** dùng các mức này; mọi món vẫn tính theo mức chung của quán.
