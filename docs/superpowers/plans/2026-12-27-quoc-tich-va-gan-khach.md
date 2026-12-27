# Quốc tịch khách, sửa số khách và gắn khách: kế hoạch

> Thực hiện tuần tự trong phiên này, test trước, mỗi việc một commit.

**Goal:** Ghi đủ quốc tịch, sửa được số khách tại bàn, và mỗi lượt gắn với đúng một khách.

**Architecture:** Mở rộng `guest-mix` (hai bản API và web) thêm chi tiết nước Á; một repository riêng cho sửa số khách; `customer-identity` là nơi duy nhất chọn hồ sơ; một repository riêng cho gắn khách sau.

**Tech Stack:** Express 5, mysql2, vitest; React 19, react-query, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-12-27-quoc-tich-va-gan-khach-design.md`

## Global Constraints

- Migration 0105 chỉ thêm cột; code develop f136016 phải chạy được trên DB mới.
- Không push, merge, mở PR. Không đưa SĐT, tên khách thật hay bí mật vào repo. Không `git add -A`.
- Quy tắc bắt buộc chỉ áp dụng khi `features.guestMix` bật; 21GAM giữ form cũ.
- Máy chủ là nơi kiểm quyền và luật; web chỉ báo trước.
- Nút chạm tối thiểu 40px, vừa màn 360px.

## Review Focus

- Bản cũ sửa `guests_asian` sau khi đã tách nước: đọc ra chưa tách, tổng vẫn khớp.
- Hai máy cùng sửa số khách hoặc cùng gắn khách: máy sau nhận 409, không ghi đè.
- Gắn khách B cho booking đang lưu SĐT của A rồi sửa booking: không quay lại A.
- Tab Sheet có cả tiêu đề cũ và mới: báo lỗi, không ghi nhầm cột.
- Lễ tân xóa O/N đã tự điền: máy chủ không điền lại.

## Tasks

1. **Nền nhóm khách API** (`guest-mix.ts`, migration 0105, mọi câu INSERT/chép). Interfaces: `asianDetail?: AsianDetail`, `guestMixPlaceholders`, `GuestMixTotals.asianCountries`. Test `guest-mix.test.ts`, `guest-mix.mysql.test.ts`.
2. **Quy tắc bắt buộc ở API** (`visits/guest-rules.ts`: `requireGuestMix(mix, stored?)`, `requireGuestName(name)`; các route tạo và sửa). Test `guest-required.mysql.test.ts`.
3. **Sửa số khách ở API** (`visits/visit-guests.repository.ts`: `updateVisitGuests`, `updateBookingGuests`; route; nhãn nhật ký). Test `visit-guests.mysql.test.ts`.
4. **Hồ sơ khách ở API** (`customer-identity.ts` nhận `customerId`, bỏ tạo hồ sơ chỉ có tên; O/N tự điền; 💎). Sửa test cũ theo quy tắc mới.
5. **Gắn khách sau và danh sách chưa gắn ở API** (`visits/customer-link.repository.ts`: `linkCustomer`, `listUnlinked`; xóa hẳn truy được nhật ký mới). Test `customer-link.mysql.test.ts`.
6. **Tên gọi báo cáo ở API** (booking-export, zalo message, sheet-layout, sync, daily-rows). Test: tab tiêu đề cũ, tab mới, chạy lại nhiều lần.
7. **Nền web** (`domain/guest-mix.ts`, ô nhập lưới 2 cột, hợp đồng HTTP, mock).
8. **Các form web** (bắt buộc, gắn khi chạm gợi ý, O/N, "Khách lẻ" một chạm).
9. **"Sửa số khách" và "Gắn khách" trong khung bàn**, điện thoại và máy tính; màn "Chưa gắn khách" ở Tra cứu khách.
10. **Báo cáo Admin, bản text web, tài liệu, hướng dẫn Lễ tân.**
11. **Kiểm thử toàn bộ** (mysql:8.4, code develop trên DB mới, trình duyệt 360/390/1280 cho ba quán).
