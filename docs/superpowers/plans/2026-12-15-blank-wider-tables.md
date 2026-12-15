# Sắp lại sơ đồ Blank: kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Ô bàn Blank rộng 96 để đọc được tên khách, và kéo bàn vào khối Bếp mở để hủy.

**Architecture:** Toạ độ đổi trong `venue-12.ts`. `VenueLayout` thêm `cancelZone` tuỳ chọn; canvas vẽ lớp phủ ô hủy ở đó khi kéo, dùng lại phần nhận ngón tay qua `data-cancel-zone` và quy tắc hủy sẵn có.

**Tech Stack:** React, TypeScript, SVG, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-blank-wider-tables-design.md`

## Global Constraints

- MID9 và cơ sở 1 không đổi hình, không đổi ô hủy.
- Không đổi quy tắc hủy (`planDropOnCancelZone`), sức chứa, thứ tự bàn và khu.
- Chữ trên màn hình bằng tiếng Việt, giữ nguyên "Thả vào đây để huỷ".
- Chưa commit khi người dùng chưa yêu cầu.

## Review Focus

- Máy cao giãn dọc: ô hủy phải giãn theo Bếp mở (Task 2).
- Sơ đồ chỉ xem hoặc không kéo: không có ô hủy (Task 2).
- Kéo chéo từ cột này sang cột kia: thả lên bàn vẫn là đổi/ghép, không thành hủy (Task 4).
- Thả bàn trống vào ô hủy: không làm gì, ô màu xám (Task 4).
- Chữ "BẾP MỞ" không lẫn với chữ của ô hủy (Task 2, nền kín).

### Task 1: Bố cục

**Files:** `web/src/domain/venue-layout/{types,grid-venue,venue-12,index}.ts`, `new-venues.test.ts`, `api/database/venues/venue-12.json`

**Produces:**
- `VenueLayout.cancelZone?: Rect & { guide: string }`, hằng `CANCEL_ZONE: (Rect & { guide: string }) | null`
- `GridBlock.horizontalLabel?: boolean`, `GridVenueOptions.cancelZone?: { blockId: string; guide: string }`

- [x] Test: mọi bàn `w` = 96; mép trái cột trái 37, mép phải cột phải 319; mép trên Bếp mở = S4, mép dưới = S1; mép trên A1 = DUNG1; `cancelZone` = `{x:223,y:195,width:96,height:192,guide:"Kéo vào khu Bếp mở"}`; MID9 và cơ sở 1 không có `cancelZone`; "S4 - Dương Thị Mai" hiện đủ.
- [x] Chạy thấy hỏng, sửa, chạy `pnpm --dir web venues:export`, chạy lại thấy qua.

### Task 2: Ô hủy trên canvas

**Files:** tạo `web/src/features/floor/cancel-drop-zone.tsx`, `cancel-drop-zone.test.ts`; sửa `bar-guest-list.tsx`, `floor-canvas.tsx`

**Produces:**
- `type CancelDropState = "idle" | "armed" | "blocked"`
- `CancelDropZone({ state, hint })` (chuyển từ `bar-guest-list.tsx`)
- `CancelZoneOverlay({ state, hint, zone, view, stretchY })`

- [x] Test: overlay đặt đúng chỗ với `stretchY` 1 và 1,2; có `data-cancel-zone`; ghi gợi ý khi `armed`; canvas Blank không kéo thì không có `data-cancel-zone`.
- [x] Sửa rồi chạy lại.

### Task 3: Chú giải

**Files:** `status-legend.tsx`, `multi-venue-render.test.ts`

- [x] Test: Blank có "Kéo vào khu Bếp mở", không có "khung khách quầy bar"; MID9 ngược lại.
- [x] Sửa rồi chạy lại.

### Task 4: Kiểm tra thật

- [x] Toàn bộ test web, typecheck, lint.
- [x] Trình duyệt 375×812 và 375×667: kéo tách nhóm, hủy đặt bàn, trả bàn, bàn trống, kéo sang cột kia; xem màn Thanh toán.
