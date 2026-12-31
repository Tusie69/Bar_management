# Nhập file iPOS và đối chiếu với app: thiết kế

> 31/12/2026. **Người dùng duyệt cách B ngày 31/12, chưa viết code.** Đối chiếu với `develop` tại 86594863 và file thật của MID9, Blank.
> Điểm ghi *(đề xuất)* là Claude tự chọn, người dùng chưa nói tới. File này nằm trong repo công khai nên không ghi doanh thu,
> số bill hay tên người.

> **Đã thay một điểm (01/01/2027):** số iPOS nay được tính vào doanh thu ở Báo cáo, Kế toán và Google Sheet, theo
> [thiết kế gộp số iPOS](2027-01-01-gop-ipos-vao-bao-cao-design.md). Két, kho, đối soát và Zalo vẫn không đổi.

## Vì sao

PO đã chốt nhập file bán hàng iPOS để đối chiếu (Q49) và chạy song song cho đến khi app thay được hoàn toàn (Q74). Hiện không ai
biết một đêm trên app có thiếu bill so với iPOS hay không. Đây là việc 406 trong kế hoạch ba quán.

## Mục tiêu

- Kế toán tải file D07 lên và thấy ngay đêm nào khớp, đêm nào lệch, lệch bao nhiêu.
- Từ một đêm lệch, mở ra được các bill gây lệch.
- Tải lại cùng file, hoặc file trùng ngày, không làm số tăng gấp đôi.

## Ngoài phạm vi

API của iPOS, tự tải file từ iPOS, sửa số bên iPOS, sao kê ngân hàng (504), hoá đơn điện tử (507), và 21GAM (chưa có file mẫu).

## Không được xảy ra

- Số iPOS lọt vào doanh thu của app, báo cáo Google Sheet, tin Zalo, két hay kho.
- Kế toán quán này thấy số của quán kia. File iPOS chứa cả hai quán, nên phải lọc ngay lúc đọc.
- Đêm app chưa có bill bị hiện như app bán được 0 đồng.
- Lưu tên khách, số điện thoại, tên nhân viên hoặc ghi chú bill từ iPOS.

## Điều đã kiểm trên file thật

| Điều thấy được | Ảnh hưởng đến thiết kế |
|---|---|
| Có hai kiểu file D07. File một ngày có dòng tiêu đề và cột "Số HĐ"; file dài không có tiêu đề, ghi "Số hoá đơn" và "Tên của hàng" | Đọc theo tên cột, nhận cả hai kiểu |
| File một ngày có dòng cộng theo nhóm (ví dụ "TẠI CHỖ") nằm lẫn giữa các bill | Chỉ dòng có số hoá đơn mới là bill; dòng nhóm bị bỏ qua |
| Cùng một đêm, hai kiểu file cho cùng mã hoá đơn, tổng tiền, hình thức trả, bàn và giờ ra | Dùng Mã hoá đơn làm khoá chống trùng |
| "Số hoá đơn" có lặp lại trong cùng tháng | Không dùng số này làm khoá |
| Mỗi quán một sheet, tên sheet bắt đầu bằng mã cửa hàng | Chọn sheet theo mã, không theo tên quán |
| Ngày iPOS tính 15:00 đến 14:59; app cắt ngày lúc 05:00 | Xem "Xếp bill vào đêm" |
| Mọi bill đều đúng: tiền món − giảm giá − chiết khấu + phí dịch vụ + thuế = tổng tiền | Dùng công thức này để kiểm từng dòng |
| Phí dịch vụ 10% ở hầu hết bill có tiền, thuế luôn bằng 0. App không có phí phục vụ, chỉ có VAT | So tiền món trước, xem "So tiền" |
| Phần lớn tổng tiền iPOS không tròn nghìn, còn app làm tròn lên nghìn | Lệch dưới 1.000đ mỗi bill là bình thường |
| Có bill 0 đồng, đều do giảm hết 100% | Tách thành nhóm riêng |
| Số khách gần như trống | Không đối chiếu số khách |
| Có bàn không có trên sơ đồ app: bàn quán mời, bàn DJ, bàn mang tên người | Không bắt buộc mọi bill phải khớp bàn |
| D08 chỉ có tổng theo món cho cả khoảng đã xuất, không có ngày và mã bill | Để giai đoạn 2 |

## Các cách đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| A. Chỉ so tổng từng đêm | Làm nhanh, ít sai | Biết lệch nhưng không biết bill nào |
| **B. So tổng từng đêm, rồi gợi ý cặp bill *(đề xuất)*** | Chỉ ra được bill thiếu hoặc sai tiền, Thu ngân không phải làm thêm gì | Hai bên không có mã chung, nên cặp bill chỉ là gợi ý |
| C. Thu ngân gõ mã iPOS vào từng bill trên app | Ghép chính xác | Thêm việc lúc đông khách, dễ gõ sai; bill cũ không có mã |

## Người dùng thấy gì

Thêm thẻ **Đối chiếu iPOS** ở khu Kế toán. Thẻ chỉ hiện ở quán đã khai mã cửa hàng iPOS.

```
Kế toán · MID9     [Doanh thu] [Bill] [Đối soát] ... [Đối chiếu iPOS]

[Từ ngày] [Đến ngày]                                  [Tải file D07]
Đêm       Bill iPOS/App   Tiền món iPOS   Tiền món App   Lệch   Trạng thái
05/01     40 / 40         ...             ...            0      Khớp
04/01     42 / 41         ...             ...            -x     Lệch
03/01     38 / -          ...             -              -      App chưa có bill
02/01     - / 35          -               ...            -      Chưa có file iPOS
```

Số trong hình là ví dụ. Bấm một đêm để xem:

1. Tiền món, giảm giá, phí dịch vụ hoặc VAT, làm tròn và tổng tiền của hai bên.
2. Tiền theo hình thức trả.
3. Bốn nhóm bill: **Chỉ có trên iPOS**, **Chỉ có trên app**, **Lệch tiền**, **Khớp** (thu gọn sẵn). Bill 0 đồng có mục riêng.

Có nút xuất Excel cho đúng khoảng đang xem, dùng lại cách xuất hiện có của khu Kế toán.

## Tải file lên

1. Chọn file `.xlsx`. App đọc thử và **chưa lưu gì**.
2. App hiện bản xem trước: quán, khoảng ngày, số bill, tổng tiền, bao nhiêu bill mới, thay đổi, giữ nguyên hoặc không còn trong file.
3. Bấm **Nhập**. App lưu tất cả hoặc không lưu gì.

Quy tắc:

- **Khoảng ngày:** lấy từ dòng tiêu đề, nếu không có thì từ tên file `d07-…-to-…`. File đã đổi tên thì gợi ý theo bill đầu và cuối, người
  tải phải xác nhận. Cần khoảng này để biết đêm nào thật sự không có bill.
- **Đêm chưa kết thúc** theo giờ 15:00 của iPOS thì bỏ qua và báo rõ, để không lưu nửa đêm bán. *(đề xuất)*
- **Từ chối cả file**, kèm số dòng và lý do, khi: thiếu cột bắt buộc, không có sheet của quán, trùng Mã hoá đơn trong file, tiền hoặc ngày không đọc
  được, một bill sai công thức, hoặc cộng các bill khác dòng tổng.
- **Hình thức trả lạ** không chặn file, được xếp vào "Khác" và báo trong bản xem trước.
- **Tải lại:** cùng Mã hoá đơn thì cập nhật theo file mới. Bill từng có nhưng vắng trong file mới, cùng khoảng ngày, được đánh dấu "Không còn trên
  iPOS" và không cộng vào tổng nữa. Không xoá hẳn.
- **Nhầm file:** gỡ được lần nhập gần nhất, số trở về như trước đó. Nhập và gỡ đều vào Nhật ký. *(đề xuất)*
- **Giới hạn 2 MB** một file, đủ cho ba tháng dữ liệu hiện nay. Bằng mức nginx đang cho phép.

## Cách đối chiếu

### Xếp bill vào đêm

Lấy ngày giờ ra trừ 15 giờ, phần ngày còn lại là đêm bán. Phía app dùng ngày kinh doanh có sẵn trên bill, tức ngày của lượt khách. Không áp
mốc 05:00 cho iPOS: bàn vào lúc 23:00 và trả tiền lúc 05:30 vẫn phải thuộc đêm trước ở cả hai bên.

### So tiền

- **Số chính là tiền món trước giảm giá**, vì hai bên cùng nghĩa. iPOS lấy "Thanh toán trước giảm giá"; app lấy tạm tính của bill đã thu, trừ món đã hoàn.
- Tổng tiền vẫn hiện bên cạnh, nhưng không quyết định Khớp hay Lệch cho đến khi PO chốt phí 10% (câu 1 bên dưới).
- Giảm giá hiện ở cột riêng, vì app chưa có chức năng giảm giá.
- Một đêm **Khớp** khi số bill có tiền bằng nhau, tiền món bằng nhau và không còn bill nào nằm ngoài nhóm Khớp.
- Bill iPOS 0 đồng không tính vào số bill và tiền món, chỉ hiện ở mục riêng. *(đề xuất)* App chưa giảm giá được, nên nếu cùng bill đó được thu đủ
  tiền trên app thì nó hiện ở nhóm "Chỉ có trên app".
- Bill app chưa thu, đã huỷ hoặc đã thay thế không được cộng. Đêm có bill chưa thu thì có nhắc.

### Hình thức trả

| iPOS | App |
|---|---|
| Tiền mặt | Tiền mặt |
| TRANSFER | Chuyển khoản |
| ATM, VISA, MASTER | Thẻ |
| Tên khác | Khác, có cảnh báo |
| Không có | Ghi nợ, hiện dòng riêng của app |

Lệch hình thức trả chỉ là cảnh báo. File thật có nhiều bill được ghi chú đã đổi hình thức trả.

### Gợi ý cặp bill

Chỉ ghép trong cùng một đêm, mỗi bill dùng một lần, theo thứ tự:

1. Cùng bàn, cùng tiền món, giờ trả cách nhau tối đa 30 phút → **Khớp**.
2. Cùng tiền món, giờ trả cách nhau tối đa 30 phút, bàn khác hoặc không đổi được tên bàn → **Khớp, khác bàn**. Tính là Khớp, có nhãn để soát.
3. Cùng bàn, giờ trả cách nhau tối đa 30 phút, khác tiền món → **Lệch tiền**.
4. Còn lại → **Chỉ có trên iPOS** hoặc **Chỉ có trên app**.

Nếu một bill có nhiều ứng viên thì lấy giờ gần nhất; vẫn bằng nhau thì để người xem quyết, không tự đoán. Mốc 30 phút là *(đề xuất)*, cần chỉnh lại
sau tuần chạy song song đầu tiên.

Bill gộp hoặc tách ở một bên sẽ hiện thành lệch. Giai đoạn 1 không tự ghép một bill với nhiều bill.

**Tên bàn:** bỏ phần khu sau dấu gạch, rồi đổi theo bảng của từng quán, ví dụ `S03` thành `S3`, `VIP 02` thành `V2`. Bàn Social và bàn đứng không
ghép theo bàn, chỉ theo tiền và giờ. Tên không có trong bảng được liệt kê ở bản xem trước.

## Lưu trữ và quyền

- Hai bảng mới: **lần nhập** (quán, khoảng ngày, mã kiểm của file, người nhập, giờ nhập, trạng thái) và **bill iPOS** (quán, Mã hoá đơn, đêm, giờ vào, giờ
  ra, bàn, hình thức trả, các cột tiền). Khoá duy nhất là quán cộng Mã hoá đơn.
- Bàn mang tên người trên iPOS được lưu là "Bàn khác"; tên thật chỉ hiện trong bản xem trước.
- Lưu đủ dấu vết để gỡ lần nhập gần nhất. Không lưu file gốc.
- Kết quả đối chiếu được tính lúc xem, không lưu. Bill app sửa sau thì màn hình tự đúng theo.
- Xem cần quyền Kế toán đang có. Tải lên và gỡ cần quyền mới, mặc định cấp cho Chủ, Admin và Kế toán. *(đề xuất)* Việc này không sửa số nào của app.
- Đọc file ở máy chủ, có chặn file nén phình to bất thường. Sheet của quán khác bị bỏ ngay, không vào bản xem trước, database, nhật ký hay thông báo lỗi.
- Mã cửa hàng iPOS và bảng đổi tên bàn nằm trong cài đặt của quán.

## Giai đoạn

1. **Nhập D07 và đối chiếu** cho MID9, Blank: toàn bộ phần trên.
2. **Đối chiếu món bằng D08.** Làm khi thực đơn thật của quán đã nạp vào app. Cần bảng nối mã hàng iPOS với món trên app, và phải xuất D08 từng đêm vì file dài
   không tách được theo ngày. Trước khi so, tổng D08 phải bằng tổng D07 cùng khoảng.

## Câu hỏi cho PO

Cả ba câu đều có cách làm tạm, nên không chặn việc bắt đầu.

1. **Khoản 10% trên iPOS là phí dịch vụ hay thực chất là VAT?** iPOS ghi phí dịch vụ và để thuế bằng 0; app tính VAT. Tạm thời: chỉ so tiền món. Câu này còn ảnh
   hưởng đến bill in cho khách và số liệu thuế, nên cần Kế toán cùng chốt.
2. **Bill 0 đồng có tính vào số bill không?** Tạm thời: không, để mục riêng.
3. **Ai tải file, mấy ngày một lần?** Tạm thời: Kế toán mỗi quán, mỗi tuần. Càng thưa thì càng khó hỏi lại người trực đêm đó.

## Nghiệm thu

- Hai kiểu file D07 của cùng một đêm cho cùng kết quả.
- Tải một file hai lần: số không đổi. Tải file có khoảng ngày chồng nhau: không bill nào bị cộng hai lần.
- Tổng trên màn hình bằng dòng tổng của đúng quán đó trong file iPOS.
- Tài khoản MID9 tải file hai quán: không có dữ liệu Blank ở bất kỳ đâu, và ngược lại.
- Bill trả tiền lúc 04:59, 05:30 và 14:59 đều vào đúng đêm.
- File thiếu cột, sai tổng, trùng mã hoặc hỏng: bị từ chối, database không đổi.
- Gỡ lần nhập gần nhất: số trở về đúng như trước.
- Đủ các trường hợp: khớp, khớp khác bàn, lệch tiền, chỉ một bên, hai bill cùng bàn cùng tiền, bill 0 đồng, bill hoàn món, bill ghi nợ.
- Báo cáo Admin, Google Sheet và két cho cùng số trước và sau khi nhập.
- File thử trong repo dùng số liệu bịa. File iPOS thật không được đưa vào repo.

## Để người làm quyết định

Tên bảng, tên quyền, số migration, cấu trúc module, cách giữ dấu vết để gỡ, cách gửi file lên máy chủ. Thân JSON của API đang giới hạn 1 MB, nên file cần đường nhận riêng. Không dùng
`exceljs`: đã thử, thư viện này lỗi khi đọc file D07 dài. Máy chủ tự đọc file, cách này đã thử được cả ba file thật. Kiểm trên MySQL 8.4 trước khi đẩy.
