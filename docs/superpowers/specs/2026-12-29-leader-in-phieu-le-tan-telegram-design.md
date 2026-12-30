# Leader duyệt đơn, trả đồ, in phiếu Bar/Bếp, Lễ tân, chatbot đề xuất chi, gộp/tách bill: thiết kế

> 29/12/2026. **Người dùng đã duyệt toàn bộ ngày 29/12, chưa viết code.** Đối chiếu với `develop` tại 562c3a0.
> Điểm ghi *(tự chọn)* là Claude tự quyết để bản thiết kế đủ dùng, người dùng chưa nói tới. Xem kỹ các điểm này khi duyệt.

## Vì sao

- Quán có đơn sai và đơn khống. Mỗi đơn phải có một leader chịu trách nhiệm trước khi tới Bar/Bếp.
- Bartender tay ướt, khó bấm điện thoại. Phiếu giấy vẫn là cách làm nhanh nhất ở quầy.
- Lễ tân cần thấy ngay bàn có ghi chú, thỉnh thoảng cần bàn C3 và A7, và không muốn mất thông tin khi bấm Back.
- Đề xuất chi đang trôi trong nhóm chat, khó tra lại ai xin, ai duyệt, đã chi chưa.
- Bàn này trả hộ bàn kia, hoặc vài khách về trước muốn trả phần của mình: Thu ngân cần gộp và tách bill mà vẫn tra lại được món nào của bàn nào.

## Ngoài phạm vi đợt này

- Đọc doanh thu từ Google Sheet của Kế toán, khảo sát phần mềm bán hàng đang dùng (chờ quyền xem file và mã QR).
- Tự gửi báo cáo cuối ca vào ba nhóm Zalo: tạm dừng, giữ nguyên code, không bật lịch.
- Cộng khoản chi từ Telegram vào báo cáo doanh thu hoặc két. Khoản chi từ két đã có chỗ ghi riêng, cộng thêm sẽ tính hai lần.

## Không được xảy ra

- Món chưa duyệt lọt vào Bar/Bếp, máy in, bill, kho hay báo cáo.
- Một lần gửi thành hai đơn, hoặc một đơn duyệt hai lần.
- Một món bị tính trên hai bill, hoặc rơi khỏi mọi bill sau khi gộp, tách.
- Quán chưa bật tính năng bị đổi cách làm việc.
- Bot nhắn tin làm phiền nhóm, hoặc người ngoài danh sách duyệt được khoản chi.
- Mã bí mật của bot nằm trong git, log hay database.

---

## Phần 1. Leader duyệt đơn

Có công tắc theo quán, mặc định tắt. Bật ở 21GAM trước. Tắt thì đơn tới thẳng Bar/Bếp như hiện nay.

### Nhóm và khu

- 21GAM có bốn khu trên sơ đồ: A, B, C và Bar. Mỗi khu mỗi tuần có một nhóm. Một nhóm gồm một leader và các phục vụ.
- Tuần đổi lúc 05:00 sáng thứ Hai. Nhóm tự xoay A → B → C → Bar → A. Quản lý đổi tay được cho từng tuần.
- Bartender ở quầy cố định, không xoay. Xếp bartender vào nhóm cũng được, khi đó người đó đi theo nhóm.
- Leader nghỉ: quản lý giao khu đó cho người khác trong ngày. Quản lý là Chủ quán hoặc Admin có quyền sửa.
- Leader phân từng bàn trong khu cho phục vụ, theo ngày của ca. Việc phân bàn chỉ để biết ai lo bàn nào: phục vụ khác vẫn gọi món được.
- Phục vụ thấy tên mình trên bàn được phân và lọc được "Bàn của tôi". *(tự chọn)*

### Đường đi của một đơn

```
Phục vụ gửi ─► CHỜ LEADER ─► leader duyệt ─► Bar/Bếp nhận phiếu + in giấy
                   │              └─ bỏ bớt món, có lý do ─► phần còn lại đi tiếp
                   ├─► leader huỷ, có lý do
                   └─► phục vụ tự rút lại
```

- Đơn tới leader của khu có bàn đó tại lúc xem. Đổi bàn sang khu khác thì đơn chờ đi theo sang leader khu mới.
- Bàn ghép nằm ở hai khu: cả hai leader đều thấy, ai duyệt trước thì xong. *(tự chọn)*
- Leader bận thì đơn cứ nằm chờ. Không báo leader khác, không báo quản lý, không tự gửi.
- Phục vụ thấy đơn nào đang chờ và chờ bao lâu, nhận tin khi leader duyệt, bỏ món hoặc huỷ.
- Leader có danh sách đơn chờ của khu mình, đơn cũ nhất ở trên, có chuông khi có đơn mới. *(chuông: tự chọn)*
- Leader bỏ món hoặc giảm số lượng được; không thêm món được. Muốn thêm thì lên đơn mới. *(tự chọn)*
- Năm giây Hoàn tác hiện có của Phục vụ vẫn giữ, tính trước khi đơn tới leader.
- Giá đổi hoặc món hết trong lúc chờ: leader thấy cảnh báo và phải xác nhận lại, không tự đổi giá. *(tự chọn)*

### Ai lên đơn thì sao

| Người lên đơn | Cách xử lý |
|---|---|
| Phục vụ, bartender, Thu ngân | Chờ leader của khu |
| Leader, trong khu của mình | Gửi thẳng, đánh dấu "Leader tự duyệt" |
| Leader, ở khu khác | Chờ leader khu đó *(tự chọn)* |
| Quản lý | Gửi thẳng, cũng đánh dấu *(tự chọn)* |

Trang Đối soát có mục lọc các đơn "Leader tự duyệt" trong ngày: ai, bàn nào, món gì, bao nhiêu tiền. Cách này giúp phát hiện đơn khống của leader sau ca, không chặn trước.

### Thanh toán khi còn đơn chờ

- Món chưa duyệt không có trong tạm tính, bill, kho và báo cáo.
- Xuất bill hoặc thu tiền khi bàn còn đơn chờ: hiện "Bàn còn 1 đơn chờ leader" kèm tên món. Thu ngân quay lại, hoặc xác nhận đi tiếp.
- Thu xong hoặc trả bàn thì đơn chờ còn lại tự huỷ với lý do "Bàn đã thanh toán". Qua 05:00 cũng vậy, lý do "Hết ca". *(tự chọn)*

## Phần 2. Trả đồ

Áp dụng khi quán bật Phần 1.

| Tình huống | Ai quyết | Tiền | Kho |
|---|---|---|---|
| Chưa pha, chưa thu tiền | Leader | Bỏ khỏi bill | Không trừ |
| Đã pha hoặc đã mở, khách đổi ý | Không bỏ được | Khách trả | Trừ như đã bán |
| Chai còn nguyên | Leader xác nhận "chưa mở" | Bỏ khỏi bill | Trả lại kho |
| Lỗi của quán, ví dụ pha sai | Quản lý | Bỏ khỏi bill | Ghi hao hụt |
| Đã thu tiền: chưa pha, chai nguyên hoặc lỗi của quán | Quản lý | Hoàn tiền từng món | Như dòng tương ứng ở trên |

- Tạm tính không khoá gì: trước và sau khi xuất tạm tính theo cùng một luật.
- Bill đã xuất nhưng chưa thu: bỏ món xong thì Thu ngân phải tính lại bill trước khi nhận tiền, như hiện nay.
- Khi dùng phiếu giấy, bartender có thể quên bấm "Xong". Vì vậy leader luôn phải chọn rõ "Chưa pha", "Chai còn nguyên" hoặc "Đã pha". Nếu hệ thống đã ghi nhận món đang làm hoặc xong mà leader chọn "Chưa pha" thì hiện cảnh báo và ghi vào nhật ký.
- Người khác xin trả đồ, leader hoặc quản lý quyết định. Bar/Bếp không tự huỷ món khi Phần 1 đang bật.
- **Hoàn tiền từng món:** bill gốc giữ nguyên, thêm một lần hoàn gắn với bill. Số hoàn bằng tổng đã thu trừ tổng tính lại sau khi bỏ món, gồm VAT và làm tròn. Doanh thu trừ vào ngày của bill, tiền mặt ra khỏi két đang mở, đúng luật huỷ bill hiện có. Bill ghi nợ thì giảm nợ, không trả tiền.

## Phần 3. Bartender: phiếu giấy và màn hình ít chạm

- Leader duyệt xong thì máy in ở Bar và Bếp tự in phiếu của trạm mình, khổ 58 mm. Khổ giấy đổi được trong cấu hình.
- Phiếu có: tên bàn chữ to, giờ, tên người gọi, số lượng, tên món, ghi chú món. Không có tên khách và số điện thoại.
- Huỷ món đã in thì in thêm phiếu **HUỶ**, để bartender không làm nhầm theo giấy cũ. *(tự chọn)*
- In lỗi hoặc hết giấy: phiếu hiện đỏ "Chưa in được" trên màn hình, có nút in lại. Đơn vẫn nằm trên màn hình, không phụ thuộc máy in.
- Màn hình Bar có chế độ "Dùng kèm phiếu giấy": mỗi phiếu một nút **Xong** lớn, cao ít nhất 64 px, chạm một lần là xong. Phục vụ tới lấy đồ cũng bấm được.

**Cách bày thiết bị đề xuất**

```
            [ Máy tính bảng trên tay kẹp, ngang tầm mắt, nghiêng xuống ]
  ┌───────────────┬──────────────────────┬──────────────┐
  │ bồn, đá (ướt) │      chỗ pha chế     │ chỗ trả đồ   │ ◄─ phục vụ tới lấy
  └───────────────┴──────────────────────┴──────────────┘
                                    [ máy in + thanh kẹp phiếu ]
```

Máy in và máy tính bảng đặt phía trả đồ, xa bồn nước. Máy tính bảng có bao chống nước, cắm sạc cố định. Phiếu làm xong ghim vào que để cuối ca đối chiếu.

**Cần có ở quán:** hệ thống chạy trên máy chủ ngoài internet, không gọi thẳng vào máy in trong quán được. Cần một máy luôn bật, cùng mạng với máy in, để chạy một chương trình nhỏ lấy phiếu về in. Máy tính của Thu ngân dùng được nếu bật suốt ca.

## Phần 4. Lễ tân

### C3 và A7 (chỉ 21GAM)

- Một nút "Hiện bàn C3, A7" trên sơ đồ. Bấm lần nữa để ẩn. Tác dụng trên mọi máy của quán. Mặc định ẩn.
- C3 là bàn mới, 4 chỗ, đặt dưới C2 và ngang hàng C5. Nút Bàn chờ dời đi để không đè lên C3. A7 về chỗ cũ, ngay trên A6, 4 chỗ.
- Không ẩn được khi bàn đang có khách, đang ghép, hoặc có booking từ hôm nay trở đi. App nói rõ bàn nào đang vướng.
- Đang ẩn thì hai bàn không có trên sơ đồ, danh sách chọn bàn, text Zalo và số bàn trống. Lịch sử cũ giữ nguyên.

### Bong bóng ghi chú (cả ba quán)

```
 không có ghi chú          có ghi chú
┌────────────────┐      ┌──────────┬─────┐
│    A3 Tùng     │      │ A3 Tùng  │ 💬  │
│     20:30      │      │  20:30   │     │
└────────────────┘      └──────────┴─────┘
```

- Phần bên phải ô bàn là vùng chạm của bong bóng, chữ dồn sang trái. Chạm bong bóng mở cửa sổ có toàn bộ ghi chú, tên bàn và giờ. Chạm phần còn lại vẫn mở cửa sổ bàn như cũ.
- 21GAM (đổi ngày 30/12/2026 sau khi người dùng xem ảnh): ô nhỏ nên bong bóng thu lại thành huy hiệu ở góc trên phải, chữ trong ô giữ nguyên. MID9 và Blank vẫn như hình trên.
- Bàn ghép chỉ có một bong bóng. Ghế quầy quá nhỏ, nên bong bóng nằm ở dòng của khách trong khung Khách quầy bar. *(tự chọn)*
- Phục vụ cũng thấy và đọc được, nhưng không thấy tên khách. Số điện thoại trong ghi chú vẫn che.
- Ghi chú trống thì không có bong bóng. Lễ tân gửi ảnh mẫu trên điện thoại thật cho người dùng xem trước khi hoàn thiện.

### Nút Back trên Android (cả ba quán)

Mỗi lần bấm chỉ lùi một lớp: form Đặt bàn hoặc Walk-in → cửa sổ bàn vừa chọn → sơ đồ.

- Đã nhập gì thì hỏi "Bỏ thông tin đã nhập?". Chọn ở lại thì giữ nguyên mọi ô.
- Mở form không qua bàn nào thì lùi về sơ đồ. Các hộp thoại và cửa sổ khác của Lễ tân cũng đóng từng lớp. *(tự chọn)*
- Ở sơ đồ, không còn lớp nào mở, Back hoạt động theo Android như hiện nay.
- Màn Sửa booking đã bắt nút Back; dùng chung một cơ chế, không làm cái thứ hai.

## Phần 5. Chatbot đề xuất chi trên Telegram

Một bot, ba nhóm, mỗi quán một nhóm. Bot thả biểu tượng lên tin đề xuất và nhắn một dòng trạng thái. Mọi thứ khác xem trên trang quản trị.

> Đổi ngày 30/12 theo yêu cầu người dùng: ban đầu bot chỉ thả biểu tượng. Nay mỗi lần đổi trạng thái có thêm một dòng, ví dụ "Số 1 · mua đèn 700k đang ở trạng thái: Đã duyệt.", và trả lời dòng đó cũng như trả lời tin đề xuất. Người không có quyền gõ lệnh thì bot vẫn im lặng.

| Việc | Cách làm trong nhóm | Bot làm |
|---|---|---|
| Đề xuất | `/đề xuất cọc tiền đồng phục 10 triệu` | Lưu nội dung, số tiền, người gửi, giờ, quán. Trạng thái **Chờ duyệt**. Thả 👀 |
| Duyệt | Trả lời tin đề xuất bằng `/duyệt`, hoặc gõ `/duyệt 123` | Lưu người duyệt và giờ. **Đã duyệt**. Thả 👍 |
| Từ chối | Trả lời tin đề xuất bằng `/từ chối lý do` | **Từ chối**. Thả 👎 |
| Đã chi | Trả lời tin đề xuất bằng ảnh chuyển khoản | Lưu ảnh. **Đã chi**. Thả 🎉 |

- Nhận cả cách gõ không dấu, chữ hoa: `/de xuat`, `/dexuat`, `/duyet`, `/tu choi`.
- Đọc được "10 triệu", "10tr", "1tr5", "500k", "1.500.000đ". Không đọc được thì vẫn lưu, đánh dấu "Chưa rõ số tiền" để Kế toán điền.
- `/duyệt` không trả lời tin nào: chỉ duyệt khi nhóm có đúng một đề xuất đang chờ. Nếu có nhiều, bot thả 🤔 và không đổi gì. *(tự chọn)*
- Chủ quán duyệt cả ba quán. Quản lý của MID9 và Blank chỉ duyệt hai quán đó. Nhận diện bằng mã tài khoản Telegram, không bằng tên hiển thị. Người khác gõ `/duyệt` thì không có tác dụng, nhưng vẫn lưu lại.
- Kế toán được khai trước mới chuyển được sang "Đã chi". Ảnh gửi khi chưa duyệt thì đánh dấu "Chi trước khi duyệt". *(tự chọn)*
- Sửa tin trước khi duyệt thì cập nhật và giữ bản cũ. Sửa sau khi duyệt không đổi gì, trang quản trị ghi "Tin đã sửa sau khi duyệt". *(tự chọn)*
- Bot mất kết nối thì đọc bù khi chạy lại. Telegram chỉ giữ tin khoảng 24 giờ, nên ngừng lâu hơn sẽ sót tin; trang quản trị hiện lần cuối bot nhận được dữ liệu.

**Trang "Đề xuất chi"** cho Chủ quán, Admin và Kế toán, chỉ thấy quán mình được phân: lọc theo ngày, người gửi, số tiền, trạng thái, quán; xem ảnh chuyển khoản; tổng tiền theo trạng thái; tải Excel. Kế toán sửa được số tiền, có lưu lại ai sửa.

## Phần 6. Gộp và tách bill

> Thêm ngày 29/12. Ba điểm về món gọi sau khi gộp, doanh thu theo bàn và khách còn ngồi đã được người dùng chốt theo đề xuất.

Có công tắc theo quán, mặc định tắt. Người có quyền thu tiền thì gộp và tách được.

### Đã có gì

- **Tách:** hệ thống đã ghi từng món lên bill nào, bao nhiêu phần, và một bàn đã có nhiều bill được. Còn thiếu bước chọn món: hiện xuất bill là lấy hết món chưa tính.
- **Gộp:** đã có "Thu chung nhiều bàn", thu một lần cho nhiều bill. Còn thiếu một tờ bill chung và phần ghi bàn nào gộp vào lúc nào.

### Gộp: B6 trả hộ B7

```
BILL GỘP · B6 trả                         21:40
  Bàn B6
    2 × Gin Tonic                       300.000
  Bàn B7 · gộp vào lúc 21:35 · Lan
    1 × Mojito                          150.000
    1 × Khoai tây chiên                  90.000
  Tổng cộng, VAT, làm tròn, một mã QR
```

- Thu ngân mở B6, bấm **Gộp bill**, chọn B7, xem trước rồi xác nhận. Gộp được nhiều bàn, kể cả khách đứng.
- Khách nhận một tờ bill, một tổng tiền, một mã QR, trả một lần. Bill ghi rõ bàn trả, từng bàn gộp vào, giờ gộp, người gộp và món của từng bàn.
- Mở B7 thấy "Đã gộp vào bill bàn B6 lúc 21:35". Không thu riêng phần đó được nữa.
- Chưa thu tiền thì bỏ gộp được, món về lại B7. Bill đã thu thì không gộp thêm.
- Món B7 gọi sau khi gộp: không tự vào bill của B6. Thu ngân được nhắc "B7 có món mới" và chọn gộp thêm hoặc để B7 tự trả.
- Doanh thu của từng món vẫn tính cho bàn đã gọi món đó, để báo cáo theo bàn đúng. Tiền thu chỉ cộng một lần.
- Thu xong, bàn nào hết món chưa trả thì trả bàn như hiện nay, trừ khi chọn "Khách còn ngồi" (xem dưới).

### Tách: 2 trong 5 khách của B6 về trước

- Thu ngân mở B6, bấm **Tách bill**, tích món và số phần, ví dụ 1 trong 3 chai bia. Đơn vị nhỏ nhất là một phần món: một chai rượu không chia theo đầu người.
- Màn hình hiện hai cột "Trả bây giờ" và "Còn lại", kèm tổng của từng bên.
- Bill tách ghi: từ bàn nào, bill thứ mấy của bàn, món gì, ai thu, thu lúc nào, trả cách nào. Không bắt buộc tên khách; có ô ghi chú tuỳ chọn. *(ô ghi chú: tự chọn)*
- Bàn có tạm tính chưa thu vẫn tách được: bản cũ được thay bằng hai bill mới. Bill đã thu thì không tách lại.
- **Không tự trả bàn khi khách còn ngồi.** Hiện nay thu hết món là hệ thống tự trả bàn. Với bill tách, 3 khách còn lại có thể chưa gọi thêm gì, nên app hỏi "Khách còn ngồi" hay "Trả bàn", chọn sẵn "Khách còn ngồi".

### Tiền

- Mỗi bill tách tính VAT và làm tròn lên nghìn riêng như bill thường. Tổng các bill tách có thể cao hơn bill không tách, chưa tới 1.000đ cho mỗi lần tách thêm. App hiện sẵn số này trước khi xác nhận.
- Bill gộp cộng phần đã làm tròn của từng bàn, giống "Thu chung" hiện nay.
- Hoàn tiền từng món (Phần 2) dùng được cho bill tách và bill gộp. Huỷ bill gộp thì huỷ cả lần thu, như "Thu chung" hiện nay.
- Còn đơn chờ leader ở bất kỳ bàn nào trong bill gộp thì nhắc Thu ngân trước khi thu.

---

## Các cách đã cân nhắc

| Việc | Cách chọn | Cách khác và lý do bỏ |
|---|---|---|
| Lưu đơn chờ | **Bảng riêng cho đơn chờ.** Duyệt xong mới tạo đơn thật bằng luồng đang có | Thêm trạng thái "chờ" vào bảng đơn: khoảng 20 chỗ đang đọc bảng này (bill, kho, báo cáo, sơ đồ), quên lọc một chỗ là món chưa duyệt bị tính tiền |
| In phiếu | **Chương trình nhỏ tại quán lấy phiếu về in** | In từ trình duyệt của máy tính bảng: mỗi phiếu hiện một hộp thoại phải bấm |
| Chatbot | **Telegram** (người dùng chọn) | Zalo: gói miễn phí 3 nhóm, còn Beta, tài liệu không nói bot đọc được tin không tag |
| Gộp bill | **Một tờ bill chung cho khách, bên trong giữ phần của từng bàn**, dựng trên "Thu chung" đã chạy | Chuyển hẳn món B7 sang B6: mất món gốc của B7, báo cáo theo bàn sai, bỏ gộp khó |
| Tách bill | **Chọn món rồi xuất bill cho phần đó**, dùng dữ liệu món trên bill đã có | Chia đều theo đầu người: người dùng yêu cầu tách theo món |
| Hoàn từng món | **Giữ bill, thêm lần hoàn** | Huỷ cả bill rồi thu lại: khách đã trả đủ phải thanh toán lần hai |

## Để người làm quyết định

Tên bảng, API, cấu trúc module, hình thức chuông và dạng chương trình in. Ràng buộc: migration mới bắt đầu từ 0106 và chỉ thêm, không phá code cũ; chạy toàn bộ test trên MySQL 8.4; quyền kiểm ở máy chủ; người gọi món gốc được giữ khi leader duyệt, để tin "món xong" về đúng người.

## Nghiệm thu

1. Phục vụ gửi đơn có món Bar và Bếp: trước khi duyệt, hai trạm, máy in, bill và kho không có gì. Duyệt xong thì mỗi nơi có đúng một lần.
2. Hai máy cùng duyệt, hoặc một máy duyệt trong lúc phục vụ rút đơn: chỉ một việc thành công, không có đơn trùng.
3. Bàn đổi khu, bàn ghép hai khu, sáng thứ Hai đổi tuần, leader nghỉ: đơn luôn tới đúng người.
4. Thu tiền, trả bàn, hết ca khi còn đơn chờ: không treo bàn, không tính nhầm tiền.
5. Từng dòng của bảng trả đồ, trước và sau khi xuất tạm tính, trước và sau khi thu: tiền, két, công nợ, kho và báo cáo khớp nhau.
6. Tắt máy in, hết giấy, mất mạng ở quán rồi có lại: không mất phiếu. Phiếu có thể in lại thì ghi "IN LẠI".
7. Tắt công tắc ở MID9 và Blank: gọi món chạy đúng như trước.
8. Back trên điện thoại Android thật, cả khi mở từ biểu tượng ngoài màn hình chính. Bong bóng bấm trúng trên máy rộng 360 px.
9. Gộp, tách: hai máy cùng tách một món, gộp rồi bỏ gộp, tách một phần số lượng, khách ở lại sau khi trả hết, đổi bàn sau khi gộp. Mỗi món nằm trên đúng một bill, tổng tiền khớp két và báo cáo.
10. Telegram: gõ có dấu và không dấu, người lạ gõ duyệt, hai người cùng duyệt, bot tắt rồi bật lại, tin gửi trùng.

---

## Giao việc và timeline

| Phiên | Phần | Chạy khi nào |
|---|---|---|
| A | Lễ tân (4) | Ngay |
| B | Leader (1) và trả đồ trước khi thu (2) | Ngay |
| C | Telegram (5) | Ngay |
| F | Gộp và tách bill (6) | Sau B, vì cùng sửa bill chưa thu |
| D | Hoàn tiền từng món (2) | Sau F |
| E | In phiếu và màn hình Bar (3) | Sau B, vì cùng sửa luồng đơn |

**Phần Claude làm:** khoảng 6–9 giờ cho cả sáu phiên, gồm test và gộp. Căn cứ: đợt 3 có ba phiên chạy song song, khoảng 13 tính năng, từ 00:00 đến 02:14 ngày 26/12, và sửa lỗi sau khi gộp đến 13:20.

**Phần của quán** mới quyết định lịch thật:

| Ngày | Việc | Phụ thuộc |
|---|---|---|
| 29–30/12 | Duyệt thiết kế, chạy sáu phiên, gộp vào bản thử | Người dùng duyệt |
| 30/12 ban ngày | Đưa phần Lễ tân lên ba quán | Người dùng xem ảnh mẫu bong bóng và đồng ý đưa lên |
| 31/12–02/01 | Không đưa gì mới lên, tránh các đêm đông khách | |
| 30/12–03/01 | Tạo bot và ba nhóm Telegram, chạy thử một nhóm | Người dùng tạo bot và tự đặt mã bí mật lên máy chủ |
| Trước 03/01 | Khai bốn nhóm, leader, phục vụ ở 21GAM | Quán gửi danh sách |
| 04/01 (thứ Hai) | Bật leader ở 21GAM, đúng ngày đổi khu | Leader đã được hướng dẫn |
| 04–10/01 | In phiếu: thử máy in thật rồi mới dùng trong ca | Tên máy in và một máy luôn bật ở quán |
| 07–08/01, ban ngày | Bật gộp/tách bill ở 21GAM, sau vài đêm chạy leader | Leader chạy ổn, Thu ngân đã được hướng dẫn |
| Từ 11/01 | Xem lại một tuần ở 21GAM, quyết định MID9 và Blank | Quán phản hồi |
| Chưa có ngày | Sheet Kế toán, khảo sát phần mềm bán hàng | Quyền xem file, mã QR |

Mỗi lần đưa lên `develop` là triển khai thật cho cả ba quán, nên cần người dùng đồng ý riêng từng lần.
