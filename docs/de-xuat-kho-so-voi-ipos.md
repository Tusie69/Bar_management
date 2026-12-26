# Kho: so với iPOS và đề xuất việc tiếp theo (Q53)

Ngày 26/12/2026. Đây là bản để chọn, chưa có dòng code nào cho các đề xuất.

> Cập nhật 26/12/2026: phần trừ kho theo món đã bán đã làm xong, đang chờ công thức thật của quán.

**Kết luận:** kho hiện tại đã đủ nhập, ghi hao, xuất khác, đếm và cảnh báo sắp hết. Phần thiếu lớn nhất là **trừ kho theo món đã bán**. Chưa có phần này thì app không biết một chai mất là do bán hay do thất thoát.

## Bảng so sánh

| Tính năng | iPOS | Hệ thống mình | Nên làm? | Vì sao |
| --- | --- | --- | --- | --- |
| Nhập mua, xuất hủy, xuất khác | Có [1][2] | **Có** | Đã đủ | Phiếu sai thì hủy có lý do, không xóa |
| Kiểm kê | Có, chênh lệch tự sinh phiếu điều chỉnh [3] | **Có** | Giữ cách hiện tại | Mình có đếm chai mở theo phần mười và không cho Thủ kho thấy số sổ. Lần đếm mới là mốc mới, không cần phiếu điều chỉnh |
| Tồn đầu kỳ | Có, nhập từ Excel [4] | **Có**, bằng lần đếm đầu | Đã đủ | Danh mục hàng nhập được từ Excel |
| Mức tối thiểu, báo sắp hết | Có khai mức [4]; việc báo chỉ thấy ở trang giới thiệu [5] | **Có** nhãn Sắp hết và Hết | Đã đủ | |
| Công thức món và tự trừ kho khi bán | Có, công thức có ngày hiệu lực [2][4] | Chưa | **Nên, ưu tiên 1** | Biết lệch thật của từng chai |
| Quy đổi đơn vị (thùng ra lon) | Có [4] | Chưa, Thủ kho tự nhân | **Nên** | Nhập nhầm thùng thành lon là lỗi dễ gặp |
| Báo cáo nhập, xuất, tồn theo kỳ | Có, xuất Excel [6] | Một phần: có lịch sử, Tổng kho và file phiếu nhập | **Nên** | Kế toán cần tồn đầu, nhập, xuất, tồn cuối trong một bảng |
| Trả hàng nhà cung cấp | Có, gắn với phiếu nhập gốc [2] | Chưa có loại riêng, đang ghi ở Xuất khác | **Nên** | Tách khỏi hao hụt, số mua vào mới đúng |
| Chuyển hàng giữa các quán | Có, bên nhận xác nhận [1][2] | Chưa | **Nên**, nếu ba quán có mượn hàng của nhau | Đang phải ghi hai phiếu rời, dễ quên một bên |
| Giá vốn | Trang giới thiệu có nhắc [5], tài liệu đã đọc không nói cách tính | Chưa, mới có tiền nhập | Để sau | Cần có công thức món và cách tính do kế toán chọn |
| Đặt hàng nhà cung cấp trên app | Có [7] | Chưa | Chưa nên | Nhắn trực tiếp cho nhà cung cấp vẫn chạy được |
| Bếp trung tâm, bán thành phẩm | Có [1][2] | Chưa | Không | Ba quán không có bếp trung tâm (giả định, cần PO xác nhận) |
| Hạn dùng | Chỉ thấy ở trang giới thiệu [5] | Chưa | Để sau | Rượu mạnh ít cần; xem lại nếu Bếp có nhiều đồ tươi |
| Công nợ nhà cung cấp | Trang tài liệu còn trống [8] | Chưa | Hỏi kế toán trước | Có thể phần mềm của kế toán đã có |
| Nối phần mềm kế toán | Có nêu kết nối qua API [9] | Có file Excel ở khu Kế toán | Để sau | Chưa biết kế toán dùng phần mềm nào |

## Năm việc nên làm tiếp

1. **Công thức món và trừ kho theo món đã bán.** Bắt đầu với khoảng 20 món bán chạy của 21GAM. Mỗi món ghi dùng bao nhiêu ml hoặc gam của mặt hàng nào. Việc nối món với chai để lấy mức VAT, vừa làm xong, **không** thay cho công thức.
2. **Nhập theo thùng.** Mỗi mặt hàng ghi một thùng có bao nhiêu chai hoặc lon, Thủ kho nhập số thùng.
3. **Bảng nhập, xuất, tồn theo kỳ**, xuất Excel cho kế toán.
4. **Phiếu trả hàng nhà cung cấp**, gắn với phiếu nhập gốc, không trả quá số đã nhập.
5. **Phiếu chuyển hàng giữa các quán**, bên nhận xác nhận số thực nhận.

Nếu chỉ chọn một việc, nên chọn việc 1. Việc 2 nhỏ và nên làm trước khi nhập danh mục thật, để khỏi sửa lại hàng.

## Cần PO trả lời trước khi làm

- Công thức của khoảng 20 món bán chạy: tên món, nguyên liệu, lượng mỗi ly.
- Danh mục hàng thật của 21GAM: tên, dung tích, nhóm nào đếm mỗi ca, một thùng có bao nhiêu.
- Ba quán có hay chuyển hàng cho nhau không?
- Ba quán có dùng chung bếp hoặc nơi sơ chế không?

## Nguồn

Đọc ngày 26/12/2026, chỉ trang công khai, chưa dùng thử phần mềm. Mục [5] là trang quảng cáo nên có thể khác thực tế.

1. [Nhập kho](https://iposvn.gitbook.io/ipos-inventory/nhap-kho)
2. [Các loại phiếu xuất](https://iposvn.gitbook.io/ipos-inventory/cac-loai-phieu-xuat)
3. [Kiểm kê](https://iposvn.gitbook.io/ipos-inventory/kiem-ke)
4. [Hỗ trợ setup dữ liệu](https://iposvn.gitbook.io/ipos-inventory/ho-tro-setup-du-lieu)
5. [Trang giới thiệu iPOS Inventory](https://ipos.vn/en/san-pham/phan-mem-quan-ly-kho-ipos-inventory/)
6. [Báo cáo tồn kho](https://iposvn.gitbook.io/ipos-inventory/ton-kho)
7. [Phiếu mua hàng](https://iposvn.gitbook.io/ipos-inventory/po)
8. [Công nợ](https://iposvn.gitbook.io/ipos-inventory/cong-no)
9. [Tổng quan iPOS Inventory](https://iposvn.gitbook.io/ipos-inventory)
