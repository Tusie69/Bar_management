# Đợt 4 · Phiên F: Gộp và tách bill

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Làm tuần tự trong phiên này, test trước, mỗi việc một commit. Đánh dấu `- [ ]` khi xong.

**Goal:** Thu ngân gộp bill nhiều bàn thành một tờ trả một lần, và tách bill tới từng phần món để một số khách trả trước.

**Architecture:** Mỗi bàn vẫn giữ bill riêng; gộp là một nhóm bill mở (`bill_merges`), thu bằng `collectGroup` có sẵn nên doanh thu theo bàn không đổi. Tách là xuất bill từ một phần món chưa thu, dựa trên `bill_line_sources` có sẵn. Khách còn ngồi thì thu xong không đóng lượt.

**Tech Stack:** Express 5, mysql2, vitest; React 19, TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md`, Phần 6.

## Global Constraints

- Nhánh gốc: nhánh của phiên B (`f9067c7`). Migration của phiên này là `0109`, chỉ thêm; code của phiên B phải chạy được trên DB mới.
- Một công tắc `splitMerge` ("Gộp và tách bill") trong `payment-features.ts`, mặc định tắt. Tắt thì mọi API và màn hình chạy đúng như trước. Không phụ thuộc công tắc `groupCollect`.
- Quyền: `payment.collect`.
- Đơn vị nhỏ nhất là một phần của một dòng đơn. Bill đã thu không gộp, không tách.
- Mỗi bill tính VAT và làm tròn lên 1.000đ riêng (`buildBillTotals`). Bill gộp cộng các tổng đã làm tròn, không làm tròn lại.
- Mọi đường thu tiền gọi `assertPayable`, `assertBillIsCurrent`, `assertNoReturnWaiting`, `assertPendingOrdersAcknowledged`; web bọc bằng `acknowledgingPending`.
- Thứ tự khoá: lượt khách tăng dần → bill → `cash_shifts` → `venues`.
- Repo công khai: không dữ liệu thật. Không `git add -A`. Không push, không mở PR, không merge.

## Review Focus

- Tính lại một bill đã tách sau khi có món bị trả: chỉ giữ món của chính bill đó, không gom món của "Còn lại" vào.
- 3 bia, đã tách và thu 1; khách trả 1 trong 2 chai còn lại: phải trả được, dù cùng dòng đơn đã có phần đã thu.
- Hai máy cùng tách một bàn, hoặc một máy tách khi máy kia đang thu: một bên thành công, bên kia nhận 409; không món nào nằm trên hai bill, không món nào mất.
- Một bàn vừa nằm trong bill gộp vừa bị thu lẻ, tính lại, ghi nợ hoặc "Thu chung" với nhóm khác: thu lẻ và thu chung bị chặn kèm tên bàn đang trả.
- Máy thu tiền chạy bản web cũ thu một bill tách: không được âm thầm trả bàn khi khách còn ngồi.

## Tasks

### Task 1: Xuất bill từ một phần món

**Files:** Create `api/database/migrations/0109_bill_split_merge.sql`, `api/src/modules/bills/split.repository.ts`; Modify `bill.repository.ts`, `bill.model.ts`, `bill.route.ts`, `payment-features.ts`, `payment.repository.ts` (`recalculateBill`); Test `api/test/bill-split.mysql.test.ts`

Migration: `bills` thêm cột trống được `split_from_bill_id`, `split_note VARCHAR(100)` và `is_split` mặc định 0; tạo `bill_merges(id, payer_bill_id, status OPEN|COLLECTED|DISSOLVED, created_by, created_at, collection_group_id, closed_at)` và `bill_merge_members(merge_id, bill_id, merged_by_user_id, merged_at, removed_at, active_slot)`; `active_slot` là cột sinh để mỗi bill chỉ nằm trong một nhóm đang mở.

**Interfaces (Produces):**
```ts
interface SplitSelection { orderLineId: number; quantity: number }
interface SplitSide { lines: BillLineView[]; totals: BillTotals }
readSplitDraft(actor, visitId): Promise<{ items: SplittableItem[]; openBillIds: number[] }>        // món chưa thu, theo dòng đơn
previewSplit(actor, visitId, selection): Promise<{ now: SplitSide; rest: SplitSide; extraRoundingVnd: number }>
splitBill(actor, { visitId, selection, note?, expectedNowTotalVnd, idempotencyKey, acknowledgePendingOrders? }, tx?): Promise<{ now: BillView; rest: BillView | null }>
// GET /bills/session/:visitId/split ; POST /bills/split/preview ; POST /bills/split
```
`issueBill` nhận thêm `selection?: SplitSelection[]`; không có thì lấy hết như cũ.

- [ ] Test: 3 bia và 1 cocktail, tách 1 bia: hai bên cộng lại đủ số phần; `extraRoundingVnd` bằng tổng hai bill trừ tổng một bill, luôn từ 0 đến dưới 1.000; bill tách có `is_split = 1`, `revision` tiếp theo, ghi chú đã che SĐT.
- [ ] Test: chưa có tạm tính thì "Còn lại" để chưa lên bill (`rest: null`). Có tạm tính thì các bill chưa thu của bàn thành `VOIDED`, lần thu đang treo bị huỷ, và sinh đúng hai bill mới.
- [ ] Test lỗi: chọn hết món 422 `SPLIT_NEEDS_REST`; chọn quá số còn lại 409 `SPLIT_LINES_CHANGED`; tổng đổi 409 `BILL_TOTAL_CHANGED`; bill đang nằm trong nhóm gộp 409 `BILL_IN_MERGE`; công tắc tắt 409.
- [ ] Test tính lại bill tách (dòng 1 của Review Focus): số lượng mỗi dòng đơn bằng `min(số trên bill cũ, số còn hiệu lực trừ phần nằm trên bill khác)`, giữ `is_split`, `split_from_bill_id`, ghi chú. Hai bill cùng bị báo cũ vì chung một dòng đơn thì tính lại một bill là bill kia hết bị báo.
- [ ] Test hai máy tách cùng lúc bằng hai kết nối thật.
- [ ] Commit `feat(api): tách bill theo từng phần món`

### Task 2: Khách còn ngồi và trả đồ sau khi tách

**Files:** Modify `payment.repository.ts` (`capturePayment`, `confirmPayment`, `finalizeBill`), `group.repository.ts`, route tương ứng, `orders/order-adjustment.repository.ts`; Test `bill-split-seated.mysql.test.ts`

**Interfaces:** `finalizeBill(connection, actor, bill, options: { keepSeated?: boolean })`; thân thu tiền, xác nhận chuyển khoản, thu nhóm thêm `keepSeated?: boolean`.

- [ ] Test: thu bill thường, không gửi `keepSeated`: đóng lượt như cũ. Thu bill tách làm bàn hết nợ mà thiếu `keepSeated`: 409 `SEATED_CHOICE_REQUIRED`, `Khách còn ngồi hay trả bàn? Nếu không thấy chỗ chọn, tải lại ứng dụng.`, chưa ghi tiền.
- [ ] Test `keepSeated: true`: bàn giữ nguyên khách, không ghi `paid_marked_at`, không cộng lượt; báo tính tiền được xoá; gọi thêm món được và lên bill mới; trả bàn tay được; 05:00 tự đóng như bàn đã trả đủ. Đơn chờ leader không bị huỷ.
- [ ] Trả đồ: chỉ chặn phần đã thu. Số trả được tối đa bằng số còn hiệu lực trừ phần nằm trên bill đã thu; vượt thì 409 `ORDER_LINE_BILLED` kèm `returnableQuantity`. Quán tắt công tắc giữ nguyên mọi test cũ.
- [ ] Commit `feat(api): thu bill tách mà khách còn ngồi`

### Task 3: Gộp bill

**Files:** Create `api/src/modules/bills/merge.repository.ts`, `merge.route.ts`; Modify `group.repository.ts`, `payment.repository.ts`, `void.repository.ts`, `bill.repository.ts` (view), `api/src/app.ts`; Test `bill-merge.mysql.test.ts`

**Interfaces (Produces):**
```ts
interface BillMergeView {
  id: number; status: 'OPEN' | 'COLLECTED' | 'DISSOLVED'; payer: { visitId; tableLabel }
  parts: { billId; billCode; visitId; tableLabel; mergedAt; mergedBy; lines: BillLineView[]; totalVnd; newItemCount }[]
  totalVnd: number; qr: PaymentQrView | null; backupQr: PaymentQrView | null
}
previewMerge(actor, { payerVisitId, visitIds }) ; mergeBills(actor, { payerVisitId, visitIds, expectedTotalVnd, idempotencyKey, acknowledgePendingOrders? }, tx?)
addToMerge(actor, { mergeId, visitId, ... }, tx?) ; removeFromMerge(actor, { mergeId, billId, idempotencyKey }, tx?) ; getMerge(actor, mergeId)
collectMerge(actor, { mergeId, ...CollectGroupInput không có billIds, keepSeatedVisitIds: number[] }, tx?)
```

- [ ] Gộp: bàn nào còn món chưa lên bill thì xuất bill cho phần đó trong cùng transaction; mọi bill chưa thu của bàn vào nhóm. Nhận cả khách đứng. Tối đa `MAX_GROUP_BILLS`. Một bàn không thể nằm trong hai nhóm mở, kể cả hai máy bấm cùng lúc.
- [ ] Test hiển thị: đủ bàn trả, bàn gộp vào, giờ, người gộp, món từng bàn; một tổng, một mã QR bằng tổng đó. Bill của B7 trả `merge: { id, payerTableLabel, mergedAt }`.
- [ ] Test B7 gọi thêm sau khi gộp: tổng nhóm không đổi, `newItemCount` tăng; gộp thêm bằng `addToMerge` thì phần mới là một bill thứ hai của B7 trong nhóm, giờ gộp riêng.
- [ ] Test chặn: thu lẻ, ghi nợ, "Thu chung" thường và tách một bill trong nhóm mở trả 409 `BILL_IN_MERGE` kèm tên bàn trả. Tính lại được, và bill mới thay chỗ bill cũ trong nhóm, giữ giờ và người gộp; hết món thì rời nhóm.
- [ ] Bỏ gộp: bill về bàn cũ, thu lẻ được ngay; còn một bill thì nhóm `DISSOLVED`.
- [ ] Thu: dùng lại phần lõi của `collectGroup`, nhóm thành `COLLECTED`, gắn `collection_group_id`. Doanh thu từng bill đúng bàn gọi món, tiền vào két một lần. Bàn hết nợ thì trả bàn, trừ các lượt trong `keepSeatedVisitIds`. Huỷ dùng `voidGroup`, sau đó bill về chờ thu và nhóm gộp vẫn xem lại được.
- [ ] Commit `feat(api): gộp bill nhiều bàn`

### Task 4: Màn hình Thu ngân

**Files:** Create `web/src/features/payment/{split-bill,merge-bill,seated-choice}.tsx` và test; Modify `payment-page.tsx`, `bill-pane.tsx`, `pay-actions.tsx`, `waiter-payment-page.tsx`, `web/src/services/payment/{cashier-http,bills-http-client,contracts,http-payment,mock-payment}.ts`, `web/src/features/admin/pages/cashier-sections.tsx`

- [ ] **Tách bill:** hai cột `Trả bây giờ` và `Còn lại` (360 px thì xếp dọc), nút trừ, cộng tối thiểu 44 px, tổng từng bên, câu `Tách bill làm tổng tăng 500đ do làm tròn` khi khác 0, ô ghi chú tuỳ chọn. Tách xong mở ngay bill `Trả bây giờ` để thu.
- [ ] **Gộp bill:** chọn bàn trả rồi các bàn gộp, xem trước đúng mẫu trong spec, xác nhận. Mở B7 thấy `Đã gộp vào bill bàn B6 lúc 21:35` và nút mở bill gộp; có nút `Bỏ gộp`. Có món mới thì hiện `B7 có 2 món mới` với `Gộp thêm` và `Để B7 tự trả`.
- [ ] **Khách còn ngồi / Trả bàn:** hiện khi thu bill tách hoặc bill gộp, chọn sẵn `Khách còn ngồi` với bill tách, `Trả bàn` với bill gộp. Có ở thu tiền mặt, chuyển khoản, thẻ, thu nhanh.
- [ ] Bill trong lịch sử của bàn ghi: bàn nào, bill thứ mấy, món gì, ai thu, lúc nào, cách nào, tách hay gộp. Công tắc ở trang Cấu hình cùng chỗ các công tắc thu tiền.
- [ ] Test màn hình cho từng mục trên, cộng: tắt công tắc thì không có nút nào mới. Commit `feat(thu ngân): gộp và tách bill`

### Task 5: Kiểm toàn bộ

- [ ] Chạy trên trình duyệt với API thật ở 390 và 1280 px: tách 2 món của B6, thu, bàn còn khách, gọi thêm, thu nốt; gộp B7 vào B6, thu một lần, xem doanh thu từng bàn và két.
- [ ] Cập nhật `docs/api.md` và hướng dẫn Thu ngân. Chạy typecheck, lint, test của `api` và `web`, test MySQL trên database riêng của phiên. Báo số test, nhánh, commit, tên hàm phiên D cần, việc chưa kiểm.
