# Bàn giao Agent 2 · Đợt 1

## Chạy lại với dữ liệu thử

Dùng Node 24, pnpm 11.25.0, MySQL riêng đã migrate. Bộ fixture xóa dữ liệu trong DB thử. Chỉ chạy trên container thử riêng với DB_NAME là gam21_platform_it_test hoặc gam21_platform_module4_test, RUN_MYSQL_INTEGRATION=1 và thông tin kết nối trỏ vào container đó.

```sh
pnpm --dir api test waiter-order-adjustment.mysql -t "Q19|địa điểm mình"
pnpm --dir api test waiter-order.mysql preparation-queue.mysql social.mysql ba021-table-split.mysql table-layout-group.mysql bill-close.mysql waiter-order-route visit-bill
pnpm --dir web test src/features/waiter src/features/preparation src/features/orders
```

- Trong test 304, tạo một lượt, gửi ba đơn. Mỗi đơn có 3 ly MACALLAN 12 giá thử 380.000đ và 1 phần TRUFFLE FRIES giá thử 180.000đ. Kiểm tra hai phiếu ngay sau mỗi lần gửi. Mỗi trạm đọc lại hàng đợi và chuyển SUBMITTED → ACCEPTED → PREPARING → READY.
- Thu ngân hủy một ly đã làm ở đơn đầu, xác nhận ghi hao. Còn 8 ly và 3 phần, cộng 3.580.000đ trước thuế. Fixture gốc dùng 10%, tổng 3.938.000đ. Kiểm tra chặn hủy dòng còn lại khi đã chốt và sau thanh toán mô phỏng. Kịch bản tổng 108.000đ ở 8% cần chạy khi ghép 401.
- Test Q23 bật Social trên quán thử, tạo hai nhóm, gửi đơn cho nhóm một, nhóm hai rồi nhóm một. Kiểm tra riêng từng trạm và tạm tính hai lượt. Agent 1 quản lý cấu hình chỉ bật Social ở MID9. Bàn Đứng Blank dùng lượt bàn vật lý.
- Test 203 dùng hai phiên đăng nhập Phục vụ và Lễ tân, cùng đổi, cùng ghép, cùng tách. Mỗi bước có một phản hồi 200 và một 409. Đọc lại theo visitId để kiểm tra khách và đơn.

## Tích hợp với Agent 3

- Đọc GET /api/v1/bills/preview?visitId=... để lấy phần còn phải thu. Lọc đúng venue_id và visit_id. Số lượng còn lại bằng sales_order_lines.net_quantity trừ tổng bill_line_sources.quantity của bill chưa VOIDED. Chỉ lấy kết quả dương. Giá là đơn giá đã lưu trên dòng. GET /api/v1/waiter/visits/:visitId/bill là tạm tính tổng cả lượt, có thể gồm món đã lên bill trước đó.
- Hủy trực tiếp qua POST /api/v1/waiter/orders/:orderId/lines/:lineNo/cancellations. Gửi direct=true, expectedLineVersion, quantity, reason, idempotencyKey và acknowledgeWaste=true nếu READY hoặc COLLECTED. Hủy cả đơn qua /api/v1/waiter/orders/:orderId/cancellations, bỏ hai trường phiên bản dòng và số lượng. Khóa gửi lại phải giữ nguyên với cùng nội dung. Máy cũ thiếu direct vẫn tạo yêu cầu chờ duyệt.
- Giao dịch ghi APPROVED, người hủy, thời điểm và lý do. Dòng gốc giữ nguyên quantity, tăng cancelled_quantity và version. Phiếu trả quantity còn hiệu lực, originalQuantity, cancelledQuantity và lineVersion. Hủy hết vẫn giữ dòng số lượng 0 để đối chiếu. API từ chối sửa hoặc hủy dòng đã thuộc bill chưa VOIDED, kể cả bill đang chờ thanh toán.
- CashierRouteGuard giới hạn Thu ngân ở /payment. Trong màn do Agent 3 sở hữu, gắn thành phần sau vào khu vực chi tiết lượt còn mở. key giúp đóng hộp xác nhận cũ khi đổi lượt. Dùng quyền order.cancel.request và order.read. Không cần mở thêm route.

```tsx
import { VisitOrders } from "@/features/waiter-menu/waiter-orders-page"

<VisitOrders key={visitId} visitId={Number(visitId)} />
```

## Quyền để Agent 4 đối chiếu

Dùng quyền do máy chủ trả theo cổng đăng nhập, tổ chức và quán. Không thêm migration. WAITER, BAR, CASHIER, OWNER và ADMIN WRITE có order.cancel.request. Tài khoản chỉ có preparation.bar.transition hoặc preparation.kitchen.transition được hủy từng dòng tại đúng trạm, gồm KITCHEN. BAR cũng có quyền xử lý đơn ở cổng Phục vụ. Từ chối ADMIN READ_ONLY, Lễ tân và đơn quán khác. Quyền ghi hao riêng của luồng cũ giữ nguyên. Q19 yêu cầu xác nhận ghi hao cho phiếu đã xong, không cấp quyền duyệt yêu cầu của người khác.

## Rà soát trước tích hợp

- Đã tách trạng thái giỏ theo người, quán và lượt. Kiểm tra trên Chrome 360 × 800 bằng dữ liệu mô phỏng cho ba quán, gồm thêm món, tải lại, đổi sang lượt khác rồi trở lại, đóng và mở lại hộp hủy. Lý do cũ không được giữ sau khi đóng.
- Typecheck đạt. ESLint API và Oxlint với --deny-warnings trên các file Agent 2 đều đạt. Toàn bộ 2.343 test web qua với pnpm --dir web test --maxWorkers=2 --testTimeout=30000 --hookTimeout=30000. Không sửa cấu hình timeout của repo.
- Bộ API với MySQL ban đầu có 1.866 ca đạt, một ca absorbGroups quá 20 giây và 14 ca cần bật riêng. Chạy lại nguyên file table-layout-group.mysql có 49/49 đạt. Sau khi bổ sung hai ca Q19, waiter-order-adjustment.mysql đạt 50/50. Số lượng các lần chạy có phần trùng nhau.
- Chạy riêng fuzz-merge-split.mysql với RUN_FUZZ=1 trên gam21_platform_module4_test. Hạt giống 4, bước 26 chậm 6.584 ms, vượt 4.000 ms. Chạy lại FUZZ_SEED=4 FUZZ_SEEDS=1 đủ 60 bước đạt. Chưa xác nhận ngưỡng thời gian dưới tải đồng thời.
- Cần nhóm sơ đồ đối chiếu api/test/manual-no-show.mysql.test.ts khi chạy riêng với RUN_MANUAL_NO_SHOW_INTEGRATION=1, RUN_MYSQL_INTEGRATION=0, DB_NAME=gam21_platform_test trên container thử. Có 11/13 ca đạt. Dòng 338 kỳ vọng tên hồ sơ thay vì tên liên hệ đặt bàn mà API đang trả. Dòng 371 so sánh tuyệt đối nhưng thiếu origin và seatedTurnCount. File test và mã chiếu sơ đồ giữ nguyên so với a1852a3.
