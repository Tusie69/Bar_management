# Agent 1 · Lượt khách và sơ đồ

Hãy trực tiếp kiểm tra code, triển khai, viết test và sửa lỗi cho 001, 002, 110 trong dự án Bar_management. Không dừng ở bước lập kế hoạch.

Repo gốc ở C:/Users/TuNgu/AndroidStudioProjects/Bar_management. Mốc chung là a1852a3a5aa1d6961966e4fc90be515cd9ca62fe trên feat/khach-viet-nuoc-ngoai-social. Đọc hai tài liệu tại đường dẫn tuyệt đối sau vì chúng chưa được commit vào mốc gốc.
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/phan-cong-4-nhom-3-quan.md
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/ke-hoach-3-quan-2026-12-23.md

Có 4 agent làm song song. Kiểm tra git worktree list và git status trước khi sửa. Dùng worktree riêng C:/Users/TuNgu/AndroidStudioProjects/Bar_management-dot1-luot-khach trên nhánh codex/dot1-luot-khach. Nếu chưa có thì tạo bằng git worktree add từ đúng SHA trên. Nếu đã có thì kiểm tra đúng nhánh và giữ nguyên thay đổi đang có. Không chuyển nhánh trong thư mục gốc hay khach-social. Chỉ chỉnh sửa trong worktree riêng. Không reset, ghi đè, hoàn tác công việc của agent khác hoặc tự đổi hợp đồng API dùng chung. Nếu cần migration, dùng số chưa dùng trong dải 80–89 với tên 4 chữ số và kiểm tra thứ tự khi tích hợp.

## Phần bạn phụ trách

Bạn sở hữu phần lượt khách, bàn, Social và cấu hình quán trong api/src/modules/{visits,tables,social,venues}, phần tương ứng của Lễ tân trong web/src/features/{floor,social}. Phối hợp qua API hiện có với Agent 2 phụ trách Phục vụ và Agent 3 phụ trách Thu ngân.

1. Kiểm 002 bằng dữ liệu hai khách cùng SĐT ở hai quán. Xác minh phạm vi organization_id và venue_id trong truy vấn khách, lượt và bàn. Kiểm truy cập trực tiếp bằng ID khác quán. Sửa thiếu sót trong module của bạn. Ghi rõ nếu phát hiện lỗi thuộc đơn, bill hay báo cáo cho agent phụ trách.
2. Mục 001 chỉ xử lý cờ Social. Kiểm phía máy chủ và giao diện. Giữ thiết lập nhóm quốc tịch hiện tại. Không cho thao tác Social ở quán không hỗ trợ.
3. Tận dụng bàn ảo và lượt Social hiện có. Hiện nhãn Khách đứng ở MID9, phân biệt với nguồn đặt Social. Thử 30 lượt liên tiếp, xem danh sách, số khách, hai nhóm cùng mở. Không đóng một nhóm làm ảnh hưởng nhóm khác. Kiểm đếm khi đưa nhóm sang bàn thật.
4. Bảo toàn liên kết lượt với đơn chưa thu khi chuyển bàn, đóng nhóm và cắt ca. Kiểm api/test/social.mysql.test.ts, nhất là tình huống đóng ngày khi chưa thu. Không tự ghi đã thu. Đưa ra bằng chứng để Agent 3 và 4 truy được khoản mở.

Bàn giao thêm tên trường và ví dụ dữ liệu đã ẩn danh để chọn bàn thường, hai nhóm đứng và lượt sau chuyển bàn. Không sửa thao tác gọi món của Phục vụ, tính tiền hoặc thêm chức năng hồ sơ ngoài phạm vi.

## Quy ước đợt 1

Ưu tiên chạy trọn luồng Phục vụ → Bar/Bếp → Thu ngân. Chỉ MID9 có khách đứng Social. Bàn Đứng Blank là bàn vật lý. 21GAM giữ nghiệp vụ riêng. Q19 cho phép các vai trò xử lý món huỷ trực tiếp. Q23 cho gửi món ngay và trả sau. Các quyết định này thay thế yêu cầu cũ trong Excel. Để trống đầu vào thật, chỉ dùng dữ liệu thử. Không tự mở rộng sang 36 mã để sau. Không chờ agent khác mới bắt đầu, dùng API sẵn có và dữ liệu thử để làm độc lập.

## Trước khi bàn giao

Dùng Node 24 và pnpm theo package.json nếu có. Chạy typecheck, test liên quan và kiểm tra thay đổi. MySQL chỉ dùng DB thử riêng có tên kết thúc _test. Không đụng production, không gửi tin, phát hành hoá đơn, thu tiền thật, deploy, push hay merge vào nhánh chung. Được commit cục bộ các file của bạn trên nhánh riêng để phục vụ tích hợp. Báo nhánh, SHA, file đã sửa, kết quả test thực chạy, phần chưa kiểm chứng và phụ thuộc cần ghép. Không đánh dấu hoàn tất phần chưa chạy được.
