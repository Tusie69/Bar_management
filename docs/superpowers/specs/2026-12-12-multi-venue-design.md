# Mở rộng 21GAM cho 3 cơ sở — thiết kế

> Ngày: 12/12/2026 · Trạng thái: đã chốt các quyết định mở (mục 7); cập nhật
> theo kế hoạch `docs/superpowers/plans/2026-12-12-multi-venue.md` (id 11/12,
> mã ghế bar, thứ tự khu export, file env cơ sở).

## 1. Mục đích

Quán có 3 cơ sở, cùng nghiệp vụ (đặt bàn, lễ tân, gọi món, thanh toán, báo cáo)
nhưng mỗi nơi có sơ đồ bàn riêng. Mục tiêu: một bộ code duy nhất phục vụ cả 3,
mỗi cơ sở một subdomain, dùng chung một database MySQL, và **khách của cơ sở nào
chỉ hiện ở cơ sở đó**. Sửa lỗi hay thêm tính năng một lần là cả 3 cùng có.

## 2. Mục tiêu / ngoài phạm vi / điều không được xảy ra

**Mục tiêu**
- 2 subdomain mới, mỗi subdomain là một cơ sở đầy đủ chức năng như hiện tại.
- Sơ đồ bàn của cơ sở 2 (MID9) và cơ sở 3 (Blank) theo hình người
  dùng cung cấp ngày 12/12/2026.
- Khách, đặt bàn, lượt khách, hoá đơn, báo cáo, nhật ký, tài khoản nhân viên
  tách riêng theo cơ sở.
- Chủ quán có thể dùng một tài khoản để đăng nhập cả 3 subdomain.

**Ngoài phạm vi (lần này)**
- Báo cáo gộp 3 cơ sở trên một màn hình.
- Chuyển khách/booking giữa các cơ sở.
- Công cụ vẽ sơ đồ bàn trên giao diện quản trị.
- Đổi phong cách hiển thị (sơ đồ mới dùng đúng kiểu vẽ hiện tại, không chuyển
  sang ô lục giác nền xanh như ảnh tham khảo).

**Không được xảy ra (dù chạy được vẫn là thất bại)**
- Cơ sở 1 (đang vận hành) bị đổi dữ liệu, toạ độ, hành vi hay bị gián đoạn
  trong giờ mở cửa.
- Lễ tân cơ sở này thấy tên/SĐT/lịch sử khách của cơ sở khác.
- Một phiên đăng nhập ở subdomain này dùng được ở subdomain khác.

## 3. Hiện trạng liên quan

- Schema đã có `organizations` → `venues`; bàn, khu, booking, visit, menu,
  hoá đơn, `operation_log` đều mang `organization_id`/`venue_id`.
- **Khách (`customers`) gắn với tổ chức**, khoá duy nhất `(organization_id,
  phone_hmac)` — nên phải tách bằng tổ chức, không tách bằng venue.
- `roles`, `permissions` là toàn cục (dùng chung được). `booking_sources`,
  `venue_settings` theo tổ chức/venue (phải tạo cho tổ chức mới).
- `users.username` là duy nhất toàn hệ thống; `memberships` nối user với tổ
  chức, nên một user có thể thuộc nhiều tổ chức.
- API đọc `ORGANIZATION_ID` và `VENUE_ID` từ env (`api/src/config/env.ts`), một
  tiến trình = một cơ sở. Worker no-show/business-day đã lọc theo cặp này.
- Web đọc `VITE_VENUE_ID` lúc build (`web/src/config/runtime.ts`).
- Khung sơ đồ viết cứng cho cơ sở 1 trong `web/src/domain/venue-layout.ts`:
  khung 374×732, tường, quầy, ghế bar, nút waitlist, `ZONES`, `COMBINATIONS`,
  và kiểu `ZoneCode = "A" | "B" | "C" | "BAR"`. Kiểu này được dùng ở ~18 file
  (floor, mobile map, payment map, waitlist, reports, shift-overview, mock…).
- Migration 0020/0021 cập nhật toạ độ `WHERE venue_id = 1` — không ảnh hưởng
  cơ sở mới.
- Deploy: 1 VPS, Nginx 1 origin/subdomain, `21gam-api.service` cổng 3000,
  `auto-deploy.sh` (cổng kiểm thử → backup → migrate → build → health → đổi
  bản), bản Dev chạy song song cùng cách.

## 4. Các phương án đã cân nhắc

| | Cách | Đánh đổi |
|---|---|---|
| **A (đã chọn)** | Mỗi cơ sở là một `organization` + một `venue` trong cùng database | Tách khách/tài khoản/dữ liệu gần như miễn phí, API không phải sửa nghiệp vụ. Tên đăng nhập không trùng được giữa các cơ sở; báo cáo gộp phải làm sau. |
| B | Một tổ chức, thêm `venue_id` vào `customers` | Sửa khoá, FK, tra cứu, gộp khách trùng, hồ sơ khách — rủi ro cao trên dữ liệu thật. |
| C | Giữ khách chung, lọc khi hiển thị | Hồ sơ/ghi chú vẫn lẫn giữa cơ sở — không đạt yêu cầu. |

Người dùng chọn **A** ngày 12/12/2026.

Với sơ đồ bàn: chọn **khai báo khung sơ đồ theo từng cơ sở trong code web**,
chọn theo `VITE_VENUE_ID` lúc build (mỗi subdomain vốn đã cần bản build riêng
vì `VITE_VENUE_ID` là biến build). Phương án lưu khung sơ đồ trong database và
trả qua API linh hoạt hơn nhưng phải thêm bảng, endpoint và màn hình sửa — để
dành khi cần tự vẽ sơ đồ trên giao diện. *(Quyết định của Claude.)*

## 5. Thiết kế

### 5.1 Dữ liệu

Một migration mới (forward-only, idempotent) **không** tạo dữ liệu cơ sở —
dữ liệu nền làm bằng script provisioning riêng (giống quy trình "Dữ liệu nền"
trong `docs/deploy.md`), vì migration còn chạy trên database dev/test:

`pnpm --dir api venue:provision --file database/venues/venue-<id>.json`
(`api/scripts/provision-venue.ts`, chỉ chạy tay, có xác nhận, idempotent bằng
`ON DUPLICATE KEY UPDATE`, một transaction, không xoá dòng nào):
- `organizations` (id 11, 12), `venues` (id 11, 12) — code/tên lấy từ file.
- `venue_settings`: `quick_times` và `export_zone_order` (thứ tự khu trong text
  Zalo, mục 5.5); 7 `booking_sources` chuẩn cho tổ chức mới.
- `floors`, `zones`, `dining_tables` (mã, loại TABLE/BAR_SEAT, sức chứa,
  pos_x/pos_y/width/height) đọc từ file dữ liệu sơ đồ của cơ sở đó.
- Không đụng tổ chức/venue 1.

Id cố định **11 và 12** (MID9, Blank) để env và file layout tham chiếu rõ ràng.
Không dùng 2/3 như bản nháp đầu: `api/database/seeds/demo.sql` đã dùng tổ chức
và venue 2 làm cơ sở giả cho test cách ly. Từ chối chạy nếu file trỏ vào tổ
chức/venue 1, tổ chức id đã có với mã khác, hoặc venue id đã thuộc tổ chức khác.

File `api/database/venues/venue-<id>.json` sinh từ layout web bằng
`pnpm --dir web venues:export`; test `venue-data.test.ts` bắt lệch giữa layout
và file.

### 5.2 Tài khoản

- `auth:bootstrap --organization-id 11 --venue-id 11 --role-code OWNER` tạo
  SuperAdmin cho cơ sở mới. Cần cho phép bootstrap **gắn user đã có** (chủ
  quán) vào tổ chức mới thay vì báo trùng username — thêm cờ
  `--existing-user` (vẫn hỏi xác nhận, không hỏi mật khẩu).
- Nhân viên từng cơ sở do SuperAdmin cơ sở đó tạo ở trang Quản trị như hiện
  tại; tên đăng nhập phải khác nhau giữa các cơ sở (vd. `mid9.letan1`).
- Cookie phiên là host-only (không đặt `Domain`) để phiên subdomain này không
  gửi sang subdomain khác; kiểm tra lại cấu hình cookie và thêm test. Phiên vốn
  đã gắn `organization_id`, nên kể cả cookie lọt sang cũng bị từ chối.

### 5.3 Sơ đồ bàn trên web

- Tách `venue-layout.ts` thành:
  - `web/src/domain/venue-layout/types.ts` — `VenueLayout` gồm khung (W×H),
    `WALL_BOUNDS`, `FIXTURES` (BAR, BẾP MỞ, CỬA…), `ZONES`, ghế bar,
    `COMBINATIONS`, `WAITLIST_MARKER`, các hằng số vẽ.
  - `venue-1.ts` (nội dung hiện tại, **không đổi một con số**), `venue-11.ts`
    (MID9), `venue-12.ts` (Blank).
  - `index.ts` chọn layout theo `VITE_VENUE_ID`; id không có layout → lỗi khi
    build (fail-fast giống `runtime.ts`).
- `ZoneCode` thành `string`; mọi chỗ đang giả định A/B/C/BAR đọc từ
  `layout.ZONES` (thứ tự, tên, khu đặt được). Nhận diện ghế bar dựa vào
  `kind === "BAR_SEAT"` thay vì mã `BAR..` hay zone `BAR`.
- Toạ độ bàn trên HTTP vẫn lấy từ `dining_tables` như hiện tại; file layout và
  dữ liệu provisioning của cơ sở mới sinh từ **cùng một nguồn** (file dữ liệu
  sơ đồ) để không lệch như sự cố 0020/0021.
- Mock mode chọn seed theo venue để dev xem được cả 3 sơ đồ
  (`VITE_VENUE_ID=11 pnpm dev:web`).
- Test hồi quy: snapshot hình học cơ sở 1 phải giữ nguyên trước/sau tái cấu
  trúc; test cho từng layout mới (không bàn chồng nhau, bàn nằm trong khung,
  mọi mã bàn trong layout có trong dữ liệu provisioning và ngược lại).

**Bàn của cơ sở 2 (MID9)** — theo ảnh, B1–B10 là ghế bar sức chứa 1, còn lại sức chứa 4:
- Quầy BAR (fixture); B1–B10 trước quầy (B10 lệch trái-dưới). Trong DB mã là
  `BAR01`…`BAR10`, `seq_no` 1…10 (B1 → BAR01), khu `BAR` — giữ quy ước ghế bar
  của cơ sở 1 để mọi logic sẵn có (`barSeatCode`, `/^BAR/`, "Ghế Bar N") chạy
  nguyên. Khu chứa ghế bar luôn có mã `BAR` ở mọi cơ sở.
- Khu V: V1–V7 (V4–V7 cột trái, V1–V3 hàng dưới).
- Khu D: D1–D6 hàng dưới giữa. Khu E: E1–E2. Khu G: G1–G3 cột phải.
- CỬA (fixture) góc dưới phải.

**Bàn của cơ sở 3 (Blank)** — theo ảnh, mọi bàn sức chứa 4:
- B1, B2; BẾP MỞ (fixture); CỬA (fixture).
- Khu S: S1–S6. Khu N: N1–N4. A1. VIP. Bàn Đứng (mã ASCII, vd. `DUNG`).

### 5.4 Triển khai trên VPS

- Mỗi cơ sở: một file `/etc/21gam/venues/<slug>.env` (`mid9`, `blank`) với
  `ORGANIZATION_ID`, `VENUE_ID`, `PORT` (3001, 3002), `WEB_ORIGIN` và hai biến
  build web `VITE_VENUE_ID`, `VITE_API_BASE_URL` — không có secret; khoá điện
  thoại và secret DB dùng chung từ `/srv/21gam/api/.env`. Unit systemd dạng
  template `21gam-api@.service` nạp file đó qua `EnvironmentFile` (giữ
  `21gam-api.service` của cơ sở 1 nguyên vẹn). `WEB_ORIGIN` riêng là bắt buộc:
  CSRF so header `Origin` với nó.
- Web: build thêm một lần cho mỗi cơ sở ra `web/.dist-next-<slug>`, publish
  vào `/srv/21gam/web/dist-<slug>`; `publish-web.sh` nhận `slug`.
- Nginx: thêm 2 server block từ `21gam.conf.example` (root + proxy cổng riêng,
  SSE không buffer), certbot cho 2 subdomain.
- `auto-deploy.sh`: cổng kiểm thử và migration **chạy một lần**; sau đó build
  web cho từng cơ sở, khởi động lại từng API, health check từng cổng; một cơ
  sở hỏng thì lùi code cho cả 3 (cùng commit).
- Backup: database chung nên backup hiện có đã bao gồm cả 3 cơ sở.
- Cập nhật `docs/deploy.md` mục 13 "Thêm một cơ sở".

### 5.5 Text Zalo theo cơ sở

`venue_settings.export_zone_order` của từng cơ sở quyết định thứ tự khu trong
bản text "Xuất text": MID9 `V, D, BAR, E, G`; Blank `VIP, B, S, A, DUNG, N`.
Dòng "-BC (Bàn Chờ +n):" nằm ở khu **đầu tiên** của thứ tự đó. Nhãn khu: A/B/C
giữ "KHU A/B/C", BAR giữ "QUẦY BAR", khu khác là tên khu viết hoa ("KHU V",
"VIP", "BÀN ĐỨNG"). Bàn xếp theo mã so sánh tự nhiên (V2 trước V10), ghế bar
theo số ghế; không gắn "(sofa)". Dòng tiêu đề mang tên cơ sở.

Cơ sở 1 không có khoá này nên giữ nguyên mẫu 21Gam (thứ tự bàn cố định, sofa,
"21Gam") — không đổi một dòng text nào.

## 6. Thứ tự làm

1. Tái cấu trúc layout web cho nhiều cơ sở, cơ sở 1 giữ nguyên hình (có test
   hồi quy) — có thể merge và deploy riêng, không đổi gì với người dùng.
2. File dữ liệu sơ đồ + layout cơ sở 2 và 3, xem trên mock.
3. Script provisioning + bootstrap gắn user có sẵn + test MySQL.
4. Deploy nhiều cơ sở (systemd template, nginx, auto-deploy, docs).
5. Chạy trên VPS: DNS, certbot, provisioning, tài khoản, nghiệm thu từng
   subdomain.

## 7. Quyết định của người dùng (12/12/2026)

1. **Tên cơ sở:** cơ sở 2 là **MID9**, cơ sở 3 là **Blank** (đúng như trên sơ đồ).
2. **Subdomain:** `mid9.gam21ofhanoi.com` và `blank.gam21ofhanoi.com` (tên miền
   không phân biệt hoa thường; người dùng viết `Blank`, cấu hình dùng chữ thường).
3. **Sức chứa:** chỗ ngồi ở quầy bar = 1, mọi bàn khác = 4. Sức chứa không quan
   trọng, sửa sau được.
   - MID9: B1–B10 trước quầy BAR là **ghế bar** (`BAR_SEAT`, sức chứa 1).
     *(Claude suy ra từ "quầy bar là 1".)*
   - Blank: không có quầy bar; B1, B2, A1, VIP, Bàn Đứng, S*, N* đều là bàn,
     sức chứa 4.
4. **Hướng sơ đồ:** **xoay dọc** cả hai sơ đồ (khung dọc kiểu 374×732 như cơ sở
   1), đọc từ trên xuống trên điện thoại. Vị trí tương đối giữa các bàn giữ như
   ảnh sau khi xoay.

## 8. Để người làm tự quyết

Tên file/thư mục cụ thể, cách sinh toạ độ từ ảnh, cấu trúc file dữ liệu sơ
đồ, chi tiết thay đổi script deploy — miễn giữ các ràng buộc ở mục 2 và 5.
