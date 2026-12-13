# Chỉnh bộ thao tác trên sơ đồ bàn (14/12/2026)

Tiếp nối `2026-12-13-floor-quick-gestures-design.md`. Phần nào không nhắc ở đây giữ như bản 13/12.

## Mục đích

1. Lễ tân check-in nhầm bàn (chạm đúp nhầm, bấm nhầm trong cửa sổ bàn) sửa được bằng một cử chỉ:
   **chạm đúp bàn đang có khách (xanh lá) để hủy check-in**, đưa bàn về "Đã đặt" (xanh dương).
   Không phải hủy booking, không phải trả bàn.
2. Bộ thao tác nhất quán hơn và ít bấm nhầm hơn: thả bàn thì biết trước sẽ xảy ra gì, thông báo
   Hoàn tác không chồng nhau, chú giải sẵn có giải thích luôn các thao tác.

Chạm đúp trở thành một quy tắc dễ nhớ: **chuyển trạng thái tới / lui** — Đã đặt → Đang có khách
(check-in), Đang có khách → Đã đặt (hủy check-in).

## Không làm (người dùng đã quyết)

- Không đổi chạm đúp bàn trống: vẫn bật chế độ Ghép bàn (trước ca, Lễ tân chọn nhiều bàn thành cụm
  bằng cách này tiện hơn kéo từng bàn).
- Không tách vùng hủy ra dải riêng: vẫn là khung danh sách khách quầy bar (vùng rộng, dễ kéo vào).
- Không thêm nút "?" mới: hướng dẫn thao tác đặt vào chú giải ⓘ đã có.
- Không hỏi xác nhận cho hủy check-in và trả bàn: chạy ngay, sửa bằng Hoàn tác.

## 1. Chạm đúp bàn đang có khách: hủy check-in

### Khi nào được

Tất cả phải đúng, máy chủ kiểm tra lại toàn bộ:

- Lượt khách đến từ booking (booking trạng thái `CHECKED_IN`, `reservations.visit_id` = lượt này).
  Walk-in: chạm đúp không làm gì (như hiện nay).
- Lượt khách chưa kết thúc.
- **Chưa gọi món**: lượt khách không có `sales_orders` nào (kể cả order đã hủy — đã có order là đã
  có món đi bếp/bar, không đảo được).
- **Chưa quá 15 phút** tính từ `reservations.checked_in_at`.
- Người dùng có quyền `visit.checkin`.
- Ngày làm việc của booking là ngày làm việc hiện tại (giống check-in).

Không được thì báo lý do bằng thông báo, sơ đồ giữ nguyên:
"Khách đã gọi món, không hủy check-in được.", "Đã check-in quá 15 phút, không hủy được.", lỗi máy chủ khác
hiện nguyên văn.

Trên web, `planDoubleTap` biết được hai điều kiện đầu và ngày; điều kiện món và 15 phút web chỉ kiểm tra
nếu sơ đồ đã có dữ liệu đó, còn lại để máy chủ trả lỗi. Bàn có khách walk-in vẫn mở cửa sổ bàn ngay (không
nhận chạm đúp).

### Máy chủ làm gì (API mới, một giao dịch)

`POST /visits/:id/undo-check-in` với `version` của lượt khách (khoá lạc quan). Chốt khi lập kế hoạch: bàn xanh lá trên sơ đồ chỉ mang id và phiên bản của lượt khách, không mang id booking.

1. Khoá booking, lượt khách, các phân bổ bàn `USAGE` đang mở của lượt khách.
2. Kiểm tra các điều kiện ở trên.
3. Đóng các phân bổ `USAGE` của lượt khách (lý do mới, ví dụ `CHECKIN_REVERTED`).
4. Tạo lại chỗ giữ `table_holds` trạng thái `ACTIVE` cho booking với phân bổ `HOLD` trên **đúng các bàn
   lượt khách đang ngồi lúc hủy** (có thể khác bàn lúc check-in nếu đã đổi/ghép bàn), giữ `group_id` và
   `session_no` hiện tại.
5. Booking: `status = 'BOOKED'`, `visit_id = NULL`, xoá `checked_in_at`, `checked_in_by_user_id`,
   `version + 1`.
6. Lượt khách bị bỏ: không còn tính là một lượt khách thật ở bất cứ đâu — số lượt khách trên bàn
   (`table_turn` / badge góc trên phải), báo cáo, lịch sử khách. Cách làm (xoá hẳn hay đánh dấu và lọc)
   để người làm quyết theo các bảng đang tham chiếu tới lượt khách.
7. Ghi `operation_log` hành động mới `RESERVATION_CHECKIN_REVERTED`, `is_undoable = 0` (Hoàn tác đi
   bằng check-in lại, không qua nút ↶).
8. Phát thay đổi sơ đồ như các thao tác khác để máy khác cập nhật.

Mục Bàn chờ đã đóng lúc check-in (`SEATED_OTHERWISE`) **không** mở lại.

Chốt thêm sau lượt đọc thử (quyết định của người viết, người dùng có thể đổi):

- **Số phiên của chỗ giữ khôi phục:** mỗi bàn giữ đúng `session_no` của phân bổ `USAGE` đang mở trên bàn
  đó (bàn thêm cho khách sau check-in có thể mang phiên khác). Cách này không bao giờ đụng khoá
  `uq_alloc_one_open_claim`; sơ đồ hiện đúng như lúc khách đang ngồi. Không đánh số lại.
- **Khung giờ chỗ giữ:** chép lại `planned_until` / chính sách của chỗ giữ cũ (đã `CONVERTED`) nếu có.
- **Chặn thêm:** lượt khách đã có hoá đơn (`bills`) hoặc thanh toán thì cũng không hủy được, dù chưa
  có order ("Bàn đã có hoá đơn, không hủy check-in được.").
- **Số khách:** booking giữ `party_size` của nó; số khách sửa trên lượt khách sau check-in không chép về.
- **Lượt khách bị bỏ:** vì lượt khách còn được tham chiếu từ nhiều bảng (thông báo nhân viên, nhật ký gọi
  khách, mục Bàn chờ đã đóng…), nghiêng về **đánh dấu và lọc** thay vì xoá hẳn; người làm chốt khi rà
  các tham chiếu.
- **Hoàn tác của hủy check-in** là check-in lại bình thường: tạo lượt khách mới, giờ check-in mới (mốc
  15 phút tính lại). Chấp nhận được vì điều kiện "chưa gọi món" vẫn giữ; không làm API khôi phục riêng.

### Web

- Chạm đúp bàn xanh lá hợp lệ: gọi API ngay. Thành công: `Đã hủy check-in <tên> · Hoàn tác` (6 giây).
  Hoàn tác = gọi check-in lại với phiên bản mới nhất của booking; thất bại thì báo lý do.
- Bàn đang chờ gửi check-in (5 giây sau chạm đúp check-in) vẫn không nhận chạm đúp, như hiện nay.

## 2. Chạm 1 lần: cùng độ trễ

`DOUBLE_TAP_MS` giảm từ 300 xuống **250 ms**. Mọi bàn nhận chạm đúp (trống, đã đặt, đang có khách từ
booking) chạm đầu chờ 250 ms rồi mới mở cửa sổ bàn; chạm lần hai trong hạn thì không mở mà làm chạm đúp.
Bàn không nhận chạm đúp mở ngay.

## 3. Thông báo Hoàn tác

- Mọi thông báo có Hoàn tác của sơ đồ hiện **6 giây**, trừ **trả bàn (kéo vào vùng hủy) 10 giây**.
  Check-in chạm đúp: chờ gửi vẫn 5 giây, thông báo vẫn bằng đúng thời gian chờ gửi.
- **Có thao tác mới thì thông báo Hoàn tác cũ tự ẩn.** Chỉ một thông báo Hoàn tác của sơ đồ được hiện
  cùng lúc. Lý do thêm: nút ↶ của máy chủ chỉ hoàn tác được thao tác mới nhất của máy, nên Hoàn tác trên
  thông báo cũ thường sẽ bị từ chối.
- Thông báo bị ẩn là check-in đang chờ gửi thì **gửi check-in ngay** lúc đó (thao tác mới coi như Lễ tân
  đã chấp nhận check-in kia).
- "Thao tác mới" = mọi thao tác chạy ngay trên sơ đồ: kéo thả, chạm đúp, thả vào vùng hủy. Thông báo lỗi
  hay thông báo thông tin không ẩn thông báo Hoàn tác.

## 4. Nhãn và màu khi kéo (làm kỹ, trải nghiệm là chính)

Hiện nhãn chỉ ghi `A3 → B5` và mọi bàn đích cùng một màu: Lễ tân không biết thả xuống sẽ đổi bàn, đổi
chỗ, ghép hay bị chặn.

### Nguyên tắc

- **Nhãn không bao giờ nói khác việc sẽ làm.** Nhãn và màu tính từ **đúng hàm quyết định** dùng lúc thả
  (`planTableDrop`, `dropTargetPending`, kiểm tra quyền trong `onDrop`, `planDropOnCancelZone`,
  `planDropOutside`). Không viết lại logic riêng cho nhãn. Lỗi chỉ máy chủ biết (sức chứa, giờ hẹn) thì
  nhãn không đoán; thả xuống máy chủ báo như hiện nay.
- **Động từ đứng đầu**, đọc lướt là hiểu: Đổi bàn / Đổi chỗ / Ghép / Thêm bàn / Tách / Hủy / Trả bàn /
  Không thả được.
- **Mã bàn quan trọng hơn tên khách.** Tên khách chỉ để phân biệt khi đổi chỗ hai bên; tên dài cắt còn
  khoảng 14 ký tự với "…". Khi sơ đồ đang ẩn tên khách (`hideGuestNames`), nhãn không có tên.
- **Màu đi kèm chữ/biểu tượng**, không dựa riêng vào màu (người khó phân biệt màu, màn chói).
- **Không nhấp nháy**: nhãn/màu chỉ đổi khi bàn đích đổi. Ngón tay lướt qua khe giữa hai bàn thì về nhãn
  "chưa chọn bàn đích", không giật qua lại; có thể giữ nhãn bàn cũ khoảng 100 ms trước khi về trạng thái
  chưa chọn.
- **Nhãn luôn nằm trọn trong màn hình**: bám trên ngón tay như hiện nay, sát mép thì dịch vào trong,
  sát mép trên thì xuống dưới ngón tay. Trên điện thoại ngón tay không được che nhãn.
- **Chỉ một dòng.** Quá dài thì rút gọn danh sách bàn: `A1 + A2 + 2 bàn`.

### Bảng nhãn

| Tình huống (kết quả hàm quyết định) | Nhãn | Màu bàn đích |
|---|---|---|
| Chưa ở trên bàn nào, bàn thường | `Kéo B7 sang bàn khác` | — |
| Chưa ở trên bàn nào, bàn thuộc cụm trống | `Thả ra chỗ trống để tách B7` | — |
| Trên chính bàn/nhóm của mình (`none`) | `Kéo B7 sang bàn khác` | không tô |
| `move` | `Đổi bàn B7 → B3` (nhóm: `B7 + B8 → B3 + B4`) | màu Đổi bàn |
| `swap`, `swapSeated` | `Đổi chỗ B7 ↔ B3 · <tên A> ↔ <tên B>` | màu Đổi chỗ |
| `merge` (hai bàn/cụm trống) | `Ghép A1 + A2` ; gộp cụm: `Gộp cụm A1 + A2 với A3` | màu Ghép |
| `combine` | `Thêm A2 cho <tên> (B3)` | màu Ghép |
| `blocked` | `Không thả được · <lý do>` (đúng `message`) | màu chặn, viền, không tô đặc |
| Bàn đích đang chờ check-in | `Không thả được · B3 đang chờ check-in` | màu chặn |
| Thiếu quyền cho việc này | `Không thả được · Chưa có quyền <việc>` | màu chặn |
| Trên vùng hủy | lời nhắc hiện có (`cancelZoneHint`) | khung khách quầy bar đổi như hiện nay |

### Màu

Dùng token có sẵn, phân biệt rõ với màu trạng thái bàn:

- Đổi bàn: `--primary` (như hiện nay).
- Đổi chỗ: một màu cam/hổ phách.
- Ghép / Thêm bàn: màu nhóm bàn ghép đang dùng trên sơ đồ.
- Chặn: màu đỏ/huỷ, chỉ viền đứt, không tô đặc.

Bàn nguồn giữ cách tô hiện nay. Nhãn kéo dùng cùng màu với bàn đích (nền nhãn), kèm một biểu tượng nhỏ
theo loại việc (mũi tên, hai mũi tên ngược, dấu +, dấu cấm). Tôn trọng `prefers-reduced-motion`.

Mục 4 và mục 5 dùng chung **một nguồn chữ** (tên việc, biểu tượng, màu) để chú giải luôn khớp nhãn.

## 5. Chú giải ⓘ: thêm trang 2 "Thao tác"

- Chú giải ⓘ đang có (`status-legend.tsx`, cả biến thể `card`, `badge` trên điện thoại) chia thành
  **2 trang**: trang 1 "Ký hiệu" giữ nguyên nội dung hiện tại; trang 2 "Thao tác" là bảng thao tác.
  Chuyển trang bằng hai nút/tab ở đầu chú giải; mở lại chú giải về trang 1.
- Biến thể `admin` (Tổng quan ca, chỉ xem) không có trang Thao tác.
- Trang Thao tác, ngắn gọn, theo loại bàn:
  - Chạm 1 lần: mở cửa sổ bàn.
  - Chạm đúp: bàn trống → bật Ghép bàn; đã đặt → check-in; đang có khách (từ booking, chưa gọi món,
    ≤ 15 phút) → hủy check-in.
  - Nhấn giữ rồi kéo (chuột kéo ngay): sang bàn trống → đổi bàn; lên bàn có khách/đã đặt → đổi chỗ;
    bàn trống lên bàn trống → ghép; bàn trống lên bàn có khách → thêm bàn cho khách; bàn của cụm ra chỗ
    trống → tách.
  - Thả vào khung khách quầy bar: tách khỏi nhóm / hủy booking / trả bàn.
  - Mọi thao tác có Hoàn tác trên thông báo.
- Dùng đúng tên việc, biểu tượng, màu của mục 4.

## Cách làm đã cân nhắc

- **Hủy check-in trên máy chủ:** (A) API riêng hủy check-in cho booking; (B) đưa check-in vào nút ↶
  hoàn tác chung. (B) chỉ hoàn tác được thao tác mới nhất của chính máy đó: máy khác check-in, hoặc đã
  làm thêm một thao tác, là không hủy được — không hợp với cử chỉ chạm đúp. **Chọn (A).**
- **Hủy check-in khi đã gọi món:** chặn, hay cho hủy và giữ món. Chặn kèm giới hạn 15 phút đúng việc
  "sửa check-in nhầm" và tránh xử lý món, hoá đơn. **Chọn chặn.**
- **Trả bàn qua vùng hủy:** hỏi xác nhận, hay chạy ngay với Hoàn tác dài hơn. Người dùng muốn chạy ngay.
  **Chọn Hoàn tác 10 giây.**
- **Vùng hủy:** dải riêng ở đáy, hay giữ khung khách quầy bar. **Giữ khung khách quầy bar.**

## Phạm vi

- Web: `table-gestures.ts`, `use-floor-quick-actions.ts`, `floor-canvas.tsx` (nhãn, màu), `table-drag.ts`
  (nguồn chữ dùng chung), `status-legend.tsx`; cả màn Sơ đồ bàn và sơ đồ Lễ tân trên điện thoại.
- Máy chủ: API hủy check-in, quyền, nhật ký, phát thay đổi sơ đồ; test MySQL cho các điều kiện chặn và
  cho bàn đã đổi/ghép sau check-in.
- Không đổi luồng trong cửa sổ bàn (không thêm nút hủy check-in ở đó trong đợt này).

## Để người làm tự quyết

- Xoá hẳn hay đánh dấu lượt khách bị bỏ (miễn không còn tính ở đâu).
- Màu cam cụ thể cho Đổi chỗ, biểu tượng cụ thể.
- Cách giữ một thông báo Hoàn tác duy nhất (id cố định cho `toast`, hay `toast.dismiss` thông báo trước).
- Kiểu nút chuyển trang trong chú giải.
- Cập nhật e2e kéo thả nếu chữ nhãn có trong kiểm tra.
