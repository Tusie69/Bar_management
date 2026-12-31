# Nhập file iPOS và đối chiếu, giai đoạn 1 (D07): kế hoạch làm

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kế toán MID9 và Blank tải file D07 lên, thấy đêm nào lệch với app và bill nào gây lệch.

**Architecture:** Máy chủ tự đọc file `.xlsx` trong bộ nhớ, chỉ mở sheet của quán đang đăng nhập, kiểm hết rồi mới lưu vào ba bảng iPOS riêng. Đối chiếu được tính lúc xem, bằng hàm thuần nhận bill iPOS và bill app. Web thêm một thẻ ở khu Kế toán.

**Tech Stack:** Express 5, mysql2, vitest; React 19, TanStack Query. Không thêm thư viện.

**Spec:** `docs/superpowers/specs/2026-12-31-nhap-ipos-doi-chieu-design.md` (người dùng duyệt cách B ngày 31/12/2026).

## Global Constraints

- Tạo nhánh từ `origin/develop` trong worktree riêng. Checkout chính đang chậm 160 commit, không làm ở đó. Migration `0114`; trước khi làm kiểm lại số còn trống.
- **Không dùng `exceljs`.** Đã thử ngày 31/12: bản 4.4.0 đọc được file một ngày nhưng lỗi ở file dài, vì ô trong file đó không ghi địa chỉ. Cách tự đọc ở Task 1 đã thử được cả ba file thật, khớp dòng tổng của từng quán, file lớn nhất mất khoảng 0,5 giây.
- Repo công khai: file thử dùng số liệu bịa. Không commit file iPOS, doanh thu, số bill hay tên người.
- Không lưu và không trả về tên khách, số điện thoại, nhân viên, ghi chú, CTKM, voucher. Không đọc sheet của quán khác.
- Không sửa cách tính của doanh thu, Google Sheet, Zalo, két, kho.
- File tối đa 2 MB; bung ra tối đa 40 MB.
- Xem: `accounting.read`. Tải và gỡ: thêm `ipos.import`, mặc định cho OWNER, ADMIN, ACCOUNTANT; không có trong `READ_ONLY_ADMIN_PERMISSIONS`.
- Đêm iPOS = giờ ra − 15 giờ, múi giờ +07:00 cố định. Đêm app = `bills.business_date`.
- Test trên MySQL 8.4 trước khi đẩy. Không `git add -A`. Không push, mở PR hay merge khi chưa được bảo.

## Review Focus

- Bấm Nhập hai lần, hoặc hai người cùng nhập: chỉ có một lần nhập, số không gấp đôi. (Task 3)
- File một ngày rồi file dài phủ cùng đêm: bill phải là "giữ nguyên". File dài có giây, file ngắn chỉ có phút, nên giờ phải cắt về phút. (Task 1, 3)
- Tải nhầm D08 hoặc file của quán khác: báo đúng loại nhầm, không báo chung chung "file hỏng". (Task 1, 2)
- Hai bill giống hệt nhau trên iPOS nhưng app chỉ có một: phải báo thiếu một, không được báo khớp cả hai. (Task 4)
- Bill app chưa thu, hoặc đã hoàn hết món: không cộng vào tổng, nhưng phải có chỗ thấy. (Task 4, 5)

## File Structure

| File | Việc |
|---|---|
| `api/src/modules/ipos/xlsx-reader.ts` | Mở zip, trả các dòng của một sheet. Không biết gì về iPOS |
| `api/src/modules/ipos/d07.ts` | Từ các dòng thành bill đã kiểm |
| `api/src/modules/ipos/ipos-config.ts` | Mã cửa hàng của quán, đổi tên bàn |
| `api/src/modules/ipos/ipos-import.repository.ts` | Xem trước, nhập, gỡ, lịch sử nhập |
| `api/src/modules/ipos/match.ts` | Ghép bill và tính trạng thái đêm, không đụng database |
| `api/src/modules/ipos/comparison.repository.ts` | Lấy bill hai bên, gọi `match.ts` |
| `api/src/modules/ipos/ipos.route.ts` | Các đường dẫn `/accounting/ipos/*` |
| `api/test/support/ipos-file.ts` | Dựng file D07 bịa theo cả hai kiểu |
| `web/src/features/accounting/ipos-*.ts(x)` | Dữ liệu, bảng và hộp tải file |

---

### Task 1: Đọc và kiểm file D07

**Files:** Create `api/src/modules/ipos/xlsx-reader.ts`, `api/src/modules/ipos/d07.ts`, `api/test/support/ipos-file.ts`; Test `api/test/ipos-d07.test.ts`

**Interfaces (Produces):**
```ts
// xlsx-reader.ts
type Cell = string | number | null
openXlsx(bytes: Buffer): { sheetNames: string[]; rows(sheetName: string): Cell[][] }
// d07.ts
type IposMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'OTHER'
interface IposBill {
  code: string; night: string; openedAt: Date | null; closedAt: Date; table: string; method: IposMethod
  grossVnd: number; discountVnd: number; serviceFeeVnd: number; taxVnd: number; totalVnd: number
}
interface D07File {
  bills: IposBill[]; period: { from: string; to: string; source: 'TITLE' | 'FILE_NAME' | 'BILLS' }; unknownMethods: string[]
}
parseD07(bytes: Buffer, fileName: string, storeId: string): D07File
// ipos-file.ts
interface FakeBill { code: string; number: string; out: string /* '2030-10-24T23:15:00' */; table: string; method: string; gross: number; discount?: number; fee?: number; total?: number }
buildD07(kind: 'SHORT' | 'LONG', stores: { id: string; name: string; bills: FakeBill[] }[], options?: { from?: string; to?: string; dropColumn?: string; totalOff?: number }): Buffer
```

**Quy tắc đọc:**
- `openXlsx`: đọc mục lục cuối file zip (không dựa vào kích thước ở đầu từng mục, file dài để trống chỗ đó), bung bằng `inflateRawSync` với `maxOutputLength`, cộng dồn tối đa 40 MB. Chỉ bung `workbook.xml`, `workbook.xml.rels`, `sharedStrings.xml` và sheet được hỏi. Ô có `r="C5"` thì theo địa chỉ, không có thì là ô kế tiếp. Nhận `t="s"`, `inlineStr`, `str` và số.
- Sheet của quán là sheet có tên bắt đầu bằng `<storeId>-`. Dòng tiêu đề là dòng đầu có ô `Mã hoá đơn`.
- Tên cột nhận cả hai kiểu: `Số HĐ`/`Số hoá đơn`, `Phiếu GG`/`Phiếu giảm giá`. Cột bắt buộc: hai cột đó, `Mã hoá đơn`, `Ngày chứng từ`, `Giờ vào`, `Giờ ra`, `Bàn`, `PTTT`, `Thanh toán trước giảm giá`, `Giảm giá`, `Chiết khấu`, `Phí dịch vụ`, `Thuế`, `Tổng tiền`. Cột lạ thì bỏ qua.
- Dòng có số hoá đơn là bill. Dòng không có là dòng nhóm hoặc dòng tổng; dòng có dữ liệu cuối cùng là dòng tổng.
- `closedAt` = ngày chứng từ + `Giờ ra`, cắt về phút. Giờ có thể thiếu số 0, ví dụ `21:4` là 21:04. `openedAt` lùi một ngày nếu giờ vào lớn hơn giờ ra.
- `discountVnd` = giảm giá + chiết khấu + phiếu. Kiểm từng bill: `gross − discount + phí dịch vụ + thuế = tổng`.
- PTTT: `Tiền mặt`→CASH, `TRANSFER`→BANK_TRANSFER, `ATM`/`VISA`/`MASTER`→CARD, còn lại OTHER.
- Khoảng ngày từ tiêu đề `… từ 30/12/2026 15:00 đến 31/12/2026 14:59 …`: `to` là ngày kết thúc lùi một ngày. Tiếp theo là tên file `d07-dd-mm-yyyy-to-dd-mm-yyyy`, cuối cùng là đêm đầu và đêm cuối có bill.

**Lỗi (`AppError` 422), `details.row` là số dòng trong Excel khi có:** `IPOS_FILE_UNREADABLE`, `IPOS_FILE_TOO_LARGE`, `IPOS_WRONG_REPORT` (có sheet của quán nhưng không có `Mã hoá đơn`; câu báo: `Đây không phải báo cáo D07 - Bảng kê chi tiết hoá đơn bán hàng.`), `IPOS_STORE_MISSING`, `IPOS_COLUMN_MISSING`, `IPOS_NO_BILLS`, `IPOS_DUPLICATE_CODE`, `IPOS_BAD_VALUE`, `IPOS_BILL_MISMATCH`, `IPOS_TOTAL_MISMATCH`, `IPOS_BILL_OUTSIDE_PERIOD`. Câu báo không nhắc tên sheet khác.

- [ ] Viết `ipos-file.ts`: `SHORT` có dòng tiêu đề khoảng ngày, dòng nhóm "TẠI CHỖ", địa chỉ ô, `sharedStrings`; `LONG` không có tiêu đề, không địa chỉ ô, `inlineStr`, ngày kèm giây khác 0, giờ không đệm số 0, và mục zip đặt cờ 8.
- [ ] Viết test, chạy `pnpm --dir api exec vitest run test/ipos-d07.test.ts`, thấy hỏng vì chưa có module:
```ts
const parse = (kind: 'SHORT' | 'LONG', name = 'x.xlsx') => parseD07(buildD07(kind, stores, period), name, '900001')
expect(parse('SHORT').bills).toEqual(parse('LONG').bills)
expect(parse('SHORT').period).toEqual({ from: '2030-10-24', to: '2030-10-24', source: 'TITLE' })
expect(parse('LONG', 'd07-24-10-2030-to-25-10-2030.xlsx').period).toEqual({ from: '2030-10-24', to: '2030-10-25', source: 'FILE_NAME' })
expect(parse('LONG').period.source).toBe('BILLS')
```
  Thêm: giờ ra 04:59, 05:30, 14:59 ngày 25 đều có `night` `2030-10-24`, còn 15:00 là `2030-10-25`; `21:4` thành 21:04; giờ vào 23:50 và ra 00:20 cho `openedAt` hôm trước; PTTT lạ vào `unknownMethods`; mỗi mã lỗi ở trên một test; quán khác có bill hỏng thì quán mình vẫn đọc được; `JSON.stringify` của kết quả và của mọi lỗi không chứa tên khách, ghi chú, tên quán kia; zip bung quá 40 MB báo `IPOS_FILE_TOO_LARGE`.
- [ ] Viết hai module cho đến khi test qua.
- [ ] Chạy một lần với ba file D07 trong Downloads bằng script tạm ngoài repo: không lỗi, tổng từng quán bằng dòng tổng. Không in tiền hay tên ra báo cáo, xoá script.
- [ ] Commit `feat(ipos): đọc và kiểm file D07`

### Task 2: Bảng, quyền, cấu hình quán

**Files:** Create `api/database/migrations/0114_ipos_reconciliation.sql`, `api/src/modules/ipos/ipos-config.ts`; Modify `web/src/domain/access.ts`, `web/src/features/admin/permission-groups.ts`, `api/src/modules/operations/audit-actions.ts`; Test `api/test/ipos-config.test.ts`, `api/test/accounting.mysql.test.ts`, `web/src/domain/work-areas.test.ts`

**Interfaces (Produces):**
```ts
interface IposConfig { storeId: string; prefixes: Record<string, string>; codes: Record<string, string> }
readIposConfig(scope: VenueScope, executor?: QueryExecutor): Promise<IposConfig | null>   // khoá venue_settings 'ipos'
tableKey(name: string, config: IposConfig): string | null
```

**Bảng** (InnoDB, utf8mb4, khoá ngoại kèm quán như `0108`):
- `ipos_imports`: `id, organization_id, venue_id, period_from, period_to, file_sha256 BINARY(32), bill_count, added_count, changed_count, removed_count, imported_by_user_id, imported_at, undone_by_user_id, undone_at`. Unique `(venue_id, id)`.
- `ipos_bills`: khoá chính `(venue_id, code)`; `organization_id, night DATE, opened_at, closed_at, table_name VARCHAR(60), method, gross_vnd, discount_vnd, service_fee_vnd, tax_vnd, total_vnd, removed_at NULL`. Index `(venue_id, night)`. `code` là `VARCHAR(64) ascii_bin`.
- `ipos_bill_changes`: khoá chính `(venue_id, import_id, code)`; `before_row JSON NULL`, trống nghĩa là bill mới.

**Cấu hình trong migration**, chỉ chèn khi quán có mã đó: MID9 `{"storeId":"168338","prefixes":{"VIP":"V"},"codes":{"BAR10":"B10"}}`; BLANK `{"storeId":"169638","prefixes":{},"codes":{"VIP1":"VIP"}}`. Có sẵn khoá `ipos` thì không ghi đè.

**`tableKey`:** bỏ phần từ ` - `, viết hoa, bỏ khoảng trắng, bỏ số 0 đứng đầu của phần số, rồi áp `codes`, rồi `prefixes`. Kết quả không phải dạng chữ + số, và cũng không phải một giá trị trong `codes`, thì trả `null`. Dùng cho **cả** mã bàn của app, nên `BAR01` và `BAR1` bằng nhau.

- [ ] Test: `S03 - KHU S`→`S3`; MID9 `VIP 02 - KHU VIP`→`V2`, `BAR01`→`BAR1`, `BAR10`→`B10`; Blank `Vip 1 - KHU VIP`→`VIP`, `VIP`→`VIP`; `Quán mời`→`null`, `T1.BAR`→`null`. Chạy, thấy hỏng.
- [ ] Viết migration, `ipos-config.ts`, thêm `ipos.import` vào `access.ts` (`[...M, AC]`), nhóm quyền `Nhập file iPOS`, và hai nhãn nhật ký `IPOS_IMPORTED` "Nhập file iPOS", `IPOS_IMPORT_UNDONE` "Gỡ lần nhập iPOS", đều `type: null`.
- [ ] Sửa danh sách quyền mặc định của Kế toán trong hai test có sẵn; thêm test Admin chỉ xem không có `ipos.import`. Chạy migrate rồi các test này: qua.
- [ ] Commit `feat(ipos): bảng, quyền và cấu hình quán`

### Task 3: Xem trước, nhập, gỡ

**Files:** Create `api/src/modules/ipos/ipos-import.repository.ts`, `api/src/modules/ipos/ipos.route.ts`; Modify `api/src/app.ts` (gắn `/api/v1/accounting/ipos` **trước** `/api/v1/accounting`); Test `api/test/ipos-import.mysql.test.ts`

**Interfaces:**
- Consumes: `parseD07`, `D07File`, `IposBill` (Task 1); `readIposConfig`, `tableKey` (Task 2); `logPaymentAction` ở `bills/payment-log.ts`.
- Produces:
```ts
interface ImportPreview {
  period: D07File['period']; sha256: string; bills: number; totalVnd: number
  added: number; changed: number; unchanged: number; removed: number
  skippedNight: string | null; unknownMethods: string[]; unknownTables: string[]
}
previewImport(actor, file: Buffer, fileName: string, period?: { from: string; to: string }): Promise<ImportPreview>
importD07(actor, file, fileName, period, expectedSha256: string): Promise<{ importId: number | null; preview: ImportPreview }>
undoLatestImport(actor, importId: number): Promise<void>
listImports(scope): Promise<{ importId; from; to; bills; importedAt; importedBy; undoneAt; canUndo }[]>   // 20 lần gần nhất
```

**Đường dẫn** (quán chưa có cấu hình: 404 `IPOS_NOT_CONFIGURED`):

| Đường dẫn | Quyền | Ghi chú |
|---|---|---|
| `GET /status` | `accounting.read` | `{ enabled: boolean }`, quán nào cũng trả 200 |
| `GET /imports` | `accounting.read` | |
| `POST /preview?from&to` | `ipos.import` | Thân là file |
| `POST /imports?from&to&sha256` | `ipos.import` | Thân là file; `from`, `to`, `sha256` bắt buộc |
| `POST /imports/:id/undo` | `ipos.import` | Không phải lần gần nhất: 409 `IPOS_NOT_LATEST` |

Hai đường nhận file dùng `express.raw({ type: XLSX_TYPE, limit: '2mb' })`, đứng sau kiểm quyền và `requireCsrfProtection`. Tên file ở header `X-File-Name` (`encodeURIComponent`). Đổi lỗi vượt cỡ của Express thành `IPOS_FILE_TOO_LARGE`.

**Quy tắc lưu:**
- Đêm chưa kết thúc (trước 15:00 hôm sau, theo `applicationNow()`) bị bỏ khỏi số bill và khỏi khoảng ngày được lưu, trả ở `skippedNight`. `period` trong bản xem trước vẫn là khoảng của file, để gửi lại nguyên khi nhập. Cả file chỉ có đêm đó: 422 `IPOS_NIGHT_NOT_ENDED`.
- Người dùng gửi `from`, `to` khác với tiêu đề file: 422 `IPOS_PERIOD_MISMATCH`. Với file không có tiêu đề thì nhận khoảng người dùng xác nhận, miễn là phủ hết bill.
- Chống nhập đồng thời bằng `GET_LOCK('ipos-import:<venueId>', 10)` trên cùng kết nối, nhả trong `finally`. **Không khoá dòng `venues`**, vì xuất bill đang dùng khoá đó. Ghi theo lô 500 dòng trong một transaction.
- Không có gì đổi và khoảng ngày đã được một lần nhập còn hiệu lực phủ hết: trả `importId: null`, không tạo lần nhập mới.
- "Không còn" = bill đang có, đêm nằm trong khoảng, vắng trong file: đặt `removed_at`.
- `table_name`: giữ tên khi `tableKey` khác `null`, còn lại ghi `Bàn khác`, vì có bàn mang tên người. Tên thật chỉ hiện ở `unknownTables` của bản xem trước. Danh sách này gồm cả tên đổi được nhưng không có trong `dining_tables` của quán.
- Gỡ: trả từng bill về `before_row`, xoá bill mới, đánh dấu lần nhập. Sau đó lần trước đó thành lần gần nhất.
- Nhật ký chỉ ghi khoảng ngày và số lượng.

- [ ] Viết test MySQL, chạy, thấy hỏng:
  - xem trước không ghi gì; nhập rồi nhập lại cùng file: `importId` null, số dòng không đổi; hai lời gọi `importD07` cùng lúc chỉ tạo một lần nhập
  - nhập file `SHORT` rồi `LONG` phủ cùng đêm: `changed` 0
  - file mới sửa tiền một bill và bỏ một bill: `changed` 1, `removed` 1; gỡ thì bảng `ipos_bills` bằng đúng bản chụp trước đó; gỡ lần cũ hơn báo 409
  - bill bỏ đi rồi xuất hiện lại ở file sau: hết `removed_at`
  - tài khoản MID9 và Blank cùng tải một file hai quán: mỗi bên chỉ có bill của mình trong database, câu trả lời và nhật ký
  - lỗi ở giữa lúc ghi: database không đổi
  - file có đêm nay: đêm đó không được lưu, `skippedNight` đúng ngày, và gửi lại `period` của bản xem trước thì nhập được
  - bàn mang tên người: database ghi `Bàn khác`, bản xem trước có tên thật
  - người có `accounting.read` nhưng không có `ipos.import`: 403 ở ba đường ghi; thiếu CSRF: 403; file 2,1 MB: 422
  - 21GAM: `/status` trả `enabled: false`, các đường khác 404
- [ ] Viết repository và route cho đến khi `RUN_MYSQL_INTEGRATION=1 pnpm --dir api exec vitest run test/ipos-import.mysql.test.ts` qua.
- [ ] Commit `feat(ipos): xem trước, nhập và gỡ file D07`

### Task 4: Ghép bill và tính trạng thái đêm

**Files:** Create `api/src/modules/ipos/match.ts`; Test `api/test/ipos-match.test.ts`

**Interfaces (Produces):**
```ts
interface Side { id: string; tables: string[]; closedAt: Date; goodsVnd: number; totalVnd: number; method: string | null }
type Pair = { ipos: Side; app: Side; kind: 'MATCHED' | 'MATCHED_OTHER_TABLE' | 'AMOUNT_DIFF'; methodDiffers: boolean }
interface NightMatch { pairs: Pair[]; iposOnly: Side[]; appOnly: Side[]; ambiguousIds: string[]; zero: { ipos: Side[]; app: Side[] } }
matchNight(ipos: Side[], app: Side[]): NightMatch
type NightStatus = 'MATCHED' | 'DIFFERENT' | 'NO_APP_BILLS' | 'NO_IPOS_FILE'
nightStatus(match: NightMatch, covered: boolean): NightStatus
```
`tables` đã qua `tableKey`; bàn không đổi được là mảng rỗng. Một bill app có nhiều bàn thì trùng một bàn là đủ.

**Thuật toán:** tách trước bill iPOS có `totalVnd` 0 và bill app có `goodsVnd` 0 vào `zero`. Chạy lần lượt ba lượt, mỗi lượt chỉ dùng bill còn lại, giờ cách nhau tối đa 30 phút (tính cả 30):
1. cùng bàn, cùng tiền món → `MATCHED`
2. cùng tiền món → `MATCHED_OTHER_TABLE`
3. cùng bàn, khác tiền món → `AMOUNT_DIFF`

Trong một lượt, xét các cặp theo khoảng cách giờ tăng dần. Nhiều cặp dính nhau có cùng khoảng cách nhỏ nhất: nếu hai bên có số bill bằng nhau và mọi bill cùng tiền món thì ghép theo `id`, vì ghép kiểu nào kết quả cũng như nhau; nếu không thì để lại tất cả, ghi vào `ambiguousIds`, không xét ở lượt sau.

**Trạng thái:** `covered` sai → `NO_IPOS_FILE`; app không có bill nào (kể cả `zero`) → `NO_APP_BILLS`; `MATCHED` khi `iposOnly`, `appOnly` rỗng và không có `AMOUNT_DIFF`; còn lại `DIFFERENT`. Khác hình thức trả không làm đổi trạng thái.

- [ ] Viết test cho từng trường hợp, chạy, thấy hỏng: ba lượt ghép; cách 30 phút ghép, 31 phút không; bill gần giờ hơn được chọn; hai bill giống hệt ở cả hai bên → hai cặp; **hai iPOS giống hệt và một app cách đều → không cặp nào, cả ba trong `ambiguousIds`, đêm `DIFFERENT`**; tiền khớp tổng nhưng lệch từng bill → `DIFFERENT`; bill 0 đồng nằm ở `zero` và không làm đêm bị lệch; khác hình thức trả vẫn `MATCHED` với `methodDiffers`; đảo thứ tự đầu vào cho cùng kết quả; bốn trạng thái.
- [ ] Viết `match.ts` cho đến khi `pnpm --dir api exec vitest run test/ipos-match.test.ts` qua.
- [ ] Commit `feat(ipos): gợi ý cặp bill và trạng thái đêm`

### Task 5: API đối chiếu

**Files:** Create `api/src/modules/ipos/comparison.repository.ts`; Modify `ipos.route.ts`, `accounting.route.ts` (xuất `rangeOf`, `dateOf` để dùng chung); Test `api/test/ipos-comparison.mysql.test.ts`

**Interfaces:**
- Consumes: `matchNight`, `nightStatus` (Task 4), `tableKey` (Task 2), `accountingBills` (có sẵn; đã trừ hoàn món).
- Produces: `GET /nights?from&to` → `{ nights: NightSummary[] }`, `GET /nights/:date` → `NightDetail`.
```ts
interface Money { bills: number; goodsVnd: number; discountVnd: number; feeVnd: number; vatVnd: number; roundingVnd: number; totalVnd: number; methods: Record<string, number> }
interface NightSummary { night: string; status: NightStatus; ipos: Money | null; app: Money | null; differenceVnd: number | null; unpaidAppBills: number; zeroIposBills: number }
interface BillView { id: string; code: string; table: string; closedAt: string; goodsVnd: number; totalVnd: number; method: string | null; ambiguous: boolean }
interface NightDetail extends NightSummary {
  iposOnly: BillView[]; appOnly: BillView[]; amountDiff: { ipos: BillView; app: BillView }[]
  matched: { ipos: BillView; app: BillView; otherTable: boolean; methodDiffers: boolean }[]
  zero: { ipos: BillView[]; app: BillView[] }
}
```

**Quy tắc:** chỉ lấy bill iPOS có `removed_at` trống và bill app `PAID`. Tiền món iPOS là `gross_vnd`; app là tiền trước VAT sau hoàn. `differenceVnd` = tiền món app − iPOS, trống khi một bên trống. Bill 0 đồng không cộng vào `bills` và `goodsVnd`. Đêm được coi là có file khi nằm trong khoảng của ít nhất một lần nhập chưa gỡ. Chỉ trả đêm có bill ở ít nhất một bên, mới nhất trước. `ipos` trống khi `NO_IPOS_FILE`; `app` trống khi `NO_APP_BILLS`.

- [ ] Viết test MySQL, chạy, thấy hỏng: đủ bốn trạng thái; tổng iPOS bằng dòng tổng của file; đêm có file nhưng iPOS không có bill còn app có bill là `DIFFERENT`; bill app chưa thu chỉ tăng `unpaidAppBills`; bill hoàn một phần so theo số sau hoàn; hoàn hết nằm ở `zero.app`; bill ghi nợ có hình thức `CREDIT`; bill app trả lúc 05:30 vẫn vào đêm của lượt khách; tài khoản quán kia không thấy gì; câu trả lời không có tên khách.
- [ ] Test không ảnh hưởng số khác: chụp `businessReport`, `dailyReconciliation`, `accountingRevenue` và dữ liệu dòng ngày của Google Sheet trước và sau khi nhập, phải `toEqual`.
- [ ] Viết code cho đến khi qua. Commit `feat(ipos): API đối chiếu theo đêm`

### Task 6: Màn hình

**Files:** Create `web/src/features/accounting/ipos-data.ts`, `ipos-columns.ts`, `ipos-import-dialog.tsx`, `ipos-tab.tsx`; Modify `accounting-page.tsx`, `web/src/services/http/http-client.ts`; Test `ipos-tab.test.tsx`, `http-client.test.ts`

**Interfaces:**
- Consumes: các đường dẫn ở Task 3 và 5; `toSheet`, `downloadXlsx`, `Reports` có sẵn.
- Produces: `RequestOptions` thêm `headers?: Record<string, string>`; `body` là `Blob` thì gửi nguyên, `Content-Type` là `blob.type`.

**Màn hình:**
- Thẻ `{ key: "ipos", label: "Đối chiếu iPOS" }` chỉ hiện khi `/status` trả `enabled`. Dùng chung khoảng ngày với các thẻ khác. Mở bằng `?xem=ipos`.
- Bảng: Đêm, Bill iPOS/App, Tiền món iPOS, Tiền món App, Lệch, Trạng thái. Nhãn: `Khớp`, `Lệch`, `App chưa có bill`, `Chưa có file iPOS`. Bên không có số hiện `-`, không hiện 0. Có bill chưa thu thì thêm dòng nhỏ `n bill chưa thu`.
- Bấm một đêm: bảng tiền hai bên, tiền theo hình thức trả, rồi `Chỉ có trên iPOS`, `Chỉ có trên app`, `Lệch tiền`, `Bill 0 đồng`, và `Khớp` thu gọn sẵn. Nhãn phụ: `Khác bàn`, `Khác hình thức trả`, `Có nhiều bill giống nhau`. Có câu: `Cặp bill do app gợi ý theo bàn, tiền và giờ, không phải mã chung.`
- Nút `Tải file D07` chỉ hiện khi có `ipos.import`. Hộp thoại: chọn file → xem trước → `Nhập`. Khoảng ngày có nguồn `BILLS` thì cho sửa hai ô ngày và bắt tích `Khoảng ngày này đúng với lúc xuất file`. `removed` lớn hơn 0 thì có cảnh báo.
- Dưới bảng là các lần nhập gần đây; lần gần nhất có nút `Gỡ`, hỏi lại trước khi gỡ.
- Lỗi hiện nguyên câu của máy chủ, kèm số dòng nếu có. Nhập xong thì tải lại bảng.
- Xuất Excel hai sheet: `Theo đêm` và `Bill lệch` của khoảng đang xem.

- [ ] Viết test, chạy, thấy hỏng: thẻ ẩn khi `enabled` là false; bốn nhãn trạng thái và `-`; không có quyền thì không có nút tải, nút gỡ; chọn file chưa gọi `/imports` cho đến khi bấm `Nhập`; nguồn `BILLS` chưa tích thì nút `Nhập` bị khoá; lỗi `IPOS_WRONG_REPORT` hiện đúng câu; bấm `Nhập` hai lần chỉ gửi một; `HttpClient` gửi `Blob` nguyên vẹn và vẫn gửi JSON như cũ.
- [ ] Viết code cho đến khi `pnpm --dir web exec vitest run src/features/accounting src/services/http/http-client.test.ts` qua.
- [ ] Commit `feat(kế toán): thẻ Đối chiếu iPOS`

### Task 7: Kiểm toàn bộ

- [ ] Chạy với API thật và database riêng, dùng file bịa: tải → xem trước → nhập → xem đêm lệch → xuất Excel → gỡ. Xem ở bề ngang điện thoại và máy tính.
- [ ] Cập nhật `docs/api.md`, `docs/deploy.md` (migration `0114`, quyền mới, cách khai `ipos` cho quán khác), dòng 406 của `docs/ke-hoach-3-quan-2026-12-23.md`.
- [ ] Chạy `pnpm typecheck`, `pnpm lint`, `pnpm test`, rồi test MySQL trên 8.4.
- [ ] `git diff --stat origin/develop` không có file `.xlsx` hay số liệu thật. Commit `docs: đối chiếu iPOS`. Báo số test, nhánh, commit và việc chưa kiểm.

## Sau khi lên máy chủ

Người dùng hoặc Kế toán tải lại các file D07 đã xuất. Sau tuần chạy song song đầu tiên, xem mốc 30 phút có hợp lý không. Giai đoạn 2 (D08) làm kế hoạch riêng, sau khi thực đơn thật đã nạp vào app.
