# Gộp số iPOS, giai đoạn 2 (món đã bán): kế hoạch làm

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trang Báo cáo có phần Món đã bán, gồm món iPOS từ tháng 9/2026 và món của app, theo cùng luật chọn nguồn.

**Architecture:** Bảng `ipos_bill_lines` giữ món của từng bill iPOS. Dữ liệu cũ nạp một lần bằng lệnh; đêm sau này tải file chi tiết ngay ở màn iPOS. Báo cáo gộp hai nguồn theo tên món lúc xem.

**Tech Stack:** Như giai đoạn 1. Không thêm thư viện.

**Spec:** `docs/superpowers/specs/2027-01-01-gop-ipos-vao-bao-cao-design.md`

**Cần xong trước:** giai đoạn 1 (`loadNightSources`).

## Global Constraints

- Mọi ràng buộc của [giai đoạn 1](2027-01-01-gop-ipos-1-doanh-thu.md) về repo, nhánh, push và luật nguồn.
- Không lưu và không trả về ghi chú món, ghi chú bill, tên nhân viên, tên khách, số điện thoại, địa chỉ, người lấy hoá đơn VAT. File chi tiết có các cột này: không đọc tới.
- `amountVnd` của dòng là tiền **sau** khi trừ giảm giá riêng của món (trường `amount` trong JSON, cột Thành tiền trong file chi tiết). `discountVnd` chỉ là phần giảm cho cả bill.
- Mỗi bill phải thoả: tổng dòng + phí dịch vụ − giảm giá cả bill = tổng bill, lệch dưới 2 đồng. Sai một bill thì từ chối cả file.
- Migration dùng số trống kế tiếp lúc làm (hiện là `0115`).

## Review Focus

- File chi tiết chỉ có mã rút gọn (`#` và 5 ký tự), không có mã đầy đủ như D07. Nối nhầm bill là món nằm sai đêm. (Task 2)
- File chi tiết ghi mỗi bill là một dòng đầu (có Mã hoá đơn, không có Tên hàng) rồi tới các dòng món (không có mã). Dòng món đứng trước mọi dòng bill phải bị từ chối, không gắn bừa. (Task 2)
- Nhập lại D07 làm bill bị gỡ: món của bill đó phải biến khỏi báo cáo mà không cần ai làm gì. (Task 3)
- Bill iPOS 0 đồng đã giảm hết tiền: món vẫn đã bán ra, phải đếm số lượng. (Task 3)
- Hoàn món trên app: số lượng và tiền phải trừ cả hai. (Task 3)
- Tên món khác hoa thường hoặc thừa dấu cách là một; "Gin Tonic" và "Gin Tonic Ly" là hai. (Task 3)

## File Structure

| File | Việc |
|---|---|
| `api/database/migrations/0115_ipos_bill_lines.sql` (mới) | Bảng món |
| `api/src/modules/ipos/item-lines.ts` (mới) | Kiểu dòng món, kiểm khớp tiền, ghi vào database |
| `api/src/modules/ipos/detail-file.ts` (mới) | Đọc file chi tiết của iPOS |
| `api/scripts/import-ipos-lines.ts` (mới) | Nạp dữ liệu cũ từ file JSON gốc |
| `api/src/modules/reports/items-sold.repository.ts` (mới) | Món đã bán hai nguồn |
| `web/src/features/admin/pages/items-sold-section.tsx` (mới) | Bảng món trong trang Báo cáo |

---

### Task 1: Bảng món và nạp dữ liệu cũ

**Interfaces — Produces**
```ts
export interface ItemLine {
  lineNo: number; itemCode: string; itemName: string; groupName: string | null; unit: string | null
  quantity: number; unitPriceVnd: number; amountVnd: number
}
export interface BillLines { code: string; feeVnd: number; discountVnd: number; totalVnd: number; lines: ItemLine[] }
/** Ném 422 `IPOS_LINES_MISMATCH` kèm mã bill đầu tiên bị lệch. */
export function assertLinesMatch(bills: readonly BillLines[]): void
/** Xoá rồi ghi lại món của đúng các bill này. Bill không có trong `ipos_bills` của quán: 422 `IPOS_BILL_MISSING`. */
export function saveLines(connection: PoolConnection, scope: VenueScope, bills: readonly BillLines[]): Promise<{ bills: number; lines: number }>
```
Bảng: khoá chính `(venue_id, bill_code, line_no)`, khoá ngoại quán, cùng kiểu cột với `ipos_bills.code`. Không đặt khoá ngoại tới `ipos_bills`, vì gỡ lần nhập có xoá bill; báo cáo luôn JOIN `ipos_bills`.

- [ ] **Step 1: Test hỏng** `ipos-lines.mysql.test.ts`: lưu hai lần không gấp đôi; lệch 2 đồng bị từ chối, lệch 1 đồng thì nhận; bill không có trong quán bị từ chối và không ghi gì; mã của quán kia cũng bị từ chối.
- [ ] **Step 2: Test hỏng** cho phần đổi JSON: món thêm (`toppings`) thành dòng riêng 0 đồng ngay sau món chính; `note`, `employee_name` không có trong kết quả.
- [ ] **Step 3: Viết migration, module, lệnh.** Lệnh mặc định chỉ kiểm và in số bill, số dòng, tổng tiền; có `--apply` mới ghi; bắt buộc `--venue`. Thêm bảng vào danh sách xoá sạch Dev (`entry-purge` có test sẽ báo nếu quên).
- [ ] **Step 4: Chạy lại.** Expected: PASS. Chạy thử không ghi trên bốn file thật ở máy: Expected MID9 5.045 bill, Blank 1.213 bill, 0 bill lệch.
- [ ] **Step 5: Commit** `feat(ipos): lưu món của từng bill`.

### Task 2: Tải file chi tiết

**Interfaces**
- Consumes: `openXlsx`, `saveLines`, `assertLinesMatch`.
- Produces: `parseDetail(bytes: Buffer, storeId: string): DetailBill[]`, với `DetailBill = Omit<BillLines, 'code'> & { shortCode: string; closedAt: Date }`; `resolveCodes(scope, bills: DetailBill[]): Promise<BillLines[]>`; `POST /accounting/ipos/lines/preview` và `POST /accounting/ipos/lines?sha256=`; cùng quyền `ipos.import`, CSRF và giới hạn 2 MB với D07.

**Đọc tiền ở dòng đầu bill** (đã thử trên file thật, khớp cả 1.145 bill). Tên cột của iPOS dễ gây nhầm:

| Trường | Cột |
|---|---|
| Tổng bill | `Tổng hóa đơn` (không phải `Tổng tiền`, cột đó là tổng tiền món) |
| Phí | `Phí dịch vụ` |
| Giảm cả bill | `Chiết khấu thanh toán`, là số âm, lấy trị tuyệt đối |
| Bỏ qua | `Giảm giá`: đã trừ sẵn trong Thành tiền, trừ nữa là sai |

**Nối bill:** 5 ký tự cuối của `ipos_bills.code` bằng mã rút gọn bỏ dấu `#`, và cùng đêm (tính từ Ngày ra, Giờ ra), và cùng tổng tiền. Phải ra đúng một bill. Không ra bill nào: `IPOS_BILL_MISSING`. Ra từ hai bill: `IPOS_BILL_AMBIGUOUS`. Cả hai đều từ chối cả file.

- [ ] **Step 1: Test hỏng:** bill có món giảm giá riêng, bill giảm cả bill, bill 0 đồng đều nhận; hai bill trùng 5 ký tự cuối ở hai đêm khác nhau nối đúng; cùng đêm, cùng tổng thì bị từ chối; bộ dựng file bịa theo đúng cấu trúc hai tầng ở Review Focus; đọc theo tên cột Mã hoá đơn, Tên hàng, Số lượng, Đơn vị, Đơn giá, Thành tiền và các cột trong bảng trên. Tải nhầm D07 báo `IPOS_WRONG_REPORT`. File quán khác báo `IPOS_STORE_MISSING`. Bill chưa có báo "Hãy tải D07 của khoảng ngày này trước". Các chuỗi trong `SECRETS` không có ở câu trả lời lẫn database.
- [ ] **Step 2: Viết.** File chi tiết không có mã món: `itemCode` để trống, gộp theo tên.
- [ ] **Step 3: Web.** Hộp tải file hiện có nhận thêm loại file "Chi tiết có món"; xem trước ghi số bill và số dòng món. Đêm có bill mà thiếu món hiện "Chưa có món".
- [ ] **Step 4: Chạy hai phía.** Expected: PASS. Thử đọc file chi tiết thật của Blank ở máy: Expected 1.145 bill, không lệch, nối được hết; tiền từng bill bằng bản nạp từ JSON. Commit `feat(ipos): tải file chi tiết có món`.

### Task 3: API món đã bán

**Interfaces — Produces**
```ts
export interface ItemSold {
  name: string; groupName: string | null; quantity: number; amountVnd: number
  /** Có mặt ở nguồn nào trong khoảng này. */
  sources: ('APP' | 'IPOS')[]
}
export interface ItemsSoldReport { range: DateRange; items: ItemSold[]; missingItemNights: number }
export function itemsSold(actor: AuthenticatedActor, range: ReportRange, today: string): Promise<ItemsSoldReport>
```
`GET /reports/items?from&to&scope=all`, quyền `report.read`, cùng kiểm ngày và kiểm ba quán với `/reports/business`.

- [ ] **Step 1: Test hỏng** cho từng dòng của Review Focus, thêm: `appFrom` giữa khoảng thì mỗi đêm một nguồn; bill app chưa thu, đã huỷ, đã thay không tính; mã iPOS đổi tên thì gộp về tên mới nhất; tổng tiền món iPOS của khoảng bằng tổng các dòng đã lưu của những bill iPOS còn hiệu lực (không so với `gross_vnd`, vì số đó chưa trừ giảm giá riêng của món); `scope=all` cộng ba quán theo tên.
- [ ] **Step 2: Chạy, thấy hỏng; viết.** Món app lấy từ `bill_lines` của bill `PAID`, trừ `bill_refund_lines`. Tên gộp: chuẩn NFC, bỏ khoảng trắng thừa, chữ thường; hiện tên của nguồn mới nhất.
- [ ] **Step 3: Chạy lại.** Expected: PASS. Commit `feat(báo cáo): món đã bán hai nguồn`.

### Task 4: Màn hình

- [ ] **Step 1: Test web hỏng:** bảng Tên món, Nhóm, Số lượng, Tiền món, Nguồn; đổi sắp xếp giữa tiền và số lượng; ô tìm bỏ dấu; hiện 50 dòng rồi "Xem thêm"; `missingItemNights > 0` thì có câu "{n} đêm iPOS chưa có món"; luôn có câu "Tiền món là trước giảm giá cả bill và phí dịch vụ, nên không bằng doanh thu."
- [ ] **Step 2: Viết** `items-sold-section.tsx`, đặt sau biểu đồ doanh thu, dùng chung khoảng ngày và nút Tổng hợp 3 quán. Xuất Excel đủ mọi dòng bằng `downloadXlsx`. Lỗi phần này không che phần doanh thu.
- [ ] **Step 3: Chạy lại.** Expected: PASS. Commit `feat(báo cáo): màn Món đã bán`.

### Task 5: Kiểm toàn bộ, tài liệu

- [ ] **Step 1:** Cập nhật `docs/api.md`, `docs/huong-dan-ke-toan.md` (tải D07 trước, file chi tiết sau).
- [ ] **Step 2:** Toàn bộ test web và máy chủ (MySQL 8.4), typecheck, lint, build. Mở thử bằng số bịa.
- [ ] **Step 3:** Một lượt soát độc lập, sửa lỗi nặng, chạy lại Step 2.

## Khi lên quán (chỉ khi người dùng bảo)

Triển khai, chép bốn file JSON lên thư mục tạm của máy chủ, chạy kiểm rồi `--apply` cho từng quán, đối chiếu số bill và tổng tiền, xoá file tạm.
