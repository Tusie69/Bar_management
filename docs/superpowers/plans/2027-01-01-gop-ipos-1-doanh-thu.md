# Gộp số iPOS, giai đoạn 1 (doanh thu): kế hoạch làm

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Báo cáo admin, khu Kế toán và Google Sheet của MID9, Blank có doanh thu iPOS từ tháng 9/2026, mỗi đêm đúng một nguồn.

**Architecture:** Một module `ipos/night-source.ts` trả lời "đêm này lấy số ở đâu" và đưa sẵn số iPOS của từng đêm. Ba báo cáo gọi module đó, bỏ bill app của đêm thuộc iPOS rồi ghép số iPOS vào. Bảng `bills` và các màn thao tác tiền không đổi.

**Tech Stack:** Express 5, mysql2, vitest; React 19, TanStack Query; Google Sheets REST. Không thêm thư viện, không có migration.

**Spec:** `docs/superpowers/specs/2027-01-01-gop-ipos-vao-bao-cao-design.md`

## Global Constraints

- Làm trên nhánh riêng cắt từ `origin/develop`. Không `git add -A`. Không push hay triển khai khi chưa được bảo.
- Repo công khai: test dùng số bịa; không commit file iPOS, doanh thu, tên người.
- Doanh thu iPOS = `ipos_bills.total_vnd`, gồm phí dịch vụ. Chỉ bill có `removed_at IS NULL`. Bill `total_vnd = 0` không tính vào số bill.
- Đêm thuộc iPOS khi quán có cấu hình `ipos` và (`appFrom` trống hoặc đêm < `appFrom`). Không bao giờ cộng hai nguồn trong một đêm.
- Đêm thuộc iPOS chưa có file: tiền là trống, không phải 0, và không lấy số app thay.
- 21GAM (không có cấu hình `ipos`): mọi câu trả lời giữ nguyên giá trị cũ.
- Không đổi: `dailyReconciliation`, két, kho, tin Zalo, màn đối chiếu iPOS.
- Test máy chủ chạy trên MySQL 8.4 trước khi đẩy.

## Review Focus

- `compareNights` đang lấy bên app qua `accountingBills`. Trộn iPOS vào hàm đó là iPOS tự khớp với chính nó. (Task 4)
- Zalo gọi `loadDailyRows`. Không khoá lại thì tin hết ca ghi "Chưa có file iPOS" thay cho số thật. (Task 5)
- Khoảng ngày vắt qua `appFrom`, hoặc `appFrom` ở giữa tháng: tổng phải bằng iPOS trước ngày đó cộng app từ ngày đó. (Task 2, 3)
- Xem gộp ba quán: chi tiêu mỗi khách không được lấy khách của đêm thiếu doanh thu. (Task 3)
- Người xem được báo cáo nhưng chưa ai nhập file nào: không cảnh báo tràn từ đầu năm; chỉ từ đêm iPOS đầu tiên của quán. (Task 2)

## File Structure

| File | Việc |
|---|---|
| `api/src/modules/ipos/night-source.ts` (mới) | Luật chọn nguồn và số iPOS theo đêm |
| `api/src/modules/ipos/app-from.ts` (mới) | Xem trước, đặt, bỏ ngày chuyển |
| `api/src/modules/ipos/ipos-config.ts` | Thêm `appFrom`, `appFromChangedAt` |
| `api/src/modules/reports/report.repository.ts`, `combined-report.ts` | Báo cáo admin |
| `api/src/modules/accounting/combined-revenue.ts` (mới) | Doanh thu và danh sách bill hai nguồn cho Kế toán |
| `api/src/modules/sheet-report/*` | Dòng ngày, tab tháng cũ, công thức |
| `web/src/features/accounting/ipos-app-from.tsx` (mới) | Ô đặt ngày chuyển |
| `web/src/features/admin/pages/reports-page.tsx`, `accounting/columns.ts`, `accounting-page.tsx` | Hiện nguồn |

---

### Task 1: Ngày bắt đầu lấy số app

**Files:** Modify `ipos-config.ts`, `ipos.route.ts`; Create `app-from.ts`; Test `api/test/ipos-config.test.ts`, `api/test/ipos-app-from.mysql.test.ts`

**Interfaces — Produces:**
- `IposConfig` thêm `appFrom: string | null` (`YYYY-MM-DD`; giá trị lạ đọc thành `null`) và `appFromChangedAt: string | null` (ISO).
- `previewAppFrom(actor, appFrom: string | null): Promise<{ current: string | null; next: string | null; nights: number; beforeVnd: number; afterVnd: number }>` — `nights` là số đêm đổi nguồn.
- `setAppFrom(actor, appFrom: string | null, expected: string | null): Promise<void>`
- `GET /accounting/ipos/status` thêm `appFrom`. `GET /accounting/ipos/app-from/preview?date=` (vắng `date` = bỏ ngày). `PUT /accounting/ipos/app-from` thân `{ appFrom, expected }`, trả 204.

- [ ] **Step 1: Test hỏng** `ipos-config.test.ts`: `appFrom` đọc đúng; `"31/12/2026"`, `"2027-02-30"`, `5` đều thành `null`.
- [ ] **Step 2: Test hỏng** `ipos-app-from.mysql.test.ts`:
  - OWNER đặt `2026-10-25`: 204, `status.appFrom` là `2026-10-25`; `storeId`, `prefixes`, `codes` còn nguyên.
  - Nhật ký có một dòng `VENUE_SETTINGS_UPDATED` với `type: 'IPOS_APP_FROM'`, `before: null`, `value: '2026-10-25'`.
  - `expected` khác giá trị đang lưu: 409 `IPOS_APP_FROM_CHANGED`, không ghi gì. Đặt lại đúng giá trị cũ: 204, không thêm nhật ký.
  - ACCOUNTANT gọi PUT: 403. Quán không khai iPOS: 404 `IPOS_NOT_CONFIGURED`. Ngày sai: 422.
- [ ] **Step 3: Chạy, thấy hỏng.** `RUN_MYSQL_INTEGRATION=1 npx vitest run test/ipos-config.test.ts test/ipos-app-from.mysql.test.ts`. Expected: FAIL.
- [ ] **Step 4: Viết.** PUT cần `venue.settings.manage` + CSRF. Ghi bằng `changeVenueConfig` + `readConfigObject` + `saveConfigObject`, trải object cũ rồi đè hai khoá mới. `beforeVnd`/`afterVnd` tính bằng `ipos_bills` và `netBillSql` của bill `PAID` ở những đêm nằm giữa hai mốc; mốc trống nghĩa là không có giới hạn trên.
- [ ] **Step 5: Chạy lại.** Expected: PASS. Commit `feat(ipos): ngày bắt đầu lấy số app`.

### Task 2: Luật chọn nguồn

**Files:** Create `night-source.ts`; Test `api/test/ipos-night-source.mysql.test.ts`

**Interfaces**
- Consumes: `readIposConfig` (Task 1).
- Produces:
```ts
export type NightSource = 'APP' | 'IPOS' | 'IPOS_MISSING'
export interface IposNightMoney {
  bills: number; grossVnd: number; discountVnd: number; feeVnd: number; vatVnd: number; totalVnd: number
  methods: Record<string, number>
}
export interface NightSources {
  /** false: quán không khai iPOS, mọi đêm là APP. */
  enabled: boolean
  of(night: string): NightSource
  /** Chỉ có ở đêm IPOS; đêm có file mà không bán được gì trả các số 0. */
  money(night: string): IposNightMoney | null
  /** Đêm thiếu file đáng báo: từ đêm iPOS đầu tiên của quán đến trước ngày kinh doanh đang chạy. */
  isGap(night: string): boolean
}
export function loadNightSources(scope: VenueScope, range: DateRange, today: string): Promise<NightSources>
```

- [ ] **Step 1: Test hỏng**, nhập file phủ 23 đến 25/10 với bill đêm 24 (200.000 + phí 20.000) và một bill 0 đồng:
  - Quán không khai: `enabled` false, mọi đêm `APP`, `money` là `null`.
  - Chưa đặt ngày: 24/10 `IPOS`, `totalVnd` 220.000, `bills` 1; 23/10 `IPOS`, `totalVnd` 0; 26/10 `IPOS_MISSING`.
  - `appFrom = 2026-10-24`: 23 là `IPOS`, 24 và 25 là `APP`.
  - `isGap`: 26/10 true khi `today` là 27/10; 22/10 false; chính `today` false.
  - Gỡ lần nhập: 24/10 thành `IPOS_MISSING`. Tổng `methods` bằng `totalVnd`.
- [ ] **Step 2: Chạy, thấy hỏng.** Expected: FAIL, thiếu module.
- [ ] **Step 3: Viết.** Ba câu đọc: tổng theo `night, method`; khoảng của `ipos_imports` chưa gỡ; `MIN(night)`.
- [ ] **Step 4: Chạy lại.** Expected: PASS. Commit `feat(ipos): luật chọn nguồn doanh thu theo đêm`.

### Task 3: Báo cáo admin

**Files:** Modify `report.repository.ts`, `combined-report.ts`, `web/src/services/contracts.ts`, `reports-page.tsx`; Test `api/test/report-ipos.mysql.test.ts`, `api/test/ipos-comparison.mysql.test.ts`, `web/.../reports-page.test.ts`

**Interfaces — Produces** (mọi trường mới đều thêm vào, không đổi tên trường cũ):
- `ReportDayPoint.source: NightSource`, `ReportDayPoint.gap: boolean`, `ReportDayPoint.ignoredAppBills: number`.
- `ReportTotals.ipos: { bills: number; revenueVnd: number; missingNights: number; ignoredAppBills: number }`.
- `ReportTotals.spendBasis: { revenueVnd: number; guests: number }`; `revenuePerGuestVnd = revenueVnd / guests` của `spendBasis`.

**Luật `spendBasis`:** đêm `APP` tính hết như cũ. Đêm `IPOS` chỉ tính khi có khách. Đêm `IPOS_MISSING` bỏ cả hai vế.

- [ ] **Step 1: Test hỏng** `report-ipos.mysql.test.ts`, đêm 24/10 có bill app 500.000 và bill iPOS 220.000:
  - Chưa đặt ngày: doanh thu 220.000, `paidBills` 1, `ignoredAppBills` 1, `source` là `IPOS`.
  - `appFrom = 2026-10-24`: doanh thu 500.000, `ipos.bills` 0.
  - Khoảng 23 đến 25 có bill hai bên, `appFrom = 2026-10-25`: tổng bằng iPOS của 23, 24 cộng app của 25.
  - Đêm iPOS có khách và đêm iPOS không khách: `revenuePerGuestVnd` chỉ lấy đêm có khách.
  - Đêm thiếu file: `source` là `IPOS_MISSING`, `missingNights` 1, khách của đêm đó không kéo chi tiêu xuống.
  - `combineReports`: cộng `ipos` và `spendBasis`, tính lại chi tiêu từ tổng `spendBasis`.
  - Quán không khai iPOS: `totals` và `byDate` cũ bằng từng giá trị với trước khi sửa.
- [ ] **Step 2: Sửa test cũ** "nhập file không đổi báo cáo Admin…" thành: `dailyReconciliation` không đổi; `businessReport` đổi đúng bằng số iPOS của đêm.
- [ ] **Step 3: Chạy, thấy hỏng.** Expected: FAIL ở các trường mới.
- [ ] **Step 4: Viết máy chủ.** Bỏ câu tổng `billRows`; cộng từ `billDays` (thêm `subtotal`, `vat`) sau khi thay đêm iPOS. `subtotalVnd` của đêm iPOS = `totalVnd − vatVnd`. `outstanding*` giữ từ app.
- [ ] **Step 5: Test web hỏng rồi viết.** Trang hiện: dòng "Gồm {tiền} từ iPOS, {n} bill" khi `ipos.bills > 0`; "Còn {n} đêm chưa có file iPOS" khi `missingNights > 0`; "App có {n} bill, chưa tính vào doanh thu" khi `ignoredAppBills > 0`, kèm link `/admin/ipos`. Nhãn cột biểu đồ của đêm iPOS thêm chữ "iPOS". Chi tiêu/khách ghi phụ đề số khách của `spendBasis`. Câu cuối trang nói thêm nguồn iPOS.
- [ ] **Step 6: Chạy cả hai phía.** Expected: PASS. Commit `feat(báo cáo): doanh thu gồm số iPOS theo đêm`.

### Task 4: Khu Kế toán và ô đặt ngày

**Files:** Create `api/src/modules/accounting/combined-revenue.ts`, `web/src/features/accounting/ipos-app-from.tsx`; Modify `accounting.route.ts`, `accounting-data.ts`, `columns.ts`, `accounting-page.tsx`, `ipos-page.tsx`, `ipos-data.ts`; Test `api/test/accounting-ipos.mysql.test.ts`, `web/.../ipos-tab.test.tsx`, `web/.../accounting.test.ts`

**Interfaces — Produces**
- `combinedRevenue(scope, range, today)`: dạng của `accountingRevenue`, mỗi ngày thêm `source: 'APP' | 'IPOS'`, `discountVnd`, `feeVnd`. Đêm iPOS: `subtotalVnd` = gross, `roundingVnd` = 0.
- `combinedBills(scope, range, today)`: bill app của đêm APP, cộng bill iPOS của đêm IPOS. Bill iPOS có `billId: null`, `source: 'IPOS'`, `status: 'PAID'`, `closedBy: null`, `paidBy: null`.
- `accountingRevenue` và `accountingBills` **giữ nguyên**, vì màn đối chiếu iPOS cần đúng số app.

- [ ] **Step 1: Test hỏng:** tổng các bill `PAID` của `/accounting/bills` bằng tổng `/accounting/revenue`, và bằng doanh thu `/reports/business` cùng khoảng, trong ba trường hợp: chưa đặt ngày, đặt giữa khoảng, quán không khai. Đêm có file mà không có bill thì không có dòng. `compareNights` trước và sau Task này bằng nhau.
- [ ] **Step 2: Chạy, thấy hỏng; viết máy chủ; chạy lại.** Expected: PASS.
- [ ] **Step 3: Test web hỏng rồi viết.** `revenueColumns(methods, hasIpos)`: chỉ thêm Nguồn, Giảm giá, Phí dịch vụ khi `hasIpos`, đặt ở cuối để file Excel cũ không đổi chỗ cột. Bill iPOS không có nút xem món; `rowKey` dùng mã bill kèm nguồn; người thu trống hiện "—".
- [ ] **Step 4: Ô đặt ngày** ở `/admin/ipos`, chỉ hiện khi `useCan("venue.settings.manage")`: ô ngày, nút Xem trước, rồi câu "{n} đêm đổi nguồn, doanh thu từ {a} đ thành {b} đ", nút Lưu và Bỏ ngày. Lỗi 409 thì tải lại và báo có người vừa đổi. Lưu xong làm mới báo cáo.
- [ ] **Step 5: Chạy cả hai phía.** Commit `feat(kế toán): doanh thu và bill hai nguồn, đặt ngày chuyển sang app`.

### Task 5: Google Sheet, dòng ngày; khoá Zalo

**Files:** Modify `daily-rows.ts`, `zalo-report/shift-report.ts`, `sheet-report.cli.ts`; Test `api/test/sheet-report.mysql.test.ts`, `api/test/zalo-report.mysql.test.ts`

**Interfaces — Produces**
- `loadAppDailyRows(scope, from, to, startDate?)`: đúng hàm `loadDailyRows` hiện nay, đổi tên. Zalo gọi hàm này.
- `loadDailyRows(scope, from, to, today, startDate?)`: lấy các dòng trên rồi áp luật nguồn.

- [ ] **Step 1: Test hỏng:**
  - Đêm IPOS: `revenue`, `bills` là số iPOS; mọi cột MKT, CĐT, NV và `foreignRevenue` là `null`; khách giữ từ app; `check` bắt đầu bằng "Số iPOS" và không còn "Chưa có bill trên app".
  - Đêm thiếu file (`isGap`): `revenue` `null`, `check` có "Chưa có file iPOS". Đêm thiếu mà không phải `isGap`: không ghi gì thêm.
  - App có 2 bill ở đêm iPOS: `check` có "App có 2 bill, chưa tính".
  - `startDate` sau đêm đó: khách trống, doanh thu iPOS vẫn có.
  - Tổng một tháng bằng doanh thu `businessReport` cùng tháng.
  - Zalo: nhập file iPOS của chính đêm đó, tin nhắn không đổi một chữ.
- [ ] **Step 2: Chạy, thấy hỏng; viết; chạy lại.** Expected: PASS. Commit `feat(sheet): dòng ngày có số iPOS; Zalo giữ số app`.

### Task 6: Google Sheet, tháng cũ và công thức

**Files:** Modify `settings.ts`, `sync.ts`, `sheet-layout.ts`, `sheet-report.cli.ts`, `daily-rows.ts`; Test `api/test/sheet-report.test.ts`, `sheet-report.mysql.test.ts`

**Interfaces — Produces**
- `ReportVenue.ipos?: true` cho MID9 và Blank.
- `firstBusinessDate(scopes)` xét cả `MIN(ipos_bills.night)`.
- `touchedMonths(scopes, now): Promise<string[]>`: tháng nằm trong lần nhập hoặc gỡ của 2 ngày qua; `appFromChangedAt` trong 2 ngày qua thì mọi tháng từ đêm iPOS đầu tiên. Lần chạy mặc định = `defaultMonths` hợp với danh sách này.
- `summaryInsertColumn(head: unknown[], month: string): number`: cột của khối tháng đầu tiên lớn hơn `month`, đọc từ dòng "Tháng M/YYYY"; không có thì cột cuối.
- `formulaRefreshRequests(...)`: ghi lại ô "Chi tiêu TB/Khách hàng" và dòng tổng theo tuần ở các tab đã có. Chỉ chạy khi gọi CLI với `--refresh-formulas`, để không đè ô người khác sửa ở mỗi 15 phút.

- [ ] **Step 1: Test hỏng** (dùng `fakeSheet`):
  - Đã có khối tháng 11 và 12, thêm tháng 9 rồi 10: chèn cột bằng `insertDimension` trước khối tháng 11; thứ tự cuối là 9, 10, 11, 12.
  - Chi tiêu của quán có `ipos`: tử số là doanh thu của ngày có khách, mẫu số là khách của ngày có doanh thu, bằng `SUMPRODUCT` với dấu `;`. 21GAM giữ công thức cũ. Cột Tổng cộng tử và mẫu của từng quán rồi mới chia.
  - `--refresh-formulas` ghi đúng các ô đó, không ghi ô nào khác; không có cờ thì không ghi.
  - Tuần đầu tháng 11 lấy được ngày của tab tháng 10 sau khi làm mới.
  - `touchedMonths`: nhập file tháng 9 hôm nay thì có tháng 9; nhập 3 ngày trước thì không.
- [ ] **Step 2: Chạy, thấy hỏng; viết; chạy lại.** Expected: PASS. Commit `feat(sheet): tháng cũ của iPOS và chi tiêu mỗi khách`.

### Task 7: Kiểm toàn bộ, tài liệu

- [ ] **Step 1:** Cập nhật `docs/api.md`, `docs/huong-dan-ke-toan.md` (tải D07 đều đặn cho tới khi chuyển app; cách đặt ngày), `docs/deploy.md` mục 15 (`--refresh-formulas`, lệnh chạy lại tháng cũ), và ghi vào bản thiết kế 31/12 rằng luật doanh thu đã thay.
- [ ] **Step 2:** Web: test, `typecheck`, `lint`, build. Máy chủ: toàn bộ test trên MySQL 8.4, chia bốn phần chạy song song. Expected: đạt hết.
- [ ] **Step 3:** Mở thử `/admin/reports`, `/admin/ipos`, `/ketoan` bằng số bịa, cỡ điện thoại và máy tính.
- [ ] **Step 4:** Một lượt soát độc lập cả nhánh, sửa lỗi nặng, chạy lại Step 2.

## Khi lên quán (chỉ khi người dùng bảo)

1. Người dùng tạo bản sao của file sheet và chia sẻ cho tài khoản dịch vụ. Chạy `--all --refresh-formulas` trên bản sao, người dùng xem.
2. Tắt timer sheet **trước khi** triển khai, vì lần chạy kế tiếp sẽ ghi số iPOS vào file thật ngay.
3. Triển khai, đối chiếu tổng ba nơi với `ipos_bills`, rồi chạy trên file thật và bật lại timer.
