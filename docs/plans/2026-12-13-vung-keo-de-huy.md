# Kế hoạch: vùng kéo-để-huỷ trên sơ đồ bàn (13/12/2026)

Trạng thái: **đã chốt 4 câu hỏi (13/12/2026), chờ duyệt kế hoạch trước khi code.**

## 1. Yêu cầu

Khi Lễ tân nhấn giữ một bàn để kéo, khung **danh sách khách quầy bar** (khung ở giữa quầy:
`G07 · 2 · 20:00 · Kang O`, `Bar19 · 1 · 22:00 …`) mờ đi và trở thành **vùng huỷ**. Thả bàn vào vùng đó:

- bàn **đã đặt** (booking đang giữ bàn) → **huỷ booking**;
- một bàn **thuộc nhóm bàn** → **tách riêng bàn đó khỏi nhóm**;
- các trường hợp huỷ khác xử lý theo bảng ở mục 3.

## 2. Hiện trạng (đã đọc code)

| Thành phần | Vị trí | Ghi chú |
| --- | --- | --- |
| Kéo bàn | `floor-canvas.tsx` (`beginTableDrag`, `onPointerMove`, `onPointerUpCapture`) | Thả lên bàn → `tableDrag.onDrop`; thả ra chỗ trống → `onDropOutside` |
| Quyết định thả | `table-drag.ts` (`planTableDrop`, `planDropOutside`) | Hàm thuần, có test `table-drag.test.ts` |
| Thực thi | `use-floor-quick-actions.ts` (`onDrop`, `onDropOutside`) | Dùng chung cho `floor-page.tsx` (máy lớn) và `mobile/map.tsx` (điện thoại) |
| Khung danh sách khách | `bar-guest-list.tsx`, vẽ là lớp HTML phủ ngoài SVG | Đã được loại khỏi vùng bắt chạm của canvas (`data-testid="bar-guest-list"`) |
| Huỷ booking | `api.cancelReservation(id, version, reason, note)` → `POST /bookings/:id/cancel` | Bắt buộc chọn lý do (`CANCEL_REASONS`), `OTHER` thì bắt ghi chú |
| Tách bàn khỏi cụm trống | `removeLayoutGroupMembers` → `POST /tables/groups/:id/members/remove` | Đang dùng cho "thả ra chỗ trống" |
| Tách bàn khỏi cụm có khách | `splitGroup` → `POST /tables/groups/:id/split` (giữ lại các bàn còn lại) | Đã bỏ chặn sức chứa từ 13/12/2026 |

## 3. Hành vi khi thả vào vùng huỷ

Thứ tự kiểm tra (hàm thuần mới `planDropOnCancelZone(model, fromId)` trong `table-drag.ts`):

| # | Bàn đang kéo | Hành động | Xác nhận |
| --- | --- | --- | --- |
| 1 | Bàn của **cụm trống** (LAYOUT, không ai giữ) | Tách riêng bàn đó (`removeLayoutGroupMembers`) — cụm còn < 2 bàn thì tự giải tán | Không, có Hoàn tác như hiện nay |
| 2 | Một bàn trong **nhóm của booking/khách** (≥ 2 bàn) | Tách bàn đó khỏi nhóm, khách giữ các bàn còn lại (`splitGroup`) — Q1 | Không |
| 3 | Bàn **đã đặt** (booking chỉ một bàn) | Huỷ booking (`cancelReservation`) | Có: hộp "Hủy booking?" chọn lý do, như nút hiện nay — Q2 |
| 4 | Bàn **khách đang ngồi** chỉ một bàn (walk-in / đã check-in) | **Trả bàn** (`endVisit`), kèm nút **Hoàn tác** — Q3 | Không hỏi, dựa vào Hoàn tác |
| 5 | Bàn **giữ từ Bàn chờ** | Chặn, báo "Đang giữ từ Bàn chờ — xử lý trong chi tiết bàn" — Q4 | — |

Ghi chú dòng 2 với dòng 3/4: khách ngồi nhiều bàn thì kéo một bàn vào vùng huỷ chỉ tách bàn đó; muốn huỷ
booking/trả bàn thì kéo khi khách chỉ còn một bàn, hoặc dùng nút trong chi tiết bàn.
| 6 | Bàn lẻ trống | Không làm gì (vùng huỷ không sáng lên) | — |

Vùng huỷ chỉ "sáng đỏ" khi lượt thả đó thực sự làm được gì (giống cách bàn đích sáng lên hiện nay);
nhãn nổi trên ngón tay đổi thành "Thả để huỷ booking Kang" / "Thả để tách C4 khỏi nhóm".

## 4. Các bước triển khai

1. **Logic thuần** — `table-drag.ts`: thêm `planDropOnCancelZone` trả về
   `none | blocked | splitLayout | splitClaim | cancelBooking`; test đủ 6 dòng ở bảng mục 3.
2. **Canvas** — `floor-canvas.tsx`:
   - nhận ref/khung chữ nhật của vùng huỷ (khung danh sách khách); trong `onPointerMove` tính `overCancel`
     bằng `getBoundingClientRect` của khung đó; lưu vào `dragUi`;
   - `onPointerUpCapture`: thả trong vùng huỷ → `tableDrag.onDropCancel(fromId)` (ưu tiên trước
     `onDrop`/`onDropOutside`);
   - khi khung danh sách đang ẩn (điện thoại chưa có khách quầy) vẫn vẽ một vùng huỷ tạm ở đúng vị trí đó
     trong lúc kéo, để tính năng không biến mất ngày vắng khách.
3. **Khung danh sách** — `bar-guest-list.tsx`: prop `dropZone: "off" | "idle" | "armed" | "blocked"`.
   Đang kéo → nội dung mờ (`opacity`), phủ biểu tượng thùng rác + chữ "Thả vào đây để huỷ";
   ngón tay đang ở trên và lượt thả hợp lệ → viền/nền đỏ; không hợp lệ → xám. Tắt chạm vào dòng khi đang kéo.
4. **Thực thi** — `use-floor-quick-actions.ts`: `onDropCancel(fromId)`; dùng lại khoá `dragSourceKey`
   (huỷ lượt kéo nếu bàn nguồn đổi trong lúc kéo) và chặn khi thao tác trước chưa lưu xong, như `onDrop`.
   Huỷ booking mở hộp xác nhận theo Q2; tách bàn chạy ngay kèm Hoàn tác.
5. **Hai màn hình** — nối `onDropCancel` ở cả `floor-page.tsx` và `mobile/map.tsx`.
6. **Hoàn tác Trả bàn (server, mới)** — hiện `operation.repository.ts` chỉ hoàn tác được thao tác đổi/ghép bàn;
   `POST /visits/:id/close` ghi nhật ký không hoàn tác được. Cần:
   - `closeVisit` ghi `is_undoable = 1` kèm `previousTableIds`, `end_reason`, phiên bản lượt khách;
   - nhánh hoàn tác mới: mở lại lượt khách (`ended_at = NULL`), cấp lại đúng các bàn cũ — **chỉ khi các bàn đó
     vẫn trống** (đã có khách/booking khác ngồi vào thì báo không hoàn tác được); không cho hoàn tác nếu lượt khách
     đã đánh dấu thanh toán (`paid_marked_at`) hoặc đã có hoá đơn chốt;
   - Làm lại (redo) = đóng lại lượt khách;
   - web: `endVisit` trả `undoable/operationId` để `useAction` đẩy vào ngăn Hoàn tác như các thao tác khác;
   - mock: cùng hành vi; test MySQL cho mở lại, bàn đã bị chiếm, đã thanh toán.
7. **Mock** — không cần endpoint mới; kiểm tra mock `cancelReservation` / `removeLayoutGroupMembers` /
   `splitGroup` khớp server.
8. **Kiểm thử**
   - unit: `table-drag.test.ts` (kế hoạch thả), test hiển thị `bar-guest-list` theo `dropZone`;
   - e2e (mock) trong `web/e2e`: kéo booking vào vùng huỷ → booking thành Huỷ, bàn trống; kéo một bàn của cụm
     → cụm còn lại giữ ký hiệu; kéo khách đang ngồi → bị chặn;
   - xem tay trên điện thoại (Android Chrome như ảnh chụp) và máy lớn.

Không cần migration. Thay đổi API duy nhất là hoàn tác Trả bàn (bước 6).

## 5. Rủi ro

- Khung danh sách khách nằm **giữa sơ đồ**: lỡ tay kéo ngang qua rồi thả nhầm. Giảm bằng: chỉ sáng khi hợp lệ,
  và huỷ booking luôn có một bước xác nhận (xem Q2).
- Trên điện thoại khung có thể ẩn hoặc rất nhỏ khi ít khách quầy → bước 2 vẽ vùng tạm kích thước tối thiểu.
- Huỷ booking đang cần lý do bắt buộc; nếu bỏ hộp xác nhận thì phải chọn lý do mặc định.

## 6. Quyết định đã chốt (13/12/2026)

- **Q1.** Một bàn trong nhóm của booking/khách → tách riêng bàn đó, khách giữ các bàn còn lại.
- **Q2.** Huỷ booking bằng kéo thả → hỏi xác nhận kèm lý do, như nút Hủy booking.
- **Q3.** Khách đang ngồi → Trả bàn, có Hoàn tác (cần phần server ở bước 6).
- **Q4.** Bàn giữ từ Bàn chờ → chặn.

## 7. Thứ tự làm đề xuất

Bước 1–5, 7 (phía web, dùng API sẵn có) làm và giao trước; bước 6 (Hoàn tác Trả bàn) làm ngay sau, vì đụng
server, nhật ký thao tác và thanh toán. Trong lúc bước 6 chưa xong, dòng 4 của bảng tạm thời hỏi xác nhận
"Trả bàn?" thay cho Hoàn tác.

## 8. Trạng thái (13/12/2026)

Đã làm xong tất cả các bước, kể cả bước 6:

- `POST /visits/:id/close` (Trả bàn bằng tay) ghi `operation_log.is_undoable = 1` và trả về `operationId` cùng `undoable`.
  Đóng lượt sau thanh toán (`VISIT_CLOSED_AFTER_PAYMENT`) vẫn không hoàn tác được.
- `/operations/undo` gặp `VISIT_CLOSED` thì gọi `reopenClosedVisit`, mở lại lượt khách trên đúng các bàn cũ:
  - Giữ nguyên giờ vào và số phiên.
  - Cụm LAYOUT còn sống thì dùng lại. Cụm tạm đã tan thì lập cụm mới.
  - Xoá lượt bàn vừa ghi.
- Hoàn tác bị từ chối (409 `UNDO_CONFLICT_MODIFIED`) khi gặp một trong các trường hợp sau:
  - lượt khách đã bị sửa hoặc đã thanh toán;
  - bàn đã có khách khác ngồi sau khi trả, kể cả khi khách đó đã đi;
  - bàn bị khoá;
  - bàn hoặc cụm đã có lượt mới hơn.
- Không có Làm lại: dòng `UNDO_VISIT_CLOSED` được ghi với `is_undoable = 0`.
- Web: thả khách đang ngồi vào vùng huỷ thì Trả bàn chạy ngay. Toast có nút Hoàn tác, và nút ↶ trên thanh công cụ cũng hoàn tác được.
