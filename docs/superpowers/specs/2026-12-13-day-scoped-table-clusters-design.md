# Sơ đồ cụm bàn theo từng ngày (13/12/2026)

## Vấn đề

Lễ tân xem sơ đồ 14/12, cụm G11 (B8+B5) trống, nhưng bấm Tách bị chặn vì **tối 13/12** có booking giữ G11.
Gốc rễ: cụm bàn hiện là **một bản dùng chung cho mọi ngày**. Tách khi đang xem 14/12 là tách luôn cụm thật,
nên phải chặn để không làm vỡ booking tối nay.

## Yêu cầu (chốt với chủ dự án 13/12/2026)

1. Có **cụm mặc định**: những cụm hay ghép sẵn (vd B8+B5). Mỗi ngày mới tự có các cụm này.
2. Lễ tân **tách / gộp tự do trên sơ đồ của một ngày**, và thay đổi **chỉ áp dụng cho đúng ngày đó**.
   Ngày hôm sau tự trở về cụm mặc định.
   - Ví dụ: tách G11 trên sơ đồ 14/12 → 13/12 vẫn B8+B5 (booking tối nay không vỡ), 14/12 là B8 | B5,
     15/12 lại B8+B5.
3. Cụm mặc định ban đầu = **các cụm đang có trên sơ đồ hiện tại** (chưa cần màn hình riêng để sửa).

## Mô hình

- **Cụm mặc định**: các hàng `table_groups` origin `LAYOUT` hiện có (`day_business_date IS NULL`).
  Chỉ thay đổi qua thao tác "sửa cụm mặc định" (xem câu hỏi mở).
- **Sơ đồ cụm của ngày D** (`table_group_day_plans`: venue + business_date): chỉ tạo khi lễ tân sửa cụm lần đầu
  trên ngày D. Lúc tạo, **chép** toàn bộ cụm mặc định thành cụm riêng của ngày D (`table_groups.day_business_date = D`).
  Mọi thao tác ghép / thêm bàn / bỏ bàn / tách sau đó trên ngày D chỉ sửa các cụm riêng của ngày D.
- **Đọc cụm của ngày D**: nếu ngày D có sơ đồ riêng thì lấy các cụm riêng của D, nếu không thì lấy cụm mặc định.
  Toàn bộ chỗ đọc đi qua một hàm duy nhất `layoutGroupsOn(D)`:
  sơ đồ (floor projection), mở rộng booking / walk-in / đổi bàn theo cụm (`resolveLayoutExpansion`, theo ngày
  của booking), xuất text Zalo, đếm lượt bàn, danh sách cụm.
- **Một bàn chỉ thuộc một cụm trong một ngày**: cụm mặc định giữ khoá `uq_group_member_active` (chỉ tính hàng
  mặc định); cụm theo ngày có khoá duy nhất riêng (venue, ngày, bàn).
- **Chặn tách / bỏ bàn**: chỉ xét khách và booking của **chính ngày D**.
- **Booking đã giữ bàn trước khi đổi sơ đồ**: giữ nguyên các bàn đang giữ (allocation không bị sửa), như hiện nay.
- Hết ngày: không cần làm gì. Ngày mới chưa có sơ đồ riêng thì tự dùng cụm mặc định. Sơ đồ của các ngày cũ
  được giữ lại làm lịch sử.

## Phạm vi sửa

- Migration: thêm `table_groups.day_business_date`, bảng `table_group_day_plans`, sửa cột sinh khoá của
  `table_group_members` và thêm khoá theo ngày.
- API: `table-layout-group.repository.ts` (mọi thao tác nhận ngày đang xem), floor projection, mở rộng cụm trong
  booking repository, booking-export, table-turn, route `/tables/groups/*` nhận `businessDate`.
- Web: gửi ngày đang xem ở mọi thao tác cụm (ghép, thêm, bỏ, tách, gộp hai cụm, hoàn tác); mock server làm theo
  cùng mô hình.
- Bỏ phần "tách từ ngày đang xem trở đi" vừa làm (migration 0062 `leave_from_business_date`, chưa commit),
  thay bằng mô hình này.
- Test MySQL: tình huống B8+B5 13/12 → 14/12 → 15/12, ghép tự do ngày 14/12 (B8+B6), booking ngày 14/12 chỉ
  kéo theo cụm của ngày 14/12, chặn khi chính ngày đó có khách / booking.

## Câu hỏi mở

- Lễ tân sửa cụm trên **sơ đồ hôm nay** thì cũng chỉ cho hôm nay (đúng nguyên tắc "mỗi ngày một sơ đồ").
  Khi đó cụm mặc định **không bao giờ đổi** cho tới khi có cách sửa nó. Đề xuất: thêm nút "Đặt làm mặc định"
  (cho quản lý) để lấy sơ đồ của ngày đang xem làm cụm mặc định.
