# Agent 2 · Phục vụ, Bar và Bếp

Hãy trực tiếp kiểm tra code, triển khai, viết test và sửa lỗi cho 202, 203, 208, 301, 302, 304 trong dự án Bar_management. Không dừng ở bước lập kế hoạch.

Repo gốc ở C:/Users/TuNgu/AndroidStudioProjects/Bar_management. Mốc chung là a1852a3a5aa1d6961966e4fc90be515cd9ca62fe trên feat/khach-viet-nuoc-ngoai-social. Đọc hai tài liệu tại đường dẫn tuyệt đối sau vì chúng chưa được commit vào mốc gốc.
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/phan-cong-4-nhom-3-quan.md
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/ke-hoach-3-quan-2026-12-23.md

Có 4 agent làm song song. Kiểm tra git worktree list và git status trước khi sửa. Dùng worktree riêng C:/Users/TuNgu/AndroidStudioProjects/Bar_management-dot1-phuc-vu trên nhánh codex/dot1-phuc-vu. Nếu chưa có thì tạo bằng git worktree add từ đúng SHA trên. Nếu đã có thì kiểm tra đúng nhánh và giữ nguyên thay đổi đang có. Không chuyển nhánh trong thư mục gốc hay khach-social. Chỉ chỉnh sửa trong worktree riêng. Không reset, ghi đè, hoàn tác công việc của agent khác hoặc tự đổi hợp đồng API dùng chung. Nếu cần migration, dùng số chưa dùng trong dải 90–99 với tên 4 chữ số và kiểm tra thứ tự khi tích hợp.

## Phần bạn phụ trách

Bạn sở hữu api/src/modules/{menu,orders,preparation} và web/src/features/{waiter,waiter-menu,orders,preparation}, ngoại trừ các file waiter-invoice* do Agent 3 phụ trách. Dùng API bàn của Agent 1 và API bill của Agent 3.

1. Dùng menu thử có ít nhất một món BAR và một món KITCHEN. Hiện tên quán từ cấu hình trên màn hình Phục vụ, bỏ tên mặc định sai. Chưa cần logo hoặc import menu thật.
2. Hoàn thiện chọn bàn hoặc nhóm đứng MID9, gọi, gọi thêm và gửi ngay khi xác nhận dù khách chưa trả tiền. Mỗi dòng món chỉ đến đúng một trạm. Kiểm nhận phiếu, đang làm, xong, báo lại Phục vụ, tải lại và gửi trùng.
3. Cho mọi vai trò liên quan xử lý món được huỷ trực tiếp trong quán của mình, cả giao diện lẫn API, không chờ duyệt. Xác định vai trò theo nghiệp vụ và quyền hiện có, báo danh sách đã áp dụng. Chặn tài khoản ngoài phạm vi. Đồng bộ món huỷ tới Bar/Bếp và nguồn dữ liệu tạm tính. Không thay đổi bill đã thu. Thử huỷ đồng thời với chốt bill, báo Agent 3 nếu cần sửa phía bill.
4. Kiểm đổi, ghép, tách từ Phục vụ đồng thời với Lễ tân bằng API bàn sẵn có. Không mất món, trùng khách hay trùng đơn. Từ ba lần gọi qua hai trạm, mở tạm tính 304 với đủ dòng còn hiệu lực. Để Agent 3 sở hữu phần hiển thị và tính bill.

Bàn giao thêm cách tái hiện đơn hỗn hợp, trạng thái dòng bị huỷ và cách Agent 3 lấy danh sách món hợp lệ. Nếu cần thay đổi quyền dùng chung, ghi rõ thay đổi cho Agent 4 và giữ kiểm tra quyền ở API.

## Quy ước đợt 1

Ưu tiên chạy trọn luồng Phục vụ → Bar/Bếp → Thu ngân. Chỉ MID9 có khách đứng Social. Bàn Đứng Blank là bàn vật lý. 21GAM giữ nghiệp vụ riêng. Q19 cho phép các vai trò xử lý món huỷ trực tiếp. Q23 cho gửi món ngay và trả sau. Các quyết định này thay thế yêu cầu cũ trong Excel. Để trống đầu vào thật, chỉ dùng dữ liệu thử. Không tự mở rộng sang 36 mã để sau. Không chờ agent khác mới bắt đầu, dùng API sẵn có và dữ liệu thử để làm độc lập.

## Trước khi bàn giao

Dùng Node 24 và pnpm theo package.json nếu có. Chạy typecheck, test liên quan và kiểm tra thay đổi. MySQL chỉ dùng DB thử riêng có tên kết thúc _test. Không đụng production, không gửi tin, phát hành hoá đơn, thu tiền thật, deploy, push hay merge vào nhánh chung. Được commit cục bộ các file của bạn trên nhánh riêng để phục vụ tích hợp. Báo nhánh, SHA, file đã sửa, kết quả test thực chạy, phần chưa kiểm chứng và phụ thuộc cần ghép. Không đánh dấu hoàn tất phần chưa chạy được.
