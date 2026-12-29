# Đợt 4 · Phiên C: Chatbot đề xuất chi trên Telegram

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Làm tuần tự trong phiên này, test trước, mỗi việc một commit. Đánh dấu `- [ ]` khi xong.

**Goal:** Bot lặng lẽ ghi đề xuất, duyệt, từ chối và ảnh chuyển khoản trong ba nhóm Telegram; Chủ quán, Admin, Kế toán tra cứu trên web.

**Architecture:** Một tiến trình riêng gọi `getUpdates` liên tục và ghi vào database chung của ba quán; hỏng bot không ảnh hưởng API bán hàng. Phân tích câu lệnh là hàm thuần. API chỉ đọc và sửa số tiền; web có một màn dùng chung cho Admin và Kế toán.

**Tech Stack:** Node 24 (`fetch` có sẵn), Express 5, mysql2, vitest, systemd; React 19, TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md`, Phần 5.

## Global Constraints

- Migration của phiên này là `0108`, chỉ thêm.
- Bot không bao giờ gọi `sendMessage`. Chỉ `getMe`, `getUpdates`, `getFile`, tải file, `setMessageReaction`.
- Bot thường chỉ đặt được một biểu tượng mỗi tin; đặt cái mới là thay cái cũ. Dùng 👀 👍 👎 🎉 🤔 (đều có trong danh sách Telegram cho phép).
- Telegram giữ tin chưa đọc tối đa 24 giờ.
- Mã bot chỉ nằm trong file trên máy chủ do người dùng tự đặt. Không vào git, database, log, lỗi. Địa chỉ gọi API và địa chỉ tải file có chứa mã, nên không được ghi vào log.
- Mọi test dùng máy chủ Telegram giả. Không gọi Telegram thật, không tạo bot, không xin mã của người dùng.
- Tin trong nhóm là dữ liệu của người ngoài hệ thống: luôn hiện dạng chữ thuần; xuất Excel không thành công thức.
- Repo công khai: không mã nhóm, tên thật hay bí mật. Không `git add -A`. Không push, không mở PR.

## Review Focus

- `/duyệt` gõ bằng bộ gõ dựng sẵn hoặc tổ hợp (NFC, NFD), viết hoa, dính `@tenbot`: đều nhận.
- Nhóm được nâng thành supergroup nên đổi mã nhóm: bot tự nối tiếp, không mất đề xuất cũ.
- Hai số tiền trong một tin, ví dụ `mua 2 loa 5tr`: lấy số có đơn vị tiền, không lấy số 2; mơ hồ thì để `Chưa rõ số tiền`.
- Admin ẩn danh hoặc tin gửi thay mặt kênh không có mã người: không duyệt được.
- Bot dừng giữa lúc đang ghi một tin: chạy lại không tạo hai đề xuất, không mất tin.

## Tasks

### Task 1: Hiểu câu lệnh và số tiền

**Files:** Create `api/src/modules/spending/command.ts`, `amount.ts`; Test `api/test/spending-command.test.ts`

**Interfaces (Produces):**
```ts
type SpendingCommand =
  | { kind: 'PROPOSE'; content: string } | { kind: 'APPROVE'; code: number | null } | { kind: 'REJECT'; reason: string | null }
  | { kind: 'UNCLEAR' }
parseSpendingCommand(text: string): SpendingCommand | null   // null: không phải lệnh, bỏ qua
parseAmountVnd(text: string): number | null
```

- [ ] Test lệnh: `/đề xuất`, `/de xuat`, `/dexuat`, `/de_xuat`, `/ĐỀ XUẤT`, `/đề xuất@bot ...` cho cùng nội dung; nội dung giữ nguyên dấu và xuống dòng. `/duyệt`, `/duyet`, `/duyệt 123`, `/từ chối lý do`, `/tu choi`, `/tuchoi`. `/đề xuất` không nội dung và `/duyệt abc` là `UNCLEAR`. Tin thường, `/start`, `/duyệtxyz` là `null`.
- [ ] Test tiền: `10 triệu`, `10tr`, `10 củ` → 10000000; `1tr5`, `1,5 triệu`, `1 triệu 500` → 1500000; `500k`, `500 nghìn`, `500 ngàn` → 500000; `1.500.000đ`, `1500000 vnd`, `1,500,000` → 1500000; `2 loa`, `phòng 302`, `09/01`, số điện thoại, `5tr hoặc 6tr`, 0, trên 100 tỷ → `null`.
- [ ] Commit `feat(đề xuất chi): đọc lệnh và số tiền`

### Task 2: Lưu đề xuất và luật chuyển trạng thái

**Files:** Create `api/database/migrations/0108_spending_proposals.sql`, `api/src/modules/spending/{spending.model.ts,spending.repository.ts}`; Test `spending.mysql.test.ts`

Bảng: `telegram_chats(chat_id, title, venue_id trống được)`, `telegram_people(venue_id, telegram_user_id, display_name, can_approve, can_pay)`, `spending_proposals(venue_id, code tăng dần theo quán, chat_id, message_id, người gửi, content, amount_vnd trống được, status, sent_at, người và giờ duyệt/chi, reject_reason, paid_before_approval, edited_after_decision, version)`, `spending_events` giữ mọi lần đổi và lần gõ lệnh không hợp lệ, `spending_receipts` (ảnh như `bill_transfer_proofs`), `telegram_state(update_offset, last_ok_at)`. Trạng thái `PENDING | APPROVED | REJECTED | PAID`. Quyền `spending.read` (OWNER, ADMIN, ACCOUNTANT), `spending.amount.edit` (OWNER, ACCOUNTANT), `spending.people.manage` (OWNER).

**Interfaces (Produces):** `applyTelegramMessage(message: IncomingMessage, connection): Promise<{ reaction: Reaction; onMessageId: number } | null>`; tin và `update_offset` ghi trong cùng transaction.

- [ ] Test từng dòng của bảng Phần 5 trong spec, cộng: nhóm chưa gắn quán thì chỉ ghi tên nhóm; người không có quyền duyệt thì trạng thái không đổi, không biểu tượng, có một dòng `spending_events`; người duyệt quán này không duyệt được quán kia.
- [ ] `/duyệt` trần: đúng một đề xuất chờ thì duyệt; không có hoặc nhiều hơn một thì 🤔 trên tin lệnh. Duyệt hoặc từ chối cái đã quyết định: không đổi, 🤔. Hai người duyệt cùng lúc: một người được ghi.
- [ ] Ảnh trả lời tin đề xuất từ người có `can_pay`: `PAID`; khi đang `PENDING` thì vẫn `PAID` và `paid_before_approval = 1`; khi `REJECTED` thì lưu ảnh, không đổi trạng thái, 🤔. Album nhiều ảnh: lưu đủ ảnh, đổi trạng thái một lần. Ảnh gửi dạng file JPEG/PNG cũng nhận.
- [ ] Sửa tin khi `PENDING`: cập nhật nội dung và số tiền, bản cũ nằm ở `spending_events`; số tiền Kế toán đã sửa tay thì không bị ghi đè. Sửa sau khi quyết định: chỉ đặt `edited_after_decision = 1`.
- [ ] Tin trùng (cùng nhóm, cùng mã tin) không tạo dòng thứ hai. `migrate_to_chat_id` chuyển nhóm và giữ đề xuất cũ.
- [ ] Commit `feat(đề xuất chi): lưu và chuyển trạng thái`

### Task 3: Tiến trình bot

**Files:** Create `api/src/modules/spending/{telegram-client.ts,telegram-bot.ts,telegram.cli.ts}`, `deploy/systemd/21gam-telegram-bot.service`; Modify `api/package.json` (`telegram`), `docs/deploy.md` mục 21; Test `telegram-bot.test.ts`

- [ ] Client theo cách của `zalo-bot.ts`: lỗi chỉ mang mã ngắn. Test: lỗi mạng, 401, 409, 429 (chờ đúng `retry_after`), 5xx đều không làm lộ mã bot trong lỗi hay log. `allowed_updates` là `message`, `edited_message`.
- [ ] Vòng lặp: ghi xong tin mới tăng `offset`; database hỏng thì chờ rồi thử lại, không bỏ tin; đặt biểu tượng hỏng thì ghi log và đi tiếp. Tải ảnh: chọn cỡ lớn nhất không quá `MAX_PROOF_BYTES`, qua bộ làm sạch của `proof-image.ts`; tải hỏng thì vẫn ghi `PAID`, đánh dấu thiếu ảnh và thử lại.
- [ ] Lệnh trên máy chủ: `telegram run`; `telegram groups` in nhóm đã thấy; `telegram link <mã nhóm> <mã quán>`. Mã bot đọc từ file ở `TELEGRAM_TOKEN_FILE`; thiếu file thì thoát với câu tiếng Việt rõ ràng.
- [ ] Service systemd: `Restart=always`, cùng mức khoá như `21gam-zalo-report.service`. Chỉ một tiến trình được chạy.
- [ ] `docs/deploy.md` mục 21, từng bước cho người dùng tự làm: tạo bot với BotFather, tắt Group Privacy **trước khi** mời bot vào nhóm (đã mời thì mời lại), đặt file mã, bật service, gắn ba nhóm, khai người duyệt, đổi mã khi lộ, tắt bot.
- [ ] Commit `feat(đề xuất chi): bot Telegram`

### Task 4: API và trang "Đề xuất chi"

**Files:** Create `api/src/modules/spending/spending.route.ts`, `web/src/features/spending/*`; Modify `api/src/app.ts`, `web/src/domain/access.ts`, `web/src/features/admin/{admin-pages.ts,admin-routes.tsx,permission-groups.ts}`, `web/src/features/accounting/accounting-page.tsx`; Test API và web

- [ ] `GET /api/v1/spending/proposals` lọc theo ngày, người gửi, khoảng tiền, `Chưa rõ số tiền`, trạng thái; trả tổng tiền theo trạng thái và số đề xuất chưa rõ tiền. Quán lấy từ phiên đăng nhập; test tài khoản quán này không đọc được đề xuất và ảnh của quán kia. Người có nhiều quán chuyển quán bằng cách đang có của trang Admin.
- [ ] Chi tiết có lịch sử, người duyệt, ảnh (`Cache-Control: private, no-store`). `PATCH .../amount` có `expectedVersion`, ghi lịch sử và nhật ký.
- [ ] Mục `Người duyệt và Kế toán`: chọn từ những người bot đã thấy trong nhóm của quán, bật `Được duyệt`, `Được ghi đã chi`.
- [ ] Màn hình: danh sách và bộ lọc dùng được ở 360 px; nhãn `Chờ duyệt`, `Đã duyệt`, `Từ chối`, `Đã chi`, `Chi trước khi duyệt`, `Tin đã sửa sau khi duyệt`, `Chưa rõ số tiền`; dòng `Bot nhận tin lần cuối lúc ...`, đỏ khi quá 10 phút. Tải Excel theo bộ lọc, dùng lại `accounting/xlsx.ts`.
- [ ] Ghi rõ trên trang: số này không cộng vào doanh thu và két.
- [ ] Commit `feat(đề xuất chi): trang tra cứu`

### Task 5: Kiểm toàn bộ

- [ ] Chạy cả vòng với Telegram giả: đề xuất → duyệt → ảnh chuyển khoản → thấy trên web; tắt bot, gửi ba tin, bật lại, đủ ba tin.
- [ ] Chạy typecheck, lint, test của `api` và `web`, test MySQL trên database riêng của phiên. Báo số test, nhánh, commit, việc chưa kiểm (Telegram thật).
