# Bàn giao: Phục vụ dùng chung đổi / ghép / tách bàn

Ghi ngày 21/12/2026, khi hạn mức 5 giờ gần hết.

## Tóm tắt

Phục vụ sẽ kéo đổi, đổi chỗ, ghép, tách và hoàn tác bàn bằng đúng bộ thao tác của Lễ tân. Bàn đích đã có lịch
đặt thì Phục vụ chỉ thấy giờ đặt, không thấy tên hay SĐT.

| Bước | Trạng thái |
|---|---|
| 1. Tách bộ thao tác dùng chung | **Xong**, đã kiểm tra độc lập. Commit `187e693` |
| 2. Nhắc giờ đặt, chặn xếp nhầm bàn đã đặt | **Xong**, đã kiểm tra độc lập. Commit `8ad698d` |
| 3. Máy chủ gửi giờ đặt cho Phục vụ | **Xong**, đã kiểm tra độc lập. Commit `0c27f87` |
| 4. Quyền riêng cho Phục vụ (migration 0070) | **Xong**, đã kiểm tra độc lập. Commit `91e7513` |
| 4b. Vá chỗ lộ tên khách | **Đã vá và test đạt**, chưa kiểm tra độc lập. Commit `bbaa11e` |
| 5. Gắn kéo thả, chế độ Ghép, hoàn tác vào màn Phục vụ | Chưa làm |
| 6. Đổi / Ghép / Tách trong cửa sổ bàn | Chưa làm |
| 7. Chạy thật hai màn, cập nhật tài liệu | Chưa làm |
| Kiểm tra độc lập toàn bộ nhánh | Chưa làm |

Màn Phục vụ **chưa có gì thay đổi** cho người dùng: các bước đã xong là phần nền và máy chủ.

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
- Cách làm: **từng bước có duyệt**. Mỗi bước do một trợ lý làm, một trợ lý khác kiểm tra.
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

Test đạt 107/107 trên một cơ sở dữ liệu tạo mới từ đầu. **Việc còn lại:** cho kiểm tra độc lập từ `91e7513` tới
`bbaa11e`. Gói thay đổi đã tạo sẵn trong thư mục sổ theo dõi (`review-91e7513..bbaa11e.diff`), cùng
`task-4b-report.md`.

### Cơ sở dữ liệu test đang lệch, cần chủ dự án cho phép sửa

- `gam21_platform_it_test` đã chạy bản 0070 cũ. File 0070 vừa sửa nên công cụ migration từ chối chạy tiếp trên đó
  ("Migration đã bị thay đổi sau khi chạy"). Phải tạo lại cơ sở dữ liệu này từ đầu, hoặc sửa dòng checksum của
  0070 trong `schema_migrations`. **Hỏi trước khi xoá.** Cơ sở dữ liệu thật chưa chạy 0070 nên không bị ảnh hưởng.
- `gam21_scratch_0070_check_it_test` là bản tạo tạm trong cùng container, xoá được. Bộ test chỉ cho chạy trên các tên
  đã khai báo, nên muốn dùng bản này phải thêm tên nó vào `api/test/support/`. Trợ lý đã thêm tạm rồi hoàn lại.

## Luật tôi đã tự quyết trong lúc làm

- Quyền mới từ chối cả bàn đang có khách. Ghép thêm bàn cho khách phải đi đường ghép của lượt khách.
- Bàn giữ cho lịch **ngày khác** thì Phục vụ có thể thấy là "đang có lịch giữ", không kèm giờ, tên hay mã.

## Việc phải mang sang các bước sau

Những điểm người kiểm tra đã nêu, **chưa có trong kế hoạch**:

- **Bước 5:**
  - Thêm test cho phần truyền quyền và lệnh vào `useFloorQuickActions`: đổi bàn, ghép bàn và hoàn tác ghép đi
    qua `ops`; đổi bàn của booking vẫn đi đường cũ. Hiện chưa có test nào.
  - Thêm test cho `groupPermission` và `allowBooking={false}` của `LayoutMergeControls`.
  - Kiểm lại lịch đặt trên màn hình khi chỉ bỏ bàn khỏi cụm (`layout-merge-controls.tsx`, dòng 131–137). Máy chủ
    đã chặn, màn hình thì chưa báo trước.
  - Thêm test: đổi chỗ hai khách không có đuôi giờ đặt; kéo bàn của cụm đã đặt ra ngoài thì có thông báo.
- **Bước 6:** xác nhận `api.splitGroup` chạy được với tài khoản Phục vụ, không đọc sơ đồ Lễ tân.
- **Kiểm tra cuối:** trong hai lần chạy toàn bộ test web, một lần quá giờ 3 test ở `mock-payment.test.ts`, một lần
  2 test ở `w3-cashier.test.tsx`. Trợ lý báo nhóm đầu bị cả khi chưa sửa, nhóm sau chạy riêng thì đạt. Chạy lại
  lúc máy rảnh để chắc chắn.

Các điểm nhỏ còn lại ghi trong sổ theo dõi, dòng "Deferred minors".

## Lệnh kiểm tra

Trong `web/`:

```powershell
pnpm typecheck
```

```powershell
npx vitest run src/features/floor src/features/mobile src/features/operations src/features/waiter
```

Test MySQL, chạy bằng Git Bash, mỗi lúc một lượt:

```bash
docker start 21gam-mysql
cd api
DB_NAME=gam21_platform_it_test NODE_ENV=test npx tsx src/database/migrate.ts
RUN_MYSQL_INTEGRATION=1 DB_NAME=gam21_platform_it_test NODE_ENV=test npx vitest run test/waiter-module1.mysql.test.ts
```

**Kết quả tới sau bước 4, theo báo cáo của trợ lý:** test MySQL của bước 4 đạt 154/154, các bộ MySQL liên quan đạt
103/103, test API không cần MySQL đạt 724.

**Chưa làm:** cả bộ MySQL (khoảng 10 phút), e2e, và chưa mở app để thử màn nào.

## Mở phiên mới thì dán câu này

```text
Làm tiếp kế hoạch docs/superpowers/plans/2026-12-21-waiter-shared-table-actions.md theo cách "từng bước có duyệt"
(superpowers:subagent-driven-development). Đọc trước file bàn giao
docs/superpowers/plans/2026-12-21-waiter-shared-table-actions-handover.md và sổ
.superpowers/sdd/2026-12-21-waiter-shared-table-actions/progress.md. Bước 1 đến 4 đã xong, đừng làm lại.
Bắt đầu từ việc kiểm tra độc lập bước 4b, xử lý cơ sở dữ liệu test, rồi làm bước 5. Trả lời tôi bằng tiếng Việt dễ hiểu, không dùng từ code.
Không push.
```
