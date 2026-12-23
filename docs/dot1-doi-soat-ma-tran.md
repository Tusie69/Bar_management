# Đợt 1 · Đối soát 503 và ma trận kiểm thử liên nhóm

## Cập nhật bản gộp `codex/dot1-tich-hop`

Bản gộp gồm Agent 1 `8c7ef43`, Agent 2 `9216069`, Agent 3 `0a3c0e6`, Agent 4 `610a41d` và các bản sửa sau:

| Lỗi | Trạng thái |
|---|---|
| L1 huỷ món trên bill chưa thu | Đã sửa. Huỷ được, bill phải tính lại rồi mới thu. Sửa số lượng của món đã lên bill vẫn bị chặn |
| L2 khoản nợ qua ca | Đã sửa. `/bills/outstanding` gồm cả lượt ca trước còn giữ bàn, `endedAt` khi đó là `null` |
| L3 test Social | Đã sửa, test dùng quán MID9 |
| L4 `settings-page.test.ts` | Đã sửa, theo bản sửa của Agent 1 |
| L5 VAT ở tạm tính | Agent 3 đã sửa màn hoá đơn, bản gộp sửa nốt phiếu tạm tính của Phục vụ |

| Lỗi thêm khi chạy toàn bộ | Trạng thái |
|---|---|
| `manual-no-show.mysql.test.ts` dòng 338 và 371 (Agent 2 báo) | Agent 1 đã sửa ở `de70940`. Chạy trên bản gộp: 13/13 đạt |
| `customer-profile-every-entry.mysql.test.ts` thiếu `venue_id` sau migration 0081 | Đã sửa test. Migration 0058 luôn chạy trước 0081 nên dữ liệu thật không gặp |
| `seeds/demo.sql` chèn khách thiếu `venue_id` | Đã sửa |
| `db:seed` vẫn dừng trên DB mới | **Chưa sửa, có từ trước đợt 1.** Migration 0067 tạo sẵn một người dùng, `demo.sql` đòi bảng `users` rỗng và dùng trùng ID 1 |

Kết quả trên bản gộp:

| Bộ | Kết quả |
|---|---|
| API, 6 phần chạy song song | 1922 đạt, 41 bỏ qua, 4 hỏng |
| 4 test hỏng | 2 hết giờ 20 giây do tải và 1 hỏng dây chuyền: chạy riêng đạt (Social 49/49, liên nhóm 51/51). 1 là lỗi `venue_id` ở trên: sửa xong đạt 13/13 |
| 41 test bỏ qua | Chạy riêng đúng DB hoặc cờ đều đạt. Bộ ngẫu nhiên gộp/tách bàn chỉ chạy hạt giống 4 |
| Web | 2373/2373 đạt, thời gian chờ mỗi test 30 giây |
| Typecheck API và web, ESLint API | không lỗi. Oxlint web chỉ có cảnh báo |

Ngày 24/12 gộp thêm `8c7ef43`. Mã sản phẩm chỉ đổi cỡ nút Xem số, `api/src` không đổi, nên không chạy lại toàn bộ API. Đã chạy lại kịch bản liên nhóm (51/51), web (2373/2373), typecheck, ESLint API, và các kịch bản trình duyệt:

| Kịch bản | Kết quả |
|---|---|
| C1 ghép/tách bàn, API và MySQL thử | 19/19. Lần chạy song song đầu hỏng 1 bước vì chờ quá 5 giây, chạy lại đạt |
| C2 lượt bàn, API và MySQL thử | 14/14 |
| TU-50/TU-51 xuất danh sách, API và MySQL thử | 6/6 |
| Khách đứng ba quán, dữ liệu mô phỏng | 6/6 |
| Thu ngân `payment-w1`, `w2`, `w3`, dữ liệu mô phỏng | đạt |

Agent 1 ghi `phase2b`, `sprint2`, `booking-edit`, `reception-ui-refinement`, `na50-floor-readability`, `flows`, `waiter-order` và `preparation-queue` chưa qua trên nhánh của họ. Chưa chạy các bộ này trên bản gộp và chưa đối chiếu với bản gốc, nên chưa rõ lỗi do kịch bản cũ hay do ứng dụng.

Chưa thử migration 0081 trên bản sao dữ liệu thật. Đã thử trên dữ liệu giả của ba quán, gồm lệnh tạo khách kiểu cũ không gửi quán.

Còn một điểm chưa khớp yêu cầu: mức VAT của quán vẫn mặc định 10%, chưa có chỗ đổi sang 8% (bộ test tự đặt 8%). Form nhóm khách đã tắt ở 21GAM ngày 24/12: `web/src/domain/guest-mix-venue.ts` chọn quán, `web/e2e/guest-form-by-venue.mjs` kiểm ba quán.

Các mục bên dưới là kết quả của lần ghép đầu, trước khi sửa.

Nhánh `codex/dot1-doi-soat` từ `a1852a3`. Chạy ngày 23/12/2026 trên Node 24.24.0 và MySQL thử riêng, dữ liệu giả.

| Bản được thử | Commit |
|---|---|
| Bản gốc + đối soát | `a1852a3` + nhánh này |
| Bản ghép (chỉ ở máy) | nhánh này + Agent 1 `de70940` + Agent 2 `3c0bf18` + Agent 3 `81f6104` |

Bốn nhánh ghép không xung đột. Agent 3 còn thay đổi web **chưa commit**, nên phần đó chưa được thử.

## Kết luận

**Chưa đạt tích hợp.** Kịch bản `dot1-flow.mysql.test.ts` có 51 test: bản gốc đạt 25, bản ghép đạt 45. Sáu test còn đỏ là hai lỗi L1 và L2, lặp lại ở cả ba quán.

## Ma trận

Đ = đạt, H = hỏng. Kết quả giống nhau ở 21GAM, MID9 và Blank trừ khi ghi riêng.

| Tình huống | Vai trò | Bản gốc | Bản ghép |
|---|---|---|---|
| Cả ca: vào bàn, ba đơn gửi trùng, Bar/Bếp xong, huỷ hai món, bill 108.000đ ở 8%, hai máy cùng thu, gửi lại sau khi mất phản hồi, trả bàn, đối soát | Lễ tân, Phục vụ, Bar, Bếp, Thu ngân ×2, Chủ quán | Đ | Đ |
| Q19 huỷ trực tiếp | Phục vụ, Bar, Bếp, Thu ngân | H | Đ |
| Lễ tân không huỷ được; Bếp không huỷ món của Bar | Lễ tân, Bếp | Đ | Đ |
| Huỷ món khi bill đã xuất nhưng chưa thu | Phục vụ, Thu ngân | H | **H · L1** |
| Bill đã thu: không huỷ món, không bỏ bill | cả năm vai | Đ | Đ |
| Tiền mặt, chuyển khoản giả lập, bill chưa thu, món chưa lên bill, một bill cố ý lệch | Thu ngân, Chủ quán | Đ | Đ |
| Còn nợ thì không đóng được lượt | Lễ tân | H | Đ |
| Gửi món đúng lúc thu tiền | Phục vụ, Thu ngân | Đ | Đ |
| Qua 05:00: khoản nợ hiện ở đối soát ngày gốc và ca sau, không cộng hai lần | Chủ quán | Đ | Đ |
| Qua 05:00: vẫn thu được bill cũ, doanh thu về ca gốc | Thu ngân | H | Đ |
| Qua 05:00: Thu ngân ca sau tìm thấy khoản tồn | Thu ngân | H | **H · L2** |
| MID9: hai nhóm Social, gọi hai lần rồi trả, bill riêng, chuyển bàn thật | nhiều vai | Đ | Đ |
| 21GAM, Blank không bật được Social | Lễ tân | H | Đ |
| Blank: Bàn Đứng là bàn vật lý | nhiều vai | Đ | Đ |
| Phiên và ID của MID9 bị 21GAM, Blank từ chối | nhiều vai | Đ | Đ |
| Vai không có quyền báo cáo không mở được đối soát (MID9) | năm vai | Đ | Đ |

Bộ test có sẵn trên bản ghép:

| Bộ | Kết quả |
|---|---|
| Social, đóng ngày, báo cáo, đối soát | 75 đạt |
| Đa quán, phiên chéo quán, danh bạ, lượt bàn | 88 đạt, 18 bỏ qua vì cần cờ riêng |
| Phục vụ, hàng đợi Bar/Bếp | 99 đạt, 1 hỏng (L3) |
| Bill, thanh toán | 94 đạt, 8 hỏng (L1, L3) |
| Web | 2332 đạt, 2 hết giờ 5 giây nhưng đạt khi chạy riêng; 1 file không nạp được (L4) |
| Typecheck API và web, ESLint, Oxlint | không lỗi |

## Lỗi cần sửa

### L1 · Agent 2 — chặn huỷ món trên bill chưa thu

Nghiệm thu ghi "huỷ trước khi thu… món huỷ biến mất khỏi tiền phải thu". `lockOrderLine` trong `order-adjustment.repository.ts` lại chặn mọi bill chưa VOIDED, nên `POST /bills/:id/recalculate` của Agent 3 không bao giờ dùng tới.

- Tái hiện: gọi hai món, Thu ngân xuất bill, Phục vụ huỷ một món → 409 `ORDER_LINE_BILLED`.
- Hướng sửa đã thử: đổi điều kiện `b.status <> 'VOIDED'` thành `b.status = 'PAID'`. Test liên nhóm đạt, thu số cũ bị chặn, tính lại ra 44.000đ.
- Khi sửa, hai test của Agent 2 phải đổi kỳ vọng: "304 — hoàn thành sáu phiếu…" và "chốt bill đồng thời không thể thu cả món vừa hủy". Ca thứ hai nay cho cả hai lệnh thành công, bước thu tiền mới chặn.

### L2 · Agent 3 — khoản tồn qua ca biến khỏi màn Thu ngân

Agent 1 giữ lượt chưa thu **mở** qua 05:00. `/bills/outstanding` chỉ lấy lượt **đã đóng**, `/bills?businessDate=` chỉ lấy đúng ngày. Lượt mở của hôm qua không nằm ở danh sách nào.

- Tái hiện: xuất bill, qua 05:00 cho chạy đóng ngày, mở hai danh sách ở ngày mới → đều rỗng. Bill vẫn thu được nếu biết ID.
- Hướng sửa đã thử: `/bills/outstanding` lấy thêm lượt còn mở có `business_date` trước ca hiện tại. `endedAt` khi đó phải cho phép `null`.
- Test "cắt ca khi còn bill và món chưa lên bill" của Agent 3 chờ `closed: 2`, cần đổi theo quy tắc của Agent 1.

### L3 · Agent 2 và 3 — test của mình chưa dùng quán MID9

Fixture dùng mã quán `HOME`, Agent 1 chỉ cho MID9 bật Social. Hỏng 1 test của Agent 2 (Q23) và các test Social của Agent 3. Đặt mã quán `MID9` trong test là đạt. Không phải lỗi sản phẩm.

### L4 · Agent 1 — `settings-page.test.ts` không nạp được

`social-venue.ts` import `@/state/session`, module này gọi `api.listDemoUsers()` ngay khi nạp, mock của test không có hàm đó. Trên nhánh này file vẫn đạt. Bổ sung mock.

### L5 · Agent 3 — tạm tính còn hiện VAT, chữ "VAT 10%" ghi cứng

Đọc mã ở commit `81f6104`: `waiter-bill-sheet.tsx`, `waiter-invoice-views.tsx`, `waiter-invoice-model.ts`. Agent 3 đang sửa phần web nhưng chưa commit. Chưa có test liên nhóm cho giao diện này.

### Đã sửa ở nhánh này · Agent 4 (503)

1. Hai bill lệch ngược chiều bù nhau thì trang báo "Khớp". Nay nêu từng bill và lý do.
2. Món chưa lên bill và khoản của lượt đã đóng không hiện. Nay có mục riêng.
3. Nợ của ca trước không hiện ở ca sau. Nay hiện theo ngày, không cộng vào ca đang xem.
4. Số bill chưa thu dừng ở 50. Nay là số thật.
5. Thu tiền đúng lúc mở trang tạo ra lệch giả. Nay đọc trong một ảnh chụp dữ liệu.
6. Tiền thu sau giờ cắt ca được ghi riêng để đếm két.

API chỉ thêm trường, không đổi trường cũ. Không có migration. Q19 không cần đổi quyền dùng chung.

## Chưa kiểm chứng

- Giao diện nhiều máy thật và mất mạng trên trình duyệt. Mất mạng mới thử bằng cách gửi lại cùng khoá qua API. Trình duyệt mới mở trang đối soát.
- Phần web Agent 3 chưa commit; máy in; tên quán trên mẫu in.
- Toàn bộ bộ test API; migration 0081 trên bản sao dữ liệu thật.
- Tốc độ trang đối soát khi có nhiều năm dữ liệu: phần nợ ca trước quét mọi đơn cũ của quán.

## Chạy lại

Bộ test **xoá sạch** DB nó trỏ tới. Chỉ dùng MySQL thử riêng, `DB_NAME` là `gam21_platform_it_test` hoặc `gam21_platform_module4_test`.

```sh
git worktree add --detach ../Bar_management-dot1-tich-hop a1852a3
cd ../Bar_management-dot1-tich-hop
git merge --no-ff codex/dot1-luot-khach
git merge --no-ff codex/dot1-phuc-vu
git merge --no-ff codex/dot1-thu-ngan
git merge --no-ff codex/dot1-doi-soat
pnpm install --frozen-lockfile

# Đặt DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD trỏ vào MySQL thử, NODE_ENV=test, RUN_MYSQL_INTEGRATION=1
pnpm --dir api db:migrate
pnpm --dir api test test/dot1-flow.mysql.test.ts test/reconciliation.mysql.test.ts
```

Tên test bắt đầu bằng mã nhóm chịu trách nhiệm: `[A1]`, `[A2]`, `[A3]`, `[A4]`.
