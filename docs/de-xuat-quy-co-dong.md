# Đề xuất: quỹ hằng tháng cho cổ đông (Q64)

Ngày 26/12/2026. Đây là đề xuất để anh Luân chốt. **Chưa viết code cho phần này.**

## Hiểu yêu cầu

Anh Luân trả lời Q64: mỗi tháng quán cấp cho mỗi cổ đông một khoản khoảng 5–10 triệu. Bàn nào có tag cổ đông thì tiền bill trừ thẳng vào quỹ của người đó. Số tiền vẫn được ghi nhận dù không có giao dịch qua cổng thanh toán. Quán cũ đã làm như vậy.

Trên hệ thống hiện nay, khi đặt bàn Lễ tân đã chọn được cổ đông từ danh sách của từng quán. Phần còn thiếu là quỹ, và việc thu một bill bằng quỹ.

## Cách làm đề xuất

1. **Khai quỹ.** Chủ quán khai mức quỹ mỗi tháng cho từng cổ đông, theo từng quán. Người chưa khai thì không có quỹ.
2. **Thu bằng quỹ.** Bill của bàn có tag cổ đông hiện thêm cách trả "Quỹ cổ đông", kèm số còn lại trong tháng. Thu ngân bấm rồi xác nhận. Hệ thống không tự trừ, vì gắn nhầm tag sẽ trừ nhầm tiền.
3. **Ghi nhận.** Mỗi lần dùng quỹ ghi cổ đông, bill, bàn, số tiền, người thu và giờ. Món vẫn nằm trên bill, nên kho vẫn trừ đúng.
4. **Báo cáo.** Có dòng riêng "Quỹ cổ đông", tách khỏi tiền mặt, chuyển khoản, thẻ và ghi nợ. Có danh sách theo tháng: được cấp, đã dùng, còn lại.
5. **Huỷ bill.** Huỷ bill trả bằng quỹ thì số tiền quay về quỹ của tháng đã trừ, không trả tiền mặt.
6. **Công tắc.** Mặc định tắt, bật riêng từng quán như các tính năng tiền khác.

Cách này dùng lại phần ghi nợ vừa làm: quỹ giống một định mức gắn với một người trong danh sách, chỉ khác là không ai phải trả lại.

## Câu cần anh Luân trả lời

| # | Câu hỏi | Đề xuất |
|---|---|---|
| 1 | Bill trả bằng quỹ có tính vào doanh thu của quán không? | Tính riêng thành "doanh thu nội bộ", không cộng vào tiền thực thu |
| 2 | Có tính VAT cho phần trả bằng quỹ không? | Cần Kế toán cùng chốt |
| 3 | Bill lớn hơn số quỹ còn lại thì phần thiếu trả thế nào? | Khách trả phần thiếu bằng tiền mặt hoặc chuyển khoản. Hiện một bill chỉ có một cách trả, nên phải làm thêm phần này (liên quan Q37) |
| 4 | Cuối tháng dùng không hết thì dồn sang tháng sau hay mất? | Mất, mỗi tháng tính lại từ đầu |
| 5 | Tháng tính theo ngày 1 dương lịch, hay theo kỳ chốt sổ của quán? | Ngày 1, theo ngày của ca (ca kết thúc 5 giờ sáng) |
| 6 | Cổ đông góp vốn nhiều quán thì có một quỹ chung hay mỗi quán một quỹ? | Mỗi quán một quỹ |
| 7 | Có cần cổ đông có mặt, hay chỉ cần bàn được đặt dưới tên họ? | Chỉ cần tag trên bàn, giống quán cũ |
| 8 | Tag gắn sau khi khách đã ngồi có được dùng quỹ không? Ai được gắn? | Được, nhưng phải do Quản lý hoặc Chủ quán gắn |
| 9 | Hết quỹ thì có ai duyệt cho vượt không? | Chủ quán hoặc Admin có quyền sửa, kèm lý do |
| 10 | Mức cụ thể của từng người là bao nhiêu? | Chủ quán tự khai trên màn hình, không gửi qua chat |

Câu 1, 2 và 3 quyết định cách ghi sổ. Ba câu này cần chốt trước khi làm; các câu còn lại đổi được về sau.

Q64 còn hỏi về món tặng cho khách thường (món 0đ có người duyệt). Anh Luân chưa trả lời phần đó, nên đề xuất này không bao gồm.
