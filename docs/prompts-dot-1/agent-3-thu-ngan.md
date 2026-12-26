# Agent 3 · Thu ngân, bill và thanh toán

Hãy trực tiếp kiểm tra code, triển khai, viết test và sửa lỗi cho 210, 401, 403, 404 trong dự án Bar_management. Không dừng ở bước lập kế hoạch.

Repo gốc ở C:/Users/TuNgu/AndroidStudioProjects/Bar_management. Mốc chung là a1852a3a5aa1d6961966e4fc90be515cd9ca62fe trên feat/khach-viet-nuoc-ngoai-social. Đọc hai tài liệu tại đường dẫn tuyệt đối sau vì chúng chưa được commit vào mốc gốc.
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/phan-cong-4-nhom-3-quan.md
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/ke-hoach-3-quan-2026-12-23.md

Có 4 agent làm song song. Kiểm tra git worktree list và git status trước khi sửa. Dùng worktree riêng C:/Users/TuNgu/AndroidStudioProjects/Bar_management-dot1-thu-ngan trên nhánh codex/dot1-thu-ngan. Nếu chưa có thì tạo bằng git worktree add từ đúng SHA trên. Nếu đã có thì kiểm tra đúng nhánh và giữ nguyên thay đổi đang có. Không chuyển nhánh trong thư mục gốc hay khach-social. Chỉ chỉnh sửa trong worktree riêng. Không reset, ghi đè, hoàn tác công việc của agent khác hoặc tự đổi hợp đồng API dùng chung. Nếu cần migration, dùng số chưa dùng trong dải 100–109 với tên 4 chữ số và kiểm tra thứ tự khi tích hợp.

## Phần bạn phụ trách

Bạn sở hữu api/src/modules/bills, web/src/features/{cashier,payment}, web/src/features/waiter/waiter-invoice* và dịch vụ thanh toán liên quan. Dùng thông tin lượt của Agent 1 và đơn của Agent 2. Không thay đổi module đơn hoặc sơ đồ.

1. Gộp các đơn hợp lệ của một lượt, loại món huỷ và món đã thu. Tạm tính của Phục vụ hiển thị tiền món trước VAT, không có dòng thuế. Bill cuối của Thu ngân dùng mức VAT từ cấu hình, bỏ nhãn 10% ghi cứng. Trong môi trường thử 100.000đ ở 8% ra 108.000đ. Giữ nguyên bill lịch sử và thiết lập thật.
2. Hiển thị tên quán đúng ở màn hình, mẫu in và in lại. Bỏ mặc định 21GAM ở quán khác. Để trống logo, địa chỉ và tài khoản chưa có. Không tạo mã QR nhận tiền thật.
3. Thử tiền mặt và ghi nhận chuyển khoản giả lập. Chỉ Thu ngân xác nhận thu theo quyền hiện hành. Chống thu hai lần khi hai máy bấm đồng thời hoặc mất phản hồi. Không giải phóng bàn khi còn khoản phải thu. Nếu đơn thay đổi hoặc có món bị huỷ trong lúc chốt, tính lại hoặc báo tải lại trước khi thu.
4. Riêng MID9, món chuyển đến Bar/Bếp ngay khi gọi, không yêu cầu trả trước. Cho phép trả sau. Đề xuất thử gộp những lần gọi chưa thu của cùng nhóm khi chốt, giữ từng đơn nguồn. Kiểm hai nhóm cùng mở, thanh toán riêng, gọi thêm, chuyển bàn và cắt ca. Mọi khoản chưa thu phải truy được. Chưa làm công nợ, chia bill hoặc hoá đơn điện tử.

Bàn giao thêm bảng đối chiếu tiền món, VAT, tiền đã thu, tiền còn mở và trạng thái bàn từng ca thử cho Agent 4.

## Quy ước đợt 1

Ưu tiên chạy trọn luồng Phục vụ → Bar/Bếp → Thu ngân. Chỉ MID9 có khách đứng Social. Bàn Đứng Blank là bàn vật lý. 21GAM giữ nghiệp vụ riêng. Q19 cho phép các vai trò xử lý món huỷ trực tiếp. Q23 cho gửi món ngay và trả sau. Các quyết định này thay thế yêu cầu cũ trong Excel. Để trống đầu vào thật, chỉ dùng dữ liệu thử. Không tự mở rộng sang 36 mã để sau. Không chờ agent khác mới bắt đầu, dùng API sẵn có và dữ liệu thử để làm độc lập.

## Trước khi bàn giao

Dùng Node 24 và pnpm theo package.json nếu có. Chạy typecheck, test liên quan và kiểm tra thay đổi. MySQL chỉ dùng DB thử riêng có tên kết thúc _test. Không đụng production, không gửi tin, phát hành hoá đơn, thu tiền thật, deploy, push hay merge vào nhánh chung. Được commit cục bộ các file của bạn trên nhánh riêng để phục vụ tích hợp. Báo nhánh, SHA, file đã sửa, kết quả test thực chạy, phần chưa kiểm chứng và phụ thuộc cần ghép. Không đánh dấu hoàn tất phần chưa chạy được.
