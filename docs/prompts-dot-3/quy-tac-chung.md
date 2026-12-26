# Quy tắc chung cho cả ba phiên đợt 3

## Bối cảnh
App quản lý 3 quán bar: 21GAM, MID9, Blank. Monorepo pnpm: `api` (Express 5, TypeScript, MySQL) và `web` (React, Vite).
Repo: `C:/Users/TuNgu/AndroidStudioProjects/Bar_management`. Trả lời người dùng bằng tiếng Việt.

Đọc trước khi làm:
- Câu trả lời của PO: `C:/Users/TuNgu/AndroidStudioProjects/Bar_management/.claude/worktrees/khach-social/docs/prompts-dot-3/cau-tra-loi-po.md`
- File đầu việc: `C:/Users/TuNgu/Downloads/Telegram Desktop/Đầu việc 3 quán 21GAM, MID9, Blank.xlsx` (chỉ đọc)
- `docs/deploy.md`, `docs/database.md` và tài liệu của phần mình làm.

Câu trả lời ngày 25/12 thay cho quyết định cũ nếu hai bên khác nhau.
Thứ tự ưu tiên của PO: Phục vụ/Bartender → Thu ngân → Kế toán và Kho.

## Nhánh và phạm vi
- Tạo worktree và nhánh riêng từ `origin/develop` mới nhất (đã có PR 53 về kho). Không đổi nhánh ở thư mục gốc hay worktree của phiên khác.
- Chỉ sửa phần của mình. Cần sửa file của phiên khác thì ghi vào báo cáo, không tự sửa.
- Commit trên máy theo từng việc. **Không push, không merge, không mở PR**: push lên `develop` là triển khai thật cho cả ba quán.
- Không đăng nhập hay sửa gì trên máy chủ thật. Không tạo tài khoản thật.

## Database
- Mỗi phiên dùng container MySQL thử riêng, đúng cổng ghi trong prompt. Test tích hợp dùng `RUN_MYSQL_INTEGRATION=1`, tên DB là `gam21_platform_it_test` hoặc `gam21_platform_module4_test`. Bộ test xoá sạch DB, nên không trỏ vào DB nào khác.
- Chỉ dùng số migration trong khoảng được giao. Không sửa migration đã có.
- Migration chỉ được thêm hoặc nới. Code đang chạy trên `develop` phải vẫn chạy được trên DB mới, vì khi lỗi máy chủ chỉ lùi code, không lùi DB. Phải thử điều này bằng cách chạy test của code cũ trên DB mới.
- Tài khoản MySQL trên máy chủ không có quyền tạo database, nên test không được phụ thuộc vào quyền đó.

## Cách làm
- Tính năng mới liên quan tới tiền phải có công tắc theo từng quán, **mặc định tắt**. Khi tắt, app chạy như hiện nay.
- Quyền tích theo từng người, không khoá cứng theo vai, vì nhân viên hay làm thay nhau. Quyền mới phải có trong trang Tài khoản; quyền nào thuộc việc trong ca thì thêm vào nút "Tích đủ quyền trong ca".
- Máy chủ kiểm quyền và kiểm quán, không chỉ ẩn nút trên web. Mọi thao tác về tiền có lý do, nhật ký và chống bấm hai lần.
- Tiền là số nguyên VND. Bill đã xuất giữ nguyên số đã chốt.
- Không ghi số tài khoản, mật khẩu hay SĐT thật vào code, test, tài liệu.
- Gặp mục "Chưa làm" thì không tự đoán luật. Điểm nhỏ chưa rõ: chọn cách an toàn, dễ đổi và ghi vào báo cáo.

## Kiểm thử và báo cáo
- Dùng Node 24. Chạy typecheck, lint (`eslint src test` ở api), test liên quan, `api/test/dot1-flow.mysql.test.ts`, toàn bộ test web, và thử trên trình duyệt với API thật chạy trên máy.
- Máy này từng thiếu RAM: không chạy nhiều bộ test nặng cùng lúc. Chỉ tắt tiến trình và container do mình tạo.
- Báo cáo cuối: nhánh, SHA, file và migration đã thêm, kết quả test đã chạy thật, phần chưa kiểm chứng, giả định đã chọn, câu cần hỏi lại PO. Không ghi "xong" cho phần chưa chạy.
