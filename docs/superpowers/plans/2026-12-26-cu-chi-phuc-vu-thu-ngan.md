# Phục vụ và Thu ngân: ít chạm hơn, dùng cử chỉ như Lễ tân — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mỗi việc thường ngày của Phục vụ và Thu ngân còn khoảng 3 chạm; Phục vụ báo tính tiền ngay trong app; không đơn nào mất hay thành hai, không khoản thu nào sai.

**Architecture:** Máy chủ chỉ thêm hai cột trên `visits` và một cặp endpoint, mọi luật tiền giữ nguyên. Web đưa luật vào hàm thuần (đơn chờ gửi, nút giữ, chọn tờ cần thu), màn hình chỉ vẽ và gọi. Sơ đồ chung của Lễ tân được dùng lại; khả năng mới truyền vào bằng prop tùy chọn.

**Tech Stack:** Node 24, Express 5, mysql2, MySQL 8.0/8.4, React 19, TanStack Query, sonner, Tailwind 4, Vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-12-26-cu-chi-phuc-vu-thu-ngan-design.md (đã duyệt 26/12/2026)

## Global Constraints

- Nhánh `feat/cu-chi-phuc-vu-thu-ngan`. Mỗi task một commit ở máy. **Không push, không merge, không mở PR.**
- Migration chỉ thêm, số kế tiếp `0103`; code đang chạy trên `develop` phải dùng được với database mới.
- Mọi mutation: `requireAuthentication`, `requireCsrfProtection`, `requirePermission`, khóa dòng lượt khách, lọc theo quán của actor, tăng `change_seq` khi dữ liệu đổi, phát tín hiệu sau khi ghi.
- Tiền là số nguyên VND. Không API thu tiền mới. Mọi lần thu mang mã chống trùng và tổng đang hiện.
- **Không** thêm giá trị vào `waiterPhase`. Phản hồi của Phục vụ không có khóa nào trong `WAITER_FORBIDDEN_KEYS`.
- Công tắc `quickCollect` mặc định tắt; tắt thì các bước thu tiền không đổi.
- Test sơ đồ Lễ tân hiện có phải đạt mà không sửa kỳ vọng.
- Hằng số: chạm đúp 250 ms; giữ bàn 300 ms; giữ để thu 800 ms; chờ gửi đơn 5 giây; Hoàn tác báo tính tiền 6 giây; tự gửi lại trong 2 phút; dòng báo đã thu 10 giây; hàng số 2, 3, 4, 5, 6, 10, 12; "Bàn này đã gọi" tối đa 6.
- Chữ giao diện bằng tiếng Việt, cùng giọng với tệp xung quanh. Nút trên điện thoại cao từ 44 px.
- Test MySQL chỉ chạy trên `gam21_platform_it_test` hoặc `gam21_platform_module4_test`.

## Review Focus

1. **App mở ở hai tab.** Tab B mở trong 5 giây chờ của tab A không được gửi thay, nếu không Hoàn tác ở tab A nói sai. → Task 5.
2. **Nháp còn sót sau khi bấm Gửi.** Màn Gọi món đóng trước khi nháp kịp xóa thì mở lại thấy giỏ cũ và gọi thành hai lần. → Task 6.
3. **Đồng hồ máy bị chỉnh lùi** giữa lúc chờ: đơn không được treo mãi, cũng không tự gửi khi không rõ tuổi. → Task 5.
4. **Ngón tay trượt khỏi nút, chạm ngón thứ hai, cuộn hoặc đổi app khi đang giữ để thu:** không ghi nhận tiền. → Task 8.
5. **Mở màn Thu ngân khi đã có ba bàn báo:** hiện đủ ba bàn, không kêu dồn; chỉ báo mới sau đó mới kêu. → Task 4.

## File map

| Tệp mới | Việc |
|---|---|
| `api/database/migrations/0103_visit_bill_request.sql` | Hai cột báo tính tiền |
| `api/src/modules/tables/visit-bill-request.repository.ts` | Báo, bỏ báo, xóa khi có đơn mới |
| `web/src/features/waiter/bill-request-{api.ts,control.tsx}` | Nút Báo tính tiền |
| `web/src/features/cashier/bill-request-alert.ts` | Tiếng báo, chấm đỏ |
| `web/src/features/waiter-menu/order-outbox.ts` | Luật đơn chờ gửi, thuần |
| `web/src/features/waiter-menu/order-outbox-host.tsx` | Gắn luật với mạng, vòng đời app, dòng báo |
| `web/src/features/waiter-menu/{already-ordered.ts,add-button.tsx}` | Bàn này đã gọi; giữ để chọn số |
| `web/src/features/quick-collect/*` | Màn thu một màn, nút giữ, sơ đồ Thu ngân, Thu chung |

---

## Bước 1: Báo tính tiền

### Task 1: Máy chủ nhận và trả báo tính tiền

**Files:** Create `0103_visit_bill_request.sql`, `visit-bill-request.repository.ts`, `api/test/visit-bill-request.mysql.test.ts`; Modify `waiter-visit-phase{,.repository}.ts`, `waiter-floor-projection.ts`, `table.route.ts`, `order.repository.ts`, `order.model.ts`, `order.route.ts`, `docs/api.md`; Test `waiter-floor-projection.test.ts`, `waiter-order-route.test.ts`.

**Interfaces — Produces:**
```ts
export interface VisitBillRequest { requestedAt: string; byName: string }
export function requestBill(actor: AuthenticatedActor, visitId: number): Promise<boolean>        // true = vừa đổi
export function withdrawBillRequest(actor: AuthenticatedActor, visitId: number): Promise<boolean>
// WaiterVisitActivity thêm billRequest: VisitBillRequest | null
export function waiterVisitIds(projection: FloorProjection): number[]                            // bàn + nhóm khách đứng
toWaiterFloorProjection(projection, phases?, billRequests?: ReadonlyMap<number, VisitBillRequest>)
// WaiterFloorTable, WaiterSocialGroup thêm billRequest: VisitBillRequest | null
// createWaiterOrder trả WaiterOrderDetail & { billRequestCleared: boolean }
```
`PUT`, `DELETE /api/v1/waiter/visits/:visitId/bill-request` → `{ billRequested: boolean }`, quyền `order.create`.

- [x] Test MySQL: báo xong đọc lại đúng người và giờ; báo lần hai (kể cả người khác) giữ người đầu, trả `false`; người khác bỏ báo được; quán khác → 404 `VISIT_NOT_FOUND`; chưa có món hoặc món đã hủy hết → 409 `VISIT_HAS_NO_ITEMS`; đã trả → 409 `VISIT_ALREADY_PAID`; đã đóng → 409 `VISIT_CLOSED`; ngày sự kiện thiếu chai → 409 `BOTTLE_MINIMUM_NOT_MET`, ghi lý do xong thì báo được; hai máy báo cùng lúc → đúng một `true`; đơn mới xóa báo và trả `billRequestCleared: true`, đơn bị từ chối thì báo còn nguyên; đổi bàn, ghép bàn thì báo còn nguyên.
- [x] Test thuần: bàn, nhóm khách đứng mang `billRequest`; quét `WAITER_FORBIDDEN_KEYS` vẫn sạch; bàn trống là `null`.
- [x] Chạy thấy đỏ, cài, chạy lại thấy xanh, commit.

### Task 2: Máy chủ cho Thu ngân thấy báo

**Files:** Modify `bill.model.ts`, `bill.repository.ts`, `payment.repository.ts` (`settleVisit`); Test `bill-cashier-flow.mysql.test.ts`.

**Interfaces — Produces:** `BillListItem` và `SessionBillsView` thêm `billRequest: VisitBillRequest | null` và `orderingBy: string | null` (chỉ khi dấu gọi món còn hạn `ORDERING_PRESENCE_TTL_MS`, so bằng giờ database).

- [x] Test MySQL: hai endpoint trả đúng báo và người đang gọi món; dấu quá 3 phút → `null`; trả đủ tiền thì xóa báo, huỷ bill đã thu xong không thấy báo cũ; lượt đã đóng không mang báo.
- [x] Đỏ, cài, xanh, commit.

### Task 3: Nút Báo tính tiền trên máy Phục vụ

**Files:** Create `bill-request-api.ts`, `bill-request-control.tsx`, `bill-request.test.tsx`; Modify `domain/models.ts`, `domain/social.ts`, `services/http/floor-adapter.ts`, `waiter-table-sheet.tsx`, `waiter-invoice-views.tsx`, `waiter-phase.ts`, `waiter-status-legend.tsx`, `waiter-social.tsx`, `waiter-page.tsx`, `domain/waiter-privacy.ts`, `bottle-waiver-form.tsx` (chữ nút tùy chỗ gọi).

**Interfaces — Produces:**
```ts
export interface BillRequestView { requestedAt: Date; byName: string }                 // domain/models.ts
export function requestVisitBill(visitId: number): Promise<void>
export function withdrawVisitBill(visitId: number): Promise<void>
export function BillRequestControl(props: { visitId: number; place: string; request: BillRequestView | null; shortage: VisitBottleStatus | null }): ReactNode
export const BILL_REQUEST_TONE: FloorCellTone                                           // short: "đã báo"
```

- [x] Test: chưa có món hoặc đã trả → không có nút; đã báo → chữ "Đã báo lúc 21:40 · Lan" và nút "Bỏ báo"; thiếu chai chưa có lý do → hiện ô lý do thay vì báo; ô bàn đã báo dùng tông "đã báo", bàn khác giữ tông cũ; màn tạm tính không còn câu "Báo Thu ngân xuất hóa đơn khi khách muốn trả."; adapter đọc `billRequest` của bàn và nhóm khách đứng, máy chủ cũ không gửi thì không lỗi.
- [x] Bấm báo: gọi ngay, `showFloorUndo("Đã báo Thu ngân: <bàn>", { onUndo })` 6 giây. Lỗi: "Chưa báo được Thu ngân. Thử lại", ô bàn không đổi.
- [x] Đỏ, cài, xanh, commit.

### Task 4: Thu ngân thấy bàn báo

**Files:** Create `bill-request-alert.ts`, `bill-request-alert.test.ts`; Modify `services/payment/{contracts,bills-http-client,http-payment,mock-payment}.ts`, `services/mock/{seed,server}.ts`, `payment-page.tsx`, `payment-floor-map.tsx`, `payment-header.tsx`, `payment.css`, `preparation-audio.ts` (xuất hàm kêu); Test `w3-cashier.test.tsx`.

**Interfaces — Produces:**
```ts
// PayBillSummary, SessionBills thêm: billRequest?: { requestedAt: string; byName: string } | null; orderingBy?: string | null
export function partitionOpenSessions(sessions): { pending; serving }   // pending = bàn báo (chờ lâu nhất trước) rồi bàn đã xuất hóa đơn
export function billRequestLine(request, now: Date): string             // "Lan báo tính tiền 21:40 · 3 phút"
export function freshRequests(seen: ReadonlySet<string> | null, sessions): { seen: Set<string>; fresh: string[] }  // seen null = lần tải đầu, fresh rỗng
export function useBillRequestSound(): { enabled: boolean; setEnabled(next: boolean): void }   // mặc định bật, lưu theo máy
export function billRequestNotifications(sessions): PaymentNotification[]
```

- [x] Test: thứ tự danh sách; dòng chữ; `requestedAt` cũ vẫn ra "Đã đưa hóa đơn", bàn chỉ báo thì **không**; lần tải đầu có ba báo → không kêu, có chấm đỏ; báo thứ tư → kêu một tiếng; bỏ báo rồi báo lại → kêu lại; tắt tiếng thì chỉ còn chấm đỏ; ô bàn có lớp nhấp nháy, `prefers-reduced-motion` thì chỉ đổi màu.
- [x] Đỏ, cài, xanh, commit.

---

## Bước 2: Gọi món

### Task 5: Luật đơn chờ gửi

**Files:** Create `order-outbox.ts`, `order-outbox.test.ts`; Modify `cart-model.ts` (`mergeLines`), `domain/waiter-cart-storage.ts`.

**Interfaces — Produces:**
```ts
export type PendingOrderStatus = "waiting" | "sending" | "unknown" | "refused" | "stale"
export interface PendingOrder {
  key: string            // mã chống trùng, sinh lúc bấm Gửi, không bao giờ đổi
  visitId: number; place: string; lines: CartLine[]; payload: CartPayload
  status: PendingOrderStatus; pressedAt: number; owner: string
  refusal?: { code: string; message: string; details: Record<string, unknown>; orderable: boolean }
}
export interface OutboxDeps {
  send(payload: CartPayload, keepalive: boolean): Promise<{ billRequestCleared?: boolean; submittedAt: string; orderId: number }>
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">; storageKey: string
  owner: string; now(): number; newKey(): string
  onSent(entry: PendingOrder, order): void
}
export interface OrderOutbox {
  getSnapshot(): readonly PendingOrder[]; subscribe(listener: () => void): () => void
  add(input: { visitId: number; place: string; lines: CartLine[] }): PendingOrder
  undo(key: string): CartLine[] | null
  flush(options?: { visitId?: number; keepalive?: boolean }): Promise<void>
  retry(key: string): Promise<void>
  discard(key: string): void
  takeRefused(visitId: number): PendingOrder | null
  tick(): void           // xét tuổi đơn: tự gửi, tự gửi lại, chuyển stale
  resume(): void         // gọi khi mở app hoặc có mạng lại
  settled(visitId: number): Promise<boolean>   // true = không còn đơn nào của bàn chưa xuống quầy
}
export function sendOutcome(error: unknown): "unknown" | "refused"
export function mergeLines(cart: Cart, lines: readonly CartLine[], submitKey: string): { cart: Cart; overflow: CartLine[] }
```

`sendOutcome`: "unknown" khi status 0, 5xx, 401, 429, dưới 400, `IDEMPOTENCY_IN_PROGRESS`, `CSRF_TOKEN_INVALID`, hoặc không phải `ApiError`; còn lại "refused". `orderable: false` khi mã là `VISIT_NOT_FOUND`, `VISIT_CLOSED`, `VISIT_NOT_ORDERABLE`, `VISIT_NOT_SEATED`.

- [x] Test (đồng hồ giả, `send` giả):
  - 5 giây sau mới gọi `send`; Hoàn tác ở giây 4,9 trả đủ món và `send` không bao giờ được gọi; Hoàn tác sau khi đã gửi trả `null`.
  - Thêm đơn khác thì đơn trước gửi ngay. `flush({ visitId })` chỉ gửi bàn đó.
  - Mất mạng → `unknown`, giữ nguyên `key` và `payload`; gửi lại dùng đúng mã đó; máy chủ trả đơn cũ → một `onSent`.
  - `unknown` dưới 2 phút, `resume()` → tự gửi lại; quá 2 phút → `stale`, không tự gửi.
  - Từ chối → `refused`; `takeRefused` trả món đúng một lần; bàn đã trả tiền → `orderable: false`.
  - Mở lại app: đơn 1 phút → gửi cùng mã; đơn 3 phút → `stale`; dữ liệu lưu bị hỏng → rỗng, không lỗi.
  - Tab khác (owner khác): đơn dưới 10 giây → để yên; quá 10 giây → nhận và gửi.
  - Đồng hồ lùi (`now() < pressedAt`) → `stale`.
  - `settled`: chờ đơn đang gửi xong; còn `unknown`/`stale`/`refused` → `false`.
  - `mergeLines`: cùng món cùng ghi chú thì cộng; quá 99 phần hoặc 50 dòng thì phần dư nằm trong `overflow`, không mất im lặng.
- [x] Đỏ, cài, xanh, commit.

### Task 6: Gửi đơn qua đơn chờ gửi

**Files:** Create `order-outbox-host.tsx`, `just-sent-order.tsx`, `order-outbox-host.test.tsx`; Modify `waiter-menu-page.tsx`, `use-waiter-cart.ts`, `cart-sheet.tsx`, `waiter-order-api.ts`, `services/http/http-client.ts` (`keepalive`), `ordered-items-for-visit.tsx`, `waiter-shell.tsx`, `waiter-page.tsx`, `waiter-floor-actions.ts`, `bill-request-control.tsx`, `state/session.ts`, `floor-undo-toast.ts`; `web/e2e/waiter-order.mjs`.

**Interfaces — Consumes:** Task 5, `nextFloorUndoId`. **Produces:**
```ts
export function orderOutbox(): OrderOutbox | null            // theo người + quán đang đăng nhập, null khi chưa đăng nhập
export function useOrderOutbox(): readonly PendingOrder[]
export function OrderOutboxBar(): ReactNode                   // các dòng đỏ, trong WaiterShell
export function onBeforeLogout(guard: () => Promise<boolean>): () => void   // state/session.ts; false = không đăng xuất
WaiterCartController.take(): CartLine[]                       // trả món và xóa nháp NGAY, đồng bộ
WaiterCartController.restore(lines: readonly CartLine[]): CartLine[]        // trả phần không nhét vừa
```

- [x] Test: dòng báo đủ câu "A1 + A2 · 3 món, gửi sau 5 giây", "3 món CHƯA GỬI", "chưa rõ đã gửi chưa"; mỗi bàn một dòng; `unknown` có Gửi lại, `stale` có Gửi và Bỏ, `refused` có Mở giỏ, bàn đã trả thì liệt kê món; ô bàn "chưa gửi" đè "đã báo"; `take()` xóa nháp trước khi component đóng.
- [x] Bỏ hộp "Gửi đơn tới Quầy bar và Bếp?". Bấm Gửi: `take()` → `add()` → về `/phucvu`. Vào Gọi món của một bàn thì `flush({ visitId })`, có đơn `refused` thì nhận về giỏ và mở hộp hết món, đổi giá sẵn có.
- [x] Gửi sớm: đơn khác, báo tính tiền (chờ `settled`, sai thì không báo), đổi và ghép bàn, `visibilitychange`/`pagehide` (keepalive), đăng xuất. Rời màn Gọi món mà bàn còn đơn chờ thì không gỡ dấu "đang gọi món".
- [x] Đã gửi: "Đã lên đơn cho A1 + A2 · 21:00", nút **Xem đơn** mở lại cửa sổ "Đơn vừa đặt" (chỗ duy nhất hủy cả đơn). Đơn vừa xóa báo tính tiền thì thêm "Đã bỏ báo tính tiền".
- [x] "Xác nhận lên đơn" trong Món đã gọi dùng cùng `add()`.
- [x] Hết phiên đăng nhập: giữ đơn cho đúng người đó. Đăng xuất: gửi nốt; còn đơn chưa rõ hoặc chưa gửi thì hỏi "Đăng xuất và bỏ đơn" / "Ở lại".
- [x] Sửa kịch bản `waiter-order.mjs` theo luồng mới, thêm: tắt mạng giữa lúc gửi rồi gửi lại → một đơn. Đỏ, cài, xanh, commit.

### Task 7: Thẻ món, Bàn này đã gọi, chạm đúp

**Files:** Create `already-ordered.ts`, `add-button.tsx`, `already-ordered.test.ts`; Modify `menu-card-model.ts`, `menu-item-card.tsx`, `menu-item-list.tsx`, `cart-sheet.tsx` (`CartBar`), `waiter-menu-page.tsx`, `waiter-page.tsx`, `waiter-access.ts`, `waiter-social.tsx`; Test `menu-card-model.test.ts`, `menu-components.test.tsx`, `waiter-ui.test.ts`; `web/e2e/waiter-menu.mjs`.

**Interfaces — Produces:**
```ts
export type CardAddMode = "direct" | "units" | "sheet" | "blocked"        // units = đúng 2 đơn vị bán được
export function unitCartLine(cart: Cart, variantId: number): CartLine | null     // dòng không ghi chú
export function unitCartQuantity(cart: Cart, variantId: number): number          // mọi ghi chú
export function alreadyOrdered(ordered: readonly WaiterVisitItem[], items: readonly WaiterMenuItem[], limit?: number): { item: WaiterMenuItem; variant: WaiterMenuVariant }[]
export const ADD_MANY = [2, 3, 4, 5, 6, 10, 12] as const
export function AddButton(props: { label: string; onAdd(count: number): void; disabled?: boolean; children: ReactNode }): ReactNode
export function canOrderByDoubleTap(state: FloorTableState | undefined, canOrder: boolean): number | null   // visitId
```

- [x] Test: 1, 2, 3 đơn vị, và món 3 đơn vị còn 2 bán được; "−" không đụng dòng có ghi chú; "Bàn này đã gọi" gộp ghi chú, bỏ món không còn bán, gọi nhiều nhất trước, tối đa 6; số ở hai chỗ bằng nhau; đang tìm hoặc lọc thì ẩn; giữ rồi thả không thêm gì, chạm số thêm đúng số đó.
- [x] Test chạm đúp: bàn có khách → Gọi món, kể cả vai không có quyền đổi bàn; bàn đã trả, đang chọn bàn → không; bàn trống → Ghép bàn như cũ; vai không ghép được thì bàn trống không chờ 250 ms.
- [x] Đỏ, cài, xanh, commit.

---

## Bước 3: Màn thu tiền

### Task 8: Công tắc, nút giữ, luật chọn tờ cần thu

**Files:** Create `quick-collect-model.ts`, `hold-button.tsx`, `quick-collect.test.tsx`; Modify `api/src/modules/bills/payment-features.ts`, `services/payment/cashier-http.ts`, `admin/pages/cashier-sections.tsx` (mô tả công tắc khuyên bật luôn "Huỷ bill đã thu"); Test `payment-features` của máy chủ.

**Interfaces — Produces:**
```ts
// PaymentFeatures thêm quickCollect: boolean, nhãn "Thu nhanh một màn"
export type CollectTarget =
  | { kind: "bill"; bill: PayBill; later: number }          // tờ chưa thu cũ nhất, còn bao nhiêu tờ sau đó
  | { kind: "unbilled"; preview: PreviewBill; blockedReason: string | null }
  | { kind: "empty" }
export function collectTarget(session: SessionBills | undefined, preview: PreviewBill | undefined): CollectTarget | null  // null = chưa tải xong
export function holdLabel(input: { method: QuickMethod; dueVnd: number }): string
export function holdLock(input): string | null               // lý do khóa, null = giữ được
export function collectedMessage(input: { dueVnd: number; place: string; changeVnd: number }): string
export const COLLECT_HOLD_MS = 800
export function HoldButton(props: { label: string; lock: string | null; busy: boolean; onHold(): void }): ReactNode
```

- [x] Test nút giữ: 799 ms nhả → không gọi; 800 ms → gọi đúng một lần, giữ tiếp không gọi thêm; trượt ra ngoài, `pointercancel`, ngón thứ hai, mất focus, trang bị ẩn → không gọi; giữ Enter hoặc Space 800 ms → gọi; bấm một lần bằng trình đọc màn hình → hiện Thu / Thôi; đổi nhãn (đổi số tiền) khi đang giữ → hủy.
- [x] Test luật: chưa tải xong → `null`; tổng đổi → bỏ số tiền đã chọn; thiếu ảnh chuyển khoản khi quán bắt → khóa; không có món → "Chưa có món"; "Khác" ẩn khi quán không bật thẻ và ghi nợ.
- [x] Đỏ, cài, xanh, commit.

### Task 9: Màn thu một màn

**Files:** Create `quick-collect-screen.tsx`, `money-panel.tsx`, `use-collect.ts`; Modify `payment-page.tsx` (rẽ nhánh khi bật công tắc), `payment-submit.ts` (tách phần xuất hóa đơn dùng chung), `payment.css`.

**Interfaces — Consumes:** Task 8, `submitPaymentConfirm`, `transferProofIssue`, `transferProofOptions`, `quickCashAmounts`, `CardDialog`, `CreditDialog`. **Produces:** `MoneyPanel` (chọn cách trả, số khách đưa, nút giữ) cho Task 11; `useCollect(visitId)` trả `{ issue, collect, busy, problem }`.

- [x] Test: công tắc tắt → cây giao diện như cũ; bật → `/payment/:visitId`, `/payment/:visitId/cash`, `/payment/:visitId/qr` mở màn mới đúng bàn, `preview` và `success` giữ màn cũ; bàn chưa có hóa đơn: giữ → xuất rồi thu, đúng thứ tự, đúng tổng; xuất trả `BILL_TOTAL_CHANGED` → không thu, hiện số mới; mất mạng sau khi xuất → giữ lại dùng cùng mã; chạm Chuyển khoản → xuất ngay; còn tờ khác → tự sang tờ kế; bill cần tính lại → chỉ có nút Tính lại bill, nút giữ khóa; bill ca trước chưa thu mở cùng màn này; có `orderingBy` hoặc còn đơn chờ → nhắc "Đang có người gọi thêm món cho bàn này", không khóa; "6 món ▾" mở danh sách món, Xem tạm tính, Xuất hóa đơn trước; hết → về chỗ vừa mở và "Đã thu 620.000đ · A1 + A2 · thối 380.000đ" kèm Xem biên nhận.
- [x] Đỏ, cài, xanh, commit.

### Task 10: Sơ đồ Thu ngân dùng chung

**Files:** Create `cashier-floor.tsx`, `cashier-floor.test.tsx`; Modify `payment-page.tsx`.

**Interfaces — Produces:** `cashierTones(states, sessions): Map<number, FloorCellTone>` (số tiền gọn, đã báo, chờ thu); `CashierFloor(props: { sessions: PayBillSummary[]; onOpen(visitId: string): void; selection?: CollectSelection })` (`CollectSelection` ở Task 11).

- [x] Test: chạm một lần mở màn thu; bàn trống không mở; ghế bar chạm được; không có tên khách trong cây giao diện; công tắc tắt → vẫn `PaymentFloorMap`.
- [x] Đỏ, cài, xanh, commit.

---

## Bước 4: Thu chung

### Task 11: Giữ rồi quẹt

**Files:** Create `use-collect-selection.ts`, `group-collect-screen.tsx`, `group-collect.test.tsx`; Modify `floor-canvas.tsx`, `cashier-floor.tsx`, `group-collect.tsx` (xuất `GroupReceipt`, tách form dùng lại được); Test `floor-canvas.test.ts`, `sweep-select.test.ts`.

**Interfaces — Produces:** `FloorCanvas` prop tùy chọn `tableHold?: { canStart(id: number): boolean; onStart(id: number): void }`: giữ 300 ms thì gọi `onStart`, rung, và ngón tay đi tiếp thành quẹt chọn qua `onTableSweep`. `CollectSelection { active: boolean; visitIds: readonly string[]; start(visitId?: string): void; toggle(visitId: string): void; add(visitIds: readonly string[]): void; stop(): void }`.

- [x] Test: không truyền `tableHold` → canvas như cũ; giữ rồi quẹt qua hai bàn → ba lượt; hai ô của một cụm → một lượt; chạm lại thì bỏ; chỉ hiện khi bật cả hai công tắc; xuất hóa đơn lần lượt, một bàn không xuất được → dừng, nêu tên bàn, không gọi thu; thu dùng `collectGroup` với đủ mọi tờ và tổng đang hiện, qua nút giữ; nhóm khách đứng chọn từ danh sách.
- [x] Test MySQL: thu chung có một bàn vừa gọi thêm món → không bàn nào được ghi nhận.
- [x] Đỏ, cài, xanh, commit.

---

## Bước 5: Hướng dẫn và kiểm

### Task 12: Trang Thao tác và tài liệu

**Files:** Modify `waiter-status-legend.tsx`, `cashier-floor.tsx`, `docs/api.md`, `docs/database.md`, `docs/frontend-phucvu.md`, spec (số chạm đếm lại).

- [x] Chú giải của hai màn có hai trang "Ký hiệu" và "Thao tác" như Lễ tân, chỉ liệt kê cử chỉ dùng được với quyền và công tắc hiện tại. Test chữ, xanh, commit.

### Task 13: Chạy thật và toàn bộ test

- [x] API và web thật ở máy, database thử, khổ điện thoại, hai máy cùng mở: đi hết các bảng Hành vi; tắt mạng giữa lúc gửi đơn và giữa lúc thu tiền; ba quán.
  Đã chạy thật các luồng chính (`web/e2e/serve-and-collect.mjs`). Các dòng còn lại của bảng Hành vi (chuyển khoản, sửa giỏ sau Hoàn tác,
  số tiền đổi giữa chừng…) kiểm bằng máy chủ giả trong trình duyệt hoặc test, chưa đi tay trên điện thoại thật.
- [x] Đếm lại số chạm, ghi vào spec.
- [x] Ô bàn báo ở Thu ngân nhấp nháy rồi đứng yên; giả lập `prefers-reduced-motion` thì chỉ đổi màu (vitest không đọc được CSS).
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm test` ở `web/` và `api/`; toàn bộ test MySQL; lặp lại trên MySQL 8.4 với tài khoản chỉ có quyền trên database thử; code trên `develop` chạy được với database đã thêm 0103.
