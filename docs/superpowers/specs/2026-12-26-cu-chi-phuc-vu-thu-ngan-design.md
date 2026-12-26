# Phục vụ và Thu ngân: ít chạm hơn, dùng cử chỉ như Lễ tân

Ngày 26/12/2026. Trạng thái: **chủ dự án đã duyệt 26/12/2026**, làm cả năm bước trên nhánh riêng, chưa đưa lên máy
chủ.

## Vì sao

Lễ tân chạm, giữ, kéo là xong việc. Phục vụ và Thu ngân còn phải đi qua nhiều màn và hộp hỏi lại. Phục vụ
cũng chưa có cách nào báo trong app rằng một bàn muốn trả tiền, phải tự đi báo.

| Việc | Trước đây | Sau khi làm |
|---|---|---|
| Gọi một món, gửi, về sơ đồ | 7 chạm | 3 |
| Gọi một món có Ly/Chai | 8–9 chạm | 3 |
| Thu tiền mặt vừa đủ | 8 chạm | 3 |
| Thu chuyển khoản | 9 chạm | 3 |
| Báo tính tiền cho Thu ngân | phải đi báo | 2 |
| Thu chung hai bàn, tiền mặt vừa đủ | chưa đếm | 4 |

Đếm cho bàn chưa xuất hóa đơn, món thấy ngay không phải tìm, quán không bắt ảnh chuyển khoản. Chạm đúp và
giữ đều tính là một. Số hiện nay đếm khi bấm thử bản mô phỏng và chạy kịch bản gọi món; riêng tiền mặt và
Ly/Chai suy từ code.

Cột "Sau khi làm": gọi một món, báo tính tiền, tiền mặt và thu chung đếm bằng máy khi chạy thật với API và MySQL ở
cả ba quán (`web/e2e/serve-and-collect.mjs`, 26/12/2026). Ly/Chai và chuyển khoản đếm theo các bước trên màn hình.

## Chủ dự án đã chốt

1. Làm cả Phục vụ và Thu ngân, dùng cử chỉ như Lễ tân (hướng A trong đề xuất 26/12).
2. Duyệt bản thiết kế này trước rồi mới sửa code.

Hướng A bỏ hai bước hỏi lại: hộp "Gửi đơn tới Quầy bar và Bếp?" thay bằng 5 giây Hoàn tác; ô tích và hộp hỏi
lại khi nhận chuyển khoản (chốt 26/11) thay bằng giữ nút. Các chốt khác của 26/11 giữ nguyên: chỉ Thu ngân
và quản lý xuất hóa đơn, thu tiền.

## Hành vi: Phục vụ

Tên bàn, tên món và số tiền trong các hình là minh họa.

### Trên sơ đồ

| Phục vụ làm | Kết quả |
|---|---|
| Chạm bàn | Mở cửa sổ bàn, như hiện nay |
| Chạm đúp bàn có khách | Vào thẳng Gọi món của bàn đó. Bartender cũng dùng được |
| Chạm đúp bàn trống | Ghép bàn, như hiện nay |
| Giữ rồi kéo | Đổi, ghép bàn, như hiện nay |
| Khu khách đứng (MID9) | Mỗi nhóm trong danh sách có sẵn nút Gọi món |

Bàn đã thanh toán, hoặc sơ đồ đang ở chế độ chọn bàn để đổi, ghép: chạm đúp không vào Gọi món. Chạm đúp chỉ là
lối tắt, cửa sổ bàn vẫn có nút Gọi món.

### Màn Gọi món

```
┌──────────────────────────────────────┐
│ ‹  A1 + A2 · 4 khách                 │
│ [ Tìm món…                         ] │
│ [Tất cả] [Nước ngọt] [Cocktail] [Whi…│
├──────────────────────────────────────┤
│ BÀN NÀY ĐÃ GỌI                       │
│ Gin Tonic                            │
│ 140.000đ · Ly            [−]  1  [+] │
├──────────────────────────────────────┤
│ Coca-Cola                            │
│ [Lon 45.000 ×2] [−]    [Chai 45.000] │
│ Whisky 12 năm                        │
│ [Ly 180.000]        [Chai 2.300.000] │
├──────────────────────────────────────┤
│ [ Giỏ · 3 ]       [ Gửi · 230.000đ ] │
└──────────────────────────────────────┘
```

- **Món có hai đơn vị** (54 trong 178 món ở thực đơn 21GAM tháng 11): mỗi đơn vị một nút, ghi rõ tên và giá.
  Mỗi chạm thêm một, nút trừ nằm ngay cạnh.
- **Món từ ba đơn vị trở lên** (thực đơn đó không có món nào): vẫn mở cửa sổ chọn như hiện nay. Nút quá nhỏ dễ
  nhầm Ly với Chai, sai tiền triệu.
- **Món một đơn vị:** giữ nguyên dấu trừ, số, dấu cộng.
- **Thêm nhiều một lúc:** giữ nút đơn vị hoặc dấu cộng thì hiện hàng số 2, 3, 4, 5, 6, 10, 12; chạm số nào thêm
  đúng số đó.
- **Bàn này đã gọi:** tối đa 6 món bàn đã gọi, nằm trên cùng, để gọi thêm lượt nữa không phải tìm. Món đó vẫn có ở
  danh mục bên dưới, hai chỗ luôn cùng một số. Đang tìm hoặc lọc món thì ẩn.
- Chạm tên món vẫn mở cửa sổ ghi chú. Nút trừ không bớt dòng có ghi chú. Hai điều này như hiện nay.
- **Giỏ** để xem và sửa, **Gửi** để gửi luôn.

### Gửi đơn, 5 giây Hoàn tác

```
┌──────────────────────────────────────┐
│ A1 + A2 · 3 món, gửi sau 5 giây      │
│                          [ Hoàn tác ]│
└──────────────────────────────────────┘
```

| Chuyện xảy ra | Kết quả |
|---|---|
| Bấm Gửi | Về sơ đồ ngay, dòng báo đếm lùi 5 giây |
| Hết 5 giây | Đơn xuống Quầy bar, Bếp. Dòng báo đổi thành "Đã lên đơn cho A1 + A2 · 21:00" |
| Bấm Hoàn tác | Không gửi. Món về lại giỏ, mở lại màn Gọi món của bàn đó |
| Gửi đơn khác, báo tính tiền, đổi hoặc ghép bàn, vào lại Gọi món của bàn đó, khóa máy, chuyển app, đăng xuất | Gửi luôn, không chờ hết 5 giây |
| App bị đóng giữa lúc chờ | Mở lại trong 2 phút thì tự gửi tiếp; lâu hơn thì hỏi Gửi hay Bỏ |

**Gửi không được** chia hai loại, vì cách xử lý khác nhau:

```
┌──────────────────────────────────────┐
│ ! A1 + A2 · 3 món CHƯA GỬI           │
│   Gin Tonic vừa hết          [Mở giỏ]│
├──────────────────────────────────────┤
│ ! B4 · 2 món, chưa rõ đã gửi chưa    │
│   Mất mạng                  [Gửi lại]│
└──────────────────────────────────────┘
```

| Loại | App làm gì |
|---|---|
| Máy chủ từ chối: hết món, đổi giá, bàn vừa thanh toán xong | Chắc chắn chưa có đơn. Món về lại giỏ; **Mở giỏ** dẫn tới hộp báo hết món, đổi giá như hiện nay. Bàn đã thanh toán xong thì không còn giỏ để mở, dòng báo liệt kê các món chưa gửi |
| Không có trả lời: mất mạng, máy chủ chậm | Chưa rõ đơn đã xuống quầy hay chưa. Giữ nguyên đơn, chưa cho sửa, có nút **Gửi lại**. Có mạng lại trong 2 phút thì tự gửi lại; lâu hơn thì hỏi Gửi hay Bỏ. Chọn Bỏ thì nhắc xem Món đã gọi trước khi gọi lại |

- Cả hai loại: dòng báo đỏ nằm lại tới khi xử lý, không vuốt tắt được; máy rung nếu máy cho phép; ô bàn trên máy đó
  ghi "chưa gửi". Nhiều bàn cùng lỗi thì mỗi bàn một dòng.
- Một món luôn nằm ở đúng một chỗ: trong giỏ, đang chờ gửi, hoặc trong đơn đã lên.
- Gửi lại không bao giờ thành đơn thứ hai. Đọc code thấy app hiện nay hở chỗ này: mất mạng đúng lúc gửi, sửa giỏ rồi
  gửi lại thì một bàn có thể thành hai đơn. Cách trên bịt luôn.
- Nút "Xác nhận lên đơn" của phần gọi thêm trong cửa sổ bàn dùng chung cách gửi này.

### Báo tính tiền

Cửa sổ bàn có nút **Báo tính tiền** khi bàn đã có món và chưa thanh toán. Màn xem tạm tính của Phục vụ cũng có nút
này, thay cho dòng nhắc tự đi báo Thu ngân.

- Bấm là báo ngay, có 6 giây Hoàn tác. Sau đó chỗ này ghi "Đã báo lúc 21:40 · Lan", kèm nút **Bỏ báo**.
- Ô bàn ghi "đã báo" trên mọi máy Phục vụ.
- Bàn còn đơn đang chờ 5 giây thì gửi đơn trước, gửi được rồi mới báo.
- Bàn gọi thêm món thì báo cũ tự bỏ và app nói rõ, vì khách chưa muốn về. Đổi hoặc ghép bàn thì vẫn giữ báo.
- Ngày sự kiện mà bàn chưa đủ rượu chai thì phải ghi lý do trước rồi mới báo được, như lúc xem tạm tính hiện nay.
- Không báo được thì hiện "Chưa báo được Thu ngân. Thử lại", ô bàn không đổi.
- Ai gọi món được thì báo được, và bỏ báo của người khác được. Không ai có thêm quyền.

## Hành vi: Thu ngân

### Bàn báo tính tiền

```
Cần thu  2
┌──────────────────────────────────────┐
│ ● A1 + A2                   620.000đ │
│   Lan báo tính tiền 21:40 · 3 phút   │
├──────────────────────────────────────┤
│   B4                      1.150.000đ │
│   Đã xuất hóa đơn 21:32              │
└──────────────────────────────────────┘
```

- Bàn đã báo lên đầu mục Cần thu. Nhiều bàn báo thì bàn chờ lâu nhất đứng trước.
- Có một tiếng báo, chấm đỏ ở chuông, ô bàn nhấp nháy rồi đổi màu.
- Đang thu bàn khác thì chỉ có tiếng và chấm đỏ, không có gì che số tiền đang thu.
- Tiếng bật sẵn, tắt được trên từng máy. Trình duyệt chỉ phát tiếng sau khi màn đã được chạm một lần.

Phần này có ở cả ba quán, kể cả khi chưa bật Thu nhanh một màn: nếu không, Phục vụ báo mà Thu ngân không thấy.

### Màn thu tiền

Chỉ có khi quán bật công tắc mới **Thu nhanh một màn**, nằm cùng mục "Tính năng thu tiền" với các công tắc đang có.
Mặc định tắt. Tắt thì các bước thu tiền chạy đúng như hiện nay.

```
┌──────────────────────────────────────┐
│ ‹                            A1 + A2 │
│ Lan báo tính tiền 21:40 · 3 phút     │
├──────────────────────────────────────┤
│ Khách cần trả                        │
│ 620.000đ                     6 món ▾ │
│ ! 1 món đang làm, vẫn tính vào bill  │
├──────────────────────────────────────┤
│ [■ Tiền mặt]  [Chuyển khoản]  [Khác] │
│                                      │
│ [ Vừa đủ  ]  [ 650.000 ]  [ 700.000 ]│
│              thối 30.000  thối 80.000│
│ [ 800.000 ]  [1.000.000]  [2.000.000]│
│ thối 180.000 thối 380.000 thối 1,38tr│
│ [             Số khác              ] │
├──────────────────────────────────────┤
│ Thối lại khách              380.000đ │
│ [███████ Giữ để thu 620.000đ       ] │
└──────────────────────────────────────┘
```

| Thu ngân làm | Kết quả |
|---|---|
| Chạm bàn, hoặc một dòng trong danh sách, kể cả bill ca trước chưa thu | Mở thẳng màn thu tiền. Không còn lần chạm đầu để phóng to |
| Chạm bàn có khách chưa gọi món | Vẫn mở, nút giữ khóa và ghi "Chưa có món". Bàn trống thì mờ, chạm không mở gì |
| Chọn số tiền khách đưa | Tiền thối hiện trên từng nút và ở dòng cuối. Chưa chọn thì nút giữ khóa |
| Giữ nút 0,8 giây | Xuất hóa đơn nếu chưa có, rồi ghi nhận tiền. Nhả sớm thì không có gì xảy ra |
| Thu xong | Về sơ đồ hoặc danh sách vừa mở. Dòng báo 10 giây: "Đã thu 620.000đ · A1 + A2 · thối 380.000đ", có nút Xem biên nhận |
| Chạm Chuyển khoản | Xuất hóa đơn ngay để có mã QR đúng số tiền. Nút thành "Giữ khi đã thấy 620.000đ về". Khách đổi ý thì chạm lại Tiền mặt |
| Chạm Khác | Quẹt thẻ, Ghi nợ, dùng form như hiện nay. Quán không bật hai loại này thì không có nút Khác |
| Chạm "6 món ▾" | Xem từng món, xem tạm tính, hoặc xuất hóa đơn trước cho khách xem |

**Luật tiền giữ nguyên:**

- Giữ hai lần, hoặc mất mạng rồi giữ lại, vẫn chỉ một khoản.
- Số ghi nhận luôn là số trên nút. Khách gọi thêm đúng lúc đó thì không thu, hiện số mới, chọn tiền và giữ lại.
- Còn yêu cầu hủy món chờ duyệt thì chưa xuất hóa đơn được. Món bị hủy sau khi xuất thì phải Tính lại bill.
- Quán bắt ảnh chuyển khoản: nút giữ khóa tới khi lưu ảnh hoặc ghi lý do không chụp được.
- Chuyển thiếu thì chờ đủ, chuyển thừa thì trả lại bằng tiền mặt. Mỗi bill một cách trả.
- Bàn có nhiều hóa đơn: thu từng tờ, xong tờ này tự sang tờ kế.
- Thu nhầm: không có Hoàn tác, hủy bill đã thu theo quyền như hiện nay.

**Hai điều thêm để tránh nhầm:**

- Có người đang gọi món cho bàn này, kể cả đơn đang chờ 5 giây: màn thu nhắc "Đang có người gọi thêm món cho bàn
  này". Chỉ nhắc, không chặn.
- Chưa tải xong số tiền thì hiện khung chờ và khóa nút, không hiện "0đ" hay chữ mô phỏng.

### Thu chung: giữ rồi quẹt

Chỉ có khi quán bật cả Thu nhanh một màn và công tắc **Thu chung nhiều bàn** đã có sẵn.

```
┌──────────────────────────────────────┐
│ 3 bàn · 1.840.000đ                   │
│ [ Thôi ]               [ Thu chung ] │
└──────────────────────────────────────┘
```

- Giữ 0,3 giây một bàn có khách: máy rung và vào chế độ chọn. Quẹt qua hoặc chạm bàn khác để thêm, chạm lại để bỏ.
- Nút **Thu chung** trên đầu sơ đồ mở cùng chế độ này, cho người không quen giữ. Khách đứng thì chọn trong danh sách.
- Màn thu ghi rõ bàn nào bao nhiêu, rồi tổng. Bàn chưa có hóa đơn thì tự xuất.
- Một bàn chưa xuất được hóa đơn thì dừng lại, nói rõ bàn nào, chưa thu đồng nào.
- Thu được hết hoặc không bàn nào, như Thu chung hiện nay. Bàn có nhiều hóa đơn cũng thu một lần được.

## Không làm

- Phục vụ, Bartender không xuất hóa đơn, không thu tiền.
- Không có Hoàn tác cho tiền đã ghi nhận.
- Không tự xác nhận chuyển khoản từ ngân hàng, không nối máy in thật.
- Không tách bill, không giảm giá, không trả một bill bằng hai cách.
- Máy Thu ngân đang khóa hoặc không mở app thì không có thông báo. Phục vụ không biết Thu ngân đã xem hay chưa.
- Không có nhóm "Món bán chạy": để sau, khi quán đã có số liệu bán thật.
- Không đổi màn Lễ tân, hàng chờ Bar/Bếp và báo cáo.

**Coi là hỏng nếu:**

- Một đơn không xuống quầy mà nhân viên không được báo, hoặc xuống quầy hai lần.
- Tiền mặt, chuyển khoản được ghi nhận mà không qua nút giữ, khác số trên nút, hoặc thành hai khoản.
- Quán chưa bật công tắc mà các bước thu tiền đổi khác.
- Máy Phục vụ hoặc sơ đồ Thu ngân nhận thêm tên, số điện thoại hay mã booking.

## Các cách đã cân nhắc

1. **A. Cử chỉ như Lễ tân (đã chọn).** Khoảng 3 chạm mỗi việc, nhân viên học thêm chạm đúp và giữ nút.
2. **B. Chỉ bớt bước.** Làm nhanh hơn, không phải học, nhưng vẫn khoảng 4 chạm.
3. **C. Làm lại thành một màn bán hàng chung.** Gọn nhất về lâu dài, nhưng phải học lại từ đầu và phải viết lại
   phần tính tiền đang chạy đúng.

## Ràng buộc kỹ thuật

### Máy chủ

- Migration mới (số kế tiếp lúc gộp, hiện là 0103): `visits` thêm `bill_requested_at` và
  `bill_requested_by_user_id`, cùng có hoặc cùng trống, theo mẫu 0042. Chỉ thêm cột, nên bản đang chạy trên
  `develop` vẫn dùng được với database mới. Báo gắn với lượt khách nên đổi, ghép bàn không mất.
- `PUT` và `DELETE /waiter/visits/:visitId/bill-request`, theo mẫu `/ordering`: quyền `order.create`, CSRF, khóa
  lượt khách, tăng `change_seq`, phát tín hiệu sau khi ghi. Từ chối khi lượt đã đóng, đã thanh toán, chưa có món, hoặc
  chưa đủ rượu chai ngày sự kiện (cùng mã `BOTTLE_MINIMUM_NOT_MET` như xem tạm tính).
- Tạo đơn mới xóa báo tính tiền trong cùng transaction.
- `GET /bills` và `GET /bills/session/:visitId` trả thêm người và giờ báo, cùng tên người đang mở Gọi món (dấu còn
  hạn 3 phút). Máy Phục vụ giữ dấu này tới khi đơn chờ 5 giây được gửi.
- Sơ đồ Phục vụ thêm trường giờ báo cho ô bàn và nhóm khách đứng. **Không** thêm giá trị vào `waiterPhase`: máy còn
  chạy bản web cũ không có màu cho giá trị lạ và sẽ lỗi sơ đồ.
- Công tắc mới nằm trong `payment_features`, mặc định tắt.
- Không có API thu tiền mới. Dùng lại xuất hóa đơn (kèm tổng đang hiện), thu, xác nhận chuyển khoản và thu chung.
  `observedTransfer` vẫn được gửi, vì chữ trên nút giữ chính là lời xác nhận đó.

### Web

- **Sơ đồ Thu ngân** (khi bật công tắc) dùng chung sơ đồ với Lễ tân và Phục vụ, đọc `GET /tables/service`. Thu ngân đã
  có quyền này, dữ liệu không có tên khách của bàn. Vùng chạm được nới rộng nên ghế bar 12px vẫn chạm trúng.
- **Giữ rồi quẹt** là khả năng truyền thêm vào sơ đồ chung. Màn nào không truyền thì không đổi.
- **Chạm đúp vào Gọi món** không phụ thuộc quyền đổi, ghép bàn, vì Bartender không có quyền đó.
- **Đơn chờ gửi** tách khỏi giỏ nháp và lưu lại được khi app bị đóng, theo người và quán. Người khác đăng nhập cùng máy
  không thấy và không gửi được. Phiên đăng nhập hết hạn thì đơn vẫn giữ cho chính người đó.
- **Mã chống trùng** sinh lúc bấm Gửi và giữ nguyên qua mọi lần gửi lại. Hết giờ chờ, lỗi mạng, lỗi 5xx và
  `IDEMPOTENCY_IN_PROGRESS` đều là "chưa rõ", không phải "bị từ chối". Khi khóa máy, yêu cầu phải sống được sau khi
  trang bị ẩn.
- **Đăng xuất** gửi nốt đơn đang chờ trước. Không gửi được thì hỏi, vì đăng xuất sẽ bỏ đơn đó.
- **Dòng Hoàn tác** dùng chung cơ chế với Lễ tân: mỗi lúc một dòng, thao tác mới ẩn dòng cũ.
- **`requestedAt`** đang được danh sách Thu ngân hiểu là giờ đưa hóa đơn. Phải tách ra, nếu không bàn mới báo sẽ hiện
  "Đã đưa hóa đơn".
- **Nút giữ** dùng được bằng chuột và phím Enter, Space. Trình đọc màn hình bấm một lần thì hiện Thu / Thôi ngay tại
  chỗ.
- Địa chỉ trang thu tiền giữ nguyên, để đường dẫn cũ vẫn mở đúng bàn.

### Khi gộp

Một phiên khác đang sửa dở vài tệp của Thu ngân trên nhánh `feat/tong-kho`. Chờ nhánh đó vào `develop` rồi mới bắt
đầu bước 3, để khỏi sửa chồng lên nhau.

## Thứ tự làm

1. **Báo tính tiền**, cả hai đầu.
2. **Gọi món:** nút đơn vị, Bàn này đã gọi, Gửi với 5 giây Hoàn tác, chạm đúp.
3. **Màn thu tiền**, sau công tắc.
4. **Thu chung** bằng giữ và quẹt.
5. **Trang "Thao tác"** trong phần chú giải của hai màn, tài liệu, và kiểm cả ba quán.

Mỗi bước dừng lại được mà app vẫn dùng bình thường.

## Kiểm tra

- **Test thuần:** từng dòng trong các bảng Hành vi; đếm giờ, Hoàn tác, gửi sớm, hai loại gửi lỗi, mở lại app; thời gian
  giữ nút; thứ tự danh sách Cần thu; công tắc tắt thì các bước thu tiền như cũ.
- **Test MySQL:** quyền và quán của báo tính tiền; chưa đủ rượu chai thì chưa báo được; gọi thêm thì xóa báo; hai máy
  báo cùng lúc; máy chủ đã nhận đơn mà máy không có trả lời, gửi lại vẫn một đơn; xuất hóa đơn rồi thu với tổng vừa
  đổi; thu chung có một bàn không xuất được. Chạy cả trên MySQL 8.4 trước khi đưa lên.
- **Dữ liệu khách:** không phản hồi nào của Phục vụ chứa khóa cấm, kể cả phản hồi lỗi.
- **Chạy thật** trên khổ điện thoại với máy chủ và database thử: đủ các bảng Hành vi, hai máy cùng mở, tắt mạng giữa
  lúc gửi đơn và giữa lúc thu tiền. Đếm lại số chạm và ghi vào tài liệu.
- **Màn Lễ tân:** test sơ đồ hiện có phải đạt mà không sửa kỳ vọng.

## Tôi tự quyết, cần bạn liếc qua

1. Gọi món và Báo tính tiền chạy ở cả ba quán ngay khi cập nhật. Chỉ màn thu tiền có công tắc; bật cho 21GAM trước.
2. Chạm Chuyển khoản là hóa đơn được xuất ngay, vì mã QR cần mã hóa đơn. Khách gọi thêm sau đó thì món mới vào tờ thứ
   hai, như hiện nay.
3. Bàn gọi thêm món thì báo tính tiền tự bỏ, Phục vụ phải báo lại.
4. Ngày sự kiện, bàn chưa đủ rượu chai thì phải ghi lý do trước khi báo tính tiền.
5. Mất mạng giữa lúc gửi thì chưa cho sửa đơn đó, tới khi biết chắc nó đã xuống quầy hay chưa.
6. Cửa sổ của bàn có khách mở chậm hơn 1/4 giây, vì phải chờ xem có chạm lần hai không. Lễ tân cũng vậy.
7. Hai thứ thêm ngoài đề xuất: giữ nút để chọn số lượng, và phần "Bàn này đã gọi".
8. Quán bật Thu nhanh một màn thì nên bật luôn "Huỷ bill đã thu", để sửa được lần thu nhầm.

## Để người làm quyết

Cách chia tệp, màu của ô "đã báo", vị trí nút Thu chung và các dòng báo, miễn là không che bàn, nút Gửi và số tiền.
