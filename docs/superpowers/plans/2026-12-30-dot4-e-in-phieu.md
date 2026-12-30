# Đợt 4 · Phiên E: In phiếu Bar/Bếp và màn hình ít chạm

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Làm tuần tự trong phiên này, test trước, mỗi việc một commit. Đánh dấu `- [ ]` khi xong.

**Goal:** Đơn được duyệt thì máy in ở Bar và Bếp tự in phiếu, và bartender chỉ cần chạm một nút lớn khi làm xong.

**Architecture:** Máy chủ ở ngoài internet nên một chương trình nhỏ chạy trên máy luôn bật ở quán hỏi API lấy phiếu, in, rồi báo kết quả. Hàng chờ in `preparation_print_outbox` và tín hiệu sống `preparation_print_capabilities` đã có từ trước. Phiếu được vẽ thành ảnh đen trắng, vì máy in rẻ thường không có bảng chữ tiếng Việt.

**Tech Stack:** Express 5, mysql2, vitest; Node 24 cho chương trình in; React 19.

**Spec:** `docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md`, Phần 3.

## Global Constraints

- Nhánh gốc: nhánh của phiên B (`f9067c7`). Migration của phiên này là `0111`, chỉ thêm và nới CHECK; code của phiên B phải chạy được trên DB mới.
- Chưa quán nào có máy in được khai: khi đó mọi thứ chạy đúng như trước.
- Chưa biết loại máy in của quán. Hỗ trợ hai đường: mạng (TCP cổng 9100, ESC/POS) và máy in chia sẻ của Windows. Khổ mặc định 58 mm (384 chấm), đổi được sang 80 mm (576 chấm).
- Phiếu có: tên bàn chữ to, giờ gửi Bar/Bếp, người gọi, số lượng, tên món, ghi chú món. Không có tên khách, SĐT (`redactPhoneNumbersInNote`), giá tiền.
- Màn hình không phụ thuộc máy in: in hỏng thì phiếu vẫn nằm trên màn.
- Mã của chương trình in chỉ hiện một lần lúc tạo, database chỉ lưu mã băm, không vào log.
- Test dùng máy in giả (máy chủ TCP và thư mục). Không cài gì lên máy của người dùng ngoài thư viện trong repo.
- Repo công khai: không dữ liệu thật, không bí mật. Không `git add -A`. Không push, không mở PR, không merge.

## Review Focus

- Lần đầu nối máy in, hàng chờ đang có mọi phiếu từ trước tới nay ở trạng thái `PENDING`: không được in phiếu cũ nào.
- Mất mạng 20 phút giữa ca: có mạng lại thì in đủ phiếu chưa in theo thứ tự, có ghi giờ gửi gốc; phiếu quá 2 giờ không tự in, hiện đỏ để người bấm in lại.
- Chương trình in tắt đúng lúc đã in nhưng chưa kịp báo: phiếu in lần hai có chữ `IN LẠI`, không mất phiếu.
- Món bị huỷ trước khi phiếu kịp in: chỉ in phần còn hiệu lực; huỷ hết thì không in gì, kể cả phiếu HUỶ.
- Tên món và ghi chú dài, có dấu tổ hợp, có emoji: xuống dòng, không mất chữ, không làm hỏng phiếu.

## Tasks

### Task 1: Hàng chờ in và chương trình in ở phía API

**Files:** Create `api/database/migrations/0111_print_agents.sql`, `api/src/modules/printing/{printing.repository.ts,print-ticket.ts,print-agent.route.ts,printer-settings.route.ts}`; Modify `api/src/app.ts`, `preparation.repository.ts`, `orders/order-adjustment.repository.ts`; Test `api/test/printing.mysql.test.ts`

Migration: `print_agents(venue_id, name, token_sha256 duy nhất, enabled_at, last_seen_at, revoked_at)`, `station_printers(venue_id, station, agent_id, is_enabled, enabled_at, paper_mm, address_kind NETWORK|WINDOWS_SHARE, address, last_error)`; `preparation_print_outbox` thêm loại `PRINT_CANCEL`, cột trống được `cancellation_id`, `lease_until`, `print_count`; khoá duy nhất đổi thành theo phiếu, loại và lần huỷ.

**Interfaces (Produces):**
```ts
interface PrintJob { id: number; leaseId: string; station: 'BAR' | 'KITCHEN'; kind: 'TICKET' | 'CANCEL'; reprint: boolean
  paperMm: 58 | 80; printer: { kind: 'NETWORK' | 'WINDOWS_SHARE'; address: string }
  tableLabel: string; sentAt: string; orderedBy: string; lines: { quantity: number; name: string; note: string | null }[] }
// POST /print-agent/claim -> { jobs: PrintJob[] } tối đa 5 ; POST /print-agent/jobs/:id/result { leaseId, ok, errorCode? }
// GET/PUT /settings/printers ; POST /settings/print-agents -> { token } ; DELETE /settings/print-agents/:id   (quyền venue.settings.manage)
```

- [ ] Test chọn việc: chỉ lấy phiếu tạo sau `station_printers.enabled_at` và chưa quá 2 giờ (dòng 1 và 2 của Review Focus); đúng quán và trạm của máy in; cũ nhất trước; hai lần hỏi cùng lúc không nhận chung một phiếu.
- [ ] Test giữ việc: quá 60 giây không báo thì cấp lại với `reprint: true`; báo bằng `leaseId` cũ bị bỏ qua. Hỏng thì thử lại sau 5, 15, 60 giây rồi `FAILED`.
- [ ] Test nội dung: lấy số còn hiệu lực lúc cấp việc; đơn chờ leader không có việc in; duyệt xong có đúng một việc mỗi trạm. Bỏ món đã in thì có một `PRINT_CANCEL` ghi đúng số và món bị bỏ; chưa in thì không có. Áp dụng cả khi quán tắt leader duyệt đơn.
- [ ] Test mã: sai, đã thu hồi, hoặc tài khoản nhân viên thường gọi `/print-agent/*` đều 401; mã của quán này không lấy được phiếu của quán kia. Giới hạn số lần thử sai theo cách API đang dùng cho đăng nhập.
- [ ] Hỏi việc cập nhật `worker_heartbeat_at`, nên nút in lại hiện có tự bật. Màn chờ của Bar/Bếp trả thêm trạng thái in của từng phiếu: `NOT_PRINTED | PRINTED | FAILED` và máy in có đang nối không.
- [ ] Commit `feat(api): hàng chờ in cho Bar và Bếp`

### Task 2: Chương trình in ở quán

**Files:** Create `print-agent/{package.json,README.md,src/{main,config,render,escpos,transport}.ts,assets/font}`, test cùng thư mục

**Interfaces:** `renderTicket(job: PrintJob): { width: number; height: number; bits: Uint8Array }`; `toEscPos(bitmap): Buffer` (GS v 0, cắt giấy); `send(printer, data): Promise<void>` hết giờ sau 10 giây.

- [ ] Vẽ phiếu bằng thư viện có bản dựng sẵn cho Windows, không cần cài thêm công cụ; phông chữ mã nguồn mở có đủ dấu tiếng Việt, kèm giấy phép. Tên bàn cao ít nhất 8 mm. Phiếu HUỶ có chữ `HUỶ` nền đen chữ trắng. Lưu ảnh mẫu 58 và 80 mm để so trong test.
- [ ] Test gửi: máy in TCP giả nhận đúng byte; máy in tắt, từ chối kết nối, hết giờ đều báo `ok: false` với mã lỗi ngắn. Đường máy in chia sẻ Windows gọi lệnh có sẵn của Windows, tên máy in được kiểm chặt, không ghép vào chuỗi lệnh.
- [ ] Vòng chạy: hỏi mỗi 2 giây; mất mạng thì thử lại chậm dần tới 30 giây và không thoát; mỗi trạm in lần lượt, trạm này hỏng không chặn trạm kia. Log không có mã và không có ghi chú món.
- [ ] Cấu hình bằng một file đặt cạnh chương trình: địa chỉ API và mã. `--test` in một phiếu thử.
- [ ] `README.md` cho người không rành kỹ thuật: tạo mã ở trang Cấu hình, chép file, cho tự chạy khi mở máy (Task Scheduler), tắt chế độ ngủ của máy, in thử, đổi giấy, thu hồi mã.
- [ ] Commit `feat(in phiếu): chương trình in ở quán`

### Task 3: Màn hình Bar/Bếp và trang Cấu hình

**Files:** Modify `web/src/features/preparation/{preparation-page,preparation-queue,preparation-ticket-card,preparation-queue-data,preparation-layout}.tsx?`, trang Cấu hình; `api/src/modules/preparation/{preparation.route,preparation.repository}.ts`; Test cùng thư mục

- [ ] `Dùng kèm phiếu giấy`: bật, tắt theo từng thiết bị, nhớ trên máy đó. Mỗi phiếu một nút `Xong` cao ít nhất 64 px, rộng hết thẻ, chạm một lần. Chạm nhầm thì có `Hoàn tác` trong 5 giây trước khi gửi, dùng lại cách đang có của đơn món.
- [ ] API chuyển thẳng phiếu sang `READY` trong một transaction, ghi đủ các mốc trung gian như bấm từng bước, chống bấm hai lần. Thông báo món xong cho phục vụ giữ nguyên.
- [ ] Phiếu in hỏng: dải đỏ `Chưa in được` và nút `In lại`. Mất chương trình in quá 2 phút: một dòng đỏ đầu màn `Máy in Bar mất kết nối, làm theo màn hình`. Quán chưa khai máy in thì không hiện gì.
- [ ] Trang Cấu hình, mục `Máy in`: tạo và thu hồi mã, chọn trạm, khổ giấy, địa chỉ, `In thử`, lần cuối thấy máy.
- [ ] Commit `feat(bar, bếp): dùng kèm phiếu giấy`

### Task 4: Kiểm toàn bộ

- [ ] Chạy cả vòng với API thật, chương trình in thật và máy in giả: phục vụ gửi → leader duyệt → hai phiếu ra đúng trạm → huỷ một món → phiếu HUỶ → tắt máy in giả → dải đỏ → in lại. Xem màn ở 768 và 1024 px ngang.
- [ ] Tài liệu cách bày thiết bị (sơ đồ trong spec) và hướng dẫn Bar/Bếp. Chạy typecheck, lint, test của `api`, `web`, `print-agent`, test MySQL trên database riêng của phiên. Báo số test, nhánh, commit, việc chưa kiểm (máy in thật).
- [ ] Trong báo cáo, nêu cách chương trình xử lý khi bàn đổi chỗ sau khi phiếu đã in; thiết kế chưa nói, không tự thêm loại phiếu mới.
