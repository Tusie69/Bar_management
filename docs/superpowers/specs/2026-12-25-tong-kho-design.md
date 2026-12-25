# Thiết kế: Kho từng quán và màn Tổng kho

## Context

Đây là module cuối của app (mã 505 trong `docs/ke-hoach-3-quan-2026-12-23.md`). Hiện 21GAM, MID9 và Blank tự nhập hàng, gần như không ghi chép. Chủ dự án muốn giải quyết cả bốn việc: ghi chép rời rạc, không biết còn bao nhiêu, không rõ giá vốn, thất thoát.

**Kết quả cần đạt:** mỗi quán có sổ kho riêng do thủ kho giữ. Admin mở một màn thấy tồn cả ba quán, và thấy hàng lệch ở lần đếm nào.

### Đã chốt với chủ dự án (25/12/2026)

- Mỗi quán tự nhập hàng. "Tổng kho" là màn **xem gộp**, không phải kho vật lý.
- Mỗi quán có thủ kho riêng.
- Chai đã mở ước theo phần mười (0,1 đến 0,9).
- Nhóm hàng đắt đếm mỗi ca, phần còn lại đếm mỗi tuần.
- Thủ kho thấy giá nhập, **không** thấy số "đáng lẽ còn" và số lệch.
- Số bán lấy từ đơn trên app (sắp dùng thật). Chưa có danh mục hàng cũ để nhập.
- Quán hiếm khi mượn hàng nhau: không làm phiếu chuyển.

### Ba hướng đã so sánh

| Hướng | Được | Mất |
|---|---|---|
| **A. Sổ kho tách riêng, tự ghép với đơn khi xem (đã chọn)** | Không đụng luồng bán, kho lỗi Bar vẫn chạy | Tồn giữa hai lần đếm là số ước tính |
| B. Trừ kho ngay khi Bar làm xong | Tra được từng ly | Phải xử lý hoàn tác và huỷ, có thể chặn Bar |
| C. Chỉ nhập và kiểm kê | Nhanh nhất | Không tách được bán với mất |

## Cách tính

```
Đáng lẽ còn = lần đếm gần nhất + nhập − hao/xuất khác − (món đã bán × công thức)
Lệch        = đếm được − đáng lẽ còn
```

- **Món đã bán** = `sales_order_lines.net_quantity` + số đã làm rồi mới huỷ (`sales_order_cancellations.waste_quantity`, `status='APPROVED'`), tính theo `sales_orders.submitted_at`.
- Lệch được **tính lại khi xem**, nên phiếu nhập bổ sung hoặc công thức thêm sau sẽ sửa đúng số cũ. Khi Admin bấm "Đã xem" thì lưu lại con số lúc đó.
- Món chưa có công thức không bị coi là 0: hiện "Chưa tính được" kèm danh sách món thiếu.
- Hàng chưa đếm lần nào hiện "Chưa đếm đầu kỳ", không hiện tồn 0.

## Màn hình

**Thủ kho, `/kho`, thiết kế cho điện thoại**

```
KHO · MID9
[ Nhập hàng ]  [ Ghi hao ]  [ Đếm hàng ]
Cần đếm sau ca này: 12 mặt hàng
Sắp hết: Tonic lon · Gin Bombay
Phiếu gần đây ...

Đếm hàng → Gin Bombay 700 ml
  Chai nguyên [ − 7 + ]   Chai mở [ 0,4 ]
```

- *Nhập hàng:* nhà cung cấp, từng mặt hàng, số lượng, thành tiền trước VAT. Ghi hao và xuất khác bắt buộc có lý do.
- Phiếu đã lưu không sửa. Sai thì **huỷ phiếu** có lý do rồi lập phiếu mới.
- Khi nhập phiếu mà mặt hàng đã được đếm trong ngày, app hỏi "Hàng này về trước hay sau lần đếm lúc …?" để không cộng hai lần.
- Lúc bắt đầu đếm, nếu Bar/Bếp còn phiếu chưa xong thì cảnh báo, không chặn.

**Admin, `/admin/inventory` ("Tổng kho")**

```
[Tất cả quán ▾]   Sắp hết 5 · Lệch cần xem 3 · Món thiếu công thức 14
Mặt hàng        21GAM   MID9   Blank   Tổng
Gin Bombay       8,2     7,4    3,0    18,6 chai
```

- Bấm vào mặt hàng để xem phiếu, lần đếm, số lệch và tiền lệch.
- Gộp ba quán theo **mã hàng**. Mặt hàng trùng tên khác mã được nêu ra để Admin sửa, app không tự đoán.
- Chỉ hiện quán mà tài khoản có quyền. Anh Bằng chỉ thấy MID9 và Blank.

## Làm theo hai đợt, mỗi đợt một PR

Làm trên nhánh mới `feat/tong-kho`, tách từ nhánh hiện tại (chứa mã mới nhất). Các file `docs/` chưa commit hiện có không đưa vào.

### Đợt 1 · Sổ kho, kiểm kê, Tổng kho

Dùng được ngay khi quán chưa bán trên app. Màn hình ghi rõ "Chưa trừ hàng đã bán".

1. **Ghi bản thiết kế** vào `docs/superpowers/specs/2026-12-25-tong-kho-design.md` từ nội dung kế hoạch này.
2. **Migration `0088_inventory_ledger.sql`** (số này chưa nhánh nào dùng; kiểm lại trước khi tạo), theo mẫu `0036` và `0037`:
   - `stock_items`: mã, tên, nhóm, đơn vị gốc `ML|G|PIECE`, tên đơn vị chứa ("Chai"), dung tích, cho đếm phần mười hay không, nhịp đếm `SHIFT|WEEK`, mức tối thiểu, `is_active`, `version`.
   - `stock_documents` và `stock_document_lines`: loại `RECEIPT|WASTE|OTHER_OUT`, nhà cung cấp, lý do, `business_date`, `effective_at`, người ghi, thông tin huỷ phiếu; dòng giữ số lượng và thành tiền.
   - `stock_counts` và `stock_count_lines`: chai nguyên, phần mười, số quy đổi, `counted_at`, người đếm, thông tin huỷ, số chụp lại khi Admin đã xem.
   - Số lượng lưu số nguyên **phần nghìn đơn vị gốc** để tránh sai số thập phân. Mọi bảng có `organization_id`, `venue_id` và khoá ngoại theo quán.
   - Vai `WAREHOUSE`, cổng `warehouse` (nới `ck_auth_sessions_portal`).
   - Quyền `stock.read`, `stock.write`, `stock.item.manage`, `stock.variance.read`.
   - `WAREHOUSE` có ba quyền đầu. `OWNER`, `ADMIN` có cả bốn. Admin chỉ xem có `stock.read` và `stock.variance.read`.
3. **API `api/src/modules/inventory/`** (route, repository, model và phép tính thuần `stock-balance.ts`):
   - Mặt hàng: danh sách, thêm, sửa, ẩn. Phiếu: lập, huỷ, xem. Đếm: danh sách cần đếm, gửi, huỷ (chỉ Admin), đánh dấu đã xem.
   - `GET /inventory/overview?scope=all` cho Tổng kho.
   - Câu trả lời cho người không có `stock.variance.read` **không chứa** tồn ước tính và số lệch, chỉ có nhãn "Sắp hết" hoặc "Hết". Ẩn ở máy chủ, không chỉ ở giao diện.
   - Mỗi lần ghi dùng transaction, idempotency, kiểm `version`, tăng `venues.change_seq`, ghi `operation_log`.
4. **Nạp danh mục ban đầu:** file mẫu `docs/mau-danh-muc-kho.xlsx` và lệnh `stock:import`. Mặc định chạy thử, bắt buộc `--venue`, báo lỗi theo số dòng như `menu:import`. Thủ kho cũng thêm được từng món trên app.
5. **Web:** `web/src/features/inventory/` cho cổng `/kho` (alias `/warehouse`), trang `inventory` trong Admin, mở ô "Kho" ở màn Tài khoản, manifest để cài lên điện thoại.
6. **Tài liệu:** `docs/api.md`, hướng dẫn thủ kho một trang, các bước triển khai trong `docs/deploy.md`.

**Mốc dừng:** chạy thử ở một quán, đếm đầu kỳ và nhập phiếu thật ít nhất một tuần. Đề xuất MID9 trước, theo thứ tự bật quán đã có trong kế hoạch chung.

### Đợt 2 · Công thức, giá vốn, thất thoát

Bắt đầu khi quán thử đã gọi món trên app.

**26/12/2026:** đã làm mục 1, 2, 3. Số lệch xem ở chi tiết từng mặt hàng, chưa có màn Lệch kho riêng xếp theo tiền (mục 4). Chưa làm giá vốn (mục 5). Trừ hàng đã bán có mốc bật riêng từng quán, mặc định tắt.

1. **Migration kế tiếp:** `stock_recipes` (theo `menu_item_variants`, có ngày hiệu lực) và `stock_recipe_lines`; quyền `stock.recipe.manage` cho `OWNER`, `ADMIN`. Đổi công thức tạo bản mới, số cũ giữ nguyên.
2. **Admin nhập công thức:** màn liệt kê biến thể đang bán, món bán nhiều mà chưa có công thức đứng đầu. Ly, shot, chai của cùng một rượu là các công thức riêng.
3. **Nối số bán** vào `stock-balance.ts`, bỏ nhãn "Chưa trừ hàng đã bán" khi đủ công thức.
4. **Màn Lệch kho:** theo lần đếm, số lượng và tiền, lệch lớn nhất đứng đầu. Đây là dấu hiệu để hỏi lại, không kết luận ai lấy.
5. **Giá vốn từng món:** định lượng × giá nhập, kèm lãi gộp so với giá bán trước VAT.

## Lựa chọn của tôi, bạn sửa được khi duyệt

- **Giá vốn dùng giá nhập gần nhất**, trước VAT. Dễ hiểu và đủ để quản lý, nhưng không thay sổ kế toán (thường dùng bình quân gia quyền).
- **Kết quả đếm có hiệu lực ngay**, không chờ Admin duyệt. Admin xem lại số lệch sau.
- **Tên URL là `/kho`**, cùng kiểu với `/letan`, `/thungan`.

## Không làm lần này

Phiếu chuyển giữa các quán, đặt hàng và công nợ nhà cung cấp, quét mã vạch, cân chai, hạn sử dụng, công thức nhiều tầng (siro tự nấu tính như một mặt hàng), nhập số bán từ iPOS, VAT từng món (508), tự khoá món khi hết hàng.

## File và hàm dùng lại

| Việc | Chỗ có sẵn |
|---|---|
| Thêm vai, cổng, quyền | `0037_preparation_queue.sql`, `0082_venue_settings_manage.sql`, `api/src/auth/auth-portal.ts`, `api/src/auth/read-only-permissions.ts` |
| Vai và cổng phía web | `web/src/domain/{enums,access,auth-portal,install-identity}.ts`, `web/src/app/app.tsx`, `web/src/features/admin/accounts-model.ts` |
| Chống bấm hai lần | `idempotent()` trong `api/src/middleware/idempotency.ts` |
| Khoá quán, tăng `change_seq`, ghi nhật ký | mẫu trong `api/src/modules/venues/venue-config.ts` |
| Xem nhiều quán | `adminScopes`, `isAdminHub`, `venueToken` (`api/src/auth/admin-hub.ts`) và nhánh `scope=all` ở `report.route.ts`. Khác một điểm: báo cáo từ chối khi thiếu một quán, kho bỏ qua quán không có quyền |
| Đọc file Excel | `api/scripts/menu-workbook.ts`, `api/scripts/import-menu-catalog.ts` |
| Trang Admin | `web/src/features/admin/admin-pages.ts`, `admin-routes.tsx` |
| Gọi API từ màn riêng | `httpClient` như `web/src/features/preparation/preparation-queue-data.ts` |
| Tài khoản thử, dọn dữ liệu Dev | `api/src/modules/dev/dev-accounts.ts`, `dev-data.repository.ts` |

## Kiểm chứng

Viết test trước cho từng phần. MySQL thử: bật docker `21gam-mysql`, migrate `gam21_platform_it_test`, chạy với `RUN_MYSQL_INTEGRATION=1`.

1. **Phép tính:** đầu kỳ 10 chai 700 ml, nhập 6, hao 1, đếm 7 nguyên + 0,4. Đợt 2: bán 28 ly × 50 ml bằng đúng 2 chai. Thử món huỷ trước khi làm (không trừ) và sau khi làm (có trừ).
2. **Thời điểm:** phiếu nhập bổ sung cho hàng về trước lần đếm không cộng hai lần; ca qua nửa đêm; đổi công thức không đổi số cũ.
3. **Quyền:** thủ kho gọi thẳng API không nhận được tồn ước tính hay số lệch. Vai khác bị từ chối.
4. **Tách quán:** thủ kho MID9 đổi ID không đọc hoặc ghi được kho 21GAM. Tài khoản hai quán chỉ thấy hai quán trong Tổng kho.
5. **Hai máy:** bấm lưu hai lần chỉ ra một phiếu; hai người cùng gửi lần đếm hoặc huỷ cùng một phiếu không sinh số sai.
6. **Không ảnh hưởng bán hàng:** các test gọi món, Bar/Bếp, bill hiện có vẫn qua. Module kho không sửa file nào trong `modules/orders`, `modules/preparation`, `modules/bills`.
7. **Chạy thật trên trình duyệt** ở khung điện thoại: đăng nhập `/kho`, thêm hàng, nhập, đếm, huỷ phiếu; sang Admin xem Tổng kho.
8. **Cuối mỗi đợt:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`.

**Nghiệm thu tại quán:** một ngày thật ở quán thử, tồn đầu + nhập − xuất phải khớp cách tính tay của quản lý. Chỉ đưa lên máy chủ khi bạn đồng ý, sau khi sao lưu.

## Bạn cần chuẩn bị

- **Trước khi chạy thử đợt 1:** danh sách mặt hàng của quán thử (tên, dung tích, nhóm nào đếm mỗi ca) và tên thủ kho.
- **Trước đợt 2:** định lượng các món bán chạy. Có thể bắt đầu với 20 món, không cần đủ cả menu.
