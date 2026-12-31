# Frontend — Trang Quản trị (Admin Portal)

> Cập nhật: 16/11/2026 · Phạm vi: TU-39 (khung Admin)
> Code: `web/src/features/admin/`

Tài liệu này dành cho người phát triển một **màn hình con** của Trang Quản trị
(NA-33 Tổng quan ca, NA-34 Sổ lượt, TU-34 Tài khoản, TU-35 Nhật ký…). Mục tiêu:
viết trang của mình trong một file riêng, ghép vào khung bằng một dòng, và
không phải chạm vào sidebar, header hay router.

---

## 1. Khung đã có sẵn những gì

```text
/admin                      → AdminGuard (chỉ OWNER / ADMIN ở cổng admin)
  └─ AdminShell             → sidebar 232px + header 75px + <Outlet/>
       └─ AdminPageGuard    → kiểm permission đọc của từng trang
            └─ trang của bạn
```

| File                   | Việc của nó                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| `admin-pages.ts`       | **Registry**: 7 module, 16 trang, đường dẫn, tiêu đề, permission. Dữ liệu thuần.         |
| `admin-routes.tsx`     | Sinh route từ registry và **map path → component** của bạn.                              |
| `admin-shell.tsx`      | Layout, sidebar, header, drawer cho tablet, context tiêu đề.                             |
| `admin-guard.tsx`      | Cửa `/admin` và cửa từng trang.                                                          |
| `admin-access.ts`      | Luật quyền dạng hàm thuần (test được, không phụ thuộc React).                            |
| `use-admin-session.ts` | Lấy quyền + danh tính từ phiên đăng nhập hiện có.                                        |
| `admin-date.ts`        | Ngày kinh doanh cho header.                                                              |
| `admin-theme.css`      | Token màu / chữ theo Figma, phạm vi `.admin-portal`.                                     |

Khung **không** động vào giao diện Lễ tân: `app/shell.tsx` và `app/nav.ts` giữ
nguyên, 8 mục Admin không nằm trong nav của Lễ tân.

---

## 2. Tạo một trang mới

Tạo file trong `web/src/features/admin/pages/`. Export **default** để
`lazy()` nạp được.

```tsx
// web/src/features/admin/pages/overview-page.tsx
export default function AdminOverviewPage() {
  return (
    <div className="grid gap-4">
      <section className="adm-card p-5">
        <h2 className="adm-h2">Chỉ số ca</h2>
        <p className="adm-body text-[var(--adm-text-muted)]">
          Luỹ kế trong ca hiện tại.
        </p>
      </section>
    </div>
  );
}
```

Quy ước nội dung:

- Trang chỉ render **phần thân**. Sidebar và header đã có, đừng dựng lại.
- Vùng nội dung đã có `padding` và vùng cuộn riêng; không tự đặt `h-dvh` hay
  `overflow` ở gốc trang, sẽ sinh hai thanh cuộn lồng nhau.
- Dùng class và biến của Admin để khỏi lệch Figma:
  `adm-h1 adm-h2 adm-h3 adm-body adm-label adm-card`,
  `var(--adm-canvas|surface|border|text|text-muted|action|tint-blue|tint-amber|tint-red)`,
  trạng thái bàn: `var(--adm-state-booked|soon|late|inuse|empty)`.

---

## 3. Đăng ký route vào Admin Shell

Mở `admin-routes.tsx`, thêm **một dòng** vào `ADMIN_PAGE_COMPONENTS` với khoá
là `path` trong registry:

```tsx
const ADMIN_PAGE_COMPONENTS: Partial<Record<string, ComponentType>> = {
  overview: lazy(() => import("./pages/overview-page")), // NA-33
  visits: lazy(() => import("./pages/visits-page")), // NA-34
};
```

Xong. Mục sidebar tự trỏ tới trang thật thay vì placeholder.

Cần **route con** (ví dụ `/admin/visits/L-1044`)? Không phải khai báo ở tầng
này: mỗi trang đã được mount dưới dạng `path: "visits/*"`, nên bạn tự đặt
`<Routes>` bên trong trang của mình. Sidebar vẫn sáng đúng mục và header vẫn
giữ đúng tiêu đề nhờ `adminPageForPath` khớp cả URL con.

Sidebar gom trang theo **module** (`ADMIN_MODULES`, 31/12/2026): Tổng quan · Vận hành
(việc trong ca và báo cáo) · Tài chính (tiền thu, tiền chi) · Kho hàng · Khách hàng ·
Thiết lập (khai báo, phân quyền) · Giám sát hệ thống (nhật ký, sự cố). Module chỉ
còn một trang được xem thì hiện thẳng trang đó, không có nút mở nhóm.

Thêm một **trang mới**: thêm một phần tử vào `ADMIN_PAGES`, khai `module` và đặt
cạnh các trang cùng module, rồi làm bước trên. Test
`admin-shell.test.ts` chốt số lượng và thứ tự, nên sửa registry là phải sửa
test — đó là chủ ý.

---

## 4. Tiêu đề header

Mặc định header lấy `title` trong registry. Trang không cần làm gì.

Muốn đổi theo ngữ cảnh (đang mở hồ sơ một khách, một tài khoản…):

```tsx
import { useAdminPageTitle } from "../admin-shell";

export default function AdminAccountsPage() {
  const account = useAccount(id);
  useAdminPageTitle(account ? `Tài khoản · ${account.displayName}` : null);
  // null = dùng lại tiêu đề mặc định
}
```

Tiêu đề tự trả về mặc định khi rời trang. `Ca 17:00 → 05:00` và ngày kinh
doanh do header tự lo — **đừng tự tính ngày**: dùng `businessDateOf` của
`@/lib/time` nếu trong thân trang cũng cần ngày, vì ngày kinh doanh đổi lúc
05:00 chứ không phải 00:00.

---

## 5. Khai báo permission

Permission đọc của trang nằm trong registry, không nằm trong component:

```ts
{
  path: "audit",
  label: "Nhật ký",
  title: "Nhật ký thao tác",
  permission: "audit.read",   // phải là Permission có thật trong domain/access.ts
  status: "pending",
  owner: "TU-35",
}
```

Khung tự làm hai việc: ẩn mục khỏi sidebar, và chặn khi người dùng gõ thẳng
URL (hiện "Không đủ quyền xem trang này", không phải màn trắng).

Trong thân trang, kiểm quyền cho từng nút bằng phiên hiện có:

```tsx
const { can, readOnly } = useAdminSession()

<button disabled={readOnly || !can("user.manage")}>Đổi quyền</button>
```

Ba điều cần nhớ:

1. **Không tự thêm permission mới.** Danh sách là `Permission` trong
   `web/src/domain/access.ts`, và backend mới là nơi thực thi. Ẩn nút chỉ để
   đỡ bấm nhầm.
2. **ADMIN READ_ONLY** xem được mọi trang có quyền đọc nhưng không được gọi
   mutation. Dùng `readOnly` để `disabled` nút, và vẫn phải chịu được lỗi 403
   từ API.
3. Trang chưa có permission đọc riêng thì để trống `permission` — trang đó chỉ
   cần qua cửa `/admin`.

---

## 6. Tích hợp NA-33 và NA-34

Hai mục đã có sẵn chỗ trong registry:

| Màn                            | `path`     | Tiêu đề header         | Permission đọc                     | Khoá trong `ADMIN_PAGE_COMPONENTS` |
| ------------------------------ | ---------- | ---------------------- | ---------------------------------- | ---------------------------------- |
| 01 Tổng quan ca (NA-33)        | `overview` | Tổng quan              | _(chưa có — chỉ cần vào `/admin`)_ | `overview`                         |
| 08 Sổ lượt tới quán (NA-34)    | `visits`   | Sổ lượt tới quán       | `customer.view_masked`             | `visits`                           |
| 02 Tài khoản (TU-34 — đã ghép) | `accounts` | Tài khoản & phân quyền | `user.read`                        | `accounts`                         |
| 03 Nhật ký (TU-35 — đã ghép)   | `audit`    | Nhật ký thao tác       | `audit.read`                       | `audit`                            |

Các bước cho Nam:

1. `git pull` nhánh có TU-39.
2. Tạo `web/src/features/admin/pages/overview-page.tsx` (hoặc `visits-page.tsx`),
   export default một component **không** chứa sidebar/header.
3. Thêm một dòng vào `ADMIN_PAGE_COMPONENTS`.
4. Mở `/admin/overview`, kiểm bằng tài khoản OWNER và tài khoản ADMIN READ_ONLY.
5. Không sửa `admin-shell.tsx`, `admin-guard.tsx`, `admin-routes.tsx` (ngoài
   một dòng ở bước 3) và `app/app.tsx`. Cần đổi khung thì nói trước, vì mọi
   màn con dùng chung nó.

Dữ liệu lấy qua `GamApi` (`web/src/services/contracts.ts`) như mọi màn khác.
**Không** đổ số liệu mẫu của Figma vào backend hay vào mock để màn trông như
đã xong: số trong prototype là số minh hoạ.

---

## 6b. Màn Tài khoản & phân quyền (TU-34) — tham khảo khi làm màn mới

Màn đầu tiên ghép vào khung này là `pages/accounts-page.tsx`. Nó là ví dụ sống cho ba việc mọi màn admin đều phải làm:

1. **Dữ liệu qua `api` (GamApi), không fetch thẳng.** Ở đây là `api.listAccounts()`, `api.getAccountPermissions(id)`,
   `api.updateAccountPermissions(id, version, { [code]: boolean })`.
2. **Bốn trạng thái, không màn trắng:** `isPending` → dòng "Đang tải…", `isError` → hộp đỏ kèm nút "Thử lại", danh
   sách rỗng → câu giải thích khác nhau cho "rỗng vì bộ lọc" và "rỗng thật", và trạng thái đang lưu làm mờ nút.
3. **Quyền:** `useAdminSession().can(...)` cho permission, `readOnly` cho Admin Read-Only, và `canActOn()` trong
   `accounts-model.ts` cho luật "ai sửa được ai". Tất cả chỉ để làm mờ nút — server vẫn từ chối nếu bấm được.

Bảy checkbox của prototype ánh xạ sang permission thật trong `permission-groups.ts`. Một dòng chữ có thể ứng với nhiều
mã (sửa và hủy booking là hai permission), và nhóm "Duyệt giảm giá, hủy món" chưa có mã nào nên hiện ở trạng thái
"chưa hỗ trợ". Khi module gọi món có permission thật, chỉ cần điền `codes` cho nhóm đó.

Mật khẩu tạm: tạo tài khoản và đặt lại mật khẩu đều để server sinh chuỗi, hiện đúng một lần. Tài khoản đó đăng nhập
được nhưng mọi API nghiệp vụ trả 403 cho tới khi đổi mật khẩu; `AuthBoundary` chặn trước bằng `PasswordChangeGate`.

## 6c. Màn Nhật ký thao tác (TU-35)

`pages/audit-page.tsx` đọc ba endpoint: `getAuditFilters()` (nhóm lọc + số ngày lưu + quyền xuất),
`listAuditEntries(query)` và `exportAuditCsv(query)`. Vài điểm đáng chép lại khi làm màn khác:

- **Nhóm lọc do server quyết định.** Web không tự biết nhóm nào đã có thao tác thật; `supported: false` làm mờ ô lọc
  kèm lời giải thích. Đừng viết cứng danh sách nhóm ở web.
- **Quyền xuất file cũng do server trả về** (`canExport`), đọc từ cấu hình quán. Web chỉ làm mờ nút; server vẫn trả
  403 `AUDIT_EXPORT_DENIED` nếu gọi thẳng.
- **Tải file** bằng cách lấy chuỗi CSV qua `api` rồi tạo Blob, không mở URL trong tab mới — như vậy request vẫn đi
  kèm cookie phiên và lỗi quyền hiện ra như mọi lỗi khác.
- **Giờ hiển thị là giờ quán**, qua `fmtAuditTime` trong `audit-format.ts`; đừng dùng `toLocaleString` của máy.

## 7. Kiểm tra bằng tay (layout)

Dự án chưa có jsdom / testing-library, nên test tự động chỉ phủ phần logic
(registry, quyền, ngày kinh doanh). Phần nhìn phải tự kiểm:

- 1440px: sidebar cố định, nội dung cuộn riêng, không có thanh cuộn ngang.
- 1024px và 768px: sidebar thu về nút ☰, mở ra dạng drawer, đóng bằng `Esc`
  hoặc bấm ra ngoài; không nút thao tác nào bị che.
- < 768px: chưa tối ưu trong TU-39, nhưng phải không vỡ và không crash.

Lệnh:

```bash
cd web && pnpm typecheck && pnpm lint && pnpm test
```

---

## 8. Điểm còn thiếu, cần chốt với PO

1. **Tổng quan ca chưa có permission đọc riêng.** `report.read` là báo cáo
   kinh doanh, không phải tình trạng bàn. Hiện trang chỉ chặn ở cửa `/admin`.
2. **Cấu hình chỉ OWNER thấy** vì `venue.configure` trong ma trận RBAC chỉ cấp
   cho OWNER, trong khi Figma vẽ mục này cho cả Admin. Đây là lệch giữa thiết
   kế và RBAC, không phải lỗi khung — cần quyết định ở phía quyền. Trang đã có
   nội dung thật (xem mục 10); mở cho Admin xem chỉ là bỏ `permission` của mục
   này trong `ADMIN_PAGES`, nhưng đó là một quyết định về quyền, không phải một
   sửa đổi kỹ thuật.
3. **Sổ lượt** đang mượn `customer.view_masked` vì chưa có permission đọc lượt.
4. **Báo cáo và Đối soát** dùng chung `report.read`. Cả hai đã có nội dung
   thật (xem mục 11); chúng đọc `bills` và `bill_payments`, nên chỉ có số liệu
   ở chế độ HTTP.

---

## 9. Chuyển động trong khung Admin

Drawer Admin mở và đóng từ bên trái qua `SheetPresenceController` với
`MOTION.duration.drawer` từ `web/src/lib/motion.ts`. Panel còn trong DOM
khi đóng để hoàn thành chuyển động, ngừng nhận thao tác và có thể đổi
hướng nếu mở lại giữa chừng. Controller xử lý cả chế độ giảm chuyển động.

Các trạng thái hover, focus và press lấy thời lượng và easing từ
`web/src/styles/tokens.css`. Khai rõ thuộc tính trong `transition` để
viền focus xuất hiện ngay. Khe và panel của sidebar dùng cùng easing để
chuyển động đồng bộ. Các ô trên sơ đồ giữ nguyên khi dữ liệu cập nhật.

---

## 10. Cấu hình vận hành (`/admin/settings`)

Trang lấy dữ liệu từ `GET /settings` và lưu bằng `PUT /settings`, nên phạm vi
của nó đúng bằng phạm vi của endpoint: ca vận hành, giờ nhanh đặt bàn, cửa sổ
sắp đến và cảnh báo không tới. Không có gì khác lưu được, nên mục "Chưa cấu
hình được ở đây" nói thẳng ba thứ còn thiếu (danh mục nguồn đặt, mẫu text Zalo,
khu vực và bàn) thay vì dựng biểu mẫu chết.

Luật kiểm nằm trong `features/admin/pages/settings-model.ts`, tách khỏi React
để test không cần DOM. Mọi luật ở đó soi gương `parseSettingsUpdate` và
`updateVenueSettings` của backend; client kiểm trước chỉ để lý do hiện cạnh ô
nhập, server vẫn là nơi quyết định. Hai điểm dễ sai:

- **`noShowMinutes` phải LỚN HƠN `late_warning_minutes` của quán**, không phải
  lớn hơn 0. Con số đó lấy từ danh mục và hiện ngay dưới ô; chưa tải được danh
  mục thì bỏ qua luật này và để server từ chối, chứ không đoán một con số.
- **Cặp giờ ca chỉ gửi khi nó thật sự đổi.** Gửi kèm một ca không đổi sẽ chạm
  guard "còn lượt khách đang ngồi" của backend và chặn luôn một thao tác chỉ
  sửa mốc cảnh báo.

---

## 11. Báo cáo và Đối soát (`/admin/reports`, `/admin/reconciliation`)

Hai màn đọc `GET /reports/business` và `GET /reports/reconciliation`. Chúng là
màn TIỀN, nên ba quy ước trình bày dưới đây nằm trong
`features/admin/pages/reports-model.ts` và có test canh, chứ không để mỗi màn
tự quyết:

- **Tỷ lệ chưa tính được hiện thành gạch ngang**, không phải `0%`. Một nguồn
  đặt chưa có booking nào mà hiện "0% khách tới" là một lời buộc tội sai.
- **Số lệch của đối soát mang dấu**, kể cả dấu cộng: "0" và "+0" đọc khác nhau
  khi người ta đang dò xem thừa hay thiếu.
- **Đối soát chỉ "Khớp" khi không còn bill lệch nào**, không phải khi tổng bằng 0:
  hai bill lệch ngược chiều bù nhau vẫn phải báo và nêu mã từng bill. Bill chưa
  thu, món chưa lên bill và khoản của ca trước là ba khoản tách riêng.
- **"7 ngày" là bảy ca ĐÃ XONG**, không gồm ca hôm nay. Trộn một ca vừa mở vào
  trung bình tuần làm mọi con số tụt xuống mỗi đầu buổi tối, và người đọc sẽ
  tưởng quán đang ế.
- **Báo cáo quá khứ** xem bằng hai ô Từ ngày / Đến ngày, tối đa 366 ngày mỗi lần
  như API. Khoảng sai thì báo lý do và không gọi máy chủ.

Chế độ mock KHÔNG có hai màn này: tiền của bản demo nằm ở
`services/payment/mock-payment.ts`, và dựng lại một bản tổng hợp thứ hai trong
máy chủ giả là tạo ra một nguồn số liệu thứ hai để sai lệch. Mock trả 501 và
hai màn hiện một thẻ giải thích, không phải một thông báo lỗi.

Trên màn Đối soát, **thu thừa cũng là bất thường**, không chỉ thu thiếu: nó
thường là giao dịch gắn nhầm ngày kinh doanh. Không trạng thái nào khác 0 được
hiện màu "ổn".

---

## 12. Nút Back và ghi chú trên sơ đồ (29/12/2026)

- **Back lùi từng lớp:** mọi form, cửa sổ và hộp thoại trên điện thoại dùng
  `useBackLayer` (`web/src/lib/use-back-layer.ts`). Thêm hộp thoại mới thì gọi hook
  này; không tự nghe `popstate` hay gọi `history.pushState`, vì hai cơ chế sẽ tranh
  nhau lịch sử. `onBack` trả `close` khi lớp đã tự đóng, `stay` khi còn phải giữ
  (đang lưu, hoặc vừa hiện hộp hỏi).
- **Form mở từ cửa sổ bàn** mang `returnTableId` và giữ sẵn một lớp cho cửa sổ đó.
  Back đóng form thì cửa sổ bàn nhận lại lớp này nên lịch sử không thêm mục mới:
  Chrome trên Android bỏ qua mục được thêm khi người dùng chưa chạm màn hình.
- **Bong bóng ghi chú** chỉ hiện khi `FloorCanvas` nhận `onOpenNote`. Vùng chạm là
  phần tử riêng đứng cạnh ô bàn, không lồng trong nút của bàn. Ô lớn (MID9, Blank) dành
  dải bên phải cho bong bóng (`noteBubbleBox`); ô nhỏ (21GAM) vẽ huy hiệu ở góc trên phải
  (`noteCornerBubble`), chữ trong ô giữ nguyên.
- **Bàn tuỳ chọn** (`TableSpec.optional`): 21GAM C3, A7; MID9 G4, V8; Blank N5, N6. MID9 và Blank
  có thêm sơ đồ `expanded` cho lúc các bàn này đang hiện, vì vài bàn hoặc nút phải nhường chỗ.
  Lấy sơ đồ đúng bằng `layoutFor(mã bàn trong danh mục)`, không đọc thẳng `TABLES` hay `ZONES`.
