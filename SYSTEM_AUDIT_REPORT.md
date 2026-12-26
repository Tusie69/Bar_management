# Báo cáo kiểm tra toàn hệ thống 21GAM

Ngày 26/12/2026 · nhánh `feat/tong-kho` tại `6a78d2f` · Chỉ kiểm tra, **không sửa code**, không commit, không push.

> **Cập nhật 26/12/2026:** P1-01, P1-02, P2-03 và P2-04 đã sửa. Báo cáo kiểm bản `6a78d2f`, **trước khi gộp đợt 3** (Thu ngân, Kế toán, Kho). Đợt 3 đã thêm hủy bill đã thu và hoàn tiền, nên P1-03 và các mục về thu ngân, kho cần kiểm lại trên bản mới.

## Tóm tắt

| Mức | Số lượng | Nội dung chính |
|---|---:|---|
| P0 | 0 | Không thấy lỗi mất hoặc sai dữ liệu trong các luồng đã thử |
| P1 | 3 | Sơ đồ Lễ tân báo mọi bàn trống khi mất mạng; Lịch bàn để trống bàn đang có booking; chưa có cách hủy khoản đã thu |
| P2 | 9 | Nút bị cắt hoặc chồng chữ, màn chưa nối, nhật ký xuất SĐT bị nhiễu, tải lại dư, mở app chậm |
| P3 | 11 | Mã lỗi 500 sai chỗ, câu chữ, truy cập bằng bàn phím, bảo trì |

Ngoài ra có 5 câu cần bạn xác nhận về nghiệp vụ (mục 3.5).

**Nên sửa trước: P1-01.** Chỉ cần một lần gọi máy chủ hỏng, sơ đồ của Lễ tân báo 22/22 bàn trống trong 15 giây mà không có cảnh báo.

Phần nghiệp vụ lõi chạy tốt: chống đặt trùng, thao tác đồng thời, ngày kinh doanh 17:00–05:00, tính tiền và thu tiền mặt đều đúng trong các ca đã thử.

---

## 1. Tổng quan hệ thống và phạm vi

- **Web** (`web/`): React 19, Vite 8, TanStack Query, Zustand, Tailwind 4.
- **API** (`api/`): Express 5, mysql2. Khoảng 162 khai báo route trong các nhóm: đăng nhập, tài khoản, booking, bàn, lượt khách, bàn chờ, gọi món, pha chế, hóa đơn, kho, báo cáo, khách hàng, nhật ký, cấu hình.
- **DB**: MySQL 9.7.2, migration 0001–0088.
- **Cập nhật trực tiếp**: SSE `/tables/stream`, kèm tải lại mỗi 15 giây.

| Vai | Màn đã mở |
|---|---|
| Lễ tân | `/floor`, `/guests`, `/shareholders`, `/cancel-payment` |
| Admin (khu vận hành) | `/home`, `/floor`, `/overview`, `/reservations`, `/waitlist`, `/guests`, `/shareholders`, `/reports`, `/settings`, `/payment`, `/cancel-payment` |
| Chủ quán | `/admin/` overview, reports, reconciliation, inventory, customers, visits, accounts, staff, settings, audit, incidents |
| Phục vụ | `/phucvu`, chi tiết bàn, gọi món |
| Bar, Bếp | `/chebien` |
| Thu ngân | `/payment`, chi tiết phiên, chọn phương thức, tiền mặt, thành công |
| Thủ kho, CSKH | `/kho`; `/floor`, `/reservations`, `/guests` |

Trình duyệt chỉ chạy dữ liệu quán 21GAM. MID9 và Blank chỉ được kiểm qua bộ test tích hợp.

## 2. Môi trường, công cụ, kết quả test

- MySQL riêng trong Docker, DB `gam21_audit_dev`, xóa sau khi xong. Không đụng DB `21gam-mysql` đang có.
- API ở cổng 3900, bản web production ở cổng 5900, đồng hồ giả lập bắt đầu 21:30 ngày 26/12.
- Kịch bản đông khách: 26 lượt đang ngồi, 17 booking, 6 nhóm chờ, 53 đơn món.
- Công cụ: Playwright (Chromium), axe-core. Máy có Node 25.8; dự án yêu cầu Node 24.

| Kiểm tra | Kết quả |
|---|---|
| Kiểu dữ liệu API và web (`tsc`) | Đạt |
| Lint API | Đạt |
| Lint web | Không lỗi, khoảng 47 cảnh báo |
| `prettier --check` web | **Không đạt**, 615 file. Chưa rõ nguyên nhân, có thể do kiểu xuống dòng trên Windows |
| Test API kèm MySQL | 2.130 đạt, 1 hỏng do quá 20 giây, 14 bỏ qua. Chạy riêng file hỏng: 54/54 đạt |
| Test web, chạy cả bộ khi máy đang nặng | 19 test hỏng trong 6 file |
| Sáu file đó, giới hạn 30 giây thay vì 5 giây | **227/227 đạt** |
| Build production | Đạt, 7,2 giây, có cảnh báo gói lớn hơn 500 kB |

Tôi chưa có lượt nào chạy trọn bộ test web mà xanh hết với cấu hình mặc định (xem P3-09).

### Luồng đã chạy trên giao diện và đối chiếu DB

| Luồng | Kết quả |
|---|---|
| Lễ tân tạo booking bàn A6, tải lại trang | Đúng, dữ liệu còn nguyên |
| Sửa số khách | Đúng, `version` tăng |
| Khách đã đến → Nhả bàn | Đúng, lượt khách đóng với lý do `GUEST_LEFT` |
| Walk-in vào bàn trống | Đúng |
| Hủy booking có lý do | Đúng, bàn về trống |
| Phục vụ gọi món | Đúng, đơn lưu và tổng tiền bàn tăng |
| Bar bấm Tiếp nhận | Đúng, phiếu sang cột kế tiếp |
| Thu ngân xuất hóa đơn, thu tiền mặt | Đúng: 95.000 + VAT 9.500 → làm tròn 105.000đ; hóa đơn `PAID`, bàn về trống |

### Quy tắc và thao tác đồng thời, thử qua API

| Ca thử | Kết quả |
|---|---|
| 12 người cùng đặt bàn A5 | 1 thành công, 11 bị từ chối |
| 9 walk-in cùng vào A6 | 1 thành công, 8 bị từ chối |
| Đặt chéo cụm A1+A2 và A2+A1 | 1 thành công, 11 bị từ chối, không khóa chết |
| Check-in cùng lúc với hủy; đổi bàn cùng lúc với đóng lượt | Đúng một bên thắng |
| Bấm đúp cùng khóa chống trùng | Chỉ tạo một booking |
| Bàn sơ cua A10, trộn bàn với ghế bar, giờ ngoài 19:00–01:00 | Bị từ chối đúng |
| Booking 01:00 sáng | Vẫn thuộc ngày kinh doanh hôm trước |
| Qua 05:00 | Lượt không còn nợ tự đóng; lượt chưa thu tiền được giữ lại, đúng tài liệu |

---

## 3. Danh sách vấn đề

Trạng thái: **[Xác nhận]** đã tái hiện · **[Từ code]** thấy trong code, chưa bấm thử · **[Đề xuất]** cải tiến. Ảnh nằm trong `docs/audit-2026-12-26/`.

### 3.1. P0

Không có.

### 3.2. P1

#### P1-01 · Mất mạng hoặc tải chậm: sơ đồ Lễ tân báo mọi bàn trống [Xác nhận]

> **Đã sửa 26/12/2026.** Sơ đồ giữ số liệu gần nhất kèm dải "Mất kết nối · số liệu lúc HH:mm"; chưa có số liệu thì báo lỗi kèm nút Thử lại. Ảnh: `P1-01-sau-khi-sua.png`.

- **Màn:** `/floor` trên điện thoại (Lễ tân, CSKH, Admin). Lễ tân dùng máy tính cũng dùng khung này.
- **Code:** [use-floor-model.ts:11](web/src/features/floor/use-floor-model.ts:11), [map.tsx:522](web/src/features/mobile/map.tsx:522), [use-data.ts:182](web/src/hooks/use-data.ts:182)
- **Tái hiện:** Mở sơ đồ khi đang có khách → làm hỏng một lần gọi `GET /tables` (hoặc tắt mạng) → chờ nhịp tải kế tiếp.
- **Mong đợi:** Giữ dữ liệu cũ kèm cảnh báo "chưa cập nhật", hoặc báo lỗi.
- **Thực tế:**
  - Hỏng đúng 1 lần gọi: 22/22 bàn thành "Trống" trong **15,1 giây**.
  - Mất mạng: cứ báo trống, không có dấu hiệu nào.
  - Lúc mới mở app mà mạng chậm cũng bị.
  - Chạm B7 đang có 5 khách: "Bàn đang trống lúc này", kèm nút Walk-in và Đặt bàn.
- **Bằng chứng:** `P1-01-le-tan-mat-mang-moi-ban-trong.png`, `P1-01-cham-ban-co-khach-bao-trong.png`, `P1-01-luc-vua-mo-app.png`. Màn Phục vụ báo lỗi đúng: `P1-01-doi-chieu-man-phuc-vu-bao-loi-dung.png`.
- **Nguyên nhân đã xác nhận:** Khi có lỗi, dữ liệu bàn bị bỏ. Màn điện thoại vẫn vẽ sơ đồ vì chỉ xét danh mục bàn, không xét `error` hay `loading`. Bàn không có trạng thái được vẽ là "Trống".
- **Vì sao không phải P0:** Khi mở form Walk-in cho B7, form báo "B7 không còn trống", và máy chủ từ chối walk-in vào bàn có khách. Rủi ro là Lễ tân trả lời nhầm khách.
- **Cách sửa:** Khi lỗi, giữ dữ liệu gần nhất và hiện dải "Mất kết nối, số liệu lúc HH:mm". Khi chưa có dữ liệu, hiện khung chờ hoặc lỗi kèm nút Thử lại. Bàn không rõ trạng thái không được hiện là "Trống".
- **Rủi ro khi sửa:** `useFloorModel` dùng chung nhiều màn. Không được giữ dữ liệu của ngày khác khi đổi ngày.
- **Test sau khi sửa:** hỏng 1 nhịp, mất mạng 1 phút, mở app khi mạng chậm, đổi ngày; `floor-canvas.test.ts`, `multi-venue-render.test.ts`.

#### P1-02 · "Lịch bàn" để trống các bàn đang có booking [Xác nhận]

> **Đã sửa 26/12/2026 bằng cách ẩn.** Bản nối máy chủ không còn Lịch bàn, tab Thời gian (máy tính và điện thoại), "Lịch sử tối nay" trong chi tiết bàn và "Nhật ký booking". Khi có API lịch sử thì bật lại trong `web/src/services/connected.ts`.

- **Màn:** `/reservations` → Lịch bàn (Admin, máy tính).
- **Code:** [reservations-page.tsx:525](web/src/features/reservations/reservations-page.tsx:525), [http-api.ts:796](web/src/services/http/http-api.ts:796)
- **Tái hiện:** Có booking ở A0 lúc 21:00, A1 lúc 20:45 → mở Lịch bàn.
- **Mong đợi:** Thấy booking trên hàng A0, A1; hoặc báo chưa hỗ trợ.
- **Thực tế:** Hàng của các bàn đều trống, chỉ booking chưa xếp bàn hiện ra. Danh sách và sơ đồ lại hiện đủ. Người xem dễ kết luận bàn còn trống cả tối.
- **Bằng chứng:** `P1-02-lich-ban-trong.png`
- **Nguyên nhân đã xác nhận:** Chức năng lấy lịch sử dùng bàn chưa nối máy chủ nên luôn trả lỗi. Trang bỏ qua lỗi và vẽ bảng rỗng.
- **Cách sửa:** Trước mắt ẩn chế độ này hoặc báo chưa hỗ trợ. Về sau vẽ từ danh sách booking đã có, hoặc làm API lịch sử.
- **Rủi ro khi sửa:** Thấp nếu ẩn. Nếu vẽ từ booking, cần thêm walk-in và các lần đổi bàn.
- **Test sau khi sửa:** `timeline-rows.test.ts`; đối chiếu sơ đồ, danh sách, lịch và DB.

#### P1-03 · Không có cách hủy một khoản đã thu nhầm [Xác nhận trên màn Lễ tân/Admin; phần Thu ngân: Từ code]

> **Cập nhật 26/12/2026:** đã ẩn menu Duyệt huỷ thanh toán, nút Gửi yêu cầu huỷ và lời nhắn "Bấm nhầm?" của luồng cũ chưa nối. Đợt 3 có chức năng huỷ bill ở Sổ thu ngân → Bill đã thu, mặc định tắt theo quán; chưa kiểm lại chức năng này.

- **Màn:** `/cancel-payment`; lời nhắn "Bấm nhầm? Thu ngân chỉ gửi yêu cầu huỷ…" sau khi thu tiền.
- **Code:** [http-payment.ts:443](web/src/services/payment/http-payment.ts:443) đến dòng 451, [bill.route.ts:346](api/src/modules/bills/bill.route.ts:346) trả 501
- **Tái hiện:** Đăng nhập Lễ tân → mở Huỷ thanh toán.
- **Mong đợi:** Thấy hóa đơn đã thu và hủy được, có lý do; hoặc chưa hiện chức năng.
- **Thực tế:** Menu vẫn có, trang ghi "Tự làm mới 5s" nhưng luôn báo "chưa được kết nối máy chủ". Yêu cầu hủy, duyệt hủy, danh sách đã thu và nhật ký đều chưa làm.
- **Bằng chứng:** `P2-huy-thanh-toan-chua-noi.png`
- **Nguyên nhân đã xác nhận:** Phần này đang chờ quyết định HU-43 của quán.
- **Cách sửa:** Trước mắt ẩn menu và lời nhắn, thống nhất cách xử lý thủ công. Sau khi chốt HU-43 thì làm API.
- **Rủi ro khi sửa:** Cao khi làm thật, vì đụng doanh thu, đối soát và trạng thái bàn.
- **Test sau khi sửa:** `payment-cancel.test.tsx`; đối soát trước và sau khi hủy; hủy hai lần cùng lúc.

### 3.3. P2

#### P2-01 · Nút Nguồn trong form đặt bàn trên máy tính bị chồng chữ [Xác nhận]

> **Đã sửa 26/12/2026.** Chia cột theo bề rộng khung form. Đo ở 360, 768, 900, 1024, 1366 và 1920px: chữ rộng tối đa 44px trong nút từ 70px. Ảnh: `P2-01-sau-khi-sua.png`. Chưa thử MID9 và Blank.

- **Màn / code:** `/floor` → Tạo đặt bàn · [quick-form.tsx:826](web/src/features/floor/quick-form.tsx:826)
- **Tái hiện:** Mở form ở 1024, 1366 hoặc 1920px.
- **Mong đợi / thực tế:** Đọc được bốn nút / nút rộng 22px chứa chữ 29–40px; ở 1920px là 30px. "Hotline", "Social", "Cổ đông", "Nhân sự" đè nhau.
- **Bằng chứng:** `P2-nut-nguon-chong-chu.png`. Điện thoại 360–430px không bị (412px chỉ sát mép 2px).
- **Nguyên nhân đã xác nhận:** Quy tắc hai cột tính theo bề rộng màn hình, trong khi form chỉ là khung hẹp bên phải.
- **Cách sửa / rủi ro:** Xếp theo bề rộng khung form / thấp, form dài hơn một hàng.
- **Test:** Chụp form ở 5 kích thước, thử cả quán MID9 và Blank.

#### P2-02 · Nút "Tạo đặt bàn" bị cắt trên máy tính bảng [Xác nhận]

> **Đã sửa 26/12/2026.** Dưới 1024px nút chỉ còn dấu +, tên nút vẫn đọc được bằng trình đọc màn hình. Mép phải 752/768px. Ảnh: `P2-02-sau-khi-sua.png`.

- **Màn / code:** `/floor` ở 768px · [floor-toolbar.tsx:265](web/src/features/floor/floor-toolbar.tsx:265)
- **Tái hiện:** Đăng nhập Admin, mở màn 768×1024.
- **Mong đợi / thực tế:** Thấy cả nút / nút kéo tới 822px, bị cắt 54px và chỉ còn "+ Tạo đ".
- **Bằng chứng:** `P2-tablet-768-nut-bi-cat.png`
- **Nguyên nhân đã xác nhận:** Thanh công cụ không co lại hay xuống dòng. Từ 1024px thì vừa.
- **Cách sửa / rủi ro:** Rút gọn thành nút biểu tượng hoặc cho xuống dòng / thấp.
- **Test:** Đo mép phải của nút từ 768 đến 1024px.

#### P2-03 · Menu dẫn tới màn chưa có chức năng [Xác nhận]

> **Đã sửa 26/12/2026.** Báo cáo trong menu mở thẳng `/admin/reports`. Tab Thời gian đã ẩn.
- **Màn / code:** Tab "Thời gian" ở `/floor` ([floor-timeline.tsx:68](web/src/features/floor/floor-timeline.tsx:68)); `/reports` ([reports-page.tsx:21](web/src/features/reports/reports-page.tsx:21))
- **Tái hiện:** Bấm tab Thời gian; bấm Báo cáo trong menu Admin.
- **Mong đợi / thực tế:** Có nội dung / chỉ có "Chưa hỗ trợ…, backend v1". Trong khi `/admin/reports` đã có báo cáo thật.
- **Bằng chứng:** `P2-tab-thoi-gian-chua-ho-tro.png`
- **Nguyên nhân đã xác nhận:** Màn cũ chưa nối API nhưng chưa gỡ khỏi menu.
- **Cách sửa / rủi ro:** Ẩn tab, chuyển Báo cáo sang `/admin/reports` / thấp, cần giữ đúng quyền.
- **Test:** `app.test.ts`, `work-areas.test.ts`.

#### P2-04 · Máy tính: sơ đồ báo lỗi nhưng số liệu vẫn ghi "Trống 41" [Xác nhận]

> **Đã sửa 26/12/2026.** Sửa cùng P1-01.
- **Màn / code:** `/floor` máy tính · [floor-page.tsx:473](web/src/features/floor/floor-page.tsx:473), [shell.tsx:244](web/src/app/shell.tsx:244)
- **Tái hiện:** Làm `GET /tables` trả lỗi 500.
- **Mong đợi / thực tế:** Ẩn số liệu, có nút Thử lại / giữa màn báo lỗi, phía trên vẫn ghi "Trống 41 · Đã tới 0" và "Đã kết nối API". Không có nút Thử lại.
- **Bằng chứng:** `P2-may-tinh-loi-van-dem-41-trong.png`
- **Nguyên nhân đã xác nhận:** Bảng đếm coi bàn không có trạng thái là trống; nhãn kết nối là chữ cố định.
- **Cách sửa / rủi ro:** Sửa cùng P1-01 / thấp.
- **Test:** Như P1-01, chạy ở 1366px.

#### P2-05 · Nhật ký "xuất SĐT" đầy dòng do máy tự tải [Xác nhận]

> **Đã sửa 26/12/2026.** Bản tải sẵn không kèm SĐT và không ghi nhật ký. Chỉ khi bấm Xuất mới lấy số và ghi, mỗi booking một dòng như cũ để tra theo booking. Còn lại: booking chưa có bàn không in ra text nhưng vẫn được ghi (thử: 17 dòng cho 12 số in ra).

- **Màn / code:** Nhật ký thao tác · [booking-export.ts:1096](api/src/modules/bookings/booking-export.ts:1096), [use-data.ts:263](web/src/hooks/use-data.ts:263)
- **Tái hiện:** Lễ tân nhả một bàn, không bấm Xuất text. Đếm dòng `CUSTOMER_PHONE_EXPORT`.
- **Mong đợi / thực tế:** Chỉ ghi khi có người xuất / một lần nhả bàn thêm **32 dòng**. Sau buổi thử có 1.497 dòng loại này, trong khi loại nhiều thứ hai chỉ 181.
- **Nguyên nhân đã xác nhận:** Text được tải sẵn và tải lại sau mỗi thao tác. Mỗi lần tải ghi một dòng cho từng booking có SĐT.
- **Ảnh hưởng:** Không còn phân biệt được ai thật sự xuất SĐT.
- **Cách sửa / rủi ro:** Giữ việc tải sẵn như đã chốt 15/12, chỉ ghi nhật ký khi bấm Xuất hoặc Sao chép, mỗi lần một dòng / trung bình, vì số điện thoại vẫn được gửi về máy trước khi bấm.
- **Test:** `tu50-tu51-export.mjs`, test nhật ký của REC-BUG-008.

#### P2-06 · Một thao tác kéo theo 15 lời gọi máy chủ [Xác nhận]

> **Đã sửa 26/12/2026.** Mở một bàn Walk-in còn 7 lời gọi tải lại (trước 15), không còn text xuất. Máy vừa thao tác bỏ qua tín hiệu của chính mình nhờ `X-Change-Seq`; thay đổi của máy khác ngay sau đó vẫn hiện trong dưới 1 giây. Thao tác không gửi mã chống trùng vẫn làm mới hai lần. Chưa thu hẹp theo từng nhóm dữ liệu vì dễ sót màn.

- **Màn / code:** Mọi màn dùng chung · [use-action.ts:183](web/src/hooks/use-action.ts:183), [use-data.ts:553](web/src/hooks/use-data.ts:553)
- **Tái hiện:** Mở một bàn Walk-in trên máy Lễ tân, đếm lời gọi trong 2,5 giây.
- **Mong đợi / thực tế:** Chỉ tải lại phần thay đổi / 15 lời gọi, gồm 4 lần xuất text (truy vấn nặng nhất) và 2 lần mỗi loại bàn, booking, bàn chờ, cấu hình.
- **Nguyên nhân đã xác nhận:** Sau mỗi thao tác, mọi dữ liệu bị làm mới. Tín hiệu trực tiếp về ngay sau đó lại làm mới lần nữa.
- **Cách sửa / rủi ro:** Chỉ làm mới nhóm liên quan, gộp tín hiệu trong 300–500ms / trung bình, dễ sót màn cần cập nhật.
- **Test:** Hai máy cùng thao tác; `reception-guest-count-3-letan.mjs`; đếm lại lời gọi.

#### P2-07 · Màn Kho liên tục bị từ chối kết nối trực tiếp [Xác nhận]

> **Đã sửa ở đợt 3** (không thuộc lần sửa này). Vai không có quyền xem bàn không còn mở kênh.

- **Màn / code:** `/kho` · [table.route.ts:339](api/src/modules/tables/table.route.ts:339), [floor-stream.ts:118](web/src/services/http/floor-stream.ts:118)
- **Tái hiện:** Đăng nhập Thủ kho, để yên 32 giây.
- **Mong đợi / thực tế:** Không gọi kênh không có quyền / 5 lần lỗi 403, vẫn thử tiếp với khoảng chờ tăng dần.
- **Nguyên nhân đã xác nhận:** Mọi vai đều mở kênh bàn; quyền Thủ kho không nằm trong danh sách.
- **Cách sửa / rủi ro:** Chỉ mở kênh khi có quyền / kênh này cũng báo "phiên đã hết", cần giữ cách báo khác cho Kho.
- **Test:** Đăng nhập Thủ kho ở máy thứ hai, xem máy đầu có thoát đúng không.

#### P2-08 · "Sắp đến" ra bốn con số khác nhau [Xác nhận]

> **Đã sửa 26/12/2026.** Mọi màn dùng chung `isUpcoming`: đã đặt, chưa tới, chưa bị cảnh báo trễ, tính cả booking chưa có bàn. Đây là cách ba trong bốn màn đã tính; cần PO xác nhận (câu hỏi 1). Ở Tiếp đón, danh sách thẻ đổi tên thành "Sắp đến, đã có bàn" vì booking chưa có bàn nằm ở Cần xử lý.

- **Màn / code:** Tiếp đón ([home.tsx:111](web/src/features/mobile/home.tsx:111)), Danh sách ([list.tsx:30](web/src/features/mobile/list.tsx:30)), Tổng quan ([canonical-adapter.ts:231](web/src/services/http/canonical-adapter.ts:231)), Đặt bàn máy tính ([reservations-page.tsx:65](web/src/features/reservations/reservations-page.tsx:65))
- **Tái hiện:** So các màn cùng thời điểm 21:31–21:33.
- **Mong đợi / thực tế:** Cùng nhãn, cùng số / "Sắp đến 60'" là 3 ở Tiếp đón và 5 ở Tổng quan; "Sắp đến" là 4 trên điện thoại và 9 trên máy tính.
- **Bằng chứng:** `P2-sap-den-tiep-don-3.png`, `P2-sap-den-tong-quan-5.png`
- **Nguyên nhân đã xác nhận:** Bốn chỗ tính theo bốn quy tắc; điện thoại không tính booking chưa có bàn vào mục này.
- **Cách sửa / rủi ro:** Chốt một định nghĩa (câu hỏi 1) rồi dùng chung một hàm / thấp.
- **Test:** Một bộ dữ liệu, so số của cả bốn màn.

#### P2-09 · Mở app lần đầu chậm trên điện thoại yếu [Xác nhận bằng giả lập]

> **Sửa một phần 26/12/2026.** Tách khung và sơ đồ máy tính khỏi gói đầu: gói chính 598 → 100 kB, tổng tải ngay 555 → 400 kB (nén). Đo lại cùng điều kiện, cùng lúc: Phục vụ 7,9 → 7,1 giây (trung bình 3 lần); **Lễ tân không đổi, khoảng 9 giây**, chưa đạt mốc 5 giây. Giả thuyết máy chủ giả nằm trong gói là sai. Phần còn lại của Lễ tân gồm khoảng 1,5–2 giây vẽ sơ đồ và khoảng 14 tệp phông chữ.

- **Màn / code:** Mọi màn · `web/vite.config.ts`, [app.tsx](web/src/app/app.tsx)
- **Tái hiện:** Mạng 1,6 Mbps, trễ 150ms, CPU chậm 4 lần, chưa có bộ nhớ đệm.
- **Mong đợi / thực tế:** Thấy sơ đồ trong khoảng 5 giây (mốc tôi đề xuất) / Lễ tân **12,0 giây**, Phục vụ **8,9 giây**. Mạng nội bộ chỉ 1,5–1,8 giây.
- **Nguyên nhân:** Gói chính 585 kB. Giả thuyết: màn Lễ tân tải cả phần chung và máy chủ giả; cần đo bằng công cụ phân tích gói.
- **Cách sửa / rủi ro:** Tách máy chủ giả và màn ít dùng ra khỏi gói chính / trung bình, có thể chớp khung chờ khi chuyển màn.
- **Test:** Đo lại cùng điều kiện, chạy build và các luồng chính.

### 3.4. P3

| ID | Vấn đề, vị trí | Tái hiện → thực tế (mong đợi) | Nguyên nhân | Cách sửa · rủi ro | Test sau sửa |
|---|---|---|---|---|---|
| P3-01 [Xác nhận] | API trả 500 cho dữ liệu sai · [error-handler.ts](api/src/middleware/error-handler.ts) | Gửi JSON hỏng hoặc quá dung lượng → 500 (mong đợi 400, 413) | Không xử lý lỗi đọc dữ liệu gửi lên | Thêm nhánh cho hai lỗi · thấp | Test API cho JSON hỏng và quá lớn |
| P3-02 [Xác nhận] | Booking trên 500 khách trả 500 · [booking.route.ts:149](api/src/modules/bookings/booking.route.ts:149) | Gửi `partySize: 501` → 500 (400). Giao diện không gửi được, nhưng gõ 600 thì lưu 500 mà không báo. API cũng nhận `[4]` | Chỉ DB có giới hạn; ép kiểu quá dễ | Chặn ở API, báo trên form · thấp | Thử 500, 501, `[4]`, `true` |
| P3-03 [Xác nhận] | Thu ngân thấy "0đ · Chế độ mô phỏng" sau khi xuất hóa đơn · [bill-pane.tsx:177](web/src/features/payment/bill-pane.tsx:177) · `P3-thu-ngan-0d-che-do-mo-phong.png` | Bấm Xuất hóa đơn → hiện khoảng 0,1 giây, có lần hơn 1 giây (giữ số cũ hoặc khung chờ) | Danh sách món tạm rỗng khi tải lại | Hiện khung chờ, bỏ câu mô phỏng ở bản thật · thấp | `w3-cashier.test.tsx`, thử mạng chậm |
| P3-04 [Xác nhận] | Cài đặt ghi "Chỉ Chủ quán / Admin thay đổi được" nhưng Admin bị khóa · [settings-page.tsx:46](web/src/features/settings/settings-page.tsx:46) · `P3-cai-dat-admin-chi-xem.png` | Admin mở `/settings` → chỉ xem (câu chữ đúng quyền) | Quyền này chỉ dành cho Chủ quán | Sửa câu, bỏ mã quyền · không đáng kể | Mở bằng hai vai |
| P3-05 [Xác nhận] | Từ kỹ thuật và tiếng Anh lộ ra: `table_allocations`, "backend v1", `CUSTOMER_PHONE_EXPORT`, `UPCOMING`, "Guest name must contain…" ([waitlist.route.ts:65](api/src/modules/waitlist/waitlist.route.ts:65)) | Mở Lịch bàn, Nhật ký, Cài đặt → thấy các từ này (tiếng Việt dễ hiểu) | Chưa dịch | Thay câu chữ · thấp | Rà chữ trên các màn |
| P3-06 [Xác nhận] | Điện thoại: tiêu đề "Hàng đợi Bar" chỉ còn "H…"; ở 360px mất hẳn · `P3-tieu-de-hang-doi-bar-bi-cat.png` | Bar mở `/chebien` ở 360, 390px → chữ còn 1–31px (đọc được) | Nút "Hóa đơn quầy Bar" chiếm chỗ | Thu nút thành biểu tượng ở màn hẹp · thấp | Chụp 360, 390px |
| P3-07 [Xác nhận] | Tương phản và nhãn trợ năng: 17 chỗ chữ `#777168` trên nền `#f4f0e7` đạt 4,24 (cần 4,5); 4 nhãn sai ở `/cancel-payment` ([cancel-queue-panel.tsx:70](web/src/features/payment-cancel/cancel-queue-panel.tsx:70)) | Chạy axe → báo lỗi (không lỗi) | Màu chữ phụ hơi nhạt; dùng `aria-pressed` cho tab | Đậm màu nhẹ, bỏ thuộc tính sai · thấp, cần bạn duyệt màu | Chạy lại axe |
| P3-08 [Xác nhận] | Bàn phím: mở bảng chi tiết bàn nhưng con trỏ vẫn ở sơ đồ | Tab tới B7, Enter, bấm Tab 14 lần → ra ngoài bảng (vào trong bảng). Esc đóng và viền chọn đều tốt | Bảng không nhận tiêu điểm | Chuyển tiêu điểm vào bảng · trung bình trên điện thoại | `reception-search-keyboard.mjs`, `a11y.mjs` |
| P3-09 [Xác nhận] | Test web dễ hỏng khi máy bận | Chạy cả bộ → 19 test hỏng; nới giờ → đạt hết (ổn định) | Nhiều test mất 4,5–4,9 giây, giới hạn 5 giây | Tăng giới hạn hoặc tách test nặng · thấp | Chạy cả bộ 3 lần |
| P3-10 [Xác nhận] | Bản dev: chỉnh đồng hồ tới trước hơn 12 giờ thì mọi lần đăng nhập lỗi 500 · [auth.service.ts:195](api/src/auth/auth.service.ts:195) | Đặt đồng hồ sang hôm sau → đăng nhập 500 (vào được) | Hạn phiên dùng giờ thật, giờ tạo dùng giờ giả lập | Dùng cùng một nguồn giờ · thấp. Không ảnh hưởng bản thật | Đăng nhập khi đồng hồ +24 giờ |
| P3-11 [Đề xuất] | File quá lớn: `mock/server.ts` 6.471 dòng, `floor-canvas.tsx` 3.742, `floor-visual-rules.ts` 2.870, `booking.repository.ts` 2.771 | Đếm dòng | Tích lũy qua nhiều đợt | Tách dần khi có việc chạm tới · trung bình | Test hiện có của từng file |

### 3.5. Cần bạn xác nhận (chưa tính là lỗi)

1. **"Sắp đến" gồm những ai?** Có tính booking chưa có bàn không, và trong 60 phút hay cả tối?
2. **Hóa đơn thu nhầm xử lý thế nào khi chưa có HU-43?** Ai được quyền, ghi lại ở đâu?
3. **Bàn còn nợ qua 05:00:** hệ thống giữ bàn. Hôm sau vẫn đặt được bàn đó, nhưng khách không nhận bàn được cho tới khi thu xong. Như vậy có đúng ý không, hay cần cảnh báo lúc đặt?
4. **Thứ tự phiên:** phiên 1 dời được tới 23:45 dù phiên 2 lúc 23:30. Có cần chặn không?
5. **API đánh dấu "không tới":** nút trên giao diện đã được bỏ theo quyết định cũ, nhưng API còn nhận, kể cả trước giờ hẹn. Có gỡ không?

---

## 4. Dữ liệu cố định và chức năng chưa nối hết

| Chức năng | Tình trạng | Nơi |
|---|---|---|
| Hủy thanh toán, duyệt hủy, nhật ký thanh toán | Chưa nối (P1-03) | `http-payment.ts:443-451` |
| Lịch sử dùng bàn, Lịch bàn, tab Thời gian | Chưa nối (P1-02, P2-03) | `http-api.ts:796` |
| `/reports` | Chưa nối; `/admin/reports` đã chạy | `reports-page.tsx:21` |
| Ghi nợ, Thẻ, Tách bill, Giảm giá, Voucher, Hóa đơn điện tử | Khóa, ghi "Đang phát triển" | `pay-actions.tsx:201` |
| Kiểm tra chuyển khoản | Khóa, ghi "Đang phát triển" | `pay-actions.tsx:582` |
| In hóa đơn, biên nhận | Mô phỏng, chưa nối máy in thật; có ghi rõ | `pay-actions.tsx:800`, `payment-page.tsx:1156` |
| Phí phục vụ, phụ thu | Luôn 0đ, ghi "Đang phát triển" | `bill-pane.tsx:228`, `:896` |
| Kho | Chưa trừ hàng đã bán; có ghi rõ | `/admin/inventory` |
| "Đã kết nối API" | Chữ cố định, không phản ánh kết nối thật | `shell.tsx:244` |
| "Đồng bộ mô phỏng giữa các máy" | Câu của bản mô phỏng nằm trong code dùng chung; chưa thấy hiện khi thử | `use-data.ts:558` |

Không thấy màn vận hành nào lấy số giả thay cho số thật trong bản nối máy chủ.

## 5. Giao diện và responsive theo màn

Đã mở 34 màn theo vai ở đủ 5 kích thước (170 ảnh). **Không màn nào tràn ngang cả trang.** Đợt chụp đầu có vài màn còn đang tải, nên tôi chụp lại các màn chính sau khi dữ liệu lên.

| Màn | Điện thoại 360/390 | Máy tính bảng 768 | Máy tính 1366/1920 |
|---|---|---|---|
| Sơ đồ Lễ tân | Rõ, thao tác gần; **P1-01** | Tốt | Giữ khung điện thoại, đúng quyết định 15/12 |
| Sơ đồ Admin | Tốt; nút "Bàn chờ" nằm sát, bị B21 che một phần | **P2-02** | **P2-01**, P2-04; sơ đồ nhỏ, chữ trong ô khó đọc ở 1366 |
| Đặt bàn | Tốt; tìm không dấu chạy đúng, có trạng thái trống | Tốt | Tốt; **P1-02** ở Lịch bàn |
| Bàn chờ, Khách, Cổ đông | Tốt | Tốt | Tốt |
| Form đặt bàn | Tốt, gọn | Chưa mở form | **P2-01** |
| Phục vụ, gọi món | Tốt, nút lớn, có bước xác nhận gửi | Tốt | Tốt |
| Bar, Bếp | P3-06 | Tốt | Tốt |
| Thu ngân | Tốt; ghế bar trên sơ đồ chỉ 12px, nhưng có danh sách phiên để chọn thay | Tốt | Tốt; phải chạm hai lần để mở phiên, có nhắc |
| Kho | Tốt; mới thử khi kho rỗng | Tốt | Tốt |
| Quản trị | Tốt; mã khách bị cắt đuôi ở Khách hàng | Tốt | Tốt |

- **Tính nhất quán:** màu trạng thái giống nhau giữa sơ đồ và danh sách. Cách viết "hoá đơn/hóa đơn", "huỷ/hủy" còn lẫn lộn.
- **Phản hồi thao tác:** tạo, sửa, hủy, thu tiền đều có thông báo; việc nguy hiểm có bước hỏi lại.

## 6. Hiệu năng

Số đo trên máy phát triển, đang chạy nhiều chương trình khác. Dùng để so sánh, không phải cam kết cho máy thật.

**Tải trang, mạng nội bộ:** dữ liệu hiện sau 1,5–1,8 giây, tải 840–960 kB, bố cục gần như không giật (CLS tối đa 0,018). Điện thoại yếu: xem P2-09.

| API (13 lần/loại) | Trung vị | Chậm nhất | Dung lượng |
|---|---:|---:|---:|
| `/bookings/export` | 133 ms | 159 ms | 1,9 kB |
| `/tables` | 112 ms | 192 ms | 71 kB |
| `/tables/service` | 68 ms | 91 ms | 22,5 kB |
| `/reports/reconciliation` | 60 ms | 67 ms | 4,2 kB |
| `/bookings` | 29 ms | 36 ms | 9,4 kB |

- **Đồng thời:** 40 lời gọi `/tables` cùng lúc: chậm nhất 828 ms, không lỗi.
- **Khách hàng:** với 5.000 khách, danh sách vẫn mất 129–311 ms vì giới hạn 60 người; trang có ghi rõ. Nút lọc "Tất cả 60" vì vậy không phải tổng số khách.
- **N+1:** số câu SQL mỗi lời gọi từ 8 đến 29. Chưa thấy N+1, nhưng tôi chưa thử tăng số booking để khẳng định.
- **Điểm nghẽn chính:** tải lại dư (P2-06), gói web lớn (P2-09), `/tables` 71 kB mỗi 15 giây trên mỗi máy.
- **Chuyển trang:** các menu dùng chuyển trang trong app. Tôi chưa đo riêng số lần vẽ lại của từng thành phần.

## 7. Chưa kiểm tra được

| Phần | Lý do |
|---|---|
| Lighthouse | Chưa cài trên máy; dùng số đo từ Playwright thay thế |
| Điện thoại thật, Safari/iOS | Chỉ có Chromium giả lập |
| MID9 và Blank trên giao diện | Chỉ kiểm qua test tích hợp |
| Đổi bàn, ghép và tách bàn, nhận khách từ Bàn chờ **trên giao diện** | Đã kiểm qua API; trên giao diện mới mở tới bước chọn bàn |
| Phiếu Kho nhập, đếm, xuất | Dữ liệu thử không có mặt hàng; chỉ có test tự động |
| Chuyển khoản QR, máy in, Google Sheet, gửi Zalo | Chưa có tài khoản hoặc thiết bị; không gửi dữ liệu ra ngoài |
| Tạo tài khoản, đổi quyền, lưu cấu hình trên giao diện | Chỉ mở xem |
| Duyệt hủy món bằng vai có quyền | Mới thử vai không có quyền: bị chặn đúng |
| `manual-no-show.mysql.test.ts`, các script trong `web/e2e` | Cần DB hoặc cách khởi chạy riêng |
| Máy chủ thật, sao lưu, nhiều ca liên tiếp | Ngoài môi trường cô lập |

## 8. Kế hoạch sửa đề xuất

| Đợt | Việc | Lý do |
|---|---|---|
| 1 | **P1-01** cùng P2-04 | Cùng nguyên nhân, ảnh hưởng trực tiếp Lễ tân trong giờ đông |
| 2 | **P1-02** và P2-03: ẩn các phần chưa nối. **P1-03**: ẩn menu, chốt cách xử lý thủ công | Ngừng đưa thông tin sai, rủi ro thấp |
| 3 | P2-01, P2-02, P3-06, P3-04, P3-03 | Lỗi hiển thị nhỏ, sửa gọn trong một đợt |
| 4 | P2-05, P2-06, P2-07 | Cùng liên quan tải lại và kênh trực tiếp, cần test nhiều máy |
| 5 | P2-08 sau khi bạn trả lời câu 1; P2-09 | Cần chốt định nghĩa và đo kỹ |
| 6 | Các P3 còn lại | Không gấp |
| Riêng | Hủy thanh toán thật (HU-43) | Chờ quyết định, cần thiết kế và test riêng |

Sau mỗi đợt: chạy lại `tsc`, lint, test web và API, rồi chạy lại các luồng ở mục 2.
