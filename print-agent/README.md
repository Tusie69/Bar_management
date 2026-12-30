# In phiếu Bar và Bếp

Chương trình nhỏ chạy trên một máy tính ở quán. Có đơn mới thì nó lấy phiếu về và in ra máy in ở Bar, ở Bếp.

Máy in hỏng hay mất mạng thì đơn **vẫn nằm đủ trên màn hình Bar/Bếp**. Cứ làm theo màn hình.

## Cần có

- Một máy tính Windows 10 hoặc 11 (64 bit) **bật suốt ca**, chung mạng với máy in. Máy Thu ngân dùng được.
- Máy in nhiệt khổ 58 mm hoặc 80 mm, loại in được lệnh **ESC/POS** (hầu hết máy in bill). Nên mua loại có cổng mạng LAN.
- Tài khoản Chủ quán hoặc Admin để vào trang Cấu hình.

## Cài lần đầu

### Bước 1. Lấy địa chỉ máy in

**Máy in cắm dây mạng hoặc Wi-Fi:** in tờ tự kiểm tra (thường là giữ nút FEED trong lúc bật nguồn). Trên tờ đó có dòng `IP Address`, ví dụ `192.0.2.10`. Nhờ người lắp mạng đặt cố định số này cho máy in, nếu không nó có thể đổi sau khi mất điện.

**Máy in cắm dây USB:** chia sẻ máy in trong Windows.

1. Mở **Cài đặt → Bluetooth & thiết bị → Máy in**, chọn máy in → **Thuộc tính máy in** → thẻ **Chia sẻ**.
2. Tích **Chia sẻ máy in này**, đặt tên ngắn không dấu, ví dụ `MAYINBAR`.
3. Địa chỉ là `\\TEN-MAY-TINH\MAYINBAR`. Tên máy tính xem ở **Cài đặt → Hệ thống → Giới thiệu**.

### Bước 2. Chép chương trình

Chép cả thư mục `in-phieu` vào ổ C, thành `C:\in-phieu`. Không cần cài thêm gì.

### Bước 3. In thử

Bấm đúp `in-thu.cmd`, gõ địa chỉ máy in, gõ `58` hoặc `80`, Enter. Phải ra một tờ **IN THỬ** đọc rõ các dấu tiếng Việt. Chưa ra thì xem [bảng lỗi](#máy-in-không-ra-phiếu).

### Bước 4. Tạo mã

1. Trên web, vào **Quản trị → Cấu hình → Máy in**.
2. Đặt tên cho máy tính này, ví dụ `Máy Thu ngân`, bấm **Tạo mã**.
3. Mã **chỉ hiện một lần**. Bấm **Chép mã**.

Ai có mã này thì đọc được phiếu của quán. Đừng gửi mã qua Zalo hay chụp màn hình.

### Bước 5. Điền mã

1. Trong `C:\in-phieu`, chép file `cau-hinh.mau.json` thành `cau-hinh.json`.
2. Mở bằng Notepad. Thay địa chỉ web của quán và dán mã vào giữa hai dấu nháy. Lưu lại.

```json
{
  "apiUrl": "https://dia-chi-web-cua-quan",
  "token": "pa_..."
}
```

### Bước 6. Chạy

Bấm đúp `chay.cmd`. Cửa sổ đen hiện **Chương trình in đã chạy**. Thu nhỏ nó lại, đừng đóng.

### Bước 7. Bật máy in

Trên web, ở mục **Máy in**, chọn máy tính, khổ giấy và địa chỉ cho Bar và Bếp, bật lên, bấm **Lưu**, rồi bấm **In thử**.

Chỉ phiếu gửi **sau lúc bật** mới in. Đơn cũ không bị in ra.

## Tự chạy khi mở máy

1. Bấm phím Windows, gõ `Task Scheduler`, mở lên. Chọn **Create Task** (không phải Create Basic Task).
2. Thẻ **General**: đặt tên `In phieu`. Chọn **Run only when user is logged on**.
3. Thẻ **Triggers**: **New** → **At log on** → OK.
4. Thẻ **Actions**: **New** → **Browse** tới `C:\in-phieu\chay.cmd` → OK.
5. Thẻ **Conditions**: bỏ tích **Start the task only if the computer is on AC power**.
6. Thẻ **Settings**: bỏ tích **Stop the task if it runs longer than**. Ô cuối chọn **Do not start a new instance**.
7. Khởi động lại máy, đăng nhập, xem cửa sổ có tự hiện không.

## Không cho máy ngủ

Máy ngủ thì không in được. Vào **Cài đặt → Hệ thống → Nguồn**, phần **Màn hình và chế độ ngủ**: đặt chế độ ngủ khi cắm điện là **Không bao giờ**. Máy xách tay thì đặt thêm **Khi đóng nắp: Không làm gì**. Tắt màn hình thì không sao.

## Việc hay gặp

| Muốn | Làm |
|---|---|
| Đổi khổ giấy 58 ↔ 80 mm | Trang Cấu hình → Máy in → chọn khổ giấy → Lưu. Không phải đụng máy tính |
| Đổi máy in hoặc địa chỉ | Sửa địa chỉ ở trang Cấu hình → Lưu → In thử |
| Đổi sang máy tính khác | Tạo mã mới cho máy mới, chọn máy mới cho Bar và Bếp, rồi thu hồi mã cũ |
| Lộ mã, mất máy | Trang Cấu hình → Máy in → **Thu hồi**. Mã cũ ngừng dùng được ngay |
| Ngừng in hẳn | Trang Cấu hình → Máy in → tắt máy in của trạm đó → Lưu |

## Máy in không ra phiếu

Màn hình Bar/Bếp hiện **Chưa in được**: xử lý máy in rồi bấm **In lại** trên phiếu đó. Phiếu để quá 2 giờ không tự in nữa.

| Mã lỗi | Nghĩa là | Làm gì |
|---|---|---|
| `PRINTER_UNREACHABLE` | Không gọi được máy in | Bật máy in, cắm lại dây mạng, xem địa chỉ có đổi không |
| `PRINTER_OUT_OF_PAPER`, `PRINTER_PAPER_ENDED` | Hết giấy | Thay cuộn giấy |
| `PRINTER_TIMEOUT` | Máy in nhận nhưng đứng im | Tắt máy in 10 giây rồi bật lại |
| `PRINTER_WRITE_FAILED` | Đang in thì mất kết nối | Xem dây mạng, rồi bấm In lại |
| `PRINTER_NOT_FOUND` | Windows không thấy máy in chia sẻ | Xem lại tên máy tính và tên chia sẻ, máy in có đang bật không |
| `PRINTER_ADDRESS_INVALID` | Địa chỉ sai dạng | Gõ lại, ví dụ `192.0.2.10` hoặc `\\MAY-BAR\MAYINBAR` |
| `RENDER_FAILED`, `UNKNOWN` | Lỗi của chương trình | Gửi file `nhat-ky.log` cho người quản lý hệ thống |

- Ra giấy trắng: lắp ngược cuộn giấy nhiệt. Lật cuộn lại.
- Ra chữ lạ: máy in không nhận lệnh ESC/POS.
- Phiếu có chữ **ĐÃ SỬA, BỎ PHIẾU CŨ**: số lượng vừa đổi, làm theo tờ này.
- Phiếu có chữ **IN LẠI**: tờ này **có thể đã ra một lần**. So với phiếu đã có trước khi làm.
- Màn Bar báo **mất kết nối**: xem máy tính có bật không, cửa sổ đen có còn không, mạng có vào web được không.
- Máy in cũ không báo được hết giấy. Với máy đó, phần mềm chỉ biết là đã gửi, không biết giấy có ra hay không.

File `nhat-ky.log` nằm cạnh chương trình. Trong đó không có mã, tên món hay ghi chú.

## Dành cho người làm kỹ thuật

```powershell
pnpm --dir print-agent install
```

```powershell
pnpm --dir print-agent run package
```

Lệnh thứ hai gom mọi thứ vào `print-agent/dist/in-phieu`. Chạy trên Windows 64 bit bằng Node 24. Đây là gói riêng, không nằm trong workspace ở gốc, nên máy chủ không cài nó.

Đổi cách vẽ phiếu thì chạy test với `UPDATE_SAMPLES=1` rồi xem lại ảnh trong `test/samples`.
