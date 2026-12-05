# Kế hoạch xử lý feedback 04/12/2026 (a Lương Tuấn Hưng)

> Lập ngày 04/12/2026. Nguồn: tin nhắn Zalo 20:30–22:33 ngày 04/12/2026.
> Nhánh hiện tại: `feature/NA-53-letan-customer-lookup-ui`.

## 0. Chốt với a Hưng

- Đuôi số khách = **3 chữ số cuối** (đã có `reservations.phone_last3` / `customers.phone_last3`).
- Ba mục **Tổng khách đã đến**, **Khách vào trước 21:30**, **Khách vào sau 21:30** đều là **ô trống** cho Lễ tân tự điền.
  Hai mục 21:30 đã trống từ TU-51; chỉ còn `Tổng khách đã đến` phải bỏ số.
- `Tổng bàn đặt/Tổng khách đặt` và `Bàn O` / `Bàn N` **vẫn đếm tự động** (không nằm trong phần in nghiêng).
- Mốc "khách sắp tới" dùng lại cấu hình sẵn có `venues.upcoming_warning_minutes` (migration 0008), không thêm hằng số mới.

## 1. Chẩn đoán: vì sao form lệch với sơ đồ

`api/src/modules/bookings/booking-export.ts` xuất text **theo booking**: truy vấn bắt đầu từ
`FROM reservations`, rồi suy ra dòng bàn từ allocation của booking đó. Dấu `+` lấy từ cụm
`table_groups.origin = 'LAYOUT'` của bàn trong allocation.

Hệ quả, đúng với cả bốn điểm a Hưng nêu:

| Hiện tượng | Nguyên nhân |
| --- | --- |
| Ngày chưa có booking → không thấy dấu `+` nào | Không có reservation thì không có dòng bàn nào, cụm ghép không bao giờ được đọc |
| Cụm ghép không khớp ô mẫu (vd `C1+C2`, `B1+B2`) bị đẩy xuống cuối khu, có khi coi như mất | `formatDailyBookingText` in theo `FIXED_TABLE_ORDER` cố định; cụm nào không khớp tên ô thì rơi vào vòng "còn lại" ở cuối khu |
| Ghế quầy không theo quy ước ghép | `FIXED_TABLE_ORDER.BAR` hard-code `1+2`, `3+4`…; `outputSlot()` ép mọi cụm quầy về ô cố định đó |
| Walk-in / khách đang sử dụng không có reservation → không có dòng | Query không đọc visit độc lập |

**Kết luận kiến trúc**: xuất text phải **đi từ sơ đồ** (bàn + cụm LAYOUT đang hiệu lực), rồi *gắn*
booking/visit lên từng dòng — thay vì đi từ booking rồi suy ra bàn. Đổi chiều này là gốc của Đợt 2
và nó xử lý luôn cả lớp bug "đặt rồi chuyển sang đang sử dụng thì mất dòng".

## 2. Đợt 1 — Bug và sửa nhỏ (ship trước, không đổi schema)

> **Đã làm 04/12/2026.** Chi tiết thực tế khác kế hoạch ở hai chỗ, đã ghi ngay trong từng mục:
> đuôi số đi ở dòng phụ của ô bàn chứ không ở dòng tên, và Đặt bàn từ bàn chờ đã có sẵn ở API.

### 1.1 Đuôi 3 số trên ô bàn — xong
`phoneLast3` đã chảy sẵn từ `api/src/modules/tables/floor-projection.repository.ts` tới
`web/src/domain/models.ts`, nên chỉ là việc vẽ.
- `formatCellPhoneLast3` trong `floor-visual-rules.ts`: chỉ nhận đúng ba chữ số, trả về `•321`.
- **Khác kế hoạch**: đuôi số đi ở **dòng phụ** của ô bàn, cạnh giờ đến (`22:00 •321`), không phải
  dòng tên. Ô bàn chỉ rộng 40–56px: thêm bốn ký tự vào dòng tên thì ngay `A7 - Mr Tùng` cũng bị cắt
  còn `A7 - Mr…`, tức mất đúng thứ Lễ tân cần đọc. Dòng phụ chỉ có giờ nên còn chỗ, và chữ nhỏ hơn.
- `bar-guest-rows.ts` + `bar-guest-list.tsx`: dòng khách quầy bar hiện `••• 321` cạnh tên.
- Quyền: đuôi số biến mất cùng tên khách, và sơ đồ read-only của Admin không có đuôi số
  (giữ nguyên chốt ADM-02 / ADM-05).
- Test: `floor-canvas.test.ts`, `bar-guest-rows.test.ts`, `bar-guest-list.test.ts`.

### 1.2 Quầy bar lệch dưới trên iPhone 16 / Zalo — xong
Khung khách quầy neo cứng tại `DEFAULT_BAR_GUEST_LIST_BOUNDS = { x: 200, y: 340, w: 166, h: 334 }`
(`bar-guest-rows.ts:47`). Trên điện thoại `fitToRows` co chiều cao nhưng **mép trên vẫn ở y=340**, nên
nội dung dồn lên đỉnh một khung cao 334 → trông lệch xuống so với khối trống của khu pha chế.
- Đã sửa: khi `fitToRows` co khung thì chia đôi phần dư cho trên và dưới, nên khung luôn nằm giữa
  vùng trống của khu pha chế, bất kể có bao nhiêu dòng khách.
- `baseObstacles` giữ nguyên vùng gốc, vì khung vẫn nằm trong vùng đó.
- Kiểm chứng: preview ở viewport 393×852 (iPhone 16), chụp ảnh trước/sau — khung đã cân với
  dải ghế quầy. **Cần a Hưng xác nhận lại trên Zalo thật**, vì đây là lỗi nhìn bằng mắt.

### 1.3 Bàn 21 không bỏ được "Sơ cua" — đã sửa phần giao diện nói dối
Nguyên nhân: BAR21 vừa `is_spare` vừa `status = 'OUT_OF_SERVICE'` (đúng như seed demo dòng 170).
Trạng thái hiển thị khi đó là `oos`, mà `spareDecision` lại cho phép bấm "Bỏ sơ cua" ở trạng thái này.
Lệnh chạy thành công, cờ sơ cua mất — nhưng bàn vẫn ngưng phục vụ, vì `table-display-state.ts:63`
trả `OUT_OF_SERVICE` trước mọi nhánh khác. Nhìn từ sơ đồ thì đúng là "bấm xong không đổi gì".

Đã sửa: `spareDecision` chặn đổi cờ sơ cua khi bàn đang ngưng phục vụ, và nói đúng việc cần làm:
*"Bàn đang ngưng phục vụ. Mở lại phục vụ trước thì bàn mới thành bàn thường."*
Cố ý **không** tự động mở lại bàn: "Ngưng phục vụ" là quyết định có lý do, có nhật ký riêng.

**Còn lại, cần a Hưng quyết:** menu "Mở lại phục vụ" trong bảng chi tiết bàn đang gắn quyền
`venue.configure` (`table-detail.tsx:121`), tức **Lễ tân không tự mở lại được bàn 21**. Nếu muốn Lễ tân
làm được thì đó là thay đổi phân quyền, không phải sửa lỗi. Cũng nên đọc `is_spare`/`status` của
BAR21 trên production để chắc chỉ cần "Mở lại phục vụ" là xong.

### 1.4 Ký hiệu và số đếm trong text — xong
`booking-export.ts`:
- `icons()`: `🔥` → `O`, và thêm `N` khi `returningCustomer === false` (hiện chưa in gì cho khách mới).
- Chú giải: `O Khách từng đặt bàn`, `N Khách chưa từng đặt`.
- `Tổng khách đã đến:` bỏ số, thành ô trống (giống hai mục 21:30).
- Cập nhật `docs/zalo-booking-text-export.md` và `api/test/booking-export.test.ts`.

### 1.5 Bàn chờ: chọn Walk-in hay Đặt bàn — xong
Khách gọi trước ca, xếp tạm bàn chờ; khi xếp lịch thì phải tính là **đặt trước**.

**Khác kế hoạch: API đã làm sẵn việc này.** `seatWaitlistEntry`
(`api/src/modules/waitlist/waitlist.repository.ts:453`) có đủ hai nhánh: `arrived: true` mở lượt khách,
còn bỏ `arrived` thì nó tự tạo booking từ mục chờ, đổi mục chờ sang `ADVANCE_RESERVATION` và giữ bàn.
Thiếu sót nằm ở web: `assignWaitlistTables` hard-code `arrived: true` cho mọi mục chờ `WALK_IN`,
nên Lễ tân không bao giờ chọn được. Không cần endpoint mới.

Đã sửa:
- `assign-waitlist.ts`: thêm tham số `mode: "walk-in" | "booking"`, mặc định giữ nguyên hành vi cũ.
- `waitlist-page.tsx`: mục chờ Walk-in có hai nút **Mở Walk-in** và **Đặt bàn**, cả ở hàng thao tác lẫn
  trong cửa sổ gán bàn. Mục chờ đặt trước giữ một nút như cũ.
- Adapter `mock` không đi qua `seatWaitlist` nên không phân biệt được hai nhánh — ở đó vẫn một nút.

**Lưu ý cho a Hưng:** nhánh Đặt bàn tạo booking với **giờ hẹn = lúc xếp** và nguồn `OTHER`
(luật sẵn có của API, không phải chỗ này thêm vào). Lễ tân sửa lại giờ trong booking nếu cần;
giao diện đã nói rõ điều đó. Nếu muốn chọn giờ ngay lúc xếp thì cần sửa API, xếp vào Đợt 2.

## 3. Đợt 2 — Xuất text đi từ sơ đồ

> **Đã làm 04/12/2026.** Sáu mục dưới đây đã ship; mục 5 chỉ mới xong phần "nhiều khách trên một
> dòng", còn phiên 1/2/3 thuộc Đợt 3. Khác kế hoạch ở cuối mục này.

Viết lại `formatDailyBookingText` và `getDailyBookingTextInput` theo chiều mới:

1. **Nguồn dòng** = bàn đang hoạt động của venue + cụm `LAYOUT` chưa tách
   (`table_groups.dissolved_at IS NULL`, `table_group_members.left_at IS NULL`).
   Mỗi cụm một dòng, nối bằng `+`; bàn đơn một dòng. Ngày trống vẫn in đủ quan hệ ghép.
2. **Ghế quầy** đi theo đúng cơ chế đó: bỏ `FIXED_TABLE_ORDER.BAR` hard-code `1+2`, `3+4`… và bỏ
   `outputSlot()` ép cụm quầy về ô cố định. Ghế 1…21 ghép gì thì in đúng cái đó.
   Hai nửa sofa `B11/B12` → `B1` vẫn là vị trí vật lý, giữ nguyên.
3. **Thứ tự** trong khu: theo vị trí bàn đầu cụm, dùng lại `zoneATableRank` cho khu A.
4. **Gắn khách** lên dòng: booking `BOOKED`/`CHECKED_IN` **và** visit đang mở không có reservation
   (walk-in) — chính chỗ hiện đang mất dòng ở khu B/C.
5. **Nhiều phiên trên một dòng** cách nhau bằng `/`, sắp theo giờ khách báo sẽ đến.
6. Tái lập bug B/C bằng integration test trên MySQL thật: ghép B1+B2 (và C1+C2) → đặt → check-in →
   xuất text, dòng phải còn.

Rủi ro: đây là file có test chặt (`api/test/booking-export.test.ts`) và một tài liệu quy ước
(`docs/zalo-booking-text-export.md`); cả hai phải sửa cùng lượt. Số `Tổng bàn đặt` vẫn đếm **theo
booking**, không theo dòng, nên đổi cách hiển thị không được làm lệch số này.

### Đã làm gì

- `booking-export.ts`: `ExportLayoutTable` là input mới, `DailyBookingTextInput` nhận thêm `layout`
  và `walkIns`; `unitsOf` → `linesOf` dựng dòng từ sơ đồ; `FIXED_TABLE_ORDER` không còn khoá `BAR`.
- `loadLayout` đọc toàn bộ bàn của venue, không lọc ngày và không lọc trạng thái. `loadWalkInRows`
  lấy visit đang mở không có reservation.
- Test mới: `api/test/export-from-floor-layout.test.ts` (6 case cho formatter) và ba case thêm vào
  `api/test/tu51-export-merge.mysql.test.ts` — khách check-in, ngày trống, walk-in — chạy trên
  MySQL thật ở `gam21_platform_it_test`.
- Fixture dùng chung `api/test/support/export-layout.ts`: sơ đồ thật của 21Gam, vì giờ test nào gọi
  formatter cũng cần sơ đồ.
- `web/src/services/mock/booking-export.ts` được port lại từ bản API, và `server.ts` của mock gửi
  thêm `layout` + `walkIns`. Mock trước đó còn sót cả Đợt 1 (vẫn in 🔥 và vẫn tự cộng
  `Tổng khách đã đến`), nên chế độ mock đang hiện một định dạng khác production — đúng kiểu lệch
  mà feedback phàn nàn.

### Khác kế hoạch

- **Thứ tự cụm ghép đổi theo hướng đã chốt**, nên hai test cũ phải lấy baseline lại: cụm `A1+A2` in
  ở chỗ `A1` (trước `A5`), không còn ở cuối khu A. Comment cũ trong test *"cụm ghép không vừa ô cố
  định nào nên in ở các dòng cuối khu"* chính là hành vi Đợt 2 bỏ đi.
- Khu ngoài A/B/C/Bar (ví dụ `T1` khu `MAIN`) giờ phải có mặt trong `layout` mới in ra mục riêng —
  đúng hệ quả của "dòng sinh từ sơ đồ", không còn sinh từ booking.
- Một test MySQL còn sót `🔥` của Đợt 1 (`export-birthday.mysql.test.ts`) đã sửa thành `O`.

### Cần a Hưng quyết: ghế quầy in `1+2` hay in 21 dòng?

Sơ đồ thật (`0021_floor_layout_exact_mockup.sql`) có **21 ghế quầy rời**, mỗi ghế một vị trí, không
có cặp nào được ghép sẵn. Mẫu text cũ in `1+2`, `3+4`… vì formatter hard-code các ô đó, chứ không vì
sơ đồ có cặp.

A Hưng chốt "ghế quầy theo đúng quy ước như các khu khác", nên giờ text in **21 dòng ghế rời**, và
chỉ khi Lễ tân ghép ghế trên sơ đồ thì mới hiện `1+2`. Đúng quy ước, nhưng khác mẫu text đã gửi.
Hai lựa chọn:

1. **Giữ như hiện tại** — text là ảnh của sơ đồ; muốn thấy `1+2` thì ghép ghế trên sơ đồ.
2. **Ghép sẵn 10 cặp trên sơ đồ** (`1+2`…`17+18`, `19` lẻ, `20+21`) bằng một migration tạo cụm
   LAYOUT. Khi đó cả sơ đồ và text đều hiện cặp, và Lễ tân vẫn tách được từng cặp khi cần.

Kiểm chứng ngày 04/12 trên chế độ mock: text ra đúng sơ đồ ở mọi khu — `B1 (sofa)` gộp hai nửa
`B11/B12`, walk-in có dòng và gắn `(walk-in) ✅`, bốn booking chưa gán bàn nằm ở mục `CHƯA GÁN BÀN`.
Cụm của booking nhiều bàn (G01 = A6+A7) vẫn in hai dòng, đúng quy ước "cùng booking không phải ghép".

## 4. Đợt 3 — Phiên 1/2/3

> **Đã làm 05/12/2026.** Toàn bộ mục dưới đây đã ship, trừ hai chỗ nêu ở "Khác kế hoạch".

### Chốt chặn ở database
`api/database/migrations/0001_initial_schema.sql:681`:

```sql
UNIQUE KEY uq_alloc_one_open_claim (venue_id, business_date, open_claim_table_key)
-- open_claim_table_key = IF(released_at IS NULL AND planned_until IS NULL, table_id, NULL)
```

→ **một bàn chỉ được một claim mở trong một ngày kinh doanh**. Đây là lý do hôm nay không đặt được
phiên thứ hai cho bàn đã có khách đặt. Ngược lại:

```sql
UNIQUE KEY uq_alloc_one_active_usage (venue_id, active_usage_table_key)
```

→ **một bàn chỉ một allocation USAGE chưa release**, tức luật "1 bàn chỉ 1 phiên đang sử dụng" đã
được database bảo đảm sẵn, không cần thêm gì.

### Mô hình đề xuất
- **Một phiên = một reservation.** Thêm `session_no TINYINT NOT NULL DEFAULT 1` (CHECK 1..3) vào
  `reservations`, và cùng cột đó vào `table_allocations` (lấy từ reservation của hold).
- Đổi `uq_alloc_one_open_claim` thành khoá gồm cả `session_no`, nên hai phiên khác số cùng tồn tại
  trên một bàn, còn hai booking cùng số phiên trên cùng bàn/ngày vẫn bị chặn ở tầng database.
- `lockOccupancyConflicts` (`api/src/modules/tables/table-occupancy.ts`) là **chính sách chiếm bàn duy
  nhất** của hệ thống — mọi lệnh gán bàn đều hỏi qua đây. Dạy nó về `session_no` là đủ cho toàn bộ
  luồng đặt/gán/ghép/seat; không rải điều kiện ra từng call site.
- Số 1/2/3 là **nhãn**, không phải thứ tự: nhả phiên 1 thì phiên 2 vẫn là phiên 2 → không bao giờ
  renumber, không suy ra thứ tự từ số.
- Không ràng buộc giờ giữa các phiên (bỏ mọi so sánh `expected_at` giữa phiên).

### Giao diện
- `web/src/features/floor/quick-form.tsx` và `table-detail.tsx`: thêm ba icon phiên 1/2/3 trong cửa sổ
  đặt bàn, màu theo trạng thái thật của từng phiên (trống / đã đặt / chưa đến / no-show), phiên có
  khách sắp đến **tô vàng**.
- `PICKABLE` hiện chỉ cho chọn bàn `available`/`too_small`; phải mở cho bàn đã đặt/đang dùng khi Lễ tân
  đang đặt một phiên khác.
- Ô bàn trên sơ đồ (`floor-canvas.tsx` + `floor-visual-rules.ts`):
  - hiện phiên đang sử dụng; nếu nhiều phiên mà chưa ai đến thì hiện phiên có giờ đến sớm nhất;
  - **nửa nền vàng** khi đang dùng phiên này mà phiên khác sắp tới (ngưỡng `upcoming_warning_minutes`).
- Text: các phiên trên cùng dòng bàn cách nhau bằng `/`, trái sang phải theo giờ đến; `metadata.round`
  (hiện luôn `null`) được điền thật và mở rộng cho `3️⃣`.

### Thứ tự làm
1. Migration + `table-occupancy.ts` + repository đặt bàn, kèm integration test MySQL cho ba phiên.
2. Cửa sổ đặt bàn (chọn phiên, màu icon).
3. Ô bàn trên sơ đồ (phiên hiển thị, nửa nền vàng).
4. Xuất text nhiều phiên — làm sau Đợt 2 để không sửa cùng lúc hai lần vào formatter.

### Đã làm gì

**Database** — `api/database/migrations/0052_booking_sessions.sql`: thêm `session_no TINYINT NOT NULL
DEFAULT 1` (CHECK 1..3) vào `reservations` và `table_allocations`, đổi `uq_alloc_one_open_claim`
thành `(venue_id, business_date, open_claim_table_key, session_no)`, thêm `ix_alloc_table_session`.
`DEFAULT 1` là lý do không cần backfill và không phải sửa ~12 chỗ insert allocation khác.

**Máy chủ**
- `table-occupancy.ts`: `lockOccupancyConflicts` nhận `sessionNo` tuỳ chọn. **`undefined` nghĩa là
  "lệnh không theo phiên"** và giữ nguyên luật cũ (chuyển bàn, tách bàn, xếp khách chờ) — cố ý,
  để thêm phiên không âm thầm nới lỏng những luồng chưa được xem xét.
- `booking.repository.ts`: `sessionNo` đi suốt từ tạo booking → hold → gán bàn → ghép bàn →
  check-in (allocation USAGE mang đúng phiên của booking).
- `booking.route.ts`: chọn phiên **chỉ lúc tạo**; sửa booking mà gửi `sessionNo` thì 400
  `SESSION_READ_ONLY`.
- `floor-projection.repository.ts`: mỗi bàn trả thêm `sessions[]`, mỗi phiên có `displayState`
  riêng. Ô bàn chọn phiên đang sử dụng, không có thì phiên đến sớm nhất.
- `waiter-floor-projection.ts`: `sessions` luôn `[]` cho Phục vụ — danh sách cho phép không đổi,
  không có tên khách nào rò sang.
- `booking-export.ts`: `round` nhận 1/2/3, in `2️⃣`/`3️⃣`, phiên 1 không in gì; chú giải có đủ ba.
- `api/test/sessions-1-2-3.mysql.test.ts`: 8 ca trên MySQL thật.

**Web**
- `quick-form.tsx`: ba nút phiên 1/2/3, nhãn lấy trạng thái thật của bàn đang chọn
  ("Phiên 1 · Đã đặt" và bị tắt). Luật thuần ở `floor-visual-rules.ts#sessionChoices`.
- `useAvailability(at, party, sessionNo)`: phiên nằm **trong query key**, nên hai phiên cùng giờ
  không dùng chung cache.
- `floor-canvas.tsx` + `upcomingOtherSession`: nửa dưới ô bàn tô vàng khi phiên khác sắp tới.
- `table-detail.tsx` và `mobile/map.tsx`: mục "Phiên khác trong tối nay", **chỉ đọc**. Hai file
  vì máy tính và điện thoại dùng hai bảng chi tiết bàn khác nhau.
- Mock (`derive.ts`, `server.ts`) theo đúng máy chủ: availability, check-in, gán bàn, ghép bàn đều
  biết phiên, và text xuất từ mock cũng gắn `2️⃣`/`3️⃣`. Khoá lại bằng
  `web/src/services/mock/sessions-1-2-3.test.ts` — chính test này tìm ra hai chỗ mock còn sót:
  check-in bị chỗ giữ của phiên khác chặn, và `round` trong text luôn `null`.

### Khác kế hoạch

1. **Không cần mở `PICKABLE`.** Kế hoạch nói phải cho chọn bàn đã đặt khi đang đặt phiên khác.
   Thực tế không phải sửa: availability đã tính **theo phiên**, nên bàn đã đặt phiên 1 trả về
   `available` khi hỏi phiên 2. Giữ `PICKABLE` nguyên vẹn là an toàn hơn — không luồng nào bị nới.
2. **Nửa nền vàng đọc `state === "upcoming"` của từng phiên**, không tự so giờ với
   `upcoming_warning_minutes`. Ngưỡng vẫn là ngưỡng của quán, do máy chủ tính; ô bàn không có
   mốc giờ riêng để lệch với màu của chính nó.
3. **Chi tiết bàn mới chỉ xem được phiên khác, chưa thao tác** (xem mục 6.4).

## 5. Thứ tự ship

| Đợt | Nội dung | Schema | Rủi ro | Trạng thái |
| --- | --- | --- | --- | --- |
| 1 | 1.1–1.5: đuôi 3 số, layout quầy bar, bàn 21, N/O + bỏ đếm khách đến, bàn chờ hai lựa chọn | không | thấp | **xong 04/12** |
| 2 | Xuất text đi từ sơ đồ (ghép bàn, quầy bar, walk-in, ngày trống) | không | trung bình | **xong 04/12** |
| 3 | Phiên 1/2/3 | **có** | cao — đổi unique key chiếm bàn | **xong 05/12** |

Mỗi đợt một PR riêng. Sau mỗi đợt: `pnpm test`, `pnpm typecheck`, `pnpm lint`.

## 6. Tổng hợp: việc chưa làm và quyết định cần a Hưng chốt

Mỗi mục dưới đây nói rõ: **hiện đang thế nào**, **vì sao dừng ở đó**, và **a Hưng cần quyết gì**.
Không mục nào là lỗi còn sót — cả ba đợt đã ship đều xanh test; đây là những chỗ cố ý dừng lại vì
quyết định không thuộc về người viết code.

### 6.1 Ghế quầy: in `1+2` hay in 21 dòng rời? *(Đợt 2, đã nêu ở mục 3)* — **đã chốt, xem 7.1**
Sơ đồ thật có 21 ghế rời, không cặp nào ghép sẵn, nên text giờ in 21 dòng. Mẫu text cũ in `1+2`,
`3+4`… chỉ vì formatter hard-code. **Cần quyết:** (1) giữ như hiện tại — muốn `1+2` thì Lễ tân ghép
ghế trên sơ đồ; hay (2) chạy một migration ghép sẵn 10 cặp LAYOUT (`1+2`…`17+18`, `19` lẻ, `20+21`),
khi đó cả sơ đồ lẫn text đều hiện cặp và vẫn tách được. Chọn (2) thì em viết migration, nửa buổi.

### 6.2 Lễ tân có được tự mở lại bàn ngưng phục vụ không? *(Đợt 1, mục 1.3 — bàn 21)* — **đã chốt, xem 7.2**
"Bỏ sơ cua" trên bàn đang ngưng phục vụ nay bị chặn kèm lời nhắc đúng việc cần làm. Nhưng menu
"Mở lại phục vụ" vẫn gắn quyền `venue.configure`, tức **Lễ tân không tự mở lại được bàn 21**.
**Cần quyết:** có mở quyền này cho Lễ tân không. Đây là thay đổi phân quyền, không phải sửa lỗi.
Kèm theo: nên đọc `is_spare`/`status` của BAR21 trên production để chắc chỉ cần "Mở lại phục vụ".

### 6.3 Đổi phiên của một booking đã tạo — **CÒN MỞ**
Hiện **không đổi được**: chọn phiên chỉ lúc tạo, sửa booking mà gửi `sessionNo` thì server trả 400
`SESSION_READ_ONLY`. Lý do dừng ở đây: đổi phiên là nhả chỗ giữ ở phiên cũ rồi giành chỗ ở phiên mới
trên đúng những bàn đó — một lệnh chiếm bàn thật sự, cần luật riêng khi phiên mới đã có người.
**Cần quyết:** Lễ tân có hay gặp cảnh "đặt nhầm phiên" không. Nếu có thì làm lệnh "Đổi phiên" riêng;
nếu hiếm thì cách hiện tại (huỷ rồi đặt lại) là đủ, và an toàn hơn.

### 6.4 Chi tiết bàn: xem được phiên khác nhưng chưa thao tác được — **đã chốt, xem 7.5**
Mở một bàn có hai phiên, mục "Phiên khác trong tối nay" cho thấy tên khách, số khách, giờ và trạng
thái của phiên kia — nhưng check-in, huỷ, sửa của phiên đó vẫn phải vào sổ booking. Lý do: toàn bộ
khối thao tác trong bảng chi tiết bàn đang viết quanh **một** claim; cho mỗi phiên một bộ nút là
viết lại khối đó. **Cần quyết:** Lễ tân có cần check-in phiên 2 ngay tại ô bàn không. Nếu cần thì
đây là một đợt nhỏ riêng (ước lượng 1 ngày), vì nó đụng vào màn hình dùng nhiều nhất.

### 6.5 Khách vãng lai luôn vào phiên 1 — **đã chốt, xem 7.4**
Walk-in không có chỗ chọn phiên; mọi walk-in nhận phiên 1. Hệ quả: một bàn đã giữ phiên 1 cho booking
thì **không mở walk-in lên bàn đó được**, dù phiên 2 còn trống. **Cần quyết:** khi Lễ tân mở walk-in
lên bàn đã có booking phiên 1, hệ thống nên (1) báo bận như hiện nay, hay (2) tự đẩy walk-in sang
phiên còn trống gần nhất. Phương án (2) tiện hơn nhưng làm "phiên" trở thành thứ máy tự gán sau lưng.

### 6.6 Hai màn khác chưa có chọn phiên — **đã chốt, xem 7.6**
Màn xem bàn trống theo giờ (chế độ "khả dụng" trên Điều phối) và sổ booking (`booking-sheet.tsx`,
`mobile/form.tsx`) vẫn hỏi availability của **phiên 1**. Hệ quả: ở hai màn đó, một bàn chỉ còn trống
phiên 2 vẫn hiện là đã đặt. Không sai dữ liệu, chỉ là thiếu đường vào. **Cần quyết:** có đưa chọn
phiên vào sổ booking luôn không, hay giữ việc đặt nhiều phiên ở màn sơ đồ (nơi Lễ tân nhìn thấy bàn).

### 6.7 Lỗi quầy bar trên iPhone 16 / Zalo — cần mắt người xác nhận — **CÒN MỞ**
Khung danh sách khách quầy đã sửa và kiểm ở viewport 393×852, nhưng đây là lỗi nhìn bằng mắt trong
WebView của Zalo. **Cần a Hưng mở trên máy thật và xác nhận**, vì em không tái hiện được đúng
WebView đó.

### 6.8 Việc kỹ thuật còn nợ (không cần a Hưng quyết)
- `maybeTriggerConflict` của mock thỉnh thoảng tự "giành bàn" để diễn tập xung đột; lúc kiểm thử
  phiên bằng tay dễ nhầm là lỗi thật. Không ảnh hưởng bản chạy thật.
- Chưa có test render cho hai khối giao diện mới (dự án không có testing-library); luật thuần của
  chúng thì đã có test.
- Lệnh chuyển bàn / tách bàn / xếp khách chờ vẫn **không theo phiên** (giữ luật cũ, chặt hơn).
  Nếu sau này Lễ tân cần chuyển một phiên sang bàn khác thì phải dạy riêng ba lệnh này.


## 7. Chốt 05/12/2026 (a Lương Tuấn Hưng) — đã làm theo

Sáu quyết định dưới đây là trả lời trực tiếp cho mục 6. Tất cả đã code xong trong ngày, test xanh;
chỗ nào chưa chạy được thì nói rõ ở 7.7.

### 7.1 Dòng bàn trong text đi theo trạng thái ghép của NGÀY ĐÓ *(trả lời 6.1)*
> "Việc in 21 dòng rời hay không phụ thuộc vào trạng thái ghép bàn của ngày hôm đó… danh sách các
> dòng là danh sách động dựa trên trạng thái của sơ đồ, không hard-code."

**Không phải sửa gì**: đó đúng là cách Đợt 2 đã viết. Formatter đọc nhóm ghép đang mở của ngày làm
việc, bàn/ghế trong một nhóm in chung một dòng ngăn bằng `+`, còn lại in dòng riêng. 21 dòng rời
hiện nay chỉ là ảnh của sơ đồ thật (chưa cặp nào được ghép), không phải một lựa chọn đã đóng. Muốn
`1+2` thì ghép trên sơ đồ, text đổi theo. Nên **không** chạy migration ghép sẵn 10 cặp LAYOUT.

### 7.2 Bàn 21 là bàn thường; Lễ tân bật/tắt sơ cua và phục vụ tuỳ ý *(trả lời 6.2)*
Thêm quyền hẹp `table.service_status` ("Ngưng phục vụ hoặc mở lại phục vụ một bàn"), cấp cho
Chủ quán / Quản lý / **Lễ tân** — migration `0053_receptionist_table_service_status.sql`. Cố ý
**không** cấp `venue.configure` cho Lễ tân: quyền đó là cấu hình cả địa điểm (khu vực, ca, cài đặt),
rộng hơn hẳn việc mở lại một bàn.

- API: `PATCH /tables/:id/configuration` nhận `table.service_status` cho trường `status`.
- Web: nút "Mở lại phục vụ" trên bảng chi tiết bàn **và** trên sheet bàn của điện thoại (trước chỉ
  bản máy tính có) — Lễ tân làm việc trên điện thoại, nên thiếu nút ở đó là kẹt thật.

### 7.3 Phiên là TÊN, không phải thứ tự — nhưng không được trùng giờ hẹn *(mới)*
> "Khách phiên 1 không nhất thiết phải có giờ hẹn đến sớm hơn phiên 2 (giờ hẹn các phiên vẫn không
> được phép trùng nhau trong cùng 1 ngày làm việc)… hiển thị thông tin bàn của phiên mà có giờ hẹn
> gần nhất, khi bấm vào ô bàn phải tự động mở cửa sổ phiên đó."

- Chặn trùng giờ: `findSameTimeSessionConflicts` + `assertSessionTimesDiffer`, lỗi 409
  `SESSION_TIME_TAKEN` ("Hai phiên của một bàn phải khác giờ hẹn"), áp cho cả lúc tạo và lúc gán bàn;
  mock có bản sao `assertSessionTimeFree` để bản dev trả lời y hệt.
- Ô bàn: phép chiếu chọn **phiên đang sử dụng, không có thì phiên có giờ hẹn gần nhất**, không nhìn
  số phiên. Bấm vào ô là mở đúng phiên đó, vì bảng chi tiết dựng từ chính claim ấy.
- Nửa ô vàng (`data-session-soon`) vẫn báo có phiên khác đang sắp tới.

### 7.4 Walk-in tự nhận phiên còn trống *(trả lời 6.5)*
> "Tự đẩy walk-in sang 1 phiên còn trống khác. Chỉ khi cả 3 phiên đã có khách đặt thì mới báo bận."

`pickFreeWalkInSession` lấy số phiên nhỏ nhất còn trống trên **tất cả** bàn được chọn, dùng đúng kết
quả đã khoá `FOR UPDATE` nên không có cửa sổ đua. Báo bận đúng hai trường hợp: bàn đang có khách ngồi
(một bàn chỉ một phiên đang sử dụng — `uq_alloc_one_active_usage`), hoặc cả ba phiên đã có chỗ giữ.
Mock làm y hệt. Test cũ "chặn walk-in lên bàn giữ cho booking muộn" đã viết lại theo luật mới.

### 7.5 Check-in phiên khác ngay tại ô bàn *(trả lời 6.4)*
Mục "Phiên khác trong tối nay" giờ có nút **Check-in** cho từng phiên là booking, ở cả bảng chi tiết
bàn và sheet bàn trên điện thoại. Nút tắt kèm lý do khi bàn đã có một phiên đang ngồi
(`sessionCheckInBlock`), vì máy chủ cũng chặn như vậy. Huỷ và sửa vẫn ở sổ booking.
Phép chiếu mang thêm `version` của mỗi phiên để check-in có khoá lạc quan đúng chỗ.

### 7.6 Chọn phiên ở sổ booking và màn xem bàn trống *(trả lời 6.6)*
Thêm `SessionPicker` dùng chung (`components/booking-pickers.tsx`) vào:
- sổ booking bản máy tính (`booking-sheet.tsx`, bước chọn bàn) và bản điện thoại (`mobile/form.tsx`);
- thanh "Xem trước" của Điều phối: ba nút phiên cạnh giờ và số khách (`ui.availSession`).

Availability ở cả ba chỗ hỏi theo phiên đang chọn, nên bàn chỉ còn trống phiên 2 không còn hiện là
đã đặt. Mở sổ booking từ màn xem bàn trống thì phiên đi theo.

### 7.7 Còn lại sau ngày 05/12
- ~~**6.3 đổi phiên của booking đã tạo**~~ — **đã làm 05/12**: `POST /bookings/:id/session`
  (`changeBookingSession`, quyền `reservation.update`). Chỉ booking còn chờ khách mới đổi được
  (409 `BOOKING_SESSION_LOCKED` khi đã check-in), phiên đích phải trống trên mọi bàn của booking
  (409 `TABLE_ALREADY_OCCUPIED`), đổi sang chính phiên đang ở thì 409 `SESSION_UNCHANGED`. Bàn và
  giờ hẹn giữ nguyên. Giao diện: nút "Đổi phiên" trong bảng chi tiết booking bản máy tính, và lựa
  chọn "Chuyển sang phiên N" trong hộp đổi trạng thái booking trên điện thoại. `PUT /bookings/:id`
  vẫn trả `SESSION_READ_ONLY`: đổi phiên là lệnh riêng, không phải một trường của form sửa.
- **6.7 quầy bar trên iPhone 16 / Zalo**: vẫn cần a Hưng mở máy thật xác nhận.
- **Đã chạy thật 05/12 (cập nhật)**: migration 0053 áp lên database tích hợp
  `gam21_platform_it_test` và toàn bộ test MySQL xanh — 1399 test, kể cả hai ca walk-in theo phiên
  và ca trùng giờ hẹn. Bốn test cũ viết theo luật "chỗ giữ chặn walk-in" đã sửa theo chốt mới:
  `occupancy-policy` (thêm ca chỉ báo bận khi hết cả ba phiên), `assignment` WALK-18,
  `ba005` RACE-04, `allocation-concurrency`. Phép kiểm "chồng chỗ" của BA-005 nay nhóm theo
  `session_no`, đúng khoá `uq_alloc_one_open_claim` từ migration 0052.
- **Database dev (`.env` thường) vẫn còn 0052 và 0053 chưa chạy** — cần chạy `pnpm db:migrate`
  trước khi dùng bản dev, và chạy migration trên production khi deploy.
- Chuyển bàn / tách bàn / xếp khách chờ vẫn không theo phiên (giữ luật cũ, chặt hơn).
