# Bàn giao: 3 cơ sở (MID9, Blank) — dừng ở Task 5/9

Nhánh: `feat/multi-venue` (từ develop c50c6f4). Chưa gộp vào develop, chưa deploy.
Kế hoạch: `docs/superpowers/plans/2026-12-12-multi-venue.md`. Thiết kế: `docs/superpowers/specs/2026-12-12-multi-venue-design.md`.

## Đã xong (đã commit, test xanh)
- Task 1 `8707376` tách sơ đồ bàn theo cơ sở (`web/src/domain/venue-layout/`), cơ sở 1 giữ nguyên (test snapshot).
- Task 2 `f9078f8` danh sách khu đọc từ sơ đồ.
- Task 3 `7153e60` sơ đồ MID9 (id 11) và Blank (id 12), xoay dọc.
- Task 4 `dede8ed` `buildVenueData` + `pnpm --dir web venues:export` sinh `api/database/venues/venue-{11,12}.json`.

## Còn lại
Task 5 provisionVenue + CLI `venue:provision` + test MySQL cách ly khách;
Task 6 gắn tài khoản có sẵn (`--existing-user`);
Task 7 thứ tự khu trong bản text Zalo theo `venue_settings.export_zone_order`;
Task 8 deploy (systemd `21gam-api@.service`, nginx, publish-web theo slug, auto-deploy lặp từng cơ sở, docs/deploy.md);
Task 9 cập nhật spec; review toàn nhánh; gộp.

## Quyết định đã đưa ra (Rulings)
- Làm trong worktree riêng vì thư mục chính có thay đổi dở của phiên khác đụng cùng file → sẽ xung đột khi gộp với nhánh `wip/dang-lam-do` (floor-canvas, floor-visual-rules, bar-guest-rows, booking-export, mock).
- Snapshot cơ sở 1 lưu dạng module TS (`__snapshots__/venue-1.geometry.ts`).
- `HAS_BAR_GUEST_LIST`: cơ sở không có quầy bar thì không vẽ danh sách khách quầy.
- Mock booking-export/table-turns vẫn dùng mã bàn cơ sở 1 (chỉ ảnh hưởng chế độ mock).
- Thêm `displayOrder` vào `VenueLayout`.
- Lề an toàn sơ đồ điện thoại {top 96, right 64, bottom 24, left 16} để không bị nút nổi che.
- Bàn MID9 40x42; nhích E1/E2, D1, S1 để không dính nhau.
- Vật cố định mới dùng kind "block" có nhãn; thêm `stretchRectPath` để giãn theo màn hình cao.
- `barGuestListBounds` tính từ quầy bar.
- Mock seed: cơ sở 11/12 không có kịch bản "tối nay".
- Test quá giờ khi chạy cả bộ là do máy quá tải (lỗi tương tự trên commit gốc).
- Script export chạy bằng `tsx` của api.

## Lỗi hiển thị nhỏ đã biết
- Khối "Cửa" MID9 bị nút hoàn tác/làm lại che một phần trên điện thoại.
- Ô "Bàn Đứng" (Blank) hiện mã `DUNG`.

## Môi trường test
- Test MySQL dùng DB `gam21_platform_module4_test` (tên được phép) hoặc `gam21_platform_it_test`:
  `RUN_MYSQL_INTEGRATION=1 DB_NAME=gam21_platform_module4_test NODE_ENV=test npx vitest run <files>` trong `api/`.
- Máy mới cần: `pnpm install`, tạo `api/.env` từ `.env.example`, chạy MySQL docker, migrate DB test.
