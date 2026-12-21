# Phục vụ đổi / ghép / tách bàn như Lễ tân

Ngày 21/12/2026. Trạng thái: **chờ chủ dự án duyệt**. Chưa có dòng code nào được sửa.

## Vì sao

Luồng Phục vụ gần như đứng yên từ 28/11, còn Lễ tân được chỉnh tới 21/12. Hai màn vẽ chung một sơ đồ
nhưng thao tác bàn khác hẳn nhau, và Phục vụ có thể đưa khách vào bàn đã đặt mà không được nhắc.
Luồng Phục vụ chưa deploy, nên đây là lúc đưa hai màn về cùng một cách dùng.

## Chủ dự án đã chốt

1. Phục vụ có đủ đổi, ghép, tách bàn của Lễ tân.
2. Phương án A: bàn đích đã có lịch đặt thì Phục vụ thấy **giờ đặt**, không thấy tên hay SĐT. Vẫn
   chuyển được, chỉ nhắc.
3. Hai màn **dùng chung** một bộ thao tác.
4. Trả bàn khi khách chưa trả tiền: giữ nguyên. Sau vận hành thực tế, luật phải thoáng hơn.

## Hành vi

| Phục vụ làm | Kết quả |
|---|---|
| Kéo khách sang bàn trống | Đổi bàn ngay. Bàn đích thuộc cụm trống thì lấy cả cụm, như Lễ tân |
| Kéo khách lên bàn đang có khách | Hai bên đổi chỗ, cụm bàn đứng yên |
| Kéo khách sang bàn đã đặt, khách đặt chưa tới | Khách chuyển sang. **Lịch đặt ở lại bàn đó**, không bị dời |
| Kéo bàn trống lên bàn khách | Ghép thêm bàn cho khách |
| Kéo bàn trống lên bàn trống | Ghép thành cụm |
| Kéo một bàn của cụm trống ra chỗ trống | Tách bàn đó khỏi cụm |
| Chạm đúp bàn trống, chạm hoặc rê | Chế độ Ghép bàn / Sửa cụm |
| Mở bàn có khách | Có nút Đổi bàn, Ghép bàn (chọn trên sơ đồ) và Tách bàn (chọn bàn giữ lại) |
| Nút ↶ ↷ | Hoàn tác, làm lại thao tác của chính máy này |

Nhãn khi kéo, màu, nhấp nháy bàn vừa đổi và thông báo Hoàn tác giống Lễ tân. Thao tác nào Lễ tân chưa
hoàn tác được (tách bàn từ cửa sổ bàn) thì Phục vụ cũng chưa.

### Nhắc giờ đặt

- Ô bàn đã đặt vẫn **trắng** như bàn trống. Giờ đặt chỉ hiện khi đang đổi hoặc ghép:
  - Nhãn kéo: `B2 → A4 · đặt 21:30`
  - Chọn trên sơ đồ: dòng gợi ý ghi `A4 có lịch đặt 21:30. Vẫn chuyển được.`
- Nhiều bàn đích hoặc nhiều lịch: hiện giờ sớm nhất trong các lịch hôm nay mà khách chưa tới, kể cả lịch
  đã quá giờ.
- Không có hộp xác nhận. Thả là chuyển.

### Bàn đã đặt khi xếp bàn trống

Bàn đã đặt trông như bàn trống nhưng thuộc một lịch đặt, nên Phục vụ **không** kéo bàn đó đi, không ghép
nó vào cụm trống và không tách cụm của lịch đó. Màn hình phải báo ngay trên nhãn kéo: `A4 có lịch đặt 21:30. Nhờ Lễ tân đổi.` Ghép bàn đã đặt vào bàn của **khách đang ngồi**
vẫn được và chỉ nhắc giờ.

## Không làm

- Không có check-in, hủy booking, trả bàn, thùng rác khi kéo, danh sách booking hay chọn ngày.
- Không dời hoặc đổi chỗ lịch đặt.
- Bartender không được thêm quyền.
- Không đổi luật trả bàn, không sửa thực đơn MID9/Blank.

**Coi là hỏng nếu:** màn Lễ tân đổi hành vi; hoặc tên, SĐT, mã booking xuất hiện trong bất kỳ dữ liệu nào
gửi xuống máy Phục vụ, kể cả thông báo lỗi.

## Các cách đã cân nhắc

1. **Dùng chung (đã chọn).** Chỉnh một nơi, hai màn cùng có. Đổi lại phải động vào phần Lễ tân đang chạy.
2. **Chép bản riêng.** Không đụng Lễ tân, nhưng sẽ lệch lại như hiện nay.
3. **Mở màn Lễ tân rồi ẩn nút.** Loại: tên và 3 số cuối SĐT vẫn đi xuống máy Phục vụ.

## Ràng buộc kỹ thuật

### Quyền

**Không cấp `table.group.manage` cho WAITER.** Quyền này còn cho tách cụm của booking chưa tới (bỏ qua
`requireSeatedVisit`) và sửa sơ đồ cụm của ngày khác.

- Migration mới (số kế tiếp, hiện là 0070) thêm quyền `table.group.service`: ghép / tách cụm **trống** của
  **ngày làm việc hôm nay**. Cấp cho WAITER, OWNER, ADMIN. RECEPTIONIST đã có quyền rộng hơn.
- Bốn route tạo cụm, thêm bàn, bỏ bàn và giải tán nhận một trong hai quyền. Chỉ có quyền mới mà gửi
  `businessDate` khác hôm nay thì trả 403.
- Chỉ có quyền mới thì máy chủ từ chối mọi thay đổi cụm có bàn đang giữ cho lịch đặt hôm nay chưa tới. Luật
  hiện có chưa đủ: hai bàn của cùng một lịch đặt vẫn ghép thành cụm sơ đồ được. Lễ tân không đổi.
- Route `/tables/groups/:id/split` giữ nguyên: Phục vụ vẫn chỉ tách được khách đang ngồi.
- Cấp `operation.undo` cho WAITER. Máy chủ đã giới hạn theo phiên đăng nhập nên không hoàn tác được việc
  của Lễ tân.
- Đổi chỗ hai lượt khách (`/bookings/swap-seated`) chỉ cần `visit.move`, đã có. Có booking ở một bên thì
  máy chủ đòi `table.assign`, Phục vụ không có và không được cấp.
- Cập nhật cùng lúc: bảng quyền phía web, máy chủ mô phỏng, `docs/api.md` và các test RBAC.

### Dữ liệu xuống máy Phục vụ

- `GET /tables/service` thêm một trường cho mỗi bàn, `nextBookingAt: string | null`: giờ hẹn sớm nhất
  hôm nay của lịch chưa tới. Bàn đang có khách thì `null`.
- Các trường trung tính (`sessions`, `arrivalTime`…) giữ nguyên. Test quét khoá cấm giữ nguyên và thêm ca:
  bàn đã đặt chỉ lộ đúng `nextBookingAt`.
- Đây là thay đổi có chủ ý so với luật cũ "lịch đặt không rời máy chủ". Sửa các chú thích và
  `docs/frontend-phucvu.md` cho khớp.
- Phản hồi và lỗi của các route cụm bàn đang có `holdId`. Bỏ trường này khi người gọi không có
  `customer.view_masked`.

### Phần dùng chung trên web

- `useFloorQuickActions`, `resolveTableDrop`, nhãn kéo, chế độ Ghép và rê chọn là bộ dùng chung.
- Khác biệt giữa hai vai được **truyền vào**, không rẽ nhánh theo tên vai trong bộ dùng chung:
  - **Nguồn sơ đồ:** dữ liệu Phục vụ được đưa về đúng dạng mà bộ dùng chung đọc.
  - **Lệnh gọi máy chủ:** `moveClaim` và `combineTables` hiện đọc sơ đồ Lễ tân nên Phục vụ nhận 403. Phục
    vụ dùng `updateWaiterVisitTables`, gửi bộ bàn cuối cùng và phiên bản đang thấy. Hoàn tác ghép cũng vậy.
  - **Khả năng:** đổi, ghép, xếp cụm trống, check-in, vùng hủy. Phục vụ tắt hai mục cuối.
- Phục vụ luôn làm trên sơ đồ hôm nay, không đọc ngày xem đang lưu trong trạng thái giao diện.
- Bỏ danh sách chọn mã bàn trong cửa sổ bàn của Phục vụ, thay bằng chọn trên sơ đồ.
- Chạm một lần vẫn mở cửa sổ bàn của Phục vụ; màu theo trạng thái lượt khách giữ nguyên.

## Thứ tự làm

1. **Tách phần dùng chung**, Lễ tân chạy y như cũ. Toàn bộ test sơ đồ hiện có phải đạt mà không sửa kỳ vọng.
2. **Máy chủ:** quyền, giới hạn ngày, giờ đặt, bỏ `holdId`.
3. **Gắn vào Phục vụ**, bỏ khối đổi / ghép / tách cũ.
4. **Kiểm tra cả hai màn** trên khổ điện thoại, rồi cập nhật tài liệu.

Mỗi bước dừng lại được mà không để màn Lễ tân dở dang.

## Kiểm tra

- **Test thuần:** kết quả thả của Phục vụ cho từng dòng trong bảng Hành vi; nhãn có giờ đặt; bàn đã đặt
  không kéo đi được.
- **Test MySQL:**
  - Phục vụ ghép / tách cụm trống hôm nay được; ngày khác bị 403.
  - Không ghép, không tách được cụm có bàn của booking chưa tới; không đổi chỗ được với booking.
  - Chuyển khách vào bàn đã đặt thì lịch đặt còn nguyên bàn và giờ.
  - Chỉ hoàn tác được thao tác của phiên đăng nhập mình.
  - Không phản hồi nào chứa khoá cấm, kể cả phản hồi lỗi.
- **Chạy thật:** Lễ tân kéo đổi, đổi chỗ, ghép, tách, check-in chạm đúp, thùng rác, hoàn tác như cũ. Phục
  vụ làm đủ bảng Hành vi. Hai máy cùng mở thì máy kia tự cập nhật.

## Tôi tự quyết, cần bạn liếc qua

- Tạo quyền hẹp mới thay vì cấp quyền xếp bàn của Lễ tân.
- Phục vụ không động vào bàn đã đặt khi chỉ xếp bàn trống.
- Phục vụ không có thùng rác; tách bàn của khách đang ngồi làm trong cửa sổ bàn.
- Sửa kèm câu sai "Gọi thêm bị khoá" ở trạng thái Chờ thanh toán, vì máy chủ vẫn cho gọi thêm tới khi
  thanh toán xong.

## Để người làm quyết

Cách chia file, hình dạng phần truyền vào, và vị trí nút ↶ ↷ trên màn Phục vụ, miễn là không che bàn.
