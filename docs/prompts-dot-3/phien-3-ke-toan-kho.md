# Phiên 3: Kế toán, Kho và VAT

Đọc `quy-tac-chung.md` cùng thư mục trước.
**Nhánh:** `claude/dot3-ke-toan-kho` · **MySQL thử:** cổng 3413 · **Migration:** 0100–0105
**Phần được sửa:** `api/src/modules/inventory`, `web/src/features/inventory`, trang Tổng kho, phần vai Kế toán, liên kết món bán với hàng trong kho.

Đọc thêm `docs/superpowers/specs/2026-12-25-tong-kho-design.md` và `docs/huong-dan-thu-kho.md`. Sổ kho đợt 1 đã có trên `develop` (migration 0088): mặt hàng, phiếu nhập, hao, đếm kho, vai Thủ kho, cổng `/kho`. Không làm lại.

# Giai đoạn A: làm ngay

## Việc 1. Cột VAT cho hàng trong kho (Q25, Q54)
PO chốt khai VAT ở Kho, mỗi mặt hàng một mức, từ 8% đến 10%.
- Thêm mức VAT cho mặt hàng trong kho; để trống nghĩa là theo mức chung của quán. Có trong màn Kho và file Excel nạp danh mục.
- Nối món bán với mặt hàng trong kho: món bán nguyên chai, lon thì lấy VAT của mặt hàng đó.
- Cocktail và món nhiều nguyên liệu không có một mặt hàng tương ứng: cho khai mức VAT riêng cho món đó, hiện cùng màn. Thiếu thì theo mức chung của quán. Không tự tính bình quân từ nguyên liệu.
- Có danh sách món chưa có mức VAT để Kế toán điền.
- **Không đổi mức VAT của quán nào và không điền mức cho món.** Kiểm ngày 26/12, cả ba quán trên máy chủ đang để 10%, còn PO ghi đang áp dụng 8%; Kế toán phải xác nhận mức từ 01/01/2027.

## Việc 2. Vai Kế toán (Q47, Q48)
- Mỗi quán một kế toán. Vai mới chỉ **xem và xuất file** trong quán của mình: doanh thu, bill, Đối soát, phiếu nhập kho. Không sửa bill, giá, VAT, tài khoản nhận tiền. Ai cần thêm quyền thì tích cho người đó.
- Tạo được vai này ở trang Tài khoản, có cổng đăng nhập và màn riêng. Làm theo cách vai Thủ kho đã làm.
- File xuất dùng bộ cột chung, dễ đổi, vì chưa có mẫu của Kế toán.

## Việc 3. So sánh với kho của iPOS (Q53)
PO chưa định nghĩa phần kho cần gì và nhờ tham khảo iPOS.
- Đọc tài liệu công khai của iPOS về quản lý kho. Viết một bảng ngắn: tính năng, hệ thống mình đã có chưa, có nên làm không, vì sao. Ghi link nguồn, không chép nguyên văn dài.
- Đề xuất tối đa năm việc nên làm tiếp. Chưa viết code phần này; chờ người dùng chọn.

# Giai đoạn B: chỉ bắt đầu khi người dùng báo nhánh Phiên 2 đã vào `develop`

## Việc 4. Bill tính VAT theo từng món
- Lấy `develop` mới về trước, vì phần này sửa `api/src/modules/bills`.
- Mỗi dòng bill chép lại mức VAT lúc xuất. Bill hiện tổng theo từng mức. Làm tròn hàng nghìn vẫn là bước cuối, chỉ làm một lần.
- Món không có mức riêng thì kết quả phải giống hệt cách tính hiện nay. Bill cũ không đổi.
- Thử bill lẫn 8% và 10%, bàn ghép, huỷ món, thu chung nhiều bàn, trang Đối soát.

## Việc 5. Khoản chi trong báo cáo (Q44)
- Đọc các khoản chi từ két của Phiên 2; thêm chỗ nhập khoản chi không qua két (ngày, nhóm chi, số tiền, ghi chú, người nhập).
- Đưa tổng chi vào báo cáo cuối ca và bảng Google Sheet. Không đổi vị trí cột đang có trên Sheet.

# Chưa làm, chờ dữ liệu
- Nhập file iPOS (Q49): PO chọn làm, nhưng cần file bán hàng của một ngày thật từ mỗi quán. Không đoán cột.
- Đối chiếu sao kê (Q50): chưa có file mẫu.
- Hoá đơn điện tử thật (Q51): để sau. Tự gửi link Google Sheet qua Zalo (Q46): chờ trao đổi với quản lý.
