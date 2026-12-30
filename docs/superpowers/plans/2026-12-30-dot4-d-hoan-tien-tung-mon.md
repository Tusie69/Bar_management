# Đợt 4 · Phiên D: Hoàn tiền từng món sau khi đã thu

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Làm tuần tự trong phiên này, test trước, mỗi việc một commit. Đánh dấu `- [ ]` khi xong.

> **Chỉ bắt đầu khi phiên F xong.** Đối chiếu lại tên hàm với code thật của F trước Task 1.

**Goal:** Quản lý hoàn tiền một vài món trên bill đã thu mà không phải huỷ cả bill.

**Architecture:** Bill gốc giữ nguyên; mỗi lần hoàn là một dòng `bill_refunds` kèm các món. Món hoàn vẫn đi qua `sales_order_cancellations` với `return_kind` để kho và hao hụt tính như trả đồ trước khi thu. Mọi chỗ cộng doanh thu trừ phần hoàn theo ngày của bill.

**Tech Stack:** Express 5, mysql2, vitest; React 19.

**Spec:** `docs/superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md`, Phần 2.

## Global Constraints

- Nhánh gốc: nhánh của phiên F. Migration `0110`, chỉ thêm.
- Chỉ khi quán bật leader duyệt đơn. Người làm: quản lý có `payment.void` (`isServiceManager`). Hạn làm theo `assertWithinVoidWindow` như huỷ bill.
- Loại hoàn: `NOT_MADE` (không trừ kho, không ghi hao hụt), `UNOPENED` (chỉ món bán theo chai, về kho) và `VENUE_FAULT` (ghi hao hụt). `MADE` không hoàn. Người dùng chốt `NOT_MADE` ngày 30/12.
- Số hoàn = số khách còn đã trả − tổng tính lại của phần món còn giữ, bằng `buildBillTotals` với đúng VAT của bill. Không nhập số tay.
- Cách hoàn theo `assertRefundMethod`. Tiền mặt ra khỏi két đang mở. Doanh thu trừ ở ngày của bill, kể cả khi hoàn hôm sau.
- Repo công khai. Không `git add -A`. Không push, không mở PR, không merge.

## Review Focus

- Hoàn hai lần trên một bill rồi huỷ cả bill: tổng tiền trả lại đúng bằng số đã thu, không hơn.
- Dòng 3 bia nằm trên hai bill tách, một đã thu một chưa: hoàn 1 ở bill đã thu không làm bill chưa thu bị báo cũ hay bị giảm.
- Hoàn hết món của bill: bill vẫn là đã thu, tổng còn 0; báo cáo không chia cho 0, không hiện là lệch.
- Bill ghi nợ khách đã trả một phần: nợ còn lại đủ thì giảm nợ; không đủ thì báo bỏ lần trả nợ trước.
- Món làm tròn khiến số hoàn bằng 0: báo rõ và không ghi lần hoàn 0đ.

## Tasks

### Task 1: Ghi lần hoàn

**Files:** Create `api/database/migrations/0110_bill_refunds.sql`, `api/src/modules/bills/refund.repository.ts`, route; Modify `void.repository.ts`, `group.repository.ts`, `debt.repository.ts`, `bill.repository.ts`, `orders/order-returns.ts`; Test `bill-refunds.mysql.test.ts`

Bảng: `bill_refunds(bill_id, payment_id, business_date, method, amount_vnd, subtotal_vnd, vat_vnd, rounding_vnd, cash_shift_id, reason, refunded_by_user_id, refunded_at, idempotency_key)`, `bill_refund_lines(refund_id, bill_line_id, order_line_id, quantity, cancellation_id)`.

**Interfaces (Produces):**
```ts
previewRefund(actor, { billId, items: { orderLineId; quantity; returnKind }[] }): Promise<{ amountVnd; keptTotalVnd; methods: RefundMethod[] }>
refundBillItems(actor, { billId, items, method, reason, expectedAmountVnd, idempotencyKey }, tx?): Promise<BillRefundView>
billedQuantitySql(alias): string   // số đã lên bill trừ số đã hoàn; thay mọi chỗ đang cộng bill_line_sources
```

- [ ] Test `NOT_MADE`: hoàn được, hao hụt 0, kho không trừ; phiếu đang làm hoặc đã xong thì cảnh báo và cần `confirmMismatch`, như trả đồ trước khi thu.
- [ ] Test tiền theo Review Focus 1, 3, 4, 5 và một bill có VAT 8%; hoàn trên bill tách và một bill trong lần thu gộp; két của ca đang mở giảm đúng số tiền mặt; huỷ bill hoặc huỷ cả lần thu chung chỉ trả phần còn lại.
- [ ] Test món theo Review Focus 2; thay mọi chỗ dùng `bill_line_sources` để tính "chưa lên bill" bằng `billedQuantitySql` (`bill.repository`, `payment.repository`, `report.repository`, `social-table`, `waiter-visit-phase`).
- [ ] Test quyền, hạn, công tắc tắt, hai máy hoàn cùng một món, gửi lại cùng mã chống trùng.
- [ ] Commit `feat(api): hoàn tiền từng món`

### Task 2: Báo cáo trừ phần hoàn

**Files:** Modify `reports/report.repository.ts`, `accounting/accounting.repository.ts`, `sheet-report/daily-rows.ts`, `zalo-report` nếu đọc bill riêng, `bills/cash-drawer.repository.ts`; Test từng báo cáo

- [ ] Test: một bill 500.000đ hoàn 150.000đ hôm sau. Doanh thu, VAT, doanh thu theo hình thức, theo nguồn và theo loại khách của ngày bill giảm 150.000đ; ngày hôm sau không đổi; két hôm sau giảm nếu trả tiền mặt; đối soát không báo lệch và có danh sách lần hoàn; Sheet và báo cáo ca ra cùng số.
- [ ] Commit `feat(báo cáo): trừ tiền hoàn từng món`

### Task 3: Màn hình

- [ ] Trong `Bill đã thu`: nút `Hoàn món`, chọn món, số lượng, `Chưa pha`, `Chai còn nguyên` hoặc `Lỗi của quán`, thấy số tiền trước, chọn cách trả, lý do. Bill và lịch sử bàn hiện lần hoàn: món, tiền, ai, lúc nào.
- [ ] Màn trả đồ gặp món đã thu: thay câu `Hoàn tiền từng món sẽ có ở đợt sau` bằng chỉ dẫn nhờ quản lý hoàn, quản lý có nút mở thẳng.
- [ ] Commit `feat(thu ngân): hoàn tiền từng món`

### Task 4: Kiểm toàn bộ

- [ ] Chạy trên trình duyệt với API thật: thu → hoàn một chai → xem bill, két, báo cáo. Cập nhật tài liệu. Chạy typecheck, lint, test của `api` và `web`, test MySQL trên database riêng. Báo số test, nhánh, commit, việc chưa kiểm.
