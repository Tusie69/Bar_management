# Đợt 4 · Phiên B: Leader duyệt đơn và trả đồ trước khi thu tiền

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Làm tuần tự trong phiên này, test trước, mỗi việc một commit. Đánh dấu `- [ ]` khi xong.

**Goal:** Ở quán bật tính năng, món chỉ tới Bar/Bếp, máy in và bill sau khi leader của khu duyệt; trả đồ do leader hoặc quản lý quyết định.

**Architecture:** Đơn chờ nằm ở bảng riêng `pending_orders`. Duyệt xong mới chạy luồng tạo đơn hiện có trong cùng transaction, nên bill, kho, báo cáo và phiếu không phải sửa để lọc đơn chờ. Quyền duyệt suy ra từ lịch khu và nhóm của ngày kinh doanh, không từ vai trò.

**Tech Stack:** Express 5, mysql2, vitest; React 19, TanStack Query, SSE.

**Spec:** `docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md`, Phần 1 và Phần 2 trừ hoàn tiền sau khi thu.

## Global Constraints

- Migration của phiên này là `0107`, chỉ thêm và nới CHECK; code ở 562c3a0 phải chạy được trên DB mới.
- Công tắc theo quán, mặc định tắt. Tắt thì mọi API và màn hình chạy đúng như trước, kể cả hủy món thẳng.
- Khách đứng khu Social luôn gửi thẳng, dù quán bật.
- Leader bận thì đơn nằm chờ. Không báo leader khác, không báo quản lý, không tự gửi.
- Chỉ leader đang giữ khu, hoặc người được giao thay trong ngày, mới duyệt. Quản lý muốn đổi người thì giao lại khu.
- Thứ tự khoá: `visits` → `pending_orders` → `sales_orders` → dòng → phiếu → `venues`.
- Quyền kiểm ở máy chủ. Nhật ký không ghi nội dung ghi chú món.
- Repo công khai: không dữ liệu thật, không bí mật. Không `git add -A`. Không push, không mở PR.

## Review Focus

- Khu chưa có nhóm hoặc leader bị khoá tài khoản: đơn vẫn được nhận và nằm chờ; trang quản lý báo đỏ `Khu B chưa có leader`.
- Máy Phục vụ còn chạy bản web cũ khi quán vừa bật: báo tải lại app, không tưởng là đã gửi và không gửi trùng.
- Tắt công tắc khi còn đơn chờ: không cho tắt, báo còn mấy đơn ở bàn nào.
- Leader duyệt đúng lúc Thu ngân thu tiền: hoặc món vào trước và bill đòi tính lại, hoặc đơn tự huỷ; không có món đã duyệt mà bàn đã đóng.
- Đêm Chủ nhật sang thứ Hai: 02:00 thứ Hai vẫn là ngày kinh doanh Chủ nhật nên vẫn theo tuần cũ; 05:00 mới đổi.

## Tasks

### Task 1: Công tắc, nhóm và lịch khu

**Files:** Create `api/database/migrations/0107_leader_orders.sql`, `api/src/modules/service-teams/{zone-rotation.ts,service-team.repository.ts,service-team.route.ts}`, `api/src/modules/orders/leader-orders.settings.ts`; Modify `api/src/app.ts`, `venue-settings.route.ts`; Test `zone-rotation.test.ts`, `service-teams.mysql.test.ts`

Bảng: `service_teams(name, leader_membership_id, sort_order, is_active, version)`, `service_team_members(team_id, membership_id)` mỗi người một nhóm trong một quán, `service_zone_weeks(week_start, zone_code, team_id, is_manual)` duy nhất theo quán, tuần, khu, `service_zone_covers(business_date, zone_code, membership_id)`, `service_table_assignments(business_date, table_id, membership_id)`. Quyền mới `service_team.manage` cho OWNER, ADMIN.

**Interfaces (Produces):**
```ts
type ZoneTeams = Record<string, number | null>
weekStartOf(businessDate: string): string                       // thứ Hai của ngày kinh doanh
rotateZones(cycle: readonly string[], teams: ZoneTeams, weeks: number): ZoneTeams
readLeaderOrders(scope, executor?): Promise<{ enabled: boolean; zoneCycle: string[] }>
readZoneLeaders(scope, businessDate, executor?): Promise<Map<string, { membershipId: number; displayName: string; isCover: boolean } | null>>
zonesLedBy(actor, businessDate, executor?): Promise<string[]>
assignTable(actor, { tableId, membershipId: number | null }): Promise<void>
```

- [ ] Test `rotateZones`: chu kỳ `['A','B','C','BAR']`, nhóm 1 ở A sau 1 tuần ở B, sau 3 tuần ở BAR, sau 4 tuần về A; cả bốn nhóm cùng dịch; khu trống dịch theo.
- [ ] Test `weekStartOf('2027-01-03') === '2026-12-28'` và `weekStartOf('2027-01-04') === '2027-01-04'`.
- [ ] Lịch tuần chưa lưu thì tính từ tuần đã lưu gần nhất; sửa tay một tuần làm gốc cho các tuần sau. Người được giao thay thắng leader của nhóm trong đúng ngày đó.
- [ ] API dưới `/api/v1/service-teams`: đọc nhóm và lịch 4 tuần, lưu nhóm, sửa tuần, giao thay trong ngày (đều `service_team.manage`); `PUT /tables/:tableId/assignee` cho leader của khu có bàn đó hoặc quản lý.
- [ ] Bật công tắc khi có khu trong chu kỳ chưa có leader: 409 `LEADER_ZONES_INCOMPLETE` kèm tên khu. Bật, tắt và mọi sửa đổi đều ghi nhật ký.
- [ ] Commit `feat(api): nhóm phục vụ, leader và lịch xoay khu`

### Task 2: Đơn chờ và duyệt đơn

**Files:** Create `api/src/modules/orders/pending-order.repository.ts`, `pending-order.route.ts`; Modify `order.repository.ts`, `order.route.ts`, `order.model.ts`, `staff-notification.repository.ts`, `visits/entry-purge.repository.ts`; Test `pending-orders.mysql.test.ts`

Bảng: `pending_orders(visit_id, business_date, status, ordered_by_*, submitted_at, decided_by_*, decided_at, reason, order_id, idempotency_key, version)`, trạng thái `WAITING | APPROVED | CANCELLED | WITHDRAWN | EXPIRED`; `pending_order_lines` chép tên, giá, trạm, số lượng gửi, số lượng duyệt, lý do bỏ. `sales_orders` thêm cột trống được `approval_kind ('LEADER' | 'SELF')`, `approved_by_user_id`.

**Interfaces (Produces):**
```ts
type SubmitResult = { kind: 'PLACED'; order: PlacedWaiterOrder } | { kind: 'WAITING'; pendingOrder: PendingOrderView }
submitWaiterOrder(actor, input: WaiterOrderInput & { acceptsPending: boolean }, tx?): Promise<SubmitResult>
approvePendingOrder(actor, { id, expectedVersion, lines: { lineNo; quantity; reason? }[], confirmedPrices?: { variantId; priceId; priceVersion }[], idempotencyKey }, tx?)
cancelPendingOrder(actor, { id, expectedVersion, reason }, tx?) ; withdrawPendingOrder(actor, { id, expectedVersion }, tx?)
expirePendingOrders(connection, scope, visitId, reason: 'PAID' | 'VISIT_CLOSED' | 'SHIFT_END'): Promise<number>
listPendingOrders(actor, scope: 'mine' | 'zone' | { visitId: number }): Promise<PendingOrderView[]>
```
`PendingOrderView` có bàn, khu, người gọi, giờ gửi, dòng món, tổng tiền, `canDecide`, `canWithdraw`, `warnings` (món hết, giá đổi).

- [ ] `POST /waiter/orders`: 201 `{ order }` khi gửi thẳng, 202 `{ pendingOrder }` khi chờ. Thân thiếu `acceptsPending: true` mà đơn phải chờ: 409 `APP_UPDATE_REQUIRED`, `Tải lại ứng dụng rồi gửi lại đơn.`
- [ ] Test ai gửi thẳng: quán tắt; khách Social; leader hoặc người giao thay trong khu của mình (`SELF`); OWNER, ADMIN (`SELF`). Phục vụ, BAR, CASHIER, leader ở khu khác: chờ.
- [ ] Test đơn chờ: số dòng của `sales_orders`, `preparation_tickets`, `preparation_print_outbox` không đổi; tạm tính, bill, kho không đổi. Duyệt xong mỗi trạm có đúng một phiếu và một dòng in; `ordered_by_user_id` là phục vụ, `approved_by_user_id` là leader.
- [ ] Test quyết định: bỏ một dòng hoặc giảm số phải có lý do; tăng số bị từ chối; bỏ hết thì phải dùng huỷ. Hai lần duyệt cùng lúc, hoặc duyệt cùng lúc với rút: một bên 409, một đơn. Gửi lại cùng mã chống trùng trả đúng kết quả cũ.
- [ ] Test giá: giá đổi hoặc món hết trong lúc chờ thì duyệt trả 409 mang danh sách; giá mới chỉ được dùng khi leader gửi `confirmedPrices`; món hết thì phải bỏ dòng đó.
- [ ] Test khu: chuyển bàn sang khu khác thì leader khu mới thấy và duyệt được, leader cũ thì không; bàn ghép hai khu thì cả hai leader thấy.
- [ ] Gửi đơn chờ cũng xoá báo tính tiền như gửi đơn thật. Tin cho phục vụ: loại mới `PENDING_ORDER_DECIDED` với kết quả duyệt đủ, duyệt bớt (món và lý do), huỷ (lý do); người tự duyệt đơn của mình không nhận tin.
- [ ] Commit `feat(api): đơn chờ leader duyệt`

### Task 3: Bill, trả bàn và hết ca khi còn đơn chờ

**Files:** Modify `bills/{bill.repository,payment.repository,group.repository}.ts` và route, `visits/{visit.repository,business-day.worker}.ts`, `tables/waiter-floor-projection.ts`, `tables/waiter-visit-phase.repository.ts`; Test `pending-orders-billing.mysql.test.ts`

- [ ] Tạm tính và màn thu tiền mang `pendingOrders: { id, itemCount, items }[]`. Xuất bill, thu tiền, thu chung khi còn đơn chờ mà thiếu `acknowledgePendingOrders: true`: 409 `PENDING_ORDERS_WAITING` kèm danh sách theo bàn.
- [ ] Đóng lượt sau khi thu gọi `expirePendingOrders` với `PAID`; trả bàn tay với `VISIT_CLOSED`; worker 05:00 với `SHIFT_END`, kể cả bàn được giữ lại vì còn nợ. Người gọi món nhận tin.
- [ ] Sơ đồ Phục vụ thêm `pendingOrderCount`, `oldestPendingAt`, `assignee`; đứng riêng, không thêm giá trị mới vào `waiterPhase`. Có đơn chờ thì không bị báo là chưa gọi món.
- [ ] Commit `feat(api): thu tiền và hết ca khi còn đơn chờ`

### Task 4: Trả đồ khi chưa thu tiền

**Files:** Modify `orders/order-adjustment.repository.ts`, `order-cancellation.route.ts`, `order.route.ts`; Test `leader-returns.mysql.test.ts`

`sales_order_cancellations` thêm `return_kind` trống được: `NOT_MADE | UNOPENED | MADE | VENUE_FAULT`.

- [ ] Khi quán bật: mọi yêu cầu bỏ món từ người không phải leader khu đó hoặc quản lý đều nằm `PENDING`, kể cả gọi với `direct: true`. Sửa số lượng của đơn đã gửi bị từ chối, hướng dẫn xin trả món. Quán tắt: mọi test cũ giữ nguyên.
- [ ] Bảng quyết định, test từng dòng trước và sau khi xuất tạm tính:

| `return_kind` | Ai | Kết quả | Hao hụt |
|---|---|---|---|
| `NOT_MADE` | Leader khu, quản lý | Bỏ khỏi bill | 0 |
| `UNOPENED` | Leader khu, quản lý; chỉ món `BOTTLE` | Bỏ khỏi bill, hàng về kho | 0, kể cả phiếu đã xong |
| `MADE` | Leader khu, quản lý | Từ chối, khách trả tiền | Như đã bán |
| `VENUE_FAULT` | Chỉ quản lý | Bỏ khỏi bill | Bằng số bỏ |

- [ ] Chọn `NOT_MADE` khi phiếu đang làm hoặc đã xong: trả cảnh báo, chỉ nhận khi có `confirmMismatch: true`, và nhật ký ghi rõ trạng thái phiếu lúc đó.
- [ ] Bill đã xuất chưa thu: sau khi bỏ món, thu tiền theo bill cũ bị chặn như luật hiện có. Bill đã thu: từ chối, `Bill đã thu. Hoàn tiền từng món sẽ có ở đợt sau.`
- [ ] Commit `feat(api): leader quyết định trả đồ`

### Task 5: Màn hình Phục vụ và leader

**Files:** Create `web/src/features/leader/*`; Modify `waiter-routes.tsx`, `waiter-access.ts`, `waiter-shell.tsx`, `waiter-floor.tsx`, `waiter-table-sheet.tsx`, `waiter-notifications.tsx`, `waiter-menu/{order-outbox,order-outbox-host,waiter-order-api,waiter-orders-page}`

- [ ] Phục vụ: gửi `acceptsPending: true`; sau 5 giây Hoàn tác, đơn chờ hiện `Chờ leader · 3 phút` ở bàn và màn Đơn của bàn, có nút `Rút lại`. Đơn `WAITING` là gửi thành công với hàng đợi gửi đơn, không gửi lại.
- [ ] Leader: màn `Đơn chờ` cũ nhất ở trên; mỗi đơn có bàn, người gọi, thời gian chờ, món, ghi chú; nút `Duyệt` lớn, chạm vào món để giảm hoặc bỏ kèm lý do, `Huỷ đơn` kèm lý do. Chuông khi có đơn mới trong khu, dùng lại cách của `preparation-audio.ts`. Không cần rời sơ đồ mới thấy số đơn chờ.
- [ ] Leader phân bàn từ cửa sổ bàn; phục vụ thấy tên mình và lọc `Bàn của tôi`. Trả đồ: chọn món, số lượng, một trong bốn loại với câu tiếng Việt rõ ràng.
- [ ] Bản web giả lập (mock) từ chối các API này như luồng gửi đơn hiện nay.
- [ ] Commit `feat(phục vụ): chờ leader duyệt và màn Đơn chờ`

### Task 6: Quản lý, Thu ngân, đối soát

- [ ] Admin có trang `Nhóm và khu`: nhóm, leader, người trong nhóm, lịch 4 tuần, sửa tay, giao thay hôm nay, cảnh báo khu thiếu leader. Công tắc `Leader duyệt đơn` ở trang Cấu hình.
- [ ] Thu ngân: hộp `Bàn còn 1 đơn chờ leader` kèm tên món, nút `Quay lại` và `Vẫn tiếp tục`, ở cả xuất bill, thu tiền, thu nhanh, thu chung.
- [ ] Đối soát: mục `Leader tự duyệt` theo ngày: ai, bàn, giờ, món, tiền; quyền `report.read`.
- [ ] Commit `feat(quản trị): nhóm, lịch khu và đơn leader tự duyệt`

### Task 7: Kiểm toàn bộ

- [ ] E2E trên trình duyệt với API thật, hai tài khoản: phục vụ gửi → leader bỏ một món rồi duyệt → Bar thấy phiếu → Thu ngân thu. Chạy lại luồng cũ với công tắc tắt. Xem ở 360 và 390 px.
- [ ] Hướng dẫn cho leader và quản lý trong `docs/`. Chạy typecheck, lint, test của `api` và `web`, test MySQL trên database riêng của phiên. Báo số test, nhánh, commit, việc chưa kiểm.
