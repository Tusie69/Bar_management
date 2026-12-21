# Phục vụ dùng chung đổi / ghép / tách bàn — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Phục vụ kéo đổi, đổi chỗ, ghép, tách và hoàn tác bàn bằng đúng bộ thao tác của Lễ tân, thấy giờ đặt của bàn đích mà không thấy khách là ai.

**Architecture:** Bộ thao tác sơ đồ của Lễ tân nhận quyền và lệnh gọi máy chủ từ ngoài; mặc định là của Lễ tân. Máy chủ thêm trường `nextBookingAt` và một quyền hẹp `table.group.service`. Màn Phục vụ dựng model cùng dạng rồi gắn bộ thao tác đó vào.

**Tech Stack:** React 19, TanStack Query, zustand, Vitest; Express 5, mysql2, migration SQL forward-only.

**Spec:** `docs/superpowers/specs/2026-12-21-waiter-shared-table-actions-design.md`

## Global Constraints

- Màn Lễ tân không đổi hành vi. Test sơ đồ hiện có đạt mà **không sửa kỳ vọng**.
- Tên, SĐT, mã booking, `holdId` không có trong bất kỳ phản hồi nào cho Phục vụ, kể cả lỗi.
- Không cấp `table.group.manage` hay `table.assign` cho WAITER. BAR không được thêm quyền.
- Bộ dùng chung không rẽ nhánh theo tên vai.
- Phục vụ không có check-in, hủy booking, trả bàn, vùng hủy, chọn ngày.
- Câu chữ: nhãn `B2 → A4 · đặt 21:30`; gợi ý `A4 có lịch đặt 21:30. Vẫn chuyển được.`; chặn `A4 có lịch đặt 21:30. Nhờ Lễ tân đổi.`
- Ô bàn đã đặt vẫn trắng khi không thao tác. Không thêm hộp xác nhận.
- Commit theo đường dẫn; không đụng `.claude/worktrees/` và `docs/force-deploy.md`. Không push.

## Review Focus

- Lịch 23:30 và 00:30 cùng ngày làm việc: giờ sớm nhất là 23:30, so theo thời điểm chứ không theo chữ (Task 3).
- Lịch đã quá giờ mà khách chưa tới: vẫn phải nhắc (Task 3).
- Lễ tân vừa đặt bàn B5 lúc Phục vụ đang kéo B5 trống: lúc thả phải chặn theo dữ liệu mới, máy chủ cũng chặn (Task 2, 4).
- Máy dùng chung còn lưu "ngày đang xem" của Lễ tân: Phục vụ vẫn chỉ sửa sơ đồ hôm nay (Task 5).
- Khách trả bàn khi Phục vụ đang chọn bàn mới: chế độ chọn tự đóng, không gửi lệnh cho lượt đã hết (Task 6).

## File Structure

| File | Việc |
|---|---|
| `web/src/features/floor/floor-actions.ts` (mới) | Kiểu quyền, lệnh và model của bộ dùng chung; mặc định của Lễ tân |
| `web/src/features/floor/booking-hint.ts` (mới) | Giờ đặt sớm nhất và câu nhắc |
| `web/src/features/operations/undo-redo-buttons.tsx` (mới) | Nút ↶ ↷, chuyển từ `mobile/ui.tsx` |
| `web/src/features/waiter/waiter-floor-actions.ts` (mới) | Model, quyền và lệnh của Phục vụ |
| `web/src/features/waiter/waiter-move-pick.ts` (mới) | Luật chọn bàn mới trên sơ đồ |
| `api/database/migrations/0070_waiter_table_layout_permission.sql` (mới) | Quyền |

---

### Task 1: Bộ thao tác nhận quyền và lệnh từ ngoài

**Files:**
- Create: `web/src/features/floor/floor-actions.ts`, `web/src/features/operations/undo-redo-buttons.tsx`
- Modify: `web/src/features/floor/{use-floor-quick-actions.ts,layout-merge.ts,layout-merge-run.ts,layout-merge-controls.tsx,use-layout-sweep.ts,table-drag.ts}`, `web/src/features/mobile/ui.tsx`
- Test: `web/src/features/floor/floor-actions.test.ts`

**Interfaces — Produces:**

```ts
export type FloorActionModel = Pick<FloorModel, "states" | "freeIds" | "label" | "floor" | "byId" | "catalog">
export interface FloorActionCapabilities {
  canMoveVisit: boolean; canAssign: boolean; canGroup: boolean; canCombine: boolean; canSplitVisit: boolean
  canCheckIn: boolean; canCancelBooking: boolean; canEndVisit: boolean
}
export interface VisitTablesChange extends ActionConfirmations {
  visitId: number; version: number
  currentTableIds: number[]
  /** Bộ bàn CUỐI CÙNG của khách. */
  tableIds: number[]
  overrideReason?: string
}
export interface FloorActionOps {
  moveVisit(input: VisitTablesChange): Promise<MutationResult>
  combineVisit(input: VisitTablesChange): Promise<MutationResult>
}
export const receptionFloorOps: FloorActionOps
export function useReceptionCapabilities(): FloorActionCapabilities
```

- `FloorQuickActionsOptions` thêm `capabilities?: FloorActionCapabilities`, `ops?: FloorActionOps`.
- `LayoutMergeControls` thêm `ops?: FloorActionOps`, `groupPermission?: Permission` (mặc định `"table.group.manage"`), `allowBooking?: boolean` (mặc định `true`).
- `UndoRedoButtons` giữ nguyên props; `mobile/ui.tsx` re-export.

- [ ] **Step 1: Chạy mốc trước khi sửa.** Trong `web/`: `npx vitest run src/features/floor src/features/mobile`. Ghi lại số test đạt.
- [ ] **Step 2: Viết test cho `receptionFloorOps`** (mock `@/services`):

```ts
it("đổi bàn khách gọi moveClaim với bộ bàn cuối", async () => {
  await receptionFloorOps.moveVisit({ visitId: 9, version: 3, currentTableIds: [2], tableIds: [5] })
  expect(api.moveClaim).toHaveBeenCalledWith({ claim: { visitId: 9, version: 3 }, tableIds: [5], overrideReason: undefined })
})
it("ghép bàn khách chỉ gửi bàn thêm", async () => {
  await receptionFloorOps.combineVisit({ visitId: 9, version: 3, currentTableIds: [2], tableIds: [2, 5] })
  expect(api.combineTables).toHaveBeenCalledWith({ claim: { visitId: 9, version: 3 }, addTableIds: [5] })
})
```

- [ ] **Step 3: Chạy, thấy FAIL** vì chưa có `floor-actions.ts`.
- [ ] **Step 4: Tạo `floor-actions.ts`** theo Interfaces. Cờ xác nhận được chuyển tiếp nguyên vẹn.
- [ ] **Step 5: Thay lệnh gọi.** Trong `use-floor-quick-actions.ts`, mọi `useCan` chuyển sang `opts.capabilities ?? useReceptionCapabilities()` (gọi hook vô điều kiện). Mọi nhánh có `visitId` của move, combine và `uncombine` đi qua `ops`; nhánh booking giữ nguyên lệnh `api`. Nút Ghép trong `LayoutMergeControls` khi chủ là khách ngồi cũng đi qua `ops.combineVisit`.
- [ ] **Step 6: Thu hẹp kiểu model** của các hàm và component trong danh sách file về `FloorActionModel`. Chuyển `UndoRedoButtons`. `allowBooking={false}` thì không vẽ nút "Nhập thông tin đặt".
- [ ] **Step 7: Kiểm tra.** Trong `web/`: `pnpm typecheck && npx vitest run src/features/floor src/features/mobile src/features/operations`. Expected: PASS, không test cũ nào bị sửa, số đạt ≥ mốc.
- [ ] **Step 8: Commit** `refactor(floor): tách quyền và lệnh khỏi bộ thao tác sơ đồ`.

---

### Task 2: Luật giờ đặt trong bộ dùng chung

**Files:**
- Create: `web/src/features/floor/booking-hint.ts`, test `booking-hint.test.ts`
- Modify: `web/src/domain/models.ts`, `web/src/features/floor/{table-drag.ts,drop-preview.ts,layout-merge.ts,use-floor-quick-actions.ts}`
- Test: `web/src/features/floor/{table-drag,drop-preview,layout-merge}.test.ts` (chỉ thêm ca)

**Interfaces:**
- Consumes: `FloorActionModel` (Task 1).
- Produces:
  - `FloorTableState.nextBookingAt?: Date | null`. Chỉ sơ đồ Phục vụ mang trường này; vắng thì mọi luật dưới đây không chạy, nên Lễ tân không đổi.
  - `earliestBooking(states: FloorActionModel["states"], tableIds: readonly number[]): { tableId: number; at: Date } | null`
  - `bookingAllowedHint(code: string, at: Date): string` và `bookingBlockedHint(code: string, at: Date): string`, theo câu chữ ở Global Constraints. Giờ dùng `fmtTime`.
  - `DropPreviewContext.bookingAt?: (ids: readonly number[]) => Date | null`

- [ ] **Step 1: Viết test.** Dựng model: 2 = khách ngồi, 4 = trống có `nextBookingAt` 21:30, 5 và 6 = trống, cụm trống 19+20 với 20 đặt 21:30.

```ts
expect(planTableDrop(m, 2, 4)).toMatchObject({ kind: "move", target: [4] })
expect(planTableDrop(m, 4, 2)).toMatchObject({ kind: "combine", addTableIds: [4] })
expect(planTableDrop(m, 4, 5)).toEqual({ kind: "blocked", message: "A4 có lịch đặt 21:30. Nhờ Lễ tân đổi." })
expect(planTableDrop(m, 5, 4).kind).toBe("blocked")
expect(planTableDrop(m, 5, 6).kind).toBe("merge")
expect(planDropOutside(m, 19)).toEqual({ kind: "none" })
expect(editableLayoutGroup(m, 19)).toBeUndefined()
```

  Nhãn: move 2→4 là `B2 → A4 · đặt 21:30`; combine có đuôi ` · đặt 21:30`; swapSeated và bàn không có lịch thì không có đuôi. `layoutSelection`: [4, 5] có `reason` là câu chặn; [2, 4] có `reason` rỗng. `earliestBooking` với hai lịch trả lịch sớm hơn.
- [ ] **Step 2: Ca Review Focus.** Cùng một lượt kéo 5→6: model cũ cho `merge`; model mới có `nextBookingAt` trên bàn 5 thì `resolveTableDrop` cho `blocked`.
- [ ] **Step 3: Chạy, thấy FAIL.** `npx vitest run src/features/floor`
- [ ] **Step 4: Cài đặt.** Chặn đặt ở nhánh merge của `planTableDrop`, xét mọi bàn của cả hai cụm. `useFloorQuickActions.onDropOutside`: cụm có lịch đặt thì `toast.info` câu chặn. `previewDrop` truyền `bookingAt` từ `earliestBooking`.
- [ ] **Step 5: Chạy lại, PASS.** `pnpm typecheck && npx vitest run src/features/floor src/features/mobile`
- [ ] **Step 6: Commit** `feat(floor): nhắc giờ đặt khi kéo và chọn bàn`.

---

### Task 3: Máy chủ gửi giờ đặt cho Phục vụ

**Files:**
- Modify: `api/src/modules/tables/waiter-floor-projection.ts`, `web/src/services/http/floor-adapter.ts`, `web/src/domain/waiter-privacy.ts`
- Test: `api/test/waiter-floor-projection.test.ts`, `web/src/services/http/floor-adapter.test.ts`, test hiện có của `waiter-privacy` (tạo `waiter-privacy.test.ts` nếu chưa có)

**Interfaces — Produces:** `WaiterFloorTable.nextBookingAt: string | null` (ISO); adapter đổi thành `FloorTableState.nextBookingAt?: Date | null`, vắng ở payload Lễ tân thì vắng ở kết quả.

- [ ] **Step 1: Viết test máy chủ** cho `toWaiterFloorProjection`:
  - Bàn `BOOKED`, phiên 1 hẹn `2026-11-20T14:30:00.000Z` → `nextBookingAt` đúng chuỗi đó, `displayState: 'EMPTY'`, `claim: null`, `sessions: []`, `arrivalTime: null`.
  - Hai phiên hẹn `17:30Z` và `16:30Z` (00:30 và 23:30 giờ VN) → `16:30Z`.
  - Phiên `LATE`, giờ hẹn trước `serverNow` → vẫn trả giờ hẹn.
  - `WAITLIST_HOLD` → trả `claim.startsAt`.
  - Bàn `IN_USE` có phiên 2 đã đặt, và bàn trống không lịch → `null`.
  - Quét khoá cấm và chuỗi nhận dạng trên payload có cả năm ca.
- [ ] **Step 2: Chạy, thấy FAIL.** Trong `api/`: `npx vitest run test/waiter-floor-projection.test.ts`
- [ ] **Step 3: Cài đặt.** Lấy nhỏ nhất theo thời điểm của `claim.startsAt` trong các `sessions` có `kind !== 'VISIT'`; bàn đang ngồi thì `null`. Sửa chú thích ở đầu file và ở `displayState`: nay có đúng một ngoại lệ là giờ đặt.
- [ ] **Step 4: Web.** Test adapter (có, `null`, vắng) rồi cài đặt. `redactFloorForWaiter` tính cùng luật cho bản mô phỏng.
- [ ] **Step 5: Chạy lại, PASS**, thêm `pnpm typecheck` ở cả `api/` và `web/`.
- [ ] **Step 6: Commit** `feat(waiter): gửi giờ đặt của bàn, không kèm dữ liệu khách`.

---

### Task 4: Quyền xếp bàn trống hẹp cho Phục vụ

**Files:**
- Create: `api/database/migrations/0070_waiter_table_layout_permission.sql`
- Modify: `api/src/modules/tables/{table.route.ts,table-layout-group.repository.ts}`, `web/src/domain/access.ts`, `web/src/services/mock/server.ts`, `docs/api.md`
- Test: `api/test/{waiter-module1,tu32-rbac-six-levels}.mysql.test.ts`, `web/src/features/waiter/waiter-access.test.ts`, `web/src/services/mock/tu-contract.test.ts`

**Interfaces — Produces:**
- Quyền `table.group.service`: "Ghép / tách cụm bàn trống của hôm nay". Cấp WAITER, OWNER, ADMIN. `operation.undo` cấp thêm WAITER.
- `serviceOnly?: true` trên input của `createLayoutGroup`, `addLayoutGroupMembers`, `removeLayoutGroupMembers`, `dissolveLayoutGroup`.
- `serviceOnly` với ngày khác hôm nay → 403 `PERMISSION_DENIED`. Có bàn liên quan đang HOLD của hôm nay → 409 `TABLE_RESERVED_FOR_BOOKING`, câu `Bàn A4 có lịch đặt. Nhờ Lễ tân đổi.`, `details: { conflictingTableIds }`.

- [ ] **Step 1: Khởi động database test.** `docker start 21gam-mysql`, đợi healthy.
- [ ] **Step 2: Viết test MySQL** trong `waiter-module1`. Hai ca cũ "KHÔNG rã được cụm bàn trống" và "KHÔNG quản lý được cụm bàn" đổi theo quyết định 21/12; ca "KHÔNG tách được cụm đang giữ cho booking chưa tới" giữ nguyên:
  - Tạo, thêm, bỏ bàn, giải tán cụm trống hôm nay → 2xx.
  - Bốn route đó với `businessDate` ngày mai → 403.
  - W3 có booking hôm nay: tạo W3+W4 → 409 `TABLE_RESERVED_FOR_BOOKING`. Cụm W3+W4 giữ trọn cho **một** booking: tạo, thêm, bỏ, giải tán đều 409.
  - `/groups/:id/split` với `mode: 'ALL_TO_SINGLE'` → 403 như cũ.
  - Chuyển khách sang W3 đã đặt → 200; bàn và `expected_at` của booking không đổi. Ghép W3 vào khách cũng vậy.
  - `swap-seated` hai khách → 200; một bên `RESERVATION` → 403.
  - Phục vụ chuyển bàn → `/operations/undo` → khách về bàn cũ. Thao tác của Lễ tân → Phục vụ hoàn tác bị 409.
  - Mọi phản hồi trên, kể cả lỗi, không chứa khoá trong `WAITER_FORBIDDEN_KEYS`, tên hay SĐT mẫu.
  - Lễ tân làm lại: cụm ngày mai vẫn sửa được, phản hồi vẫn có `inUseBy.holdId`.
- [ ] **Step 3: Sửa kỳ vọng bộ quyền** ở hai file MySQL và `waiter-access.test.ts`: WAITER thêm đúng `operation.undo` và `table.group.service`; vẫn không có `table.group.manage`, `table.assign`. Thêm ca BAR không có hai quyền mới.
- [ ] **Step 4: Chạy, thấy FAIL.** Trong `api/`: `RUN_MYSQL_INTEGRATION=1 DB_NAME=gam21_platform_it_test NODE_ENV=test npx vitest run test/waiter-module1.mysql.test.ts test/tu32-rbac-six-levels.mysql.test.ts`
- [ ] **Step 5: Viết migration** theo mẫu 0032, rồi áp dụng: `DB_NAME=gam21_platform_it_test NODE_ENV=test npx tsx src/database/migrate.ts`.
- [ ] **Step 6: Cài đặt.**
  - Bốn route cụm nhận một trong hai quyền và đặt `serviceOnly` khi người gọi không có `table.group.manage`. Route split không đổi.
  - Kiểm HOLD trong cùng giao dịch, sau khi khoá bàn, xét cả bàn thêm, bàn bỏ, toàn cụm và cụm bị gộp.
  - Người gọi không có `customer.view_masked`: bỏ `holdId` ở mọi độ sâu của phản hồi và `details` lỗi của năm route cụm.
- [ ] **Step 7: Web.** Thêm quyền vào `Permission`, `PERMISSION_MATRIX`, `PERMISSION_LABEL` và nhóm hiển thị. Máy chủ mô phỏng theo đúng luật ngày và bàn đã đặt; thêm ca vào `tu-contract.test.ts`.
- [ ] **Step 8: Chạy lại, PASS**, thêm `table-layout-group.mysql.test.ts`, `layout-cluster-race.mysql.test.ts`, `ba020-undo-redo.mysql.test.ts`, và `pnpm typecheck && pnpm lint` ở `api/`.
- [ ] **Step 9: Cập nhật `docs/api.md`** ở bảng quyền Phục vụ, bốn route cụm và ba route `/operations`. Commit `feat(waiter): quyền ghép tách bàn trống trong ngày và hoàn tác`.

---

### Task 5: Kéo thả, chế độ Ghép và hoàn tác trên màn Phục vụ

**Files:**
- Create: `web/src/features/waiter/waiter-floor-actions.ts`, test `waiter-floor-actions.test.ts`
- Modify: `web/src/features/waiter/{use-waiter-floor.ts,waiter-floor.tsx,waiter-page.tsx,waiter-phase.ts}`
- Test: `web/src/features/waiter/waiter-ui.test.ts`

**Interfaces:**
- Consumes: Task 1–4.
- Produces:
  - `waiterActionModel(model: WaiterFloorModel): FloorActionModel`
  - `waiterCapabilities(can: (p: Permission) => boolean): FloorActionCapabilities`
  - `waiterFloorOps: FloorActionOps`

- [ ] **Step 1: Viết test.**
  - `waiterActionModel`: `freeIds` có bàn trống và bàn đã đặt, không có bàn ngồi hay bàn ngừng phục vụ; khu `isBookable = false` bị loại, như Lễ tân; ghế bar có nhãn `Bar 5`.
  - `waiterCapabilities`: WAITER có `canGroup`, `canMoveVisit`, `canCombine`, `canSplitVisit`. `canCheckIn`, `canAssign`, `canCancelBooking`, `canEndVisit` luôn `false`, kể cả khi `can` trả `true`. BAR: tất cả `false`.
  - `waiterFloorOps.moveVisit` và `combineVisit` gọi `api.updateWaiterVisitTables` với `mode` `MOVE` / `MERGE` và bộ bàn cuối; không gọi `moveClaim`, `combineTables`.
  - Chạy `resolveTableDrop` trên `waiterActionModel` cho từng dòng kéo thả trong bảng Hành vi của spec.
  - `WAITER_PHASE_HINT.AWAITING_PAYMENT` là `Đã chốt bill, chưa nhận tiền. Vẫn gọi thêm được.`
- [ ] **Step 2: Chạy, thấy FAIL.** `npx vitest run src/features/waiter`
- [ ] **Step 3: Cài đặt `waiter-floor-actions.ts`** và câu chú giải.
- [ ] **Step 4: Gắn vào màn.**
  - `WaiterFloor` nhận và chuyển tiếp `tableDrag`, `onTableDoubleTap`, `tableAcceptsDoubleTap`, `onTableSweep`, `flashIds`, `removedIds`. `tableDrag` không có `cancelZone` và `onDropCancel`, nên không hiện thùng rác.
  - `WaiterPage` gọi `useFloorQuickActions` với model, quyền và lệnh của Phục vụ; `fallbackMove` không làm gì vì Phục vụ không có claim đặt bàn.
  - Chế độ Ghép: chạm gọi `toggleLayoutTable`; dưới sơ đồ là `LayoutMergeControls overlay allowBooking={false} groupPermission="table.group.service"`. Kéo thả tắt trong chế độ này. Lựa chọn có khách và bàn đã đặt thì hiện `bookingAllowedHint`.
  - Nút ↶ ↷ nằm trong thanh công cụ trên sơ đồ, chỉ hiện khi có `operation.undo`.
- [ ] **Step 5: Ca Review Focus.** Khi vào màn, đặt `floorMode: "live"` và hủy `pick`, `draft` còn sót. Test: với `floorMode: "availability"`, `availDate` ngày mai, sau hàm khởi tạo thì `floorViewDay()` trả `{}`.
- [ ] **Step 6: Chạy lại, PASS.** `pnpm typecheck && npx vitest run src/features/waiter src/features/floor`
- [ ] **Step 7: Commit** `feat(waiter): kéo thả, ghép, tách cụm và hoàn tác như lễ tân`.

---

### Task 6: Đổi / Ghép / Tách trong cửa sổ bàn

**Files:**
- Create: `web/src/features/waiter/waiter-move-pick.ts`, test `waiter-move-pick.test.ts`
- Modify: `web/src/features/waiter/{waiter-page.tsx,waiter-table-sheet.tsx,waiter-rearrange.ts}`
- Test: `web/src/features/waiter/{waiter-ui,waiter-access}.test.ts`

**Interfaces — Produces:**

```ts
export interface WaiterMovePick { visitId: number; version: number; sourceIds: number[]; partySize: number }
/** null = lượt khách không còn trên sơ đồ hoặc đã đổi bàn: đóng chế độ chọn. */
export function movePickState(model: FloorActionModel, pick: WaiterMovePick, selection: readonly number[]):
  { claim: ClaimView; canPick: (id: number) => boolean; hint: string } | null
```

`WaiterTableSheetBody` bỏ `tables`-chip cho Đổi và Ghép; thêm `onMove(): void`, `onMerge(): void`, `onSplit(keepTableIds: number[]): void` thay `onRearrange`.

- [ ] **Step 1: Viết test `movePickState`.**
  - Bàn trống và bàn đã đặt chọn được; bàn cũ, bàn có khách, bàn ngừng phục vụ thì không.
  - Đã chọn A4 đặt 21:30: `hint` là `A4 có lịch đặt 21:30. Vẫn chuyển được.` Chưa chọn: `Chạm một hoặc nhiều bàn trống cho đoàn 4 khách.`
  - Lượt khách biến mất, hoặc bàn đang giữ khác `sourceIds` → `null`. Chỉ `version` tăng mà bàn giữ nguyên → vẫn hợp lệ, `claim.version` là số mới.
- [ ] **Step 2: Viết test cửa sổ bàn.** Bàn có khách hiện Đổi bàn và Ghép bàn; Tách bàn chỉ hiện khi khách giữ từ hai bàn; không còn danh sách mã bàn để chọn bàn đích; BAR không thấy ba nút.
- [ ] **Step 3: Chạy, thấy FAIL.**
- [ ] **Step 4: Cài đặt.**
  - **Đổi bàn:** đóng cửa sổ, chọn trên sơ đồ bằng `togglePickGroup`, thanh dưới có mã bàn, gợi ý, Hủy và nút "Đổi bàn"; gửi `waiterFloorOps.moveVisit` qua `useAction` với phiên bản mới nhất.
  - **Ghép bàn:** `startLayoutMerge(model, tableId)` với bàn của khách chọn sẵn.
  - **Tách bàn:** dùng lại `SplitDialog` của Lễ tân, gửi `api.splitGroup` kèm `owner: { kind: "VISIT", id }`.
  - `movePickState` trả `null` thì đóng chế độ chọn và báo `Lượt khách vừa thay đổi. Kiểm tra lại sơ đồ.`
- [ ] **Step 5: Xoá phần `waiter-rearrange.ts` không còn ai dùng** cùng test của nó. Giữ `waiterCurrentTables`.
- [ ] **Step 6: Chạy lại, PASS.** `pnpm typecheck && pnpm lint && npx vitest run`
- [ ] **Step 7: Commit** `feat(waiter): đổi, ghép, tách bàn chọn ngay trên sơ đồ`.

---

### Task 7: Chạy thật cả hai màn và cập nhật tài liệu

**Files:**
- Create: `web/e2e/waiter-table-actions.mjs`, script `e2e:waiter-tables` trong `web/package.json`
- Modify: `docs/frontend-phucvu.md` (mục 6 và phần nói sơ đồ không mang lịch đặt)

- [ ] **Step 1: Viết e2e** theo mẫu `web/e2e/waiter-order.mjs`, khổ 390×844: đổi bàn; đổi chỗ; chuyển vào bàn đã đặt có nhãn giờ và lịch ở lại; ghép thêm bàn cho khách; ghép hai bàn trống; tách; hoàn tác. Cuối cùng quét phản hồi `/tables/service` bằng danh sách khoá cấm.
- [ ] **Step 2: Chạy** `pnpm e2e:waiter-tables`. Expected: mọi bước đạt.
- [ ] **Step 3: Kiểm Lễ tân** trên cùng database ở khổ điện thoại và máy tính: kéo đổi, đổi chỗ khách với booking, ghép, tách, chạm đúp check-in và hủy, thùng rác, ↶ ↷, đổi cụm ngày mai. Hành vi như nhánh trước khi sửa.
- [ ] **Step 4: Hai máy.** Mở Lễ tân và Phục vụ cùng lúc; đổi bàn ở một bên thì bên kia tự cập nhật.
- [ ] **Step 5: Chạy toàn bộ test.** `web/`: `pnpm check`. `api/`: `pnpm typecheck && pnpm lint`, rồi toàn bộ test MySQL ở nền (khoảng 10 phút). Lỗi có sẵn từ trước thì ghi rõ, không sửa kèm.
- [ ] **Step 6: Cập nhật tài liệu và commit** `test(waiter): e2e đổi ghép tách bàn và cập nhật tài liệu`.

## Ghi chú cho người làm

- Đổi bàn khách của Lễ tân qua HTTP hiện không có nút Hoàn tác trong thông báo, chỉ có ↶. Phục vụ cũng vậy; không sửa trong việc này.
- Khi deploy, migration 0070 chạy trước API mới. Phiên Phục vụ đang mở nhận quyền mới sau khi tải lại trang.
