# Rê chọn bàn trong chế độ Ghép bàn — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Trong chế độ Ghép bàn, chạm vào bàn rồi rê ngón tay chọn (hoặc bỏ chọn) mọi bàn đi qua.

**Architecture:** Hai hàm thuần (bàn đi qua trên một đoạn thẳng; lựa chọn mới theo kiểu tô) trong
`sweep-select.ts`. Canvas nhận prop `onTableSweep` và, khi có, coi chạm-rồi-di trên một bàn là rê chọn
thay cho di sơ đồ. Màn sơ đồ chỉ truyền prop này khi `pick.intent === "layout"`.

**Tech Stack:** React + TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-merge-mode-sweep-select-design.md`

## Global Constraints

- Chỉ trong chế độ Ghép bàn; không đổi kéo bàn ngoài chế độ này; không tự xác nhận khi nhấc tay.
- Chạm là rê ngay (không giữ). Chạm không di vẫn là chạm chọn/bỏ như cũ.
- Ô bàn thu vào 20% mỗi cạnh khi tính rê qua.
- Bỏ qua bàn: theo đúng luật chạm chọn hiện có. Chạm chọn ở chế độ Ghép không chặn bàn có khách (ghép
  thêm cho khách) và web không biết cờ ghép khác khu của máy chủ, nên rê cũng không chặn; máy chủ và
  `layoutSelection` vẫn báo khi Xác nhận. (Điều chỉnh so với spec: spec ghi "dùng chung luật với chạm chọn".)

## Review Focus

- Rê nhanh qua nhiều ghế bar giữa hai lần nhận vị trí: không sót ghế nào ở giữa.
- Quẹt sượt mép bàn cột bên cạnh: không chọn bàn đó.
- Rê bắt đầu trên bàn đã chọn: bỏ chọn, không bật/tắt xen kẽ.
- Chạm không di: vẫn là một lần chạm (không bị nuốt, không chọn hai lần).
- Hai ngón (chụm) giữa chừng: dừng rê, không chọn thêm.

---

### Task 1: Hàm thuần `sweep-select.ts`

**Files:** Create `web/src/features/floor/sweep-select.ts`, test `sweep-select.test.ts`.

**Interfaces — Produces:**
- `tablesAlongSegment(tables: { id: number; x: number; y: number; w: number; h: number }[], from: {x,y}, to: {x,y}, inset = 0.2): number[]` — id bàn theo thứ tự gặp trên đoạn, mỗi bàn một lần; ô thu vào `inset` mỗi cạnh; lấy mẫu dọc đoạn mỗi ≤ 2 đơn vị.
- `sweepSelection({ base, swept, membersOf, editMembers }): number[]` — `mode` = bỏ nếu bàn đầu (`swept[0]`) đã được chọn trong `base` (cả cụm của nó, hoặc riêng nó nếu thuộc `editMembers`), ngược lại thêm; mỗi bàn trong `swept` áp đơn vị (riêng bàn nếu thuộc `editMembers`, không thì `membersOf(id)`).

- [ ] Test: đoạn dọc qua 9 dải ghế (h 30, khe 6) trả đủ 9 theo thứ tự; đoạn sượt mép 3 đơn vị của ô bên cạnh không trả ô đó; đoạn dài một bước (chỉ hai đầu) vẫn trả ghế giữa.
- [ ] Test: thêm cả cụm khi rê qua một bàn của cụm; bắt đầu trên bàn đã chọn thì bỏ mọi bàn đi qua; rê qua bàn đã chọn khi đang thêm không bỏ nó; `editMembers` thêm/bỏ từng bàn.
- [ ] Chạy thấy đỏ, viết hàm, chạy thấy xanh.

### Task 2: Canvas + màn sơ đồ

**Files:** Modify `floor-canvas.tsx`, `floor-page.tsx`.

**Interfaces — Consumes:** Task 1. **Produces:** prop `onTableSweep?: (sweptIds: number[], phase: "move" | "end") => void` trên `InteractiveProps`.

- [ ] Canvas: pointerdown một ngón trên bàn khi có `onTableSweep` → ghi điểm bắt đầu (toạ độ sơ đồ) và bàn đầu, không gài kéo bàn. Di > 6px → bắt đầu rê (capture, `entry.dragged = true`), mỗi lần di cộng `tablesAlongSegment(điểm trước, điểm này)` vào danh sách, gọi `onTableSweep(list, "move")` khi danh sách dài thêm. Nhả tay → `onTableSweep(list, "end")` và chặn click. Ngón thứ hai / cancel → `"end"`.
- [ ] Màn sơ đồ: khi `pick.intent === "layout"`, truyền `onTableSweep`: lần gọi đầu chụp `base = pickSelection`; mỗi lần đặt `pickSelection = sweepSelection(...)` với `membersOf = layoutMembers(model, id)` và `editMembers` như `toggleLayoutTable`; `"end"` xoá ảnh chụp.
- [ ] Typecheck, test sơ đồ, lint; thử trên mock MID9 (rê Bar9→Bar5, rê bỏ chọn, chạm thường).
- [ ] Commit.
