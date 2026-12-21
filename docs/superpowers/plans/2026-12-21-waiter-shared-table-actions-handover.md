# Bàn giao: Phục vụ dùng chung đổi / ghép / tách bàn

Cập nhật ngày 21/12/2026. Đã hoàn thành các bước 4b đến 7 và kiểm tra trên máy cục bộ.

## Tóm tắt

Phục vụ kéo đổi, đổi chỗ, ghép, tách và hoàn tác bàn bằng đúng bộ thao tác của Lễ tân. Bàn đích đã có lịch
đặt thì Phục vụ chỉ thấy giờ đặt, không thấy tên hay SĐT.

| Bước | Trạng thái |
|---|---|
| 1. Tách bộ thao tác dùng chung | **Xong**, đã kiểm tra độc lập. Commit `187e693` |
| 2. Nhắc giờ đặt, chặn xếp nhầm bàn đã đặt | **Xong**, đã kiểm tra độc lập. Commit `8ad698d` |
| 3. Máy chủ gửi giờ đặt cho Phục vụ | **Xong**, đã kiểm tra độc lập. Commit `0c27f87` |
| 4. Quyền riêng cho Phục vụ (migration 0070) | **Xong**, đã kiểm tra độc lập. Commit `91e7513` |
| 4b. Vá chỗ lộ tên khách | **Xong**, tự kiểm tra lại quyền và chạy thử. Commit `bbaa11e` |
| 5. Gắn kéo thả, chế độ Ghép, hoàn tác vào màn Phục vụ | **Xong**. `d0c82ed` |
| 6. Đổi / Ghép / Tách trong cửa sổ bàn | **Xong**. `d0c82ed` |
| 7. Chạy thật hai màn, cập nhật tài liệu | **Xong**, chạy trên Chrome và MySQL cục bộ |
| Kiểm tra cuối | Tự kiểm tra theo lựa chọn của chủ dự án |

Đã thử hai phiên đăng nhập riêng trên cùng cơ sở dữ liệu thử. Lịch đặt vẫn giữ đúng bàn và giờ khi Phục vụ chuyển khách vào.

## Tài liệu gốc

- Thiết kế, chủ dự án đã duyệt: [design](../specs/2026-12-21-waiter-shared-table-actions-design.md)
- Kế hoạch từng bước, có tên hàm và bài test: [plan](2026-12-21-waiter-shared-table-actions.md)
- Sổ theo dõi, chỉ có trên máy này vì git bỏ qua:
  `.superpowers/sdd/2026-12-21-waiter-shared-table-actions/progress.md`. Cùng thư mục có đề bài và báo cáo từng
  bước. Đề bài bước 5 (`task-5-brief.md`) đã tạo sẵn.

## Chủ dự án đã chốt

- Phục vụ có đủ đổi, ghép, tách bàn của Lễ tân, và hai màn **dùng chung** một bộ thao tác.
- Phương án A: chỉ hiện giờ đặt. Vẫn chuyển khách vào bàn đã đặt được, chỉ nhắc.
- Giữ nguyên việc trả bàn khi khách chưa trả tiền.
- Từ bước 4b, chủ dự án chọn tự làm và tự kiểm tra.
- Trả lời bằng tiếng Việt, ngắn, không dùng từ code. Gần hết hạn mức thì cập nhật file này rồi gửi lại.

## Trạng thái git

- Nhánh `feat/dem-ban-out-huy-va-tra-sdt`, làm ngay trong thư mục chính. **Chưa đẩy lên.**
- `.claude/worktrees/` và `docs/force-deploy.md` có sẵn từ trước, không thuộc việc này.

## Bước 4b: vá chỗ lộ tên khách

Đường ghép bàn cho lịch đặt (`POST /bookings/:id/merge`) chỉ đòi quyền ghép bàn, là quyền Phục vụ đã có từ
migration 0032. Phản hồi của nó từng có tên khách và 3 số cuối SĐT. Màn hình Phục vụ không gọi đường này, nhưng tài
khoản Phục vụ gọi thẳng máy chủ thì đọc được. Nay đường này đòi thêm quyền `table.assign`; Lễ tân, Owner và Admin
vốn có cả hai quyền.

Kèm theo: cho migration 0070 chạy lại được khi đứt giữa chừng, chạy thử 0070 trên cơ sở dữ liệu trống, thêm test
làm lại (redo) cho Phục vụ, sửa cột mã lỗi trong `docs/api.md`.

Đã kiểm tra lại thay đổi từ `91e7513` tới `bbaa11e` và chạy lại trong bộ kiểm thử máy chủ.

### Cơ sở dữ liệu test

- `gam21_platform_it_test` đã được tạo lại từ đầu ngày 21/12, chủ dự án đồng ý. Đã chạy đủ migration tới 0070 bản
  mới, 107/107 test liên quan đạt. Dùng bình thường.
- `gam21_scratch_0070_check_it_test` là bản tạm còn sót, không cần nữa, xoá được khi chủ dự án đồng ý.

## Luật tôi đã tự quyết trong lúc làm

- Quyền mới từ chối cả bàn đang có khách. Ghép thêm bàn cho khách phải đi đường ghép của lượt khách.
- Bàn giữ cho lịch **ngày khác** thì Phục vụ có thể thấy là "đang có lịch giữ", không kèm giờ, tên hay mã.

## Kết quả kiểm tra

- Đã đối chiếu quyền trên `gam21_platform_it_test`. Cả 69 bản cập nhật đã khớp, không cần ghi lại mã kiểm tra.
- Máy chủ đạt 1.716 bài, bỏ qua 14 bài. Giao diện đạt 2.211 bài khi chạy với 4 tiến trình, gồm cả hai nhóm từng quá giờ.
- Kiểm tra kiểu dữ liệu và rà lỗi trên hai phần đã chạy. `pnpm check` dừng ở bước định dạng của toàn dự án. Đã chạy riêng bộ kiểm thử giao diện.
- `pnpm e2e:waiter-tables` trong `web` chạy thành công với Chrome, cổng 3197 và 5197, cơ sở dữ liệu mẫu `gam21_platform_e2e_test`. Chạy đủ bản cập nhật tới 0070 trên cơ sở dữ liệu này trước khi thử. Bài thử tạo và dọn dữ liệu mẫu. Đặt `PW_CHROMIUM_PATH` nếu dùng Chrome cài sẵn.
- Phục vụ ở 390 × 844. Đã thử kéo đổi, đổi chỗ, giờ đặt, ghép, tách từ cửa sổ, chọn đích trên sơ đồ, hoàn tác, làm lại và kiểm tra phản hồi không có thông tin khách.
- Lễ tân ở 390 × 844 và 1280 × 800. Đã thử cập nhật giữa hai máy, đổi bàn, đổi chỗ với lịch đặt, chạm đúp nhận rồi hủy nhận khách trong lúc chờ, thùng rác, ghép, tách, hoàn tác, làm lại và ghép bàn ngày mai.

## Khi triển khai

Chạy bản cập nhật 0070 trước máy chủ mới, sau đó tải lại trang Phục vụ để nhận quyền mới. Chưa triển khai và chưa đẩy thay đổi lên kho từ xa.
