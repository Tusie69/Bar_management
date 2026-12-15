# Sắp lại sơ đồ Blank: ô bàn rộng và ô kéo để hủy (15/12/2026)

Trạng thái: đã duyệt 15/12/2026.

## Mục đích

1. Lễ tân dùng điện thoại đọc được tên khách ngay trên sơ đồ. Hiện ô bàn Blank rộng 42 nên tên bị cắt
   ("S4 - Dươ…"), bàn khu A/B/C của cơ sở 1 rộng 48–56.
2. Kéo bàn để hủy dùng được ở Blank. Hiện ô hủy là khung "Khách quầy bar", mà Blank không có quầy bar
   nên không có ô hủy.

## Các hướng đã xét

**Ô bàn**
- **Nới đều (đã chọn):** mọi bàn rộng bằng nhau. Đổi lại bàn đôi khu S trông to như bàn nhóm.
- Nới theo sức chứa: tên ở khu S dễ bị cắt hơn, sức chứa khu S, B, N, A1 còn chờ anh Bằng xác nhận.
- Ghi tên ra lối đi: phải viết phần vẽ mới, nhãn hai cột dễ chen nhau.

**Ô hủy**
- **Ở khối Bếp mở (đã chọn):** không có bàn, không bị nút nổi che, là khối cố định nên dễ nhớ.
- Ở lối đi giữa: dễ thả nhầm khi kéo bàn từ cột này sang cột kia.

## Bố cục mới (đơn vị sơ đồ)

Hai cột rộng bằng nhau, khối hai bên thẳng hàng nhau theo chiều ngang.

| | Hiện tại | Mới |
|---|---|---|
| Bề rộng ô bàn | 42–48 | 96, tất cả các bàn |
| Cột trái (tâm; mép) | 105; 84–126 | 85; 37–133 |
| Cột phải (tâm; mép) | 265; 244–286 | 271; 223–319 |
| Lối đi giữa | 118 | 90 |
| VIP, nút Danh sách chờ (tâm x) | 185 | 178 |
| Bếp mở (x; y) | 248–282; 205–387 | 223–319; 195–387 |
| A1 (y) | 435–495 | 411–471 |

- Bếp mở rộng bằng cột phải, mép trên ngang S4, mép dưới ngang S1. Chữ
  "BẾP MỞ" chuyển sang nằm ngang (`gridVenue` chỉ xoay chữ khi cao hơn 1,5 lần rộng, nên phải cho
  phép chọn hướng chữ: khối mới cao gấp 2 lần rộng).
- A1 dời lên cho mép trên ngang Đứng 1. Khoảng trước cửa rộng thêm.
- Nhãn "Khu S" nằm ở mép phải cột, vì máy thấp (375×667) có nút đếm khách đè lên mép trái.
- Các bàn khác giữ nguyên toạ độ dọc. Chiều cao ô, thứ tự bàn, khu, sức chứa và cửa giữ nguyên.
- Bàn Đứng vẫn là 3 ô sát nhau.
- Chữ trong ô tự theo bề rộng ô, cỡ chữ tên từ 8,2 lên 9,2. Không sửa phần vẽ chữ.

Ràng buộc đã tính: không khối nào chồng nhau hay nằm dưới nút nổi; cột phải dừng ở 319 vì chữ "Lối
vào" bắt đầu khoảng 326; lề trái 37 vừa đủ cho nhãn nhóm 3 ký tự (G02).

## Ô kéo để hủy

- Chỉ hiện trong lúc kéo bàn, phủ đúng khối Bếp mở. Thả tay thì trở lại Bếp mở.
- Hình thức như cơ sở 1: viền đứt, thùng rác, "Thả vào đây để huỷ". Ngón tay ở trong ô
  thì nhãn bám ngón tay ghi việc sẽ làm ("Thả để huỷ booking …"); ô chỉ còn thùng rác, đỏ nếu làm được,
  xám nếu không (ô hẹp, in lại chữ thì bị nhãn che).
- Việc thực hiện giữ nguyên quy tắc hiện có (`planDropOnCancelZone`): tách bàn khỏi nhóm, hủy đặt bàn
  (hỏi lý do), trả bàn (có Hoàn tác), chặn bàn giữ từ Bàn chờ, kiểm tra quyền.
- Chú giải ⓘ ở Blank ghi "Kéo vào khu Bếp mở" thay cho "Kéo vào khung khách quầy bar".
- Ô hủy có trên cả điện thoại và máy lớn vì dùng chung phần vẽ sơ đồ.

## Giới hạn

Tên rất dài ("Nguyễn Hoàng Phương Thảo") vẫn bị cắt cuối, nhất là ở Bàn Đứng.

## Không làm

- Không đổi bố cục hay ô hủy của MID9 và cơ sở 1.
- Không thêm danh sách khách quầy bar cho Blank.
- Không đổi màu trạng thái, huy hiệu, nút nổi, sức chứa, quy tắc hủy.

## Nơi sửa

- `web/src/domain/venue-layout/venue-12.ts`: toạ độ và bề rộng.
- `web/src/domain/venue-layout/types.ts`, `grid-venue.ts`: cơ sở khai báo được ô hủy riêng (khung và tên
  gọi trong chú giải), và hướng chữ của khối.
- `web/src/features/floor/bar-guest-list.tsx`, `floor-canvas.tsx`: dùng lại lớp phủ ô hủy ngoài danh
  sách khách quầy bar. Nhận biết ngón tay vẫn qua `data-cancel-zone`.
- `web/src/features/floor/status-legend.tsx`: tên chỗ thả theo cơ sở.
- `api/database/venues/venue-12.json`: sinh lại bằng `pnpm --dir web venues:export`.
- `web/src/services/mock/seed.ts`, `.claude/launch.json`: giữ kịch bản khách giả và mục `web-mock-blank`.

## Kiểm tra

- Test: bề rộng và các hàng thẳng nhau; tên mẫu không bị cắt; Blank có đúng một ô hủy khi kéo và không
  có khi không kéo; cơ sở 1 và MID9 vẫn dùng khung khách quầy bar; chú giải đúng tên chỗ thả.
- Toàn bộ test web, typecheck, lint.
- Xem thật ở 375×812 và 375×667 lúc đông khách: tên đọc được, nhãn nhóm không đè bàn. Kéo thử từng
  trường hợp: tách nhóm, hủy đặt bàn, trả bàn, bàn trống, kéo từ cột này sang cột kia.
- Xem màn Thanh toán của Blank, vì màn này vẽ cùng sơ đồ.

## Đưa lên máy chủ

Vị trí bàn trên bản thật lấy từ database, còn Bếp mở và ô hủy lấy từ bản web. Phải nạp lại
`venue-12.json` (`docs/deploy.md` mục 13.1, backup trước) cùng lúc với đưa bản web lên, nếu không ô
bàn rộng ra nhưng vẫn ở cột cũ, lệch với nhãn khu và Bếp mở. Người vận hành chạy bước này; lệnh chỉ cập nhật, không xoá bàn.
