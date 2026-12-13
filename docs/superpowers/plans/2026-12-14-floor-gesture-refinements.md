# Chỉnh bộ thao tác sơ đồ bàn + Hủy check-in — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chạm đúp bàn đang có khách (từ booking) để hủy check-in về "Đã đặt"; nhãn/màu kéo thả nói đúng việc sẽ làm; một thông báo Hoàn tác duy nhất; chú giải ⓘ có trang "Thao tác".

**Architecture:** Máy chủ thêm `POST /api/v1/visits/:id/undo-check-in` (một giao dịch: đóng lượt khách `ENTRY_ERROR`, kích hoạt lại chỗ giữ cũ trên các bàn khách đang ngồi, booking về `BOOKED`). Web thêm `undoCheckIn` vào hợp đồng dịch vụ (HTTP + mock), gom quyết định thả bàn (kế hoạch + chờ check-in + quyền) vào một hàm thuần dùng chung cho cả lúc thả và nhãn kéo, và một module thông báo Hoàn tác của sơ đồ.

**Tech Stack:** API: Node 24, Express 5, mysql2, vitest (+ MySQL integration). Web: React, TypeScript, sonner, vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-floor-gesture-refinements-design.md` (nền: `2026-12-13-floor-quick-gestures-design.md`).

## Global Constraints

- Hủy check-in chỉ khi: lượt khách `origin = 'RESERVATION'` có booking `CHECKED_IN` trỏ tới; lượt chưa kết thúc; không có `sales_orders` nào; không có `bills` nào; `paid_marked_at IS NULL`; `now - reservations.checked_in_at <= 15 phút`; ngày làm việc của booking là hôm nay (`assertCheckInBusinessDate`); quyền `visit.checkin`.
- **Khác spec (đã chốt khi lập kế hoạch):** API khoá theo **lượt khách** (`/visits/:id/undo-check-in`, `version` = phiên bản lượt khách), vì trên sơ đồ bàn xanh lá chỉ mang `visitId`, `version` của lượt khách và `origin`, không có `reservationId` (`floor-adapter.ts` `visitClaim`).
- Lượt khách bị bỏ: `end_reason = 'ENTRY_ERROR'` (báo cáo, danh bạ khách, đếm khách đã loại `ENTRY_ERROR`); phân bổ `USAGE` đóng với `release_reason = 'ENTRY_ERROR'`; **không** ghi `table_turns`; không gọi `dissolveUnusedGroups` (chỗ giữ dùng lại `group_id`).
- Chỗ giữ: kích hoạt lại đúng `table_holds` đã `CONVERTED` sang lượt này (`converted_visit_id`): `status='ACTIVE'`, xoá `converted_at`, `converted_visit_id`, `version+1`. Phân bổ `HOLD` mới trên **từng bàn `USAGE` đang mở**, mỗi bàn giữ `group_id` và `session_no` của chính phân bổ `USAGE` đó; `starts_at`, `planned_until` chép từ phân bổ `HOLD` cũ của chỗ giữ (lý do `CONVERTED_TO_USAGE`).
- Booking: `status='BOOKED'`, `visit_id=NULL`, `checked_in_at=NULL`, `checked_in_by_user_id=NULL`, `version+1`, giữ `party_size`. Mục Bàn chờ đã `SEATED` không mở lại.
- `operation_log` action `RESERVATION_CHECKIN_REVERTED`, `entity_type='reservation'`, `is_undoable = 0`, ghi qua `nextVenueChangeSequence` (bump `venues.change_seq` để sơ đồ máy khác tải lại).
- Lỗi (mã / câu): `CHECKIN_UNDO_HAS_ORDERS` "Khách đã gọi món, không hủy check-in được."; `CHECKIN_UNDO_HAS_BILL` "Bàn đã có hoá đơn, không hủy check-in được."; `CHECKIN_UNDO_EXPIRED` "Đã check-in quá 15 phút, không hủy được."; `CHECKIN_UNDO_NOT_BOOKING` "Lượt khách này không đến từ đặt bàn."; tất cả HTTP 409.
- `DOUBLE_TAP_MS = 250`.
- Thông báo Hoàn tác của sơ đồ: 6000 ms; trả bàn qua vùng hủy 10000 ms; check-in chạm đúp giữ `CHECK_IN_DELAY_MS` (5000). Chỉ một thông báo Hoàn tác sơ đồ tại một thời điểm (sonner `id` cố định); thao tác mới thì gửi ngay mọi check-in đang chờ.
- Chữ thông báo hủy check-in: `Đã hủy check-in <tên> · Hoàn tác`. Câu chặn phía web: "Đã check-in quá 15 phút, không hủy được.", "Chỉ hủy check-in được đặt bàn của hôm nay."
- Nhãn kéo: một dòng, động từ đứng đầu, tên khách cắt 14 ký tự + "…", không có tên khi `hideGuestNames`. Bảng nhãn ở spec mục 4.
- Tôn trọng `prefers-reduced-motion`.

## Review Focus

1. Bàn đã đổi/ghép thêm sau check-in rồi hủy check-in → chỗ giữ phải nằm trên **bàn hiện tại**, không phải bàn lúc check-in (Task 1 test `restores the hold on the tables the guest sits at now`).
2. Hai máy cùng thao tác: máy B hủy check-in trong khi máy A vừa gọi món → máy B phải nhận `CHECKIN_UNDO_HAS_ORDERS`, không để booking `BOOKED` kèm order (khoá `FOR UPDATE` lượt khách trước khi đếm order; Task 1 test order chèn trước khi hủy).
3. Nhãn kéo nói "Đổi bàn" nhưng thả lại bị chặn vì thiếu quyền / bàn đang chờ check-in → nhãn phải lấy từ `resolveTableDrop` (Task 4 test `preview equals the plan onDrop acts on`).
4. Đang chờ gửi check-in (5 s) mà Lễ tân kéo bàn khác → check-in gửi ngay, không mất (Task 3 test `begin flushes pending check-ins`).
5. Ngón tay lướt qua khe giữa hai bàn → nhãn không nhảy về "Kéo … sang bàn khác" rồi lại về (Task 5 test hysteresis 100 ms).

---

### Task 1: API — hủy check-in

**Files:**
- Modify: `api/src/modules/bookings/booking.repository.ts` (thêm `undoBookingCheckIn` cạnh `checkInBooking`, dùng lại `lockReservation`, `nextVenueChangeSequence`, `assertCheckInBusinessDate`, `getVenueShift`, `getBookingById`)
- Modify: `api/src/modules/visits/visit.route.ts`
- Test: `api/test/booking-undo-check-in.mysql.test.ts` (dựng theo khuôn `booking-lifecycle.mysql.test.ts`: `mysqlDescribe`, actor, bàn id riêng 94xx, `checkInNow`)

**Interfaces:**
- Produces: `undoBookingCheckIn(actor: AuthenticatedActor, visitId: number, expectedVisitVersion: number, now?: Date): Promise<BookingView>`; route `POST /api/v1/visits/:id/undo-check-in` body `{ version }`, `requireAuthentication, requireCsrfProtection, requirePermission('visit.checkin')`, trả `{ booking: BookingView }`.

- [ ] **Step 1: Viết test MySQL (đều fail)**

Mỗi test: tạo + gán booking, `checkInBooking(..., checkInNow)`, rồi gọi `undoBookingCheckIn(actor, visitId, visitVersion, t)`.
- `returns the booking to BOOKED on the same tables` — `t = checkInNow + 5 phút`: booking `status 'BOOKED'`, `visitId null`, version tăng; `table_holds` của booking: một dòng `ACTIVE`; phân bổ `HOLD` mở đúng các bàn; lượt khách `end_reason 'ENTRY_ERROR'`, `ended_at` khác null; không có dòng `table_turns` cho lượt; `getFloorProjection` hiện bàn là booking (không còn visit).
- `restores the hold on the tables the guest sits at now` — sau check-in `moveVisit` sang bàn khác rồi hủy: phân bổ `HOLD` trên bàn mới, mỗi bàn mang `session_no` của phân bổ `USAGE` trước đó.
- `rejects when the visit has an order` — chèn một `sales_orders` cho lượt → `CHECKIN_UNDO_HAS_ORDERS`, không đổi gì (booking vẫn `CHECKED_IN`).
- `rejects when the visit has a bill` → `CHECKIN_UNDO_HAS_BILL`.
- `rejects after 15 minutes` — `t = checkInNow + 15 phút + 1 giây` → `CHECKIN_UNDO_EXPIRED`; `+ 15 phút` đúng thì được.
- `rejects a walk-in visit` (`createWalkIn`) → `CHECKIN_UNDO_NOT_BOOKING`.
- `rejects a stale visit version` → `VERSION_CONFLICT`.
- `check-in again after undo works` — hủy rồi `checkInBooking` với version mới: thành công, lượt khách mới.
- Route (supertest, như phần HTTP của `booking-lifecycle`): người không có `visit.checkin` → 403.

- [ ] **Step 2: Chạy, xác nhận fail**

Chạy (container MySQL `21gam-mysql` đang chạy, DB test đã migrate):
`cd api; $env:RUN_MYSQL_INTEGRATION='1'; $env:DB_NAME='gam21_platform_it_test'; $env:NODE_ENV='test'; npx vitest run test/booking-undo-check-in.mysql.test.ts`
Expected: FAIL (`undoBookingCheckIn` không tồn tại).

- [ ] **Step 3: Viết `undoBookingCheckIn` và route**

Thứ tự khoá trong giao dịch: lượt khách `FOR UPDATE` (kiểm `ended_at`, `version`, `origin`, `paid_marked_at`) → booking qua `reservations.visit_id = ?` rồi `lockReservation(connection, actor, id, reservation.version)` → phân bổ `USAGE` mở `FOR UPDATE` → `COUNT(*)` `sales_orders` và `bills` theo `visit_id` → mốc 15 phút từ `checked_in_at` → `assertCheckInBusinessDate`. Sau đó ghi theo Global Constraints. `starts_at`/`planned_until` lấy từ phân bổ `HOLD` cũ có `release_reason = 'CONVERTED_TO_USAGE'` của chỗ giữ (lấy dòng đầu). Trả `getBookingById` sau commit.

- [ ] **Step 4: Chạy test, PASS; rồi `npm run typecheck` và `npm run lint` trong `api/`**

- [ ] **Step 5: Commit** — `feat(api): undo booking check-in from the visit`

---

### Task 2: Web dịch vụ — `undoCheckIn`

**Files:**
- Modify: `web/src/services/contracts.ts`, `web/src/services/http/http-api.ts`, `web/src/services/http/visit-api.ts`, `web/src/services/mock/server.ts`
- Test: `web/src/services/mock/server.test.ts`, `web/src/services/http/http-api.contract.test.ts`

**Interfaces:**
- Consumes: route Task 1.
- Produces: `undoCheckIn(visitId: number, version: number): Promise<UndoCheckInResult>` trong hợp đồng, với `export interface UndoCheckInResult extends MutationResult { reservationId: number; reservationVersion: number; partySize: number }` (trong `contracts.ts`). `undoable: false`, `summary` = `Hủy check-in`.

- [ ] **Step 1: Test** — mock (`server.test.ts`): check-in một booking, `undoCheckIn(visitId, claim.version)` → floor trả bàn về claim booking `kind "reservation"`; lượt khách có order (dùng hàm tạo order sẵn có của mock) → reject `code "CHECKIN_UNDO_HAS_ORDERS"`; quá 15 phút (đẩy đồng hồ mock) → `CHECKIN_UNDO_EXPIRED`; walk-in → `CHECKIN_UNDO_NOT_BOOKING`. Contract test HTTP: `api.undoCheckIn(31, 5)` gửi `POST /visits/31/undo-check-in` body `{ version: 5 }` và đọc `booking.id/version/partySize`.
- [ ] **Step 2: Chạy `cd web; npx vitest run src/services`, FAIL**
- [ ] **Step 3: Cài đặt** — mock giữ đúng các điều kiện của Global Constraints (cùng mã lỗi, cùng câu); quyền `visit.checkin`.
- [ ] **Step 4: Chạy lại, PASS; `npm run typecheck`**
- [ ] **Step 5: Commit** — `feat(web): undoCheckIn service for http and mock`

---

### Task 3: Chạm đúp hủy check-in + thông báo Hoàn tác duy nhất

**Files:**
- Create: `web/src/features/floor/floor-undo-toast.ts` (+ `floor-undo-toast.test.ts`)
- Modify: `web/src/features/floor/table-gestures.ts` (+ test), `web/src/hooks/use-action.ts`, `web/src/features/floor/use-floor-quick-actions.ts`

**Interfaces:**
- Consumes: `api.undoCheckIn` (Task 2), `deferredCheckIns`, `CHECK_IN_DELAY_MS`.
- Produces:
  - `DOUBLE_TAP_MS = 250`.
  - `DoubleTapPlan` thêm `| { kind: "undoCheckin"; claim: ClaimView }`; `planDoubleTap(model, tableId, today, pending, now: Date)` — tham số mới `now`.
  - `floor-undo-toast.ts`: `FLOOR_UNDO_TOAST_ID = "floor-undo"`, `FLOOR_UNDO_MS = 6000`, `END_VISIT_UNDO_MS = 10000`, `beginFloorAction(): void` (gọi `deferredCheckIns.flushAll()` rồi `toast.dismiss(FLOOR_UNDO_TOAST_ID)`), `showFloorUndo(message: string, opts: { onUndo?: () => void; durationMs?: number }): void` (luôn dùng `id: FLOOR_UNDO_TOAST_ID`).
  - `useAction().run` nhận thêm `opts.toast?: { id: string; durationMs: number }` và truyền `id`, `duration` vào `toast.success`.

- [ ] **Step 1: Test**
  - `table-gestures.test.ts`: đổi ca 300 ms → 250 ms (251 ms không còn là chạm đúp); `khách đang ngồi từ booking, hôm nay, ≤ 15 phút: undoCheckin` (claim `kind "visit"`, `origin "RESERVATION"`, `startsAt = now - 10 phút`); `quá 15 phút: blocked "Đã check-in quá 15 phút, không hủy được."`; `ngày khác: blocked "Chỉ hủy check-in được đặt bàn của hôm nay."`; `walk-in: none`; ca cũ "khách đang ngồi … không làm gì" sửa thành chỉ walk-in.
  - `floor-undo-toast.test.ts` (mock `sonner`): `begin flushes pending check-ins` — xếp một job vào `deferredCheckIns`, `beginFloorAction()` → job chạy ngay và `toast.dismiss("floor-undo")` được gọi; `showFloorUndo` gọi `toast.success` với `id "floor-undo"`, `duration 6000` mặc định và nút "Hoàn tác" khi có `onUndo`.
- [ ] **Step 2: Chạy `npx vitest run src/features/floor/table-gestures.test.ts src/features/floor/floor-undo-toast.test.ts`, FAIL**
- [ ] **Step 3: Cài đặt**
  - `planDoubleTap`: claim có `visitId` → `origin === "RESERVATION"` mới xét; khác ngày → blocked; `now - startsAt > 15 phút` → blocked; còn lại `undoCheckin`. `acceptsDoubleTap` trả true cho `undoCheckin` khi `canCheckIn`.
  - `onDoubleTap` nhánh `undoCheckin`: `beginFloorAction()`, `run(() => api.undoCheckIn(claim.visitId!, claim.version), { silent: true })`; thành công → `showFloorUndo(\`Đã hủy check-in ${claim.displayName}\`, { onUndo: () => run(() => api.checkIn({ reservationId, version: reservationVersion, guestCount: partySize }), { toast: { id: FLOOR_UNDO_TOAST_ID, durationMs: FLOOR_UNDO_MS } }) })`.
  - Mọi lối vào thao tác trong `use-floor-quick-actions.ts` (`onDrop`, `onDoubleTap`, `onDropOutside`, `onDropCancel`, xác nhận trong `DropCancelDialog`) gọi `beginFloorAction()` trước khi gửi; các `toast.success(..., { action: Hoàn tác })` đổi sang `showFloorUndo`; các `run(...)` không `silent` truyền `toast: { id: FLOOR_UNDO_TOAST_ID, durationMs: FLOOR_UNDO_MS }`; trả bàn (`endVisit` ở vùng hủy) dùng `END_VISIT_UNDO_MS`. Check-in chạm đúp: `beginFloorAction()` trước `deferredCheckIns.schedule`, thông báo qua `showFloorUndo` với `durationMs: CHECK_IN_DELAY_MS`. Xoá hằng `UNDO_TOAST_MS` cũ.
  - `toast.info`/`toast.error` không đổi.
- [ ] **Step 4: Chạy lại + `npx vitest run src/features/floor`, PASS; `npm run typecheck`**
- [ ] **Step 5: Commit** — `feat(floor): double-tap a seated booking to undo check-in; one undo toast at a time`

---

### Task 4: Quyết định thả dùng chung + nội dung nhãn kéo

**Files:**
- Create: `web/src/features/floor/drop-preview.ts` (+ `drop-preview.test.ts`)
- Modify: `web/src/features/floor/table-drag.ts`, `web/src/features/floor/use-floor-quick-actions.ts`

**Interfaces:**
- Produces:
  - Trong `table-drag.ts`: `export interface DropPermissions { canMoveVisit: boolean; canAssign: boolean; canCombine: boolean; canGroup: boolean }` và `resolveTableDrop(model: DropModel, fromId: number, toId: number, pending: readonly number[], perms: DropPermissions): TableDropPlan` — gộp theo đúng thứ tự `onDrop` hiện tại: bàn đích chờ check-in → `blocked "<B3> đang chờ check-in."`; `planTableDrop`; thiếu quyền `swapSeated` → `blocked "Chưa có quyền đổi chỗ khách đang ngồi."`; thiếu `canCombine` cho `combine` → `blocked "Chưa có quyền ghép bàn cho khách."`.
  - Trong `drop-preview.ts`:
    - `export type DropTone = "idle" | "move" | "swap" | "merge" | "blocked" | "cancel"`
    - `export const DROP_VOCAB: Record<Exclude<DropTone, "idle">, { verb: string; icon: LucideIcon; colorVar: string }>` — verb: `move "Đổi bàn"`, `swap "Đổi chỗ"`, `merge "Ghép"`, `blocked "Không thả được"`, `cancel "Tách / Hủy / Trả bàn"`; màu: move `var(--primary)`, swap token cam/hổ phách của theme (thêm `--drop-swap` nếu chưa có), merge màu nhóm bàn ghép đang dùng trên sơ đồ, blocked `var(--destructive)`.
    - `export interface DropPreview { tone: DropTone; text: string }`
    - `previewTableDrop(plan: TableDropPlan | null, ctx: { fromId: number; overId: number | null; label: (id: number) => string; nameOf: (c: ClaimView) => string | null; idleGroup: boolean }): DropPreview`
    - `shortName(name: string): string` (14 ký tự + "…").
    - `joinCodes(codes: string[]): string` — tối đa 2 mã, còn lại `+ N bàn`.
- Consumes: `planTableDrop`, `dropTargetPending`.

- [ ] **Step 1: Test** (`drop-preview.test.ts`, dùng model dựng như `table-drag.test.ts`)
  - Mỗi dòng bảng nhãn của spec mục 4 thành một ca, khẳng định `text` và `tone` chính xác, ví dụ: `Đổi bàn B7 → B3`; nhóm `Đổi bàn B7 + B8 → B3 + B4`; `Đổi chỗ B7 ↔ B3 · Nguyễn Văn An… ↔ Lan`; `Ghép A1 + A2`; `Gộp cụm A1 + A2 với A3`; `Thêm A2 cho Lan (B3)`; `Không thả được · B3 đang chờ check-in.`; chưa chọn đích `Kéo B7 sang bàn khác` / `Thả ra chỗ trống để tách B7`; `nameOf` trả null (ẩn tên) → không có phần tên.
  - `joinCodes(["A1","A2","A3","A4"]) === "A1 + A2 + 2 bàn"`.
  - `preview equals the plan onDrop acts on`: với các cặp (from, to) trong model mẫu và mọi tổ hợp quyền, `resolveTableDrop(...).kind` khớp `tone` của `previewTableDrop` (blocked ↔ blocked, move ↔ move, swap/swapSeated ↔ swap, merge/combine ↔ merge, none ↔ idle).
- [ ] **Step 2: Chạy `npx vitest run src/features/floor/drop-preview.test.ts src/features/floor/table-drag.test.ts`, FAIL**
- [ ] **Step 3: Cài đặt**; `onDrop` trong quick actions gọi `resolveTableDrop` rồi `switch` (nhánh `blocked` → `toast.info(plan.message)`), bỏ các kiểm tra quyền/chờ check-in rải rác cũ. Thêm vào handler trả ra: `previewDrop(fromId: number, overId: number | null, hideNames: boolean): DropPreview` (`hideNames` → `nameOf` trả null).
- [ ] **Step 4: Chạy `npx vitest run src/features/floor`, PASS**
- [ ] **Step 5: Commit** — `refactor(floor): one drop decision for drop and drag label`

---

### Task 5: Canvas — nhãn, màu, chống nhấp nháy, nằm trong màn

**Files:**
- Modify: `web/src/features/floor/floor-canvas.tsx`, `web/src/features/floor/floor-page.tsx`, `web/src/features/mobile/map.tsx` (truyền `previewDrop`)
- Test: `web/src/features/floor/floor-canvas.test.ts`

**Interfaces:**
- Consumes: `TableDragHandlers.previewDrop?: (fromId: number, overId: number | null, hideNames: boolean) => DropPreview` (thêm vào interface), `DROP_VOCAB`.
- Produces: `export function placeDragLabel(p: { x: number; y: number }, label: { w: number; h: number }, box: { w: number; h: number }, finger = 18): { left: number; top: number; below: boolean }` và `export const DRAG_TARGET_GRACE_MS = 100`; `export function nextOverId(prev: { id: number | null; leftAt: number | null }, hovered: number | null, now: number): { id: number | null; leftAt: number | null }`.

- [ ] **Step 1: Test**
  - `placeDragLabel`: giữa màn → nhãn ở trên ngón tay, tâm ngang tại x; sát mép trái/phải → bị đẩy vào trong (`left >= 8`, `left + w <= box.w - 8`); sát mép trên (y < h + finger + 8) → `below: true`.
  - `nextOverId`: đang trên bàn 5, `hovered null` tại t → vẫn 5; tại t + 100 → null; quay lại bàn 5 trong hạn → vẫn 5 và `leftAt` xoá; sang bàn 6 → 6 ngay.
  - `tableDragLabel` cũ: xoá ca/kiểm tra cũ đã thay bằng `previewDrop`.
- [ ] **Step 2: Chạy `npx vitest run src/features/floor/floor-canvas.test.ts`, FAIL**
- [ ] **Step 3: Cài đặt**
  - `dragUi.overId` đi qua `nextOverId` (khe giữa bàn giữ đích cũ 100 ms).
  - Nhãn: `tableDrag.previewDrop(fromId, overId, hideGuestNames)` (vùng hủy vẫn dùng `cancelInfo.hint`, tone `cancel`); nền nhãn = `DROP_VOCAB[tone].colorVar` (idle giữ `--primary`), icon đứng trước chữ, một dòng `whitespace-nowrap`; vị trí từ `placeDragLabel` (đo nhãn bằng ref).
  - `TableDragHighlight` nhận `tone`: move/swap/merge tô theo màu tone; blocked chỉ viền đứt màu chặn, không tô.
  - Không thêm hiệu ứng chuyển động; nếu có transition màu, tắt khi `prefers-reduced-motion`.
- [ ] **Step 4: Chạy `npx vitest run src/features/floor`, PASS; `npm run typecheck`; `npm run lint`**
- [ ] **Step 5: Commit** — `feat(floor): drag label and target colour say what the drop will do`

---

### Task 6: Chú giải ⓘ — trang 2 "Thao tác"

**Files:**
- Modify: `web/src/features/floor/status-legend.tsx`
- Test: `web/src/features/floor/status-legend.test.ts`

**Interfaces:**
- Consumes: `DROP_VOCAB` (Task 4), `DOUBLE_TAP_MS` không cần.
- Produces: `export function GestureGuide(): JSX.Element` trong `status-legend.tsx`.

- [ ] **Step 1: Test** — render `StatusLegendContent` biến thể card/badge: có hai tab "Ký hiệu" và "Thao tác", mặc định "Ký hiệu"; bấm "Thao tác" thấy các dòng: "Chạm 1 lần", "Chạm đúp", "hủy check-in", "Nhấn giữ rồi kéo", "khung khách quầy bar"; tên việc dùng đúng `DROP_VOCAB.*.verb`; biến thể `admin` không có tab "Thao tác"; đóng rồi mở lại về "Ký hiệu".
- [ ] **Step 2: Chạy `npx vitest run src/features/floor/status-legend.test.ts`, FAIL**
- [ ] **Step 3: Cài đặt** — state trang trong `StatusLegend` (reset khi đóng); nội dung trang 2 theo spec mục 5, dạng danh sách ngắn có chip màu/biểu tượng từ `DROP_VOCAB`; nút "Đã hiểu" ở cả hai trang.
- [ ] **Step 4: Chạy lại, PASS; `npm run typecheck`**
- [ ] **Step 5: Commit** — `feat(floor): gesture guide as page 2 of the floor legend`

---

### Task 7: Kiểm tra toàn bộ

- [ ] `cd web; npm run typecheck; npm run lint; npm test` — tất cả PASS.
- [ ] `cd api; npm run typecheck; npm run lint; npm test` và bộ MySQL (chạy nền, ~10 phút) — PASS.
- [ ] Chạy web bằng mock trong trình duyệt: chạm đúp bàn đã đặt → xanh lá; chạm đúp lại → xanh dương, thông báo "Đã hủy check-in … · Hoàn tác"; Hoàn tác → xanh lá; kéo bàn qua bàn trống / booking / bàn chờ check-in / khe giữa bàn, chụp nhãn; mở ⓘ trang 2; thử khung điện thoại (375×812).
- [ ] Cập nhật e2e kéo thả nếu có kiểm tra chữ nhãn cũ (`grep -rn "table-drag-label" web/e2e`).
- [ ] Commit nếu có sửa thêm.
