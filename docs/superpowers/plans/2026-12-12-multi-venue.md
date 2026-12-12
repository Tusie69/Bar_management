# Mở rộng 21GAM cho 3 cơ sở — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một bộ code phục vụ 3 cơ sở (21GAM hiện tại, MID9, Blank) trên 3 subdomain, chung một MySQL, mỗi cơ sở là một organization riêng nên khách/tài khoản/dữ liệu tách hẳn.

**Architecture:** API giữ nguyên mô hình "một tiến trình = một cặp `ORGANIZATION_ID`/`VENUE_ID`", chạy 3 instance (systemd template). Web chọn khung sơ đồ theo `VITE_VENUE_ID` lúc build; thư mục `web/src/domain/venue-layout/` chứa một file layout cho mỗi cơ sở và vẫn xuất các hằng số cũ (`FLOOR_W`, `TABLES`, `ZONES`…) cho cơ sở đang build, nên phần lớn code tiêu thụ không đổi. Dữ liệu bàn cho DB sinh từ chính file layout ra JSON, rồi script provisioning nạp JSON đó.

**Tech Stack:** React 19 + Vite 8 + Vitest (web), Express 5 + mysql2 + Vitest/Supertest (api), MySQL 9.7, Nginx, systemd, bash.

**Spec:** `docs/superpowers/specs/2026-12-12-multi-venue-design.md`

## Global Constraints

- Cơ sở 1 (org 1 / venue 1, code `21GAM`) không đổi một toạ độ, một dòng dữ liệu hay một dòng text export nào.
- **Id cơ sở mới: MID9 = organization 11 / venue 11, Blank = organization 12 / venue 12.** (Không dùng 2/3 vì `api/database/seeds/demo.sql` đã dùng org/venue 2 làm cơ sở giả cho test cách ly.) Code: `MID9`, `BLANK`. Tên hiển thị: `MID9`, `Blank`.
- Subdomain: `mid9.gam21ofhanoi.com`, `blank.gam21ofhanoi.com` (chữ thường).
- Sức chứa: ghế bar = 1, mọi bàn khác = 4.
- MID9: B1–B10 là ghế bar `BAR_SEAT`, mã `BAR01`…`BAR10`, `seq_no` 1…10 (B1 → BAR01). Giữ quy ước mã `BAR..` để mọi logic ghế bar hiện có (`barSeatCode`, `/^BAR/`, "Ghế Bar N") chạy nguyên.
- Khu chứa ghế bar luôn có code `BAR` ở mọi cơ sở.
- Sơ đồ mới xoay dọc (xoay ảnh 90° theo chiều kim đồng hồ), vẽ trong khung `FLOOR_W × FLOOR_H = 374 × 732`, tường `WALL_BOUNDS = {x:2,y:2,w:370,h:702}` như cơ sở 1.
- Mã bàn/khu là ASCII (cột `ascii_bin`); tên tiếng Việt nằm ở `display_name`/`name`.
- Migration forward-only; không seed/migrate DB thật trong test; test MySQL chỉ chạy trên DB hậu tố `_test`.
- Không đọc/in `.env`; khoá điện thoại và secret dùng chung giữa 3 instance.
- Mọi mutation giữ RBAC, CSRF, idempotency, optimistic concurrency, operation_log như hiện có.

## Review Focus

1. Cơ sở 1 hiển thị y như trước khi tách layout — Task 1 có snapshot hình học venue 1.
2. Cookie phiên của subdomain này mang sang API cơ sở khác phải bị từ chối (401) — Task 6.
3. Cùng một SĐT đặt bàn ở 2 cơ sở → 2 hồ sơ khách riêng; tra cứu ở cơ sở này không thấy tên khách cơ sở kia — Task 5.
4. Build với `VITE_VENUE_ID` chưa có layout (vd. 99) phải hỏng ngay với thông báo rõ — Task 1.
5. Cơ sở không có quầy bar/cửa kiểu cơ sở 1 (Blank không có BAR, không có `entrance`) vẫn render floor, mobile map, payment map không lỗi — Task 3.
6. Export text Zalo của cơ sở không có khu `A` vẫn có dòng "-BC (Bàn Chờ +n)" — Task 7.

---

### Task 1: Tách `venue-layout.ts` thành layout theo cơ sở (venue 1 giữ nguyên)

**Files:**
- Create: `web/src/domain/venue-layout/types.ts`, `web/src/domain/venue-layout/venue-1.ts`, `web/src/domain/venue-layout/index.ts`
- Delete: `web/src/domain/venue-layout.ts` (nội dung chuyển sang `venue-1.ts` + `types.ts`; đường import `@/domain/venue-layout` giữ nguyên nhờ `index.ts`)
- Modify: `web/src/features/floor/bar-guest-rows.ts` (`DEFAULT_BAR_GUEST_LIST_BOUNDS` lấy từ layout), `web/src/features/floor/floor-visual-rules.ts` (dòng `baseObstacles.push({ left: 170, top: 340, right: 196, bottom: 674 })` → `BAR_OBSTACLE` của layout, bỏ qua khi `null`), `web/src/features/floor/floor-canvas.tsx` và `web/src/features/payment/payment-floor-map.tsx` (dùng `outerWallPath`/`entrancePath` của layout; `entrancePath === null` thì không vẽ cửa)
- Test: `web/src/domain/venue-layout/venue-layout.test.ts`, fixture `web/src/domain/venue-layout/__snapshots__/venue-1.geometry.json`

**Interfaces:**
- Produces (trong `types.ts`):
  ```ts
  export type ZoneCode = string
  export interface Rect { x: number; y: number; width: number; height: number }
  export interface VenueLayout {
    venueId: number
    floorW: number
    floorH: number
    wallBounds: { x: number; y: number; w: number; h: number }
    waitlistMarker: { x: number; y: number; width: number; height: number; touchHeight: number }
    tables: TableSpec[]
    barSeats: BarSeatSpec[]
    zones: ZoneSpec[]            // thứ tự mảng = thứ tự hiển thị khu
    combinations: CombinationSpec[]
    fixtures: FixtureSpec[]
    outerWallPath: (s?: number) => string
    entrancePath: ((s?: number) => string) | null
    barObstacle: Rect | null
    barGuestListBounds: Rect | null
  }
  ```
  `TableSpec`, `BarSeatSpec`, `ZoneSpec`, `CombinationSpec`, `FixtureSpec`, `FixtureKind`, `SeatingStyle` chuyển nguyên sang `types.ts` (riêng `zone: ZoneCode` giờ là `string`).
- Produces (trong `index.ts`):
  - `getVenueLayout(venueId: number): VenueLayout` — ném `Error("Chưa có sơ đồ bàn cho cơ sở ${venueId}.")` nếu không có.
  - `venueLayout: VenueLayout = getVenueLayout(runtimeConfig.venueId)`.
  - Re-export giữ tên cũ, lấy từ `venueLayout`: `FLOOR_W`, `FLOOR_H`, `WALL_BOUNDS`, `WAITLIST_MARKER`, `TABLES`, `BAR_SEATS`, `ZONES`, `COMBINATIONS`, `FIXTURES`, `BAR_OBSTACLE`, `BAR_GUEST_LIST_BOUNDS`, `POSITION_COUNT`, `outerWallPath`, `entrancePath`; giữ nguyên `BAR_SEAT_SIZE`, `barSeatCode`, `stretchPlanY`, `PLAN_STRETCH_ANCHOR_Y`, `zoneBounds(code)`, `barCounterPath` (chuyển sang `venue-1.ts`, chỉ venue 1 dùng).
  - Registry: `const LAYOUTS: Record<number, VenueLayout> = { 1: venue1 }` (Task 3 thêm 11, 12).

- [ ] **Step 1: Chụp snapshot hình học venue 1 TRƯỚC khi sửa.** Viết script tạm (không commit) import các export hiện tại của `@/domain/venue-layout` và ghi `__snapshots__/venue-1.geometry.json` gồm `{ FLOOR_W, FLOOR_H, WALL_BOUNDS, WAITLIST_MARKER, TABLES, BAR_SEATS, ZONES, COMBINATIONS, FIXTURES, outerWall: outerWallPath(), outerWall13: outerWallPath(1.3), entrance: entrancePath(), entrance13: entrancePath(1.3), barGuestListBounds: DEFAULT_BAR_GUEST_LIST_BOUNDS, barObstacle: {x:170,y:340,width:26,height:334} }`.

- [ ] **Step 2: Viết test**
  ```ts
  test("venue 1 layout không đổi so với snapshot trước khi tách", () => {
    const l = getVenueLayout(1)
    expect({ FLOOR_W: l.floorW, FLOOR_H: l.floorH, WALL_BOUNDS: l.wallBounds, WAITLIST_MARKER: l.waitlistMarker,
      TABLES: l.tables, BAR_SEATS: l.barSeats, ZONES: l.zones, COMBINATIONS: l.combinations, FIXTURES: l.fixtures,
      outerWall: l.outerWallPath(), outerWall13: l.outerWallPath(1.3),
      entrance: l.entrancePath!(), entrance13: l.entrancePath!(1.3),
      barGuestListBounds: l.barGuestListBounds, barObstacle: l.barObstacle,
    }).toEqual(snapshot)
  })
  test("venue chưa có sơ đồ thì báo lỗi rõ", () => {
    expect(() => getVenueLayout(99)).toThrow("Chưa có sơ đồ bàn cho cơ sở 99.")
  })
  test("re-export mặc định là venue 1 khi VITE_VENUE_ID không đặt", () => {
    expect(TABLES).toBe(getVenueLayout(1).tables)
  })
  ```
- [ ] **Step 3: Chạy** `pnpm --dir web exec vitest run src/domain/venue-layout` — Expected: FAIL (module `venue-layout/index` chưa có `getVenueLayout`).
- [ ] **Step 4: Tách file** theo Interfaces; sửa 4 file tiêu thụ ở mục Files cho `BAR_OBSTACLE`, `BAR_GUEST_LIST_BOUNDS`, `entrancePath` có thể `null` (floor-canvas dòng ~375, ~518, ~1333; payment-floor-map dòng ~310–312 đều phải chịu được fixture vắng mặt).
- [ ] **Step 5: Chạy** `pnpm --dir web exec vitest run` + `pnpm --dir web typecheck` + `pnpm --dir web lint` — Expected: tất cả PASS, kể cả `floor-canvas.test.ts`, `phone-plan-fit.test.ts`, `symbols.test.ts`.
- [ ] **Step 6: Xoá script tạm, commit**
  ```bash
  git add web/src/domain/venue-layout web/src/features/floor web/src/features/payment
  git commit -m "refactor(web): tách sơ đồ bàn theo cơ sở, cơ sở 1 giữ nguyên"
  ```

### Task 2: Bỏ giả định "chỉ có khu A/B/C/BAR" ở web

**Files:**
- Modify: `web/src/features/floor/floor-page.tsx` (mảng option dòng ~40–43), `web/src/features/floor/floor-timeline.tsx` (dòng 26), `web/src/features/mobile/map.tsx` (dòng ~61–64), `web/src/features/reports/reports-page.tsx` (dòng ~89–92), `web/src/features/shift-overview/shift-overview-selectors.ts` (`OVERVIEW_ZONE_ORDER`), `web/src/services/mock/derive.ts` (dòng 76 fallback `"A"`, dòng 1104), `web/src/services/mock/seed.ts`, `web/src/services/mock/booking-export.ts` (dòng ~114–116), `web/src/services/mock/table-turns.ts` (dòng ~20, 29)
- Create: hàm trong `web/src/domain/venue-layout/index.ts`
- Test: `web/src/domain/venue-layout/zone-options.test.ts`, `web/src/services/mock/multi-venue-mock.test.ts`

**Interfaces:**
- Consumes: `getVenueLayout`, `venueLayout` (Task 1).
- Produces: `zoneOptions(layout: VenueLayout = venueLayout): { code: ZoneCode; label: string }[]` — theo thứ tự `layout.zones`, `label = zone.name` (venue 1 cho đúng `Khu A/Khu B/Khu C` và cho BAR giữ nhãn hiện tại ở từng màn: floor/mobile dùng `"Bar"`, reports dùng `"Quầy Bar"` — truyền qua tham số `barLabel?: string`).
- Produces: mock seed theo cơ sở: `buildSeed(layout: VenueLayout)`; mock chọn `venueLayout`.

- [ ] **Step 1: Viết test**
  ```ts
  test("zoneOptions venue 1 giữ đúng thứ tự cũ", () => {
    expect(zoneOptions(getVenueLayout(1), "Bar").map((o) => o.code)).toEqual(["A", "B", "C", "BAR"])
  })
  test("mock chạy được với layout không có khu A", async () => {
    vi.stubEnv("VITE_VENUE_ID", "11"); vi.resetModules()
    const { createMockApi } = await import("@/services/mock/server")   // tên factory theo file hiện có
    const api = createMockApi()
    const floor = await api.getFloor(/* ngày hôm nay */)
    expect(floor.tables.some((t) => t.code === "V1")).toBe(true)
    expect(floor.tables.some((t) => t.code === "A1")).toBe(false)
  })
  ```
  (Test thứ hai chỉ chạy được sau Task 3; đánh dấu `test.todo` ở task này, bật lại ở Task 3 Step 6.)
  Lưu ý: thứ tự `ZONES` của venue 1 hiện là C, B, A, BAR — `zoneOptions` cho venue 1 phải trả A, B, C, BAR như các màn đang hiển thị; thêm `displayOrder?: ZoneCode[]` vào `VenueLayout` (venue 1: `["A","B","C","BAR"]`, mặc định = thứ tự `zones`).
- [ ] **Step 2: Chạy** test — Expected: FAIL (`zoneOptions` chưa có).
- [ ] **Step 3: Cài `zoneOptions`**, thay các mảng cứng ở mục Files bằng `zoneOptions(...)`; mock `booking-export.ts`/`table-turns.ts` lấy mã bàn từ `venueLayout.tables` thay vì liệt kê cứng (venue 1 phải sinh ra đúng danh sách cũ — test mock hiện có giữ điều đó). Giữ các so sánh `zone === "BAR"` (quy ước Global Constraints).
- [ ] **Step 4: Chạy** `pnpm --dir web exec vitest run` + typecheck + lint — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "refactor(web): danh sách khu đọc từ sơ đồ cơ sở"` (chỉ add các file ở mục Files).

### Task 3: Sơ đồ MID9 và Blank (xoay dọc)

**Files:**
- Create: `web/src/domain/venue-layout/portrait.ts`, `web/src/domain/venue-layout/sources/mid9.source.ts`, `web/src/domain/venue-layout/sources/blank.source.ts`, `web/src/domain/venue-layout/venue-11.ts`, `web/src/domain/venue-layout/venue-12.ts`
- Modify: `web/src/domain/venue-layout/index.ts` (registry `{1, 11, 12}`)
- Test: `web/src/domain/venue-layout/new-venues.test.ts`, `web/src/features/floor/multi-venue-render.test.tsx`

**Interfaces:**
- Produces (`portrait.ts`):
  ```ts
  export interface ImageSpot { code: string; displayName: string; zone: ZoneCode; kind: "TABLE" | "BAR_SEAT";
    seqNo?: number; cx: number; cy: number; w: number; h: number }
  export interface ImageFixture { id: string; kind: FixtureKind; label: string; x: number; y: number; w: number; h: number }
  export interface ImagePlan { imageW: number; imageH: number; spots: ImageSpot[]; fixtures: ImageFixture[] }
  export function toPortrait(plan: ImagePlan, opts?: { padding?: number; minTable?: number }):
    { tables: TableSpec[]; barSeats: BarSeatSpec[]; fixtures: FixtureSpec[]; scale: number }
  ```
  Thuật toán: xoay chiều kim đồng hồ `(x, y) → (imageH − y, x)`, đổi chỗ `w/h`; lấy bbox của mọi spot + fixture sau xoay; `k = min((370 − 2·padding)/bboxW, (702 − 2·padding)/bboxH)` (padding mặc định 16); co giãn đều, căn giữa trong `WALL_BOUNDS`, làm tròn số nguyên; bàn `TABLE` có `w/h` < `minTable` (mặc định 32) thì nâng lên `minTable` quanh tâm. Ghế bar → `BarSeatSpec { no: seqNo, x, y }`. Fixture → `FixtureSpec` có `d` là path chữ nhật, `labelAt` ở tâm, `estimated: false`. `capacity`: TABLE 4. `seating: "none"`, `isSpare: false`.
- Produces: `venue-11.ts`/`venue-12.ts` xuất `VenueLayout` với `venueId`, `zones` (bên dưới), `outerWallPath = (s=1) => \`M2 2 H372 V${stretchPlanY(704, s)} H2 Z\``, `entrancePath: null`, `barObstacle` = rect fixture BAR (MID9) / `null` (Blank), `barGuestListBounds` (MID9: ô chữ nhật cạnh quầy BAR phía trong phòng, không đè bàn — người làm chọn, test kiểm; Blank: `null`), `combinations: []`, `waitlistMarker` đặt vào chỗ trống (test kiểm không đè bàn/fixture).

**Toạ độ nguồn (tâm, pixel trên ảnh người dùng gửi; người làm được nhích ±6px nếu test chồng lấn hỏng):**

MID9 — `imageW 948, imageH 562`; bàn mặc định `w 46, h 50`, ghế bar `w 40, h 50`:
- V7 (153,152) · V6 (123,231) · V5 (123,292) · V4 (122,362) · V3 (179,359) · V2 (233,359) · V1 (289,360) — khu `V` "Khu V"
- Ghế bar (khu `BAR` "Quầy Bar"): BAR10/B10 (271,210) · BAR09 (333,233) · BAR08 (376,233) · BAR07 (417,233) · BAR06 (459,233) · BAR05 (500,233) · BAR04 (545,233) · BAR03 (581,232) · BAR02 (614,232) · BAR01 (655,229)
- D6 (376,359) · D5 (434,359) · D4 (489,359) · D3 (550,360) · D2 (631,360) · D1 (677,360) — khu `D` "Khu D"
- E2 (738,271) · E1 (738,313) — khu `E` "Khu E"
- G3 (864,241) · G2 (864,301) · G1 (864,364) — khu `G` "Khu G"
- Fixture: `bar-counter` "BAR" rect x 323, y 150, w 340, h 45 · `block` "Cửa" rect x 770, y 383, w 60, h 50
- Thứ tự `zones`: V, D, BAR, E, G

Blank — `imageW 1125, imageH 613`; bàn mặc định `w 44, h 54`:
- VIP (162,329) "VIP" khu `VIP` "VIP" · B1 (316,265) · B2 (395,265) khu `B` "Khu B"
- S6 (280,394) · S5 (348,394) · S4 (418,394) · S3 (484,394) · S2 (549,394) · S1 (606,394, w 38) khu `S` "Khu S"
- A1 (761,287, w 76) khu `A` "Khu A" · DUNG (758,391, w 138, h 60) displayName "Bàn Đứng" khu `DUNG` "Bàn Đứng"
- N2 (933,287) · N4 (1048,286) · N1 (931,384) · N3 (1049,385) khu `N` "Khu N"
- Fixture: `block` "Bếp mở" rect x 480, y 238, w 210, h 37 · `block` "Cửa" rect x 825, y 222, w 40, h 40
- Thứ tự `zones`: VIP, B, S, A, DUNG, N

Mọi khu `isBookable: true, isWaitingArea: false`; `rects` = bbox các bàn trong khu sau xoay; `label` đặt sát bbox, không đè bàn.

- [ ] **Step 1: Viết test** (`new-venues.test.ts`, chạy cho cả 11 và 12):
  ```ts
  test.each([11, 12])("cơ sở %i: mọi bàn nằm trong tường", (id) => { /* mọi tâm ± nửa kích thước ⊂ wallBounds */ })
  test.each([11, 12])("cơ sở %i: không bàn/ghế/fixture/nút chờ nào chồng nhau (khe ≥ 2)", (id) => { ... })
  test("MID9 có đúng bộ mã", () => {
    const l = getVenueLayout(11)
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["D1","D2","D3","D4","D5","D6","E1","E2","G1","G2","G3","V1","V2","V3","V4","V5","V6","V7"])
    expect(l.barSeats.map((s) => s.no)).toEqual([1,2,3,4,5,6,7,8,9,10])
    expect(l.tables.every((t) => t.capacity === 4)).toBe(true)
  })
  test("Blank có đúng bộ mã và không có ghế bar", () => {
    const l = getVenueLayout(12)
    expect(l.tables.map((t) => t.code).sort()).toEqual(
      ["A1","B1","B2","DUNG","N1","N2","N3","N4","S1","S2","S3","S4","S5","S6","VIP"])
    expect(l.barSeats).toEqual([]); expect(l.barObstacle).toBeNull()
  })
  test("xoay dọc: MID9 V7 ở phía trên G1, cửa ở nửa dưới", () => { ... })
  test("toPortrait: điểm (0,0) ảnh rộng → góc phải trên sau xoay", () => { ... })
  ```
  `multi-venue-render.test.tsx`: với `vi.stubEnv("VITE_VENUE_ID", "12")` + `vi.resetModules()`, render `FloorCanvas`, mobile map và `PaymentFloorMap` với dữ liệu mock — Expected không ném lỗi và có phần tử `aria-label` "Bàn S1…".
- [ ] **Step 2: Chạy** `pnpm --dir web exec vitest run src/domain/venue-layout src/features/floor/multi-venue-render.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Cài `toPortrait`**, hai file nguồn, `venue-11.ts`, `venue-12.ts`, registry.
- [ ] **Step 4: Chạy lại** — Expected: PASS. Nếu chồng lấn hỏng, nhích toạ độ nguồn (ghi chú trong file nguồn), không nới ngưỡng test.
- [ ] **Step 5: Xem bằng mắt** `VITE_VENUE_ID=11 pnpm dev:web` rồi `=12` ở 375×812 và desktop; chụp màn hình gửi người dùng duyệt.
- [ ] **Step 6: Bật lại test mock `test.todo` của Task 2**, chạy toàn bộ web test + typecheck + lint — PASS.
- [ ] **Step 7: Commit** `git commit -m "feat(web): sơ đồ bàn MID9 và Blank"`.

### Task 4: Sinh dữ liệu bàn cho DB từ layout

**Files:**
- Create: `web/scripts/export-venue-data.ts`, `api/database/venues/venue-11.json`, `api/database/venues/venue-12.json`
- Modify: `web/package.json` (script `"venues:export": "tsx scripts/export-venue-data.ts"`)
- Test: `web/src/domain/venue-layout/venue-data.test.ts`

**Interfaces:**
- Consumes: `getVenueLayout` (Task 1, 3).
- Produces: `buildVenueData(layout: VenueLayout, meta: VenueMeta): VenueData` (export trong `web/src/domain/venue-layout/venue-data.ts`) và file JSON cùng dạng:
  ```ts
  interface VenueMeta { organizationId: number; venueId: number; code: string; name: string; exportZoneOrder: string[] }
  interface VenueData {
    organization: { id: number; code: string; name: string }
    venue: { id: number; code: string; name: string }
    exportZoneOrder: string[]
    zones: { code: string; name: string; sortOrder: number; isBookable: boolean }[]
    tables: { code: string; displayName: string; zone: string; kind: "TABLE" | "BAR_SEAT"; capacity: number;
      seqNo: number | null; posX: number; posY: number; width: number; height: number }[]
  }
  ```
  Meta: 11 → `{ code "MID9", name "MID9", exportZoneOrder ["V","D","BAR","E","G"] }`; 12 → `{ code "BLANK", name "Blank", exportZoneOrder ["VIP","B","S","A","DUNG","N"] }`. Ghế bar: `code = barSeatCode(no)`, `displayName "Ghế Bar N"`, `capacity 1`, `width = height = BAR_SEAT_SIZE`. `displayName` bàn: "Bàn " + code, trừ DUNG ("Bàn Đứng"), VIP ("Bàn VIP"). JSON viết `JSON.stringify(data, null, 2) + "\n"`.

- [ ] **Step 1: Viết test** — `expect(buildVenueData(getVenueLayout(11), META[11])).toEqual(JSON.parse(readFileSync("../api/database/venues/venue-11.json")))` (tương tự 12): bắt lệch giữa layout web và dữ liệu DB.
- [ ] **Step 2: Chạy** — FAIL (chưa có file).
- [ ] **Step 3: Cài `buildVenueData` + script**, chạy `pnpm --dir web venues:export` sinh 2 file JSON.
- [ ] **Step 4: Chạy test** — PASS.
- [ ] **Step 5: Commit** `git commit -m "feat: dữ liệu bàn MID9/Blank sinh từ sơ đồ web"`.

### Task 5: Script provisioning cơ sở mới + test cách ly khách

**Files:**
- Create: `api/src/database/provision-venue.ts` (logic), `api/scripts/provision-venue.ts` (CLI)
- Modify: `api/package.json` (`"venue:provision": "tsx scripts/provision-venue.ts"`), `docs/deploy.md`
- Test: `api/test/provision-venue.mysql.test.ts`, `api/test/multi-venue-isolation.mysql.test.ts`

**Interfaces:**
- Consumes: JSON `VenueData` (Task 4) — khai báo lại type ở `api/src/database/provision-venue.ts` (api không import code web).
- Produces: `provisionVenue(connection: PoolConnection, data: VenueData): Promise<{ created: boolean }>` — một transaction: `organizations`, `venues`, `venue_settings` (`quick_times` = `["21:00","21:30","22:00","22:30"]`, `export_zone_order` = `data.exportZoneOrder`), 7 `booking_sources` (HOTLINE, FANPAGE, ZALO, SHAREHOLDER, STAFF, SOCIAL, OTHER — tên/thứ tự như `docs/deploy.md`, không chỉ định id), một `floors`, `zones`, `dining_tables`; mọi INSERT dạng `ON DUPLICATE KEY UPDATE` theo khoá duy nhất `(venue_id, code)`. Từ chối (`Error`) khi: `venue.id === 1` hoặc `organization.id === 1`; org id đã tồn tại với `code` khác; venue id đã tồn tại thuộc org khác.
- CLI: `pnpm --dir api venue:provision --file database/venues/venue-11.json` — hỏi gõ đúng `venue.code` để xác nhận (như `auth:bootstrap`), in số khu/bàn đã ghi.

- [ ] **Step 1: Viết test** `provision-venue.mysql.test.ts`:
  - chạy `provisionVenue` với venue-11.json hai lần → số dòng `zones`/`dining_tables` của venue 11 = 5 / 28 cả hai lần; `venue_settings.export_zone_order` = `["V","D","BAR","E","G"]`;
  - checksum (`SELECT code,pos_x,pos_y,width,height,capacity FROM dining_tables WHERE venue_id=1 ORDER BY code`) trước = sau;
  - JSON sửa `organization.id = 1` → reject "không được ghi đè cơ sở 1"; org 11 có sẵn với code khác → reject.
- [ ] **Step 2: Viết test** `multi-venue-isolation.mysql.test.ts`: provision 11 và 12; tạo app cho org 11 và org 12 (cách các test MySQL hiện có dựng app với env, vd. `sessions-1-2-3.mysql.test.ts`), tạo booking cùng SĐT `0901234567` ở cả hai với tên khác nhau → `SELECT COUNT(*) FROM customers WHERE phone_hmac = ?` = 2; tra cứu lễ tân ở org 11 theo 3 số cuối không trả tên khách của org 12.
- [ ] **Step 3: Chạy** (env theo ghi chú DB test local) `pnpm --dir api exec vitest run test/provision-venue.mysql.test.ts test/multi-venue-isolation.mysql.test.ts` — FAIL.
- [ ] **Step 4: Cài** `provisionVenue` + CLI; thêm mục "Thêm một cơ sở" vào `docs/deploy.md` (provision → bootstrap → env/systemd/nginx ở Task 8).
- [ ] **Step 5: Chạy lại** + `pnpm --dir api typecheck` + `lint` — PASS.
- [ ] **Step 6: Commit** `git commit -m "feat(api): provisioning cơ sở mới từ dữ liệu sơ đồ"`.

### Task 6: Bootstrap gắn tài khoản có sẵn + chặn phiên chéo cơ sở

**Files:**
- Create: `api/src/auth/bootstrap-membership.ts`
- Modify: `api/src/auth/bootstrap-admin.ts`
- Test: `api/test/bootstrap-membership.mysql.test.ts`, `api/test/cross-venue-session.mysql.test.ts`

**Interfaces:**
- Produces: `attachExistingUser(connection, { username: string; organizationId: number; venueId: number; roleId: number; accessLevel: string | null }): Promise<void>` — tạo `memberships` + `membership_roles`; ném `Error("Tài khoản đã là thành viên của tổ chức này.")` nếu đã có membership; ném `Error("Không tìm thấy tài khoản.")` nếu username không tồn tại hoặc `DISABLED`.
- CLI: `bootstrap-admin.ts` nhận cờ `--existing-user`: bỏ kiểm tra "Username đã tồn tại", bỏ hỏi mật khẩu, vẫn hỏi chuỗi xác nhận, gọi `attachExistingUser`. Không cờ → hành vi cũ y nguyên.

- [ ] **Step 1: Viết test** `bootstrap-membership.mysql.test.ts`: user có membership org 1 → `attachExistingUser` org 11 role OWNER → có 2 membership; gọi lần hai → reject "đã là thành viên"; username lạ → reject.
- [ ] **Step 2: Viết test** `cross-venue-session.mysql.test.ts`: user thuộc org 1 và 11; đăng nhập ở app org 1 lấy cookie + CSRF; gọi `GET /api/v1/auth/session` (route phiên hiện có) ở app org 11 với cookie đó → 401; đăng nhập trực tiếp ở app org 11 → 200 và `venueId` = 11.
- [ ] **Step 3: Chạy** — FAIL (hàm chưa có; test 401 có thể đã PASS — nếu vậy giữ nó làm test hồi quy).
- [ ] **Step 4: Cài** `attachExistingUser` và cờ CLI.
- [ ] **Step 5: Chạy lại** + typecheck + lint — PASS.
- [ ] **Step 6: Commit** `git commit -m "feat(api): bootstrap gắn tài khoản có sẵn vào cơ sở mới"`.

### Task 7: Export text Zalo theo thứ tự khu của từng cơ sở

**Files:**
- Modify: `api/src/modules/bookings/booking-export.ts` (`ZONE_ORDER`, `ZONE_LABEL`, vòng lặp dòng ~459–475, query dòng ~512)
- Test: `api/test/booking-export.test.ts` (thêm case), `api/test/tu51-export-text.test.ts` (phải PASS không sửa)

**Interfaces:**
- Produces: `DailyBookingTextInput` thêm `zoneOrder: string[]` và `zoneNames: Record<string, string>`. Repository đọc `venue_settings.export_zone_order`; thiếu thì `['A','B','C','BAR']` (venue 1). Nhãn khu: `ZONE_LABEL` cũ cho A/B/C/BAR, khu khác = `zoneName.toUpperCase()` (không thêm tiền tố "KHU " lần nữa). Dòng "-BC (Bàn Chờ +n):" đặt ở khu **đầu tiên** của `zoneOrder` (venue 1 vẫn là A). Thứ tự bàn trong khu không có trong `FIXED_TABLE_ORDER`: ghế bar theo `seq_no`, bàn theo so sánh tự nhiên (`localeCompare(…, undefined, { numeric: true })`).

- [ ] **Step 1: Viết test**: input MID9 (zoneOrder `["V","D","BAR","E","G"]`, 1 booking ở V2, waitlistCount 3) → text có `"KHU V\n\n-BC (Bàn Chờ +3):"` và mục `KHU V` đứng trước `KHU D`; V2 đứng sau V1 nhưng trước V10 nếu có (natural sort).
- [ ] **Step 2: Chạy** — FAIL.
- [ ] **Step 3: Cài.**
- [ ] **Step 4: Chạy** toàn bộ test export (`pnpm --dir api exec vitest run test/booking-export.test.ts test/tu51-export-text.test.ts test/export-from-floor-layout.test.ts`) — PASS, các test venue 1 không sửa.
- [ ] **Step 5: Commit** `git commit -m "feat(api): export text theo thứ tự khu của cơ sở"`.

### Task 8: Triển khai nhiều cơ sở trên VPS

**Files:**
- Create: `deploy/systemd/21gam-api@.service`, `deploy/venues/mid9.env.example`, `deploy/venues/blank.env.example`, `deploy/venues/README.md`
- Modify: `deploy/nginx/21gam.conf.example` (thêm placeholder `API_PORT`, `WEB_ROOT`; giá trị cơ sở 1 = 3000, `/srv/21gam/web/dist`), `deploy/scripts/publish-web.sh` (tham số thứ 3 `slug`: `STAGE=$WEB/.dist-next-$slug`, `LIVE=$WEB/dist-$slug`; không có slug → hành vi cũ), `deploy/scripts/auto-deploy.sh`, `docs/deploy.md`
- Test: `bash -n` + chạy thử `publish-web.sh` trên thư mục tạm

**Interfaces:**
- `deploy/venues/<slug>.env` (trên VPS đặt ở `/etc/21gam/venues/<slug>.env`, quyền 644, chỉ chứa số, không secret):
  `ORGANIZATION_ID=11`, `VENUE_ID=11`, `PORT=3001`, `VITE_VENUE_ID=11` (mid9); `12/12/3002/12` (blank).
- `21gam-api@.service`: như `21gam-api.service` nhưng `EnvironmentFile=/etc/21gam/venues/%i.env`, `SyslogIdentifier=21gam-api-%i`. Biến systemd thắng `.env` vì `dotenv/config` không ghi đè biến đã có (kiểm tra bằng `journalctl` log cổng khi khởi động). `21gam-api.service` của cơ sở 1 giữ nguyên.
- `auto-deploy.sh`: typecheck/lint/test/migration **một lần** như cũ; sau `build:staged` của web (venue 1), với mỗi file `/etc/21gam/venues/*.env`: `VITE_VENUE_ID=$id pnpm --dir web exec vite build --outDir .dist-next-$slug`; restart `21gam-api@$slug`, health `http://127.0.0.1:$PORT/api/v1/health`; chỉ publish web của mọi cơ sở sau khi **tất cả** API health 200; một cơ sở hỏng → rollback cả 3 (code + web) như rollback hiện có.

- [ ] **Step 1:** Viết các file trên; `bash -n deploy/scripts/auto-deploy.sh deploy/scripts/publish-web.sh` — Expected: không lỗi.
- [ ] **Step 2:** Chạy thử `publish-web.sh publish <thư-mục-tạm> mid9` với `.dist-next-mid9` giả → `dist-mid9/index.html` xuất hiện, `dist/` không đổi.
- [ ] **Step 3:** `docs/deploy.md` mục "Thêm một cơ sở": DNS A cho 2 subdomain → `venue:provision` cho 11, 12 → `auth:bootstrap --existing-user` cho chủ quán ở org 11, 12 → chép env + `systemctl enable --now 21gam-api@mid9 21gam-api@blank` → 2 server block nginx (`API_PORT` 3001/3002, `WEB_ROOT` `/srv/21gam/web/dist-mid9`, `dist-blank`) → `certbot --nginx -d mid9.gam21ofhanoi.com -d blank.gam21ofhanoi.com` → `DEPLOY_REBUILD=1 DEPLOY_FORCE=1 auto-deploy.sh` → nghiệm thu: đăng nhập từng subdomain, sơ đồ đúng, tạo booking thử rồi huỷ.
- [ ] **Step 4: Commit** `git commit -m "feat(deploy): chạy nhiều cơ sở trên một VPS"`.

### Task 9: Cập nhật spec theo các quyết định trong plan

**Files:** Modify `docs/superpowers/specs/2026-12-12-multi-venue-design.md`

- [ ] **Step 1:** Sửa "id 2, 3" thành 11/12 (lý do: org 2 là cơ sở giả trong seed test); ghi quy ước mã ghế bar `BAR01…BAR10` cho B1–B10 MID9; thứ tự khu export của MID9/Blank; `export_zone_order` trong `venue_settings`.
- [ ] **Step 2: Commit** `git commit -m "docs: cập nhật thiết kế 3 cơ sở theo kế hoạch"`.
