# Nạp danh mục hàng ban đầu cho kho một quán

Dùng một lần khi quán bắt đầu dùng kho. Sau đó thủ kho thêm và sửa từng mặt hàng trên app. Lệnh chỉ **thêm** hàng, không sửa, không xóa, không ghi số tồn.

## 1. Điền file

1. Sao chép [`mau-danh-muc-kho.xlsx`](mau-danh-muc-kho.xlsx), mỗi quán một file.
2. Điền từ dòng 6, mỗi dòng một mặt hàng. Cách điền từng cột nằm ở sheet “Hướng dẫn”.
3. Xóa dòng ví dụ (dòng 6). Không đổi tên cột ở dòng 5.

Nên để trống **Mã hàng**. Mã được tạo từ tên, nên ba quán ghi cùng tên sẽ ra cùng mã và được cộng chung ở Tổng kho.

Cột **VAT (%)** nằm cuối và có thể để trống. Chỉ điền khi Kế toán đã chốt mức của mặt hàng (từ 8 đến 10). Để trống nghĩa là theo mức chung của quán. File mẫu cũ không có cột này vẫn nạp được.

## 2. Chạy thử

```powershell
pnpm --filter @21gam/api stock:import --file="C:\path\mid9.xlsx" --venue=MID9
```

Không có `--apply` thì lệnh không ghi gì. Đọc dòng đầu để chắc đúng **quán** và đúng **database**, rồi xem danh sách “Hàng sẽ thêm”. `--venue` là bắt buộc, không có quán mặc định. `--file` nên là đường dẫn đầy đủ.

## 3. Ghi thật

```powershell
pnpm --filter @21gam/api stock:import --file="C:\path\mid9.xlsx" --venue=MID9 --apply --by=ten_dang_nhap
```

`--by` là tên đăng nhập của người chịu trách nhiệm, vì nhật ký ghi ai đã thêm từng mặt hàng. Tài khoản phải là Thủ kho, hoặc Admin có quyền sửa, của đúng quán đó. File có ghi mức VAT thì tài khoản phải có thêm quyền “Khai VAT hàng và món”; mặc định chỉ Admin có.

Tất cả được ghi cùng lúc: hỏng giữa chừng thì không mặt hàng nào được thêm. Chạy lại cùng file không tạo hàng trùng.

## 4. Đọc kết quả

| Kết quả | Nghĩa là | Cần làm |
| --- | --- | --- |
| Hàng sẽ thêm / Hàng vừa thêm | Quán chưa có mã này | Không cần làm gì |
| Giống hệt, bỏ qua | Đã có và không khác file | Không cần làm gì |
| Đã có trong kho nhưng khác file | Kho được **giữ nguyên**; từng ô khác được liệt kê | Muốn đổi thì sửa trên app |
| Cần xem lại | Hàng cùng tên nhưng khác mã, hoặc hàng đang bị ẩn. Lệnh vẫn ghi | Kiểm trước khi thêm `--apply` |

## 5. Đọc lỗi

Mỗi lỗi ghi số dòng Excel và tên cột. Lệnh báo hết lỗi trong một lần; còn một lỗi thì không ghi dòng nào.

| Lỗi | Cách sửa |
| --- | --- |
| Đây là dòng ví dụ của file mẫu | Xóa cả dòng đó |
| đang để trống, bắt buộc phải điền | Điền ô đó. Chỉ Mã hàng, Mức tối thiểu và VAT được để trống |
| đang ghi “…”, phải chọn … | Chọn lại trong danh sách của ô |
| đang ghi “700 ml”, phải là số | Chỉ ghi `700` |
| ô này là ngày tháng hoặc công thức lỗi | Gõ lại giá trị |
| Mức VAT phải từ 8% đến 10% | Ghi số từ 8 đến 10, hoặc để trống |
| File có cột VAT nhưng … không có quyền | Dùng tài khoản Admin, hoặc để trống cột VAT |
| … đã dùng ở dòng … | Cùng một mặt hàng thì xóa một dòng. Hai mặt hàng khác nhau thì tự ghi mã cho một dòng |
| Cột … dòng 5 phải là “…” | Trả lại tên cột như file mẫu |
| Cần đúng một quán có mã “…” | Dùng một trong các mã lệnh liệt kê |
| Tài khoản “…” không có quyền | Dùng tài khoản Thủ kho hoặc Admin của quán đó |

## Dành cho người sửa mã

Luật của từng ô là `parseStockItem`, dùng chung với app. Mỗi mặt hàng được thêm qua `createStockItem`, nên tăng `venues.change_seq` và để lại một dòng `STOCK_ITEM_CREATED` trong `operation_log` như khi thêm trên app. Tạo lại file mẫu: `pnpm --filter @21gam/api exec tsx scripts/create-stock-template.ts`.
