# Khách Việt / nước ngoài, Social, xóa nhập nhầm, cổ đông, B10 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Lễ tân nhập khách theo tệp, xóa sạch lượt nhập nhầm, quản lý khách đứng Social có bill riêng; cổ đông chỉ Admin sửa; B10 nổi bật.

**Architecture:** API route → repository → mysql2, không ORM. Web có contract chung `GamApi` với hai adapter `http` và `mock`: hành vi mới phải có ở cả hai. Social là một `dining_tables.kind='SOCIAL'` mang nhiều `visits` mở.

**Tech Stack:** Node 24, Express 5, MySQL 9.7, React 19, TanStack Query, Vitest, Tailwind 4.

**Spec:** docs/superpowers/specs/2026-12-22-khach-viet-nuoc-ngoai-social-design.md

## Global Constraints

- Migration chỉ thêm file mới, số kế tiếp sau 0071; không sửa migration cũ. Theo mẫu đầu file của 0071 (`-- migrate:up transaction:false`, `SET NAMES`, `migrate:down` irreversible).
- Mọi mutation: `requireAuthentication`, `requireCsrfProtection`, `requirePermission`, idempotency (như route tạo cùng loại), kiểm `version` (409 `VERSION_CONFLICT`), transaction + row lock, tăng `venues.change_seq`, ghi `operation_log`, phát sự kiện sơ đồ như mutation lân cận.
- Mọi truy vấn lọc theo `organization_id` + `venue_id` của actor. Ngày theo business date, không phải ngày lịch.
- Không bao giờ ghi SĐT hay tên khách vào `operation_log`, log hoặc lỗi. SĐT không tới màn Phục vụ.
- Quyền mới: thêm ở migration (permissions + role_permissions), `web/src/domain/access.ts`, và nhãn trong trang phân quyền Admin.
- Giao diện, thông báo lỗi và chú thích code bằng tiếng Việt, cùng giọng với file xung quanh. Lễ tân dùng khung điện thoại trên mọi thiết bị: UI Lễ tân phải có ở `features/mobile` VÀ form nhanh/desktop (`features/floor`, `features/reservations`) khi luồng tồn tại ở đó.
- Không đổi hành vi hiện có ngoài yêu cầu; cơ sở 1 giữ nguyên toạ độ sơ đồ.
- Test MySQL chỉ chạy với `RUN_MYSQL_INTEGRATION=1 DB_NAME=gam21_platform_module4_test NODE_ENV=test npx vitest run <file>` trong `api/`, sau khi migrate bằng `DB_NAME=gam21_platform_module4_test NODE_ENV=test npx tsx src/database/migrate.ts`. Không đụng database khác. Migration đã chạy trên DB này mà cần sửa trong cùng task: thêm migration sửa tiến, trừ khi chỉ sửa chú thích là điều phải tránh (checksum).
- Không push, không merge, không đụng thư mục ngoài worktree. Commit theo kiểu `feat(reception): ...`, kết thúc bằng dòng `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Trước khi commit cuối: `pnpm typecheck`, `pnpm lint` (0 error), test liên quan; `pnpm test` một lần.

## Review Focus

- Client cũ (chưa tải lại trang) gửi `partySize` không kèm `guestMix`: vẫn lưu được, lượt đó thành "chưa phân loại", không lỗi 500. → Task 2.
- Xóa nhập nhầm khi khách quen chỉ được gắn vào lượt này: hồ sơ cũ còn nguyên. → Task 4.
- Phục vụ gửi món đúng lúc Lễ tân bấm xóa: một bên thắng, không mất món, không lỗi 500. → Task 4.
- Hai máy cùng thêm nhóm Social cùng lúc: cả hai được tạo, số thứ tự khác nhau. → Task 6.
- Đóng nhóm Social còn món chưa lên bill (chưa có bill nào): bị chặn. → Task 6.

---

### Task 1: Cổ đông chỉ Chủ quán/Admin sửa

**Files:** Create `api/database/migrations/0072_shareholder_manage_permission.sql`; Modify `api/src/modules/referrers/referrer.{route,repository}.ts`, `web/src/domain/access.ts`, `web/src/components/referrer-picker.tsx`, `web/src/services/mock/server.ts`, `docs/api.md`; Test `api/test/booking-referrers.mysql.test.ts`, test web sát component/access/mock.

**Interfaces:** Produces quyền `booking.shareholder.manage` (OWNER, ADMIN). `booking.referrer.manage` giữ OWNER, ADMIN, RECEPTIONIST cho nhân viên.

- [ ] Test trước: Lễ tân `POST /referrers {kind:'SHAREHOLDER'}` → 403; `PATCH` một dòng SHAREHOLDER → 403 và dữ liệu không đổi; Lễ tân POST/PATCH STAFF → vẫn 2xx; Admin làm cả hai → 2xx. PATCH phải kiểm theo `kind` ĐANG LƯU của dòng, không theo body.
- [ ] Chạy, thấy đỏ. Cài: 403 dùng cùng mã lỗi mà `requirePermission` trả.
- [ ] Web: nút "Sửa danh sách" cổ đông và `ReferrerManager kind="SHAREHOLDER"` chỉ sửa được khi có `booking.shareholder.manage`; Lễ tân vẫn chọn được tên. Mock kiểm cùng luật.
- [ ] Xanh, commit.

### Task 2: Đếm khách theo tệp — database, API, text Zalo, báo cáo

**Files:** Create `api/database/migrations/0073_guest_mix.sql`, `api/src/modules/visits/guest-mix.ts`, `api/test/guest-mix.test.ts`, `api/test/guest-mix.mysql.test.ts`; Modify booking/waitlist/visit repository + route, floor-projection, waiter-floor-projection (chỉ khi kiểu bắt buộc; Phục vụ không cần số tệp), booking-export, guest-count.repository, report.repository, audit allowlist, dev-data nếu cần, `docs/api.md`, `docs/zalo-booking-text-export.md`.

**Interfaces — Produces:**
```ts
// api/src/modules/visits/guest-mix.ts
export interface GuestMix { local: number; russian: number; european: number; asian: number; foreignUnknown: number }
export function guestMixTotal(mix: GuestMix): number
export function parseGuestMix(value: unknown, partySize: number): GuestMix | null   // undefined/null → null; sai → AppError 400 INVALID_GUEST_MIX
export function guestMixFromRow(row: GuestMixRow): GuestMix | null
export function guestMixText(mix: GuestMix | null): string    // "2 Việt, 2 Nga, 1 Á" | "" khi null hoặc chỉ có khách Việt
```
Cột trên `reservations`, `visits`, `waitlist_entries`: `guests_local`, `guests_russian`, `guests_european`, `guests_asian`, `guests_foreign_unknown` — `SMALLINT UNSIGNED NULL`. CHECK: cả năm NULL, hoặc cả năm NOT NULL và tổng bằng `party_size` / `guest_count`. Body API: trường tuỳ chọn `guestMix` cạnh `partySize` ở tạo/sửa booking, tạo+xếp bàn, walk-in, bàn chờ. Mọi view trả `partySize` cho Lễ tân (booking, waitlist, claim và session trên sơ đồ) trả thêm `guestMix: GuestMix | null`.

- [ ] Unit test: tổng lệch → 400; số âm/thập phân → 400; thiếu → null; `guestMixText({local:2,russian:2,european:0,asian:1,foreignUnknown:0}) === "2 Việt, 2 Nga, 1 Á"`; `foreignUnknown:2` → `"2 nước ngoài"`; chỉ local → `""`.
- [ ] Test MySQL: tạo booking có mix → check-in → `visits` có cùng mix; bàn chờ → xếp chỗ và → booking giữ mix; walk-in giữ mix; hủy check-in giữ mix; sửa booking với `partySize` đổi mà không gửi `guestMix` → mix NULL, 2xx; sửa trường khác, `partySize` không đổi, không gửi mix → giữ mix; đổi mix mà tổng không đổi → lưu, tăng version, ghi changedFields `guestMix`.
- [ ] Text: dòng booking và walk-in thêm ` (…)` ngay sau `Np` khi `guestMixText` khác rỗng. Phần thống kê, ngay sau `Tổng khách đã đến`, thêm `Khách Việt: L | Nước ngoài: F (Nga r, Âu e, Á a)`; thêm `, Chưa rõ u` trong ngoặc khi u>0; thêm ` | Chưa phân loại: n` ở cuối khi n>0; bỏ cả dòng khi toàn ca chưa có lượt nào được phân loại (text cũ không đổi một ký tự). Tập khách đếm: booking BOOKED/CHECKED_IN của ngày + mọi lượt walk-in của ngày trừ ENTRY_ERROR — cùng tập với `Tổng khách`.
- [ ] Báo cáo `GET /reports/business`: `totals.guestMix` và từng ngày `guestMix`, dạng `GuestMix & { unclassified: number }`, tính từ `visits` cùng điều kiện với `guests`; tổng sáu số bằng `guests`. Báo cáo gộp ba quán (`combined-report.ts`) cộng cả mục này.
- [ ] Xanh (cả các file test export/report/booking/waitlist cũ), commit.

### Task 3: Đếm khách theo tệp — giao diện

**Files:** Create `web/src/domain/guest-mix.ts` (+test), `web/src/components/guest-mix-input.tsx` (+test); Modify models/contracts/http adapters/mock (server, seed, booking-export, derive), form Lễ tân (`features/mobile/form.tsx`, `booking-edit*.ts*`, `wait.tsx`, `overlays.tsx`, `actions.ts`), `features/floor/{quick-form,walk-in-sheet,floor-dialogs,table-detail,booking-list}.tsx`, `features/reservations/{booking-sheet,reservation-detail,reservations-page}.tsx`, `features/waitlist/waitlist-page.tsx`, `features/admin/pages/reports-*`.

**Interfaces:** Consumes `guestMix` của Task 2 (đọc `api/src/modules/visits/guest-mix.ts`). Produces `GuestMix`, `emptyGuestMix(local)`, `guestMixTotal`, `guestMixText` (cùng quy tắc text với API) và
`GuestMixInput({ value: GuestMix; onChange(v: GuestMix): void; max?: number; compact?: boolean; disabled?: boolean })`.

- [ ] `GuestMixInput`: hàng "Khách Việt" −/số/+; hàng "Khách nước ngoài" hiện tổng, bấm mở ra bốn hàng Nga, Âu, Á, Chưa rõ, mỗi hàng −/số/+; tự mở khi có khách nước ngoài; dòng "Tổng: N khách". Nút chạm tối thiểu 40px, `aria-label` "Tăng khách Nga"… Tổng tối thiểu 1: nút − khóa khi sẽ làm tổng về 0 (bàn toàn khách nước ngoài với Việt = 0 phải được phép). Tối đa giữ giới hạn hiện có của từng form. Giữ cách nhập nhanh số lớn đang có (nút số nhanh / gõ số): áp cho Khách Việt.
- [ ] Mặc định form mới: khách Việt = số mặc định hiện tại của form đó. Sửa bản ghi cũ chưa phân loại: hiện tổng cũ là "Chưa phân loại N khách" cùng nút "Phân loại"; không chạm thì không gửi `guestMix`, giữ nguyên.
- [ ] Mọi form tạo/sửa ở trên dùng `GuestMixInput` và gửi `partySize` = tổng + `guestMix`. Hộp check-in cho sửa số khách theo tệp trước khi xác nhận: khi đổi, cập nhật booking rồi check-in theo đường http sẵn có (`http-api.ts` `guestCount !== current.partySize`), nay so cả mix.
- [ ] Chi tiết booking/bàn/bàn chờ của Lễ tân hiện `guestMixText` dưới số khách. Trang Báo cáo Admin có thẻ "Khách theo tệp" (Việt, Nga, Âu, Á, Chưa rõ, Chưa phân loại) và cột theo ngày; theo tháng dùng bộ chọn khoảng ngày sẵn có.
- [ ] Test: component (render + logic), payload http của tạo/sửa/walk-in/bàn chờ/check-in, bản port text của mock. Xanh, commit.

### Task 4: Xóa hẳn lượt nhập nhầm

**Files:** Create `api/database/migrations/0074_entry_purge_permission.sql`, `api/src/modules/visits/entry-purge.repository.ts`, `api/test/entry-purge.mysql.test.ts`; Modify booking.route, visit.route, audit-actions/audit allowlist, web contracts/http/mock, `features/mobile/cancel-booking-dialog.tsx` + chi tiết bàn/booking mobile và desktop, `features/admin/audit-format.ts`, `docs/api.md`.

**Interfaces — Produces:** `POST /bookings/:id/purge {version}` và `POST /visits/:id/purge {version}` → `{ purged: true }`; quyền `booking.purge` (OWNER, ADMIN, RECEPTIONIST). `GamApi.purgeBooking({id, version})`, `GamApi.purgeVisit({id, version})`. Hành động nhật ký `ENTRY_PURGED`.

- [ ] Luật: chỉ ngày nghiệp vụ đang chạy; booking `BOOKED` hoặc `CHECKED_IN` có lượt còn mở; lượt walk-in / từ bàn chờ còn mở. Có bất kỳ `sales_orders` hay `bills` (mọi trạng thái), hoặc `paid_marked_at`, hoặc lượt khác gộp vào → 409 `ENTRY_HAS_SALES` / `ENTRY_NOT_PURGEABLE` với câu tiếng Việt chỉ rõ dùng Hủy booking hoặc Trả bàn. Booking đã check-in thì xóa cả booking lẫn lượt.
- [ ] Khóa dòng lượt khách theo CÙNG thứ tự khóa với `createWaiterOrder` để việc gửi món đồng thời hoặc thắng (→ purge 409) hoặc nhận lỗi 404/409 có nghĩa.
- [ ] Xóa thật mọi dòng con trỏ tới booking/lượt (tra toàn bộ FK trong migrations 0001–0073: holds, allocations, waitlist + con, call logs, contact calls, reservation_referrers, table_turns, …), giải tán cụm CLAIM không còn dùng như `closeBooking`. Xóa hồ sơ khách chỉ khi không còn tham chiếu nào khác, chưa từng được sửa/đánh dấu cổ đông, và được tạo bởi chính lần nhập này; khách khác giữ nguyên.
- [ ] `operation_log`: xóa các dòng của booking/lượt/bàn chờ bị xóa, trừ dòng `CUSTOMER_PHONE_*`; xử lý FK `compensates_operation_id`; ghi một dòng `ENTRY_PURGED` với `changes=[{type:'entry_purged', kind:'BOOKING'|'VISIT', tableCodes:[...]}]`, `is_undoable=0`. Nút Hoàn tác không được cố chạy thao tác của lượt đã xóa. Bản ghi `idempotency_keys` chứa tên khách của lượt này cũng phải hết tên.
- [ ] Test: đếm mọi bảng về 0; Bàn Huỷ, Tổng bàn/khách, báo cáo, text không đổi so với trước khi nhập; khách quen còn hồ sơ và lịch sử; có đơn → 409, không mất gì; version cũ → 409; cơ sở khác → 404; Phục vụ → 403; nhật ký không chứa tên/SĐT; đua với gửi món.
- [ ] Web: trong hộp Hủy booking và trong chi tiết bàn đang có khách, thêm nút phụ "Xóa hẳn (nhập nhầm)" → hộp xác nhận: "Xóa hẳn, không khôi phục được. Tên, SĐT và lượt nhập này biến mất, không tính vào Bàn Huỷ hay báo cáo." nút "Xóa hẳn". Hiện cho Lễ tân và Admin có quyền. Trang Nhật ký Admin in "đã xóa 1 lượt nhập nhầm · bàn A5".
- [ ] Xanh, commit.

### Task 5: B10 nổi bật ở MID9

**Files:** Create `api/database/migrations/0075_highlight_tables.sql`; Modify `api/src/database/provision-venue.ts`, `api/database/venues/venue-11.json` (sinh bằng `pnpm --dir web venues:export`), `api/src/modules/bookings/booking-export.ts`, `web/src/domain/venue-layout/{types,venue-11,venue-data}.ts`, `web/src/features/floor/floor-canvas.tsx`, mock booking-export, docs.

**Interfaces:** `VenueLayout.highlightTables?: readonly string[]` (MID9 `["B10"]`); `venue_settings` khoá `highlight_tables` JSON mảng mã; `DailyBookingTextInput.highlightTables?: string[]`.

- [ ] Migration ghi khoá cho venue 11 chỉ khi venue đó tồn tại với mã `MID9` (`INSERT ... SELECT ... ON DUPLICATE KEY UPDATE`). Provisioning ghi cùng khoá.
- [ ] Text: nhãn đơn vị `B10` → `🍾 B10 (BÀN TO)`; ghép `B10+9` → `🍾 B10 (BÀN TO)+9`. Quán không có khoá: text không đổi. Test cả ba.
- [ ] Sơ đồ (Lễ tân, Phục vụ, Thu ngân nếu dùng chung canvas): icon SVG cái bàn cạnh mã, mã `font-weight` 800; không che số khách, sticker, góc phiên; aria-label thêm "bàn to". Test render cho B10 và một bàn thường.
- [ ] Xanh, commit.

### Task 6: Social — database và API

**Files:** Create `api/database/migrations/0076_social_table.sql`, `api/src/modules/social/{social.repository,social.route}.ts`, `api/test/social.mysql.test.ts`; Modify `api/src/app.ts`, table-occupancy, table-capacity, floor-projection, waiter-floor-projection, visit.repository (close, move), table-turn, booking-export, guest-count.repository, report.repository, bill.repository (`readVisitContext`), provision-venue (không cho nghỉ bàn SOCIAL), venue-settings, docs.

**Interfaces — Produces:**
```ts
interface SocialGroupView { visitId: number; version: number; socialNo: number; label: string; guestName: string | null;
  partySize: number; guestMix: GuestMix | null; startedAt: string; phoneLast3: string | null;
  payment: 'NONE' | 'OPEN' | 'PAID' }           // OPEN = còn món chưa lên bill hoặc bill chưa thu; PAID = có món, đã thu hết
interface SocialView { tableId: number; groupCount: number; guestCount: number; groups: SocialGroupView[] }
```
`GET /tables` và `GET /tables/service` thêm `social: SocialView | null` (null khi tắt; bản Phục vụ không có `phoneLast3`, `guestMix`). `POST /social/groups {guestName?, phoneNumber?, partySize, guestMix?}` → 201 `{visitId}`. `PATCH /social/groups/:visitId {version, guestName?, partySize, guestMix?}`. `PUT /settings/social {enabled}`; `GET /settings` trả `socialEnabled`. Quyền tạo/sửa nhóm: đúng quyền của walk-in. Bật/tắt: `venue.social.configure` (OWNER, ADMIN, RECEPTIONIST). Đóng, xóa nhầm, xếp vào bàn: `/visits/:id/close`, `/purge`, `/move` sẵn có. `label` = tên khách, không tên → `Khách lẻ #<socialNo>`.

- [ ] Migration: `dining_tables.kind` thêm `SOCIAL`; `table_allocations.shared_table TINYINT(1) NOT NULL DEFAULT 0`, hai cột sinh `active_usage_table_key`, `open_claim_table_key` trả NULL khi `shared_table = 1` (giữ nguyên hai UNIQUE và luật bàn thường); `visits.social_no SMALLINT UNSIGNED NULL`. Quyền mới. Bàn `SOCIAL` (mã `SOCIAL`, khu `SOCIAL` không đặt được) tạo khi bật lần đầu; mặc định tắt.
- [ ] Bàn SOCIAL không lọt vào `tables` của sơ đồ, danh sách bàn đặt được, ghép/tách/đổi/giữ, gợi ý bàn, tỷ lệ lấp bàn, dòng bàn của text. Đặt/walk-in/di chuyển thường nhắm vào nó → 409 `SOCIAL_TABLE_NOT_ASSIGNABLE`.
- [ ] `social_no` = MAX trong ngày + 1 dưới khóa dòng venue. Tắt khi còn nhóm mở → 409 `SOCIAL_HAS_OPEN_GROUPS`. Đóng nhóm Social còn món chưa lên bill hoặc bill chưa thu → 409 `SOCIAL_GROUP_UNPAID` (bàn thường không đổi luật). Đóng ngày 05:00 đóng luôn nhóm Social. Chuyển nhóm sang bàn thật: cùng `visit`, đơn và bill giữ nguyên.
- [ ] Đếm: khách Social vào Tổng khách và thống kê tệp khách; KHÔNG vào mọi số đếm bàn (Walk-in, Đang sử dụng, Tổng bàn, Bàn out, lượt bàn).
- [ ] Text, sau các khu và trước `_____`: `SOCIAL (N nhóm, K khách)` rồi mỗi nhóm có tên một dòng `-Anh Nam 4p (…tệp) 23h10`, cuối cùng gộp nhóm không tên `-Khách lẻ: Kp (N nhóm)`. Gồm mọi nhóm trong ngày kể cả đã về, trừ ENTRY_ERROR và nhóm đã chuyển sang bàn. Bỏ mục khi không có nhóm nào.
- [ ] Thu ngân: `listOpenBills`/bill của nhóm Social hiện `code: 'SOCIAL'` kèm `label` để phân biệt nhóm.
- [ ] Test MySQL cho từng gạch đầu dòng, cả hai máy thêm cùng lúc, và gọi món → bill → thu tiền → nhóm tự đóng cho hai nhóm song song không lẫn món. Chạy lại toàn bộ test MySQL occupancy, floor, export, guest-count, bill. Commit.

### Task 7: Social — giao diện

**Files:** Create `web/src/features/social/{social-table-button,social-sheet,social-model}.ts(x)` + test; Modify contracts/models/http/mock, sơ đồ Lễ tân (mobile `map.tsx`, desktop `floor-page.tsx`), `features/waiter/{waiter-page,use-waiter-floor}`, `domain/waiter-privacy.ts`, `features/payment/*`, Cài đặt Lễ tân và Admin, docs.

**Interfaces:** Consumes API Task 6, `GuestMixInput` Task 3, `purgeVisit` Task 4.

- [ ] Nút nổi "SOCIAL · 14 nhóm · 37 khách" trên sơ đồ, chỉ khi `social !== null`, không đè nút nổi/ bàn đang có ở 360px và 390px; ba cơ sở. Di chuột (thiết bị có hover) hoặc focus: tooltip liệt kê tên nhóm + số khách, tối đa 12 dòng rồi "và N nhóm nữa". Chạm/bấm: mở danh sách nhóm.
- [ ] Danh sách Lễ tân: giờ, tên, số khách, nhãn tiền (`đang có bill` / `đã trả`); "Thêm nhóm" (tên, SĐT tuỳ chọn, `GuestMixInput`, mặc định 1 khách Việt) và nút "+ Khách lẻ" tạo ngay nhóm 1 khách Việt không tên. Mỗi nhóm: Sửa, Xếp vào bàn (dùng luồng chọn bàn sẵn có của đổi bàn), Khách về, Xóa hẳn (nhập nhầm).
- [ ] Phục vụ: nút Social trên sơ đồ → danh sách nhóm → mở đúng màn gọi món/đơn của `visitId`. Không có SĐT. Thu ngân: thẻ phiên Social hiện `label` thay mã bàn.
- [ ] Cài đặt: công tắc "Bàn Social (khách đứng)" cho người có quyền; lỗi 409 hiện câu dễ hiểu.
- [ ] Mock hỗ trợ đủ. Test model, render, contract http. Xem thật bằng mock ở khung điện thoại do controller làm. Commit.
