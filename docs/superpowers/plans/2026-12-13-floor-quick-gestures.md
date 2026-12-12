# Thao tác nhanh trên sơ đồ bàn — Kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chạm đúp, kéo thả trên ô bàn làm xong ngay việc đổi bàn, đổi chỗ, ghép bàn, check-in, kèm Hoàn tác; đặt bàn xong nhấp nháy bàn vừa đặt.

**Architecture:** Canvas (`floor-canvas.tsx`) chỉ nhận cử chỉ (chạm đúp, giữ-kéo) và vẽ lớp nhấp nháy. Hàm thuần trong `table-drag.ts` / `table-gestures.ts` quyết định cử chỉ đó nghĩa là gì. Hook `useFloorQuickActions` gọi API và hiện thông báo Hoàn tác, dùng chung cho màn Sơ đồ bàn và sơ đồ điện thoại.

**Tech Stack:** React 19 + TypeScript, zustand (`useUi`), sonner `toast`, vitest, Tailwind v4 / tw-animate-css.

**Spec:** `docs/superpowers/specs/2026-12-13-floor-quick-gestures-design.md`

## Global Constraints

- Giữ để kéo trên cảm ứng: `TABLE_DRAG_HOLD_MS = 300`. Chuột kéo ngay.
- Chạm đúp: hai lần chạm cùng bàn cách nhau ≤ `DOUBLE_TAP_MS = 300`. Chạm đầu vẫn mở cửa sổ bàn ngay.
- Check-in chờ `CHECK_IN_DELAY_MS = 5000` rồi mới gửi; `pagehide` gửi ngay mọi lượt đang chờ.
- Nhấp nháy sau khi đặt: `FLASH_MS = 2000`; dùng lại class `gm-move-blink`; tôn trọng `prefers-reduced-motion` (CSS hiện có).
- Quyền: khách đang ngồi `visit.move`, booking `table.assign`, ghép `table.group.manage`, check-in `visit.checkin`.
- Không sửa máy chủ. Chữ trên giao diện tiếng Việt, câu ngắn như các thông báo sẵn có.
- Thông báo Hoàn tác: `Đã đổi B7 → B3`, `Đã đổi chỗ B7 ↔ B3`, `Đã ghép B3 + B4`, `Đã check-in <tên>`; nút `Hoàn tác`.

## Review Focus

1. Chạm đúp khi chạm đầu đã mở cửa sổ bàn: cửa sổ phải đóng, không còn che sơ đồ hay thanh chọn bàn của chế độ Ghép (lỗi phụ đã thấy khi kéo).
2. Check-in hai bàn liên tiếp trong 5 giây: cả hai đều được gửi, Hoàn tác của bàn này không huỷ bàn kia.
3. Bàn đang chờ gửi check-in: không kéo được, chạm đúp lần nữa không tạo lượt thứ hai.
4. Hoàn tác đổi chỗ/ghép sau khi có thay đổi khác làm tăng phiên bản: phải lấy phiên bản mới nhất từ sơ đồ lúc bấm; xung đột thì báo lỗi, không tự sửa.
5. Đang ở chế độ chọn bàn (Đổi bàn, Ghép, form Đặt bàn/Walk-in): chạm đúp và kéo không chạy, chạm giữ hành vi cũ.

---

### Task 1: Hàm thuần cho chạm đúp và kéo ghép

**Files:**
- Create: `web/src/features/floor/table-gestures.ts`
- Create: `web/src/features/floor/table-gestures.test.ts`
- Modify: `web/src/features/floor/table-drag.ts`, `web/src/features/floor/table-drag.test.ts`

**Interfaces:**
- Produces (`table-gestures.ts`):
  - `export const DOUBLE_TAP_MS = 300`
  - `export function isDoubleTap(prev: { id: number; at: number } | null, id: number, at: number): boolean`
  - `export type DoubleTapPlan = { kind: "none" } | { kind: "merge"; tableId: number } | { kind: "checkin"; claim: ClaimView } | { kind: "blocked"; message: string }`
  - `export function planDoubleTap(model: Pick<FloorModel, "states" | "freeIds" | "floor">, tableId: number, today: BusinessDate, pending: ReadonlySet<number>): DoubleTapPlan`
- Produces (`table-drag.ts`):
  - `TableDropPlan` thêm nhánh `{ kind: "merge"; tableIds: number[] }`
  - `export function canDragTable(model: Pick<FloorModel, "states" | "freeIds">, tableId: number): "claim" | "free" | null`

- [ ] **Step 1: Viết test hỏng**

`table-gestures.test.ts`:
- `isDoubleTap(null, 3, 1000) === false`; `isDoubleTap({id:3,at:1000}, 3, 1300) === true`; `({id:3,at:1000}, 3, 1301) === false`; `({id:3,at:1000}, 4, 1100) === false`.
- `planDoubleTap`: bàn trống → `{kind:"merge", tableId}`; booking `BOOKED` (claim có `reservationId`, không `visitId`, không `waitlistEntryId`) và `floor.businessDate === today` → `{kind:"checkin", claim}`; cùng booking nhưng ngày khác → `{kind:"blocked", message:"Chỉ check-in được đặt bàn của hôm nay."}`; booking giữ từ Bàn chờ (`waitlistEntryId` khác null) → `{kind:"none"}`; khách đang ngồi → `{kind:"none"}`; bàn có trong `pending` → `{kind:"none"}`.

`table-drag.test.ts` thêm:
- Kéo bàn trống A lên bàn trống B (không nhóm) → `{kind:"merge", tableIds:[A,B]}`.
- A thuộc nhóm trống [A,A2], thả lên B trống → `tableIds` gồm A, A2, B (sắp theo id).
- Bàn trống thả lên bàn có khách → `{kind:"blocked"}` với message `"<B> không trống."`.
- `canDragTable`: bàn trống → `"free"`, booking → `"claim"`, bàn ngưng phục vụ (không có trong `freeIds`, không claim) → `null`.

- [ ] **Step 2: Chạy, thấy hỏng**

Run: `cd web && npx vitest run src/features/floor/table-gestures.test.ts src/features/floor/table-drag.test.ts`
Expected: FAIL (module/hàm chưa có).

- [ ] **Step 3: Viết code**

`planTableDrop`: khi bàn nguồn không có claim mà nằm trong `freeIds`, trả nhánh merge với hợp `layoutMembers` của nguồn và đích (đích phải trống hết, không thì `blocked`). Sửa chú thích đầu file: thả giờ đổi ngay, không mở màn Đổi bàn.

- [ ] **Step 4: Chạy, thấy qua**

Run như Step 2. Expected: PASS.

- [ ] **Step 5: Commit** `feat(floor): quyết định chạm đúp và kéo ghép bàn trống`

---

### Task 2: Hàng đợi check-in chờ 5 giây và trạng thái nhấp nháy

**Files:**
- Create: `web/src/features/floor/deferred-check-in.ts`, `web/src/features/floor/deferred-check-in.test.ts`
- Modify: `web/src/state/ui.ts`

**Interfaces:**
- Produces (`deferred-check-in.ts`):
  - `export const CHECK_IN_DELAY_MS = 5000`
  - `export function createDeferredRunner(delayMs: number): { schedule(key: string, run: () => void): boolean; cancel(key: string): boolean; flushAll(): void; has(key: string): boolean }` — `schedule` trả `false` nếu key đã chờ.
  - `export const deferredCheckIns` — một runner dùng chung, gắn `window.addEventListener("pagehide", () => deferredCheckIns.flushAll())` một lần.
- Produces (`ui.ts`): `pendingCheckInTables: number[]`, `setPendingCheckIn(tableIds: number[], on: boolean): void`, `flashTableIds: number[]`, `flashTables(ids: number[]): void` (tự xoá sau `FLASH_MS = 2000`; gọi lại thì thay danh sách và đặt lại hẹn giờ).

- [ ] **Step 1: Viết test hỏng** (vitest fake timers)
- `schedule("a", fn)`; sau 4999 ms `fn` chưa chạy; sau 5000 ms chạy đúng một lần; `has("a")` thành `false`.
- `schedule("a")` hai lần → lần hai trả `false`, `fn` chỉ chạy một lần.
- `cancel("a")` trước hạn → trả `true`, `fn` không bao giờ chạy.
- Hai key "a","b": `cancel("a")` không ảnh hưởng "b".
- `flushAll()` chạy ngay mọi key đang chờ, và không chạy lại khi hết hạn.
- `flashTables([3])` rồi sau 2000 ms `flashTableIds` rỗng; `flashTables([3])` rồi 1500 ms sau `flashTables([4])` → 1999 ms sau đó vẫn `[4]`.

- [ ] **Step 2: Chạy, thấy hỏng** — `npx vitest run src/features/floor/deferred-check-in.test.ts`
- [ ] **Step 3: Viết code**
- [ ] **Step 4: Chạy, thấy qua**
- [ ] **Step 5: Commit** `feat(floor): hàng đợi check-in chờ 5 giây`

---

### Task 3: Ghép bàn trống dùng chung và hook thao tác nhanh

**Files:**
- Modify: `web/src/features/floor/layout-merge-controls.tsx` (tách hàm ghép)
- Create: `web/src/features/floor/layout-merge-run.ts`
- Create: `web/src/features/floor/use-floor-quick-actions.ts`

**Interfaces:**
- Consumes: Task 1 (`planTableDrop`, `canDragTable`, `planDoubleTap`, `isDoubleTap`), Task 2 (`deferredCheckIns`, `CHECK_IN_DELAY_MS`, `useUi` fields), `startLayoutMerge` sẵn có, `useAction().run`, `useCan`.
- Produces:
  - `export function mergeIdleTables(model: FloorModel, ids: number[], confirmations?: ActionConfirmations): Promise<MutationResult>` — đúng nhánh `addTableGroupMembers` / `createTableGroup` đang nằm trong nút "Ghép N bàn" (không có owner); nút đó gọi lại hàm này.
  - `export function useFloorQuickActions(model: FloorModel, opts: { fallbackMove: (plan: Extract<TableDropPlan, { kind: "move" }>) => void; closeSheet: () => void }): { canStart(tableId: number): boolean; onDrop(fromId: number, toId: number): void; onDoubleTap(tableId: number): void }`

Hành vi `onDrop` theo `plan.kind`:
- `move`, claim có `visitId` → `run(o => api.moveClaim({ claim: { visitId, version }, tableIds: target, overrideReason: o }))`. Thông báo Hoàn tác do `useAction` sẵn hiện (máy chủ hoàn tác được).
- `move`, booking (`reservationId`, không `waitlistEntryId`, `kind !== "waitlist_hold"`) → `run(o => api.assignTables(reservationId, version, target, o))`.
- `move` còn lại (giữ từ Bàn chờ) → `opts.fallbackMove(plan)` (luồng Đổi bàn cũ).
- `swap` → `run(..., { silent: true })` gọi `api.swapReservationTables`; xong thì `toast.success("Đã đổi chỗ X ↔ Y", { action: Hoàn tác })`. Hoàn tác tìm lại hai claim theo `reservationId` trong model **mới nhất** (giữ `modelRef`) rồi gọi đổi chỗ lần nữa.
- `merge` → `run(c => mergeIdleTables(model, tableIds, c), { silent: true })`; toast `Đã ghép ...` với Hoàn tác = `api.dissolveTableGroup({ groupId, version })` của nhóm chứa `tableIds[0]` trong model mới nhất.
- `blocked` → `toast.info(message)`.

Hành vi `onDoubleTap`: `opts.closeSheet()` trước, rồi theo `planDoubleTap`:
- `merge` → `startLayoutMerge(model, tableId)` (cần `table.group.manage`).
- `checkin` (cần `visit.checkin`) → `setPendingCheckIn(claim.tableIds, true)`; `deferredCheckIns.schedule("res-" + reservationId, ...)` gửi `api.checkIn({ reservationId, version, guestCount: partySize })` qua `run`, xong (thành công hay lỗi) thì `setPendingCheckIn(..., false)`; `toast.success("Đã check-in " + displayName, { duration: CHECK_IN_DELAY_MS, action: Hoàn tác → cancel + bỏ pending })`.
- `blocked` → `toast.info`; `none` → không làm gì.

`canStart`: `canDragTable` = `"claim"` → quyền như hiện nay (`visit.move` / `table.assign`); `"free"` → `table.group.manage`; bàn có trong `pendingCheckInTables` → `false`.

- [ ] **Step 1:** Tách `mergeIdleTables` sang `layout-merge-run.ts`, nút "Ghép N bàn" gọi nó; chạy `npx vitest run src/features/floor/layout-merge.test.ts` → PASS (hành vi không đổi).
- [ ] **Step 2:** Viết `use-floor-quick-actions.ts` theo interface trên.
- [ ] **Step 3:** `npx tsc -b --noEmit` → không lỗi.
- [ ] **Step 4: Commit** `feat(floor): hook thao tác nhanh trên sơ đồ`

---

### Task 4: Canvas nhận chạm đúp, giữ 0,3 giây, vẽ nhấp nháy và bàn chờ check-in

**Files:**
- Modify: `web/src/features/floor/floor-canvas.tsx`, `web/src/features/floor/floor-canvas.test.ts`

**Interfaces:**
- Consumes: `isDoubleTap`, `DOUBLE_TAP_MS` (Task 1).
- Produces (props mới trên `InteractiveProps`): `onTableDoubleTap?: (tableId: number) => void`, `flashIds?: number[]`, `pendingIds?: number[]`.

- [ ] **Step 1: Viết test hỏng** trong `floor-canvas.test.ts` theo cách file đang dựng canvas:
- `TABLE_DRAG_HOLD_MS === 300`.
- Chạm bàn 3 hai lần cách 200 ms → `onTableClick` gọi 1 lần, `onTableDoubleTap(3)` gọi 1 lần.
- Hai lần cách 400 ms → `onTableClick` 2 lần, `onTableDoubleTap` 0 lần.
- Chạm bàn 3 rồi bàn 4 trong 200 ms → không gọi `onTableDoubleTap`.
- `flashIds=[3]` → có phần tử `[data-testid="flash-highlight"] [data-table-id="3"]`; `pendingIds=[3]` → `[data-testid="pending-checkin"] [data-table-id="3"]`.

- [ ] **Step 2: Chạy, thấy hỏng** — `npx vitest run src/features/floor/floor-canvas.test.ts`
- [ ] **Step 3: Viết code.** Trong `handleTable`: ghi lần chạm cuối `{id, at: performance.now()}`; nếu `onTableDoubleTap` có và `isDoubleTap` đúng thì gọi nó, xoá lần chạm cuối, không gọi `onTableClick`. Lần chạm sau kéo (đã `suppressNextClick`) không tính. Đổi `TABLE_DRAG_HOLD_MS` thành 300. Lớp nhấp nháy dùng lại cách vẽ ô của `MoveHighlight` (tone "to", class `gm-move-blink`); bàn chờ check-in vẽ viền đứt màu `--st-seated`, không nhấp nháy.
- [ ] **Step 4: Chạy, thấy qua**
- [ ] **Step 5: Commit** `feat(floor): chạm đúp và giữ 0,3 giây trên sơ đồ`

---

### Task 5: Nối vào hai màn và nhấp nháy sau khi đặt

**Files:**
- Modify: `web/src/features/floor/floor-page.tsx`, `web/src/features/mobile/map.tsx`, `web/src/features/floor/quick-form.tsx`

**Interfaces:**
- Consumes: `useFloorQuickActions` (Task 3), props canvas (Task 4), `flashTables` / `flashTableIds` / `pendingCheckInTables` (Task 2).

- [ ] **Step 1:** `floor-page.tsx`: thay thân `tableDrag` bằng `canStart`/`onDrop` của hook; `fallbackMove = (plan) => startClaimMovePick(plan.claim, model, runDrop, plan.target)`; `closeSheet = () => ui.selectTable(null)`. Truyền `onTableDoubleTap` chỉ khi `live && !ui.pick && !draft`; truyền `flashIds`, `pendingIds`. Giữ điều kiện `live` như cũ (Lễ tân luôn `live`, model theo ngày đang xem nên ngày xem trước vẫn kéo được).
- [ ] **Step 2:** `mobile/map.tsx`: như trên với `dragEnabled`; `fallbackMove` gọi `actions.assign(reservation, plan.target)` như nhánh hiện có; `closeSheet` bỏ chọn bàn của map.
- [ ] **Step 3:** `quick-form.tsx`: đặt bàn thành công (không vào Bàn chờ) → `close()` rồi `ui.flashTables(tables)`; walk-in mở bàn → `close()` rồi `ui.flashTables(ids)` thay cho `ui.selectTable(ids[0])`.
- [ ] **Step 4:** `npx tsc -b --noEmit` và `npx vitest run` → toàn bộ qua; `npx oxlint` chỉ còn cảnh báo cũ.
- [ ] **Step 5: Kiểm tra trên web mock (cổng 5174), khổ 375×812 và 1280×800:**
  - Kéo booking B7 sang B3 trống → đổi ngay, thông báo `Đã đổi B7 → B3 · Hoàn tác`; bấm Hoàn tác → về B7.
  - Kéo booking lên booking khác → đổi chỗ ngay; Hoàn tác trả lại.
  - Kéo B3 trống sang B4 trống → ghép; Hoàn tác tách.
  - Chạm đúp B3 trống → vào chế độ Ghép, B3 chọn sẵn, không còn cửa sổ bàn.
  - Chạm đúp bàn đã đặt hôm nay → bàn hiện viền chờ, sau 5 giây thành có khách; làm lại và bấm Hoàn tác trong 5 giây → không đổi gì.
  - Đặt bàn từ form → form đóng, bàn vừa đặt nhấp nháy ~2 giây.
- [ ] **Step 6:** Sửa các e2e đang chờ màn Đổi bàn sau khi kéo (`grep -rln "Đổi bàn cho" web/e2e`) cho đúng hành vi đổi ngay.
- [ ] **Step 7: Commit** `feat(floor): thao tác nhanh trên sơ đồ và nhấp nháy bàn vừa đặt`
