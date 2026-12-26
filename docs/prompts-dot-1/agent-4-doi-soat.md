# Agent 4 · Kiểm thử liên nhóm và đối soát

Hãy trực tiếp kiểm tra code, triển khai, viết test và sửa lỗi cho 503 và kiểm thử tích hợp đợt 1 trong dự án Bar_management. Không dừng ở bước lập kế hoạch.

Repo gốc ở C:/Users/TuNgu/AndroidStudioProjects/Bar_management. Mốc chung là a1852a3a5aa1d6961966e4fc90be515cd9ca62fe trên feat/khach-viet-nuoc-ngoai-social. Đọc hai tài liệu tại đường dẫn tuyệt đối sau vì chúng chưa được commit vào mốc gốc.
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/phan-cong-4-nhom-3-quan.md
- C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/ke-hoach-3-quan-2026-12-23.md

Có 4 agent làm song song. Kiểm tra git worktree list và git status trước khi sửa. Dùng worktree riêng C:/Users/TuNgu/AndroidStudioProjects/Bar_management-dot1-doi-soat trên nhánh codex/dot1-doi-soat. Nếu chưa có thì tạo bằng git worktree add từ đúng SHA trên. Nếu đã có thì kiểm tra đúng nhánh và giữ nguyên thay đổi đang có. Không chuyển nhánh trong thư mục gốc hay khach-social. Chỉ chỉnh sửa trong worktree riêng. Không reset, ghi đè, hoàn tác công việc của agent khác hoặc tự đổi hợp đồng API dùng chung. Nếu cần migration, dùng số chưa dùng trong dải 110–119 với tên 4 chữ số và kiểm tra thứ tự khi tích hợp.

## Phần bạn phụ trách

Bạn sở hữu api/src/modules/reports, màn đối soát và bộ test tích hợp mới. Phụ trách phối hợp quyền dùng chung khi cần cho Q19. Không sửa trực tiếp module lượt, đơn hoặc bill của Agent 1–3. Tạo file test riêng, tránh sửa test chuyên biệt mà họ đang làm.

1. Bắt đầu ngay bằng ca thử có bàn thường, hai nhóm đứng MID9, món ở hai trạm, món huỷ, bill tiền mặt, chuyển khoản giả lập, bill chưa thu và một trường hợp cố ý lệch. Dùng dữ liệu giả, cách ly theo quán. Kiểm truy cập chéo quán và quyền huỷ trực tiếp của các vai trò xử lý món. Quyền huỷ món không cho phép huỷ giao dịch đã thu.
2. Kiểm và sửa 503 trong phạm vi báo cáo. So tổng phải thu, đã thu từng phương thức và khoản mở theo ca, chỉ ra bill lệch. Kiểm giờ cắt ca, không làm mất khoản chưa thu hoặc nhân đôi doanh thu.
3. Viết kịch bản nhiều máy từ check-in, ba lần gọi, Bar/Bếp hoàn thành, huỷ một món, tạm tính, chốt bill, thu và trả bàn. Thử gửi trùng, mất mạng, hai máy thu đồng thời. Thử MID9 gọi hai lần trước khi trả, Blank có Bàn Đứng vật lý và 21GAM không có Social.
4. Chạy trước trên mốc gốc. Khi đã có commit từ các nhánh codex/dot1-luot-khach, codex/dot1-phuc-vu, codex/dot1-thu-ngan, ghép các commit đã xác định cùng commit của bạn trong worktree tích hợp tạm riêng từ mốc gốc. Chỉ thực hiện ghép cục bộ để thử, không sửa nhánh của người khác. Nếu thiếu commit, bàn giao ngay bộ test, lệnh chạy và ma trận chờ ghép. Không báo đạt tích hợp khi chỉ thử trên bản gốc hoặc mock.

Bàn giao thêm ma trận đạt, lỗi, chưa chạy theo quán, vai trò, commit và bước tái hiện. Gán từng lỗi về Agent 1, 2, 3 hoặc 4 đúng phạm vi. Chưa phát triển kho, CRM, iPOS, báo cáo Zalo hoặc vai Kế toán.

## Quy ước đợt 1

Ưu tiên chạy trọn luồng Phục vụ → Bar/Bếp → Thu ngân. Chỉ MID9 có khách đứng Social. Bàn Đứng Blank là bàn vật lý. 21GAM giữ nghiệp vụ riêng. Q19 cho phép các vai trò xử lý món huỷ trực tiếp. Q23 cho gửi món ngay và trả sau. Các quyết định này thay thế yêu cầu cũ trong Excel. Để trống đầu vào thật, chỉ dùng dữ liệu thử. Không tự mở rộng sang 36 mã để sau. Không chờ agent khác mới bắt đầu, dùng API sẵn có và dữ liệu thử để làm độc lập.

## Trước khi bàn giao

Dùng Node 24 và pnpm theo package.json nếu có. Chạy typecheck, test liên quan và kiểm tra thay đổi. MySQL chỉ dùng DB thử riêng có tên kết thúc _test. Không đụng production, không gửi tin, phát hành hoá đơn, thu tiền thật, deploy, push hay merge vào nhánh chung. Được commit cục bộ các file của bạn trên nhánh riêng để phục vụ tích hợp. Báo nhánh, SHA, file đã sửa, kết quả test thực chạy, phần chưa kiểm chứng và phụ thuộc cần ghép. Không đánh dấu hoàn tất phần chưa chạy được.
