# API 21GAM

Base URL: `http://localhost:3000/api/v1`. This document describes the implemented Express API, including its current limitations. Paths below are relative to that base URL.

## Transport and authentication

- JSON uses UTF-8; successful requests return 200 unless stated otherwise.
- Login sets an HttpOnly session cookie. Send that cookie on subsequent requests (`credentials: 'include'` in the browser).
- Every POST, PUT and PATCH requires `Origin` equal to `WEB_ORIGIN` (normally `http://localhost:5173`). Login also requires the trusted origin.
- Every authenticated mutation requires `X-CSRF-Token` from login or `/auth/me`. Store the token in memory. Logout revokes the session and clears its cookie.
- Actors, organization and venue are determined by the authenticated session. Request bodies cannot choose another organization, venue or user. Booking sources belong to the organization; bookings, tables, visits and waitlist belong to the active venue.
- All business routes require authentication and their listed permissions. Permissions are checked on every request, including after role revocation.
- Existing-entity writes require the current positive integer `version`. The status compatibility route uses optional `expectedVersion`. Stale versions return 409. Do not automatically retry mutations.
- `Idempotency-Key` is optional on protected create endpoints. When supplied, it is bound to the authenticated organization, endpoint and request fingerprint; concurrent/retried requests replay one committed response and share the domain transaction. Clients should still disable duplicate submission for user feedback.
- `businessDate` is a valid `YYYY-MM-DD`; response instants are ISO-8601 UTC strings. Booking `expectedAt` must include an offset and represent local time in `Asia/Ho_Chi_Minh` (normally `+07:00`). Business hours are 17:00 through before 05:00 the next morning; after midnight belongs to the previous business date. New or changed booking times must be within 19:00-01:00 inclusive and must fall on a 5-minute slot with zero seconds (`bookingMinuteStep` in `api/src/modules/bookings/business-date.ts`, matching the written sources S2/S3/S4 and the web wheel's `BOOKING_MINUTE_STEP`); anything else is rejected as `EXPECTED_AT_OFF_SLOT` (for example 22:37). The step was 15 minutes until 06/12/2026, which made every :05/:10/:20/... choice of the 5-minute wheel fail; `api/test/business-date.test.ts` now asserts that the API and web steps stay equal. Updating other fields on a historical booking may retain its existing out-of-window timestamp. Walk-ins keep the operating-hours rule.
- The authenticated `GET /tables/stream` SSE endpoint carries only a venue change cursor. Clients refetch protected
  projections after a frame and retain their 15-second poll as fallback.

Errors use:

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "Booking vừa được thay đổi. Vui lòng tải lại."
  }
}
```

Common status codes: 400 `INVALID_*` validation, 401 `AUTHENTICATION_REQUIRED` / `SESSION_REPLACED` /
`SESSION_EXPIRED` / `SESSION_REVOKED` / `ACCOUNT_LOCKED` / `SESSION_INVALID`, 403 `PERMISSION_DENIED` /
`CSRF_TOKEN_INVALID` / `ORIGIN_NOT_ALLOWED`, 404 entity not found in the actor's scope, 409 stale version or allocation
conflict, 422 `INVALID_PHONE_NUMBER` / `BOOKING_PHONE_UNAVAILABLE`, 429 rate limit, 503
`PHONE_*_UNAVAILABLE`. Duplicate keys map to `RESOURCE_CONFLICT`; database deadlocks/lock timeouts map to
`CONCURRENT_UPDATE_RETRY`. Internal failures return a generic 500 without SQL or secrets.

## Health and session

| Method | Path                        | Access                            | Response                                                                                                      |
| ------ | --------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| GET    | `/health`                   | Public                            | `{ok:true, appEnv}`; process liveness, not a database check. `appEnv` = `production` \| `dev` \| `local` (TU-41)                                                          |
| POST   | `/auth/login`               | Trusted origin                    | Body `{username,password,portal}`; returns `{user,permissions,csrfToken,portal,expiresAt}` and session cookie |
| GET    | `/auth/me`                  | Session                           | `{user,permissions,csrfToken,portal}`                                                                         |
| POST   | `/auth/logout`              | Session + CSRF                    | 204, no body                                                                                                  |
| GET    | `/auth/sessions`            | Session + `session.read`          | `{sessions:[...]}`; các phiên đang hoạt động trong organization (TU-33)                                       |
| POST   | `/auth/sessions/:id/revoke` | Session + CSRF + `session.revoke` | `{revokedSessions,targetUserId}`; buộc đăng xuất một phiên (TU-33)                                            |

`portal` is one of `admin`, `receptionist`, `customer-care`, `cashier`, `waiter` or `preparation`. The server verifies the password before checking portal eligibility, creates no session for a denied portal and stores the verified portal on the server-side session. Mapping is `admin → OWNER | ADMIN`, `receptionist → RECEPTIONIST`, `customer-care → CUSTOMER_CARE`, `cashier → CASHIER`, `waiter → WAITER | BAR`, `preparation → BAR | KITCHEN`. BAR is the one role with two portals: `/phucvu` to take an order the guest places at the counter (L9) and `/chebien` to work the bar queue. It carries only its OWN role permissions at either portal, because `listPermissions` intersects the account's roles with the roles the portal accepts. The mapping lives in one place (`PORTAL_ROLE_CODES` in `api/src/auth/auth-portal.ts`) and the session-validation SQL is generated from it, so login and session checks cannot disagree about which roles a portal accepts. ADMIN must have access level `WRITE` or `READ_ONLY` on its active venue grant. A multi-role account receives only roles and permissions mapped to the selected portal; the request value never grants a role. Changing a client URL cannot change the session portal. Invalid portal is `INVALID_PORTAL` (400); valid credentials at a disallowed portal are `PORTAL_ACCESS_DENIED` (403).

`user` contains `{id,username,displayName,organizationId,venueId,roles,accessLevel}`; `accessLevel` is `WRITE`, `READ_ONLY`, or `null` for non-ADMIN roles. `roles` contains only active role codes eligible for the session portal and venue. Raw session tokens are never included in JSON. Login is limited after five failed credential attempts for the same IP/username in a 15-minute window. `/auth/me` restores the same portal after refresh. Disabled users, suspended memberships, expired/revoked sessions, or revocation of the last role eligible for the session portal make the next authenticated request return 401. Logout revokes the database session and clears the HttpOnly cookie. Migration `0012_add_auth_session_portal.sql` revokes legacy active sessions that had no server-verified portal instead of assigning one heuristically.

### Single Active Session

Each account has at most one valid session across all portals and devices. After credentials and portal eligibility pass,
login starts a transaction, locks the `users` row with `SELECT ... FOR UPDATE`, rechecks the active user, membership,
venue and portal role, revokes every unexpired active session with reason `SESSION_REPLACED`, inserts the new hashed
session and commits. The cookie is sent only after commit. Concurrent logins therefore serialize on the same user row;
the session from the transaction committed last is the only valid one. A wrong password, invalid portal or denied
portal returns before the replacement transaction and does not affect the current session. Refresh and multiple tabs
reuse the same cookie and do not create a session. A logout request carrying a replaced cookie receives 401 and cannot
revoke the newer session.

The cookie contains the raw random session token and is `HttpOnly`, `SameSite` from
`SESSION_COOKIE_SAME_SITE`, `Secure` when configured (mandatory in production), scoped to `/api/v1`, and expires with
the server session TTL. The database stores only SHA-256 of that token. CSRF remains an in-memory client value derived
from the session; neither token is stored in browser local storage or sent in a URL.

Session failures are based on the current database row, not client claims:

| Code               | Meaning                                                     | Vietnamese message                                                                           |
| ------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `SESSION_REPLACED` | A later successful login replaced this session              | `Tài khoản này vừa được đăng nhập trên thiết bị khác. Phiên đăng nhập hiện tại đã kết thúc.` |
| `SESSION_EXPIRED`  | `expires_at` has passed                                     | `Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.`                                        |
| `SESSION_REVOKED`  | Logout, role/membership loss or another explicit revocation | `Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.`                                     |
| `ACCOUNT_LOCKED`   | User is disabled or the session was revoked by account lock | `Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.`                                      |
| `SESSION_INVALID`  | No matching server-side session or malformed legacy state   | `Phiên đăng nhập không hợp lệ.`                                                              |

Example replaced-session response:

```json
{
  "error": {
    "code": "SESSION_REPLACED",
    "message": "Tài khoản này vừa được đăng nhập trên thiết bị khác. Phiên đăng nhập hiện tại đã kết thúc."
  }
}
```

The web client clears the in-memory principal, permissions and CSRF state, closes its mounted SSE subscription and
returns to the matching portal login. It does not refresh or automatically log in a replaced session. A failed
`POST /auth/login` deliberately does not trigger the global protected-request 401 handler, so it cannot clear a valid
session. Login success/failure, replacement, logout and session revocation write redacted `operation_log` events; no
username, password/hash, raw token, cookie, IP or customer PII is included. Audit write failure is reported server-side
but never exposes secrets or corrupts the session transaction.

### Sáu cấp tài khoản (TU-32)

Biên bản họp 15/11/2026 mô tả sáu cấp nghiệp vụ. Chúng ánh xạ vào **sáu role database**, trong đó ba cấp quản trị dùng
hai role cộng với `access_level` — không tạo ba role riêng chỉ vì nghiệp vụ có ba cấp.

| Cấp | Vai trò nghiệp vụ | Role + access level   | Cổng đăng nhập |
| --- | ----------------- | --------------------- | -------------- |
| 1   | SuperAdmin        | `OWNER`               | `/admin`       |
| 2   | Admin Edit        | `ADMIN` + `WRITE`     | `/admin`       |
| 3   | Admin Read-Only   | `ADMIN` + `READ_ONLY` | `/admin`       |
| 4   | Lễ tân            | `RECEPTIONIST`        | `/letan`       |
| 5   | Thu ngân          | `CASHIER`             | `/thungan`     |
| 6   | Phục vụ           | `WAITER`              | `/phucvu`      |

Ngoài sáu cấp, mỗi quán có thêm Thủ kho (`WAREHOUSE`, `/kho`) và Kế toán (`ACCOUNTANT`, `/ketoan`, migration 0101). Kế toán mặc định có `accounting.read`, `stock.read` và `ipos.import` (migration 0114, chỉ ghi số iPOS để đối chiếu), không có quyền ghi nào khác.

`CUSTOMER_CARE` vẫn tồn tại cùng toàn bộ membership của nó tại cổng `/customer-care`. Biên bản không nhắc tới vai trò
này, và "không nhắc tới" không phải là "bỏ đi".

**URL và mã portal là hai lớp khác nhau.** URL công bố cho nhân viên là tiếng Việt; mã portal gửi lên API và lưu trong
`auth_sessions.portal` vẫn là tiếng Anh (`receptionist`, `cashier`, `waiter`). Lý do: giá trị portal đã nằm trong
database dưới CHECK constraint `ck_auth_sessions_portal`, nên đổi nó sẽ làm mọi session đang mở không khớp constraint và
đẩy toàn bộ nhân viên ra khỏi hệ thống giữa ca. URL tiếng Anh cũ (`/receptionist/login`, `/cashier`, …) vẫn mở được và
được redirect về URL tiếng Việt; backend luôn kiểm portal-role mapping, nên một URL alias không cấp thêm quyền gì.

Migration `0027_waiter_role_and_order_permissions.sql` thêm role `WAITER`, ba permission `order.create`, `order.read`,
`payment.collect`, và nới `ck_auth_sessions_portal` để nhận `waiter`.

**`order.read` và `order.create` đã có endpoint thật kể từ Module Phục vụ 2 và 3**: `order.read` canh catalog món, danh
sách đơn theo Phiên và chi tiết đơn; `order.create` canh `POST /waiter/orders`. `payment.collect` vẫn là giàn giáo —
module thanh toán chưa tồn tại và không endpoint nào đang dùng nó.

Grants của ba permission mới:

| Permission        | OWNER | ADMIN                   | CASHIER | WAITER    | RECEPTIONIST | CUSTOMER_CARE |
| ----------------- | ----- | ----------------------- | ------- | --------- | ------------ | ------------- |
| `order.create`    | Có    | Có (chỉ WRITE ghi được) | Có      | Có        | Không        | Không         |
| `order.read`      | Có    | Có                      | Có      | Có        | Không        | Không         |
| `payment.collect` | Có    | Có (chỉ WRITE ghi được) | Có      | **Không** | Không        | Không         |

Phục vụ không có `payment.collect` và không có `visit.mark_paid`: cấp 6 gọi món và xem trạng thái chờ thanh toán, không
chốt thanh toán. Phục vụ cũng không có `customer.view_masked`, nên không thấy cả ba số cuối SĐT — biên bản không cấp cho
Phục vụ quyền nào về khách hàng.

Số permission sau 0027 và 0028: 36 cho `OWNER`, 34 cho `ADMIN` (= 36 trừ `venue.configure` và `customer.anonymize`),
23 `RECEPTIONIST`, 7 `CUSTOMER_CARE`, 6 `CASHIER`, 2 `WAITER`.

### Module Phục vụ 1 — quyền dọn chỗ cho khách đang ngồi (migration 0032)

`0032_waiter_active_visit_permissions.sql` cấp thêm cho `WAITER` ba permission ĐÃ CÓ từ 0001: `visit.move`,
`visit.combine` và `visit.split`. Không tạo permission mới, không sửa 0027.

Ba quyền này đều gắn vào một Visit ĐANG MỞ, nên chúng không mở ra việc sắp xếp mặt bằng:

| Permission           | RECEPTIONIST | WAITER    | Phạm vi                                       |
| -------------------- | ------------ | --------- | --------------------------------------------- |
| `visit.move`         | Có           | Có        | Đổi bàn của một Phiên đang mở                 |
| `visit.combine`      | Có           | Có        | Ghép bàn vào một Phiên đang mở                |
| `visit.split`        | Có           | Có        | Tách cụm bàn ĐANG CÓ KHÁCH                    |
| `table.group.manage` | Có           | **Không** | Ghép / rã cụm bàn trên sơ đồ của mọi ngày     |

`table.group.manage` cố ý KHÔNG cấp cho Phục vụ: quyền đó còn sửa được sơ đồ ngày khác và cụm của booking chưa tới. Từ
migration 0070 Phục vụ có quyền hẹp hơn, xem mục dưới. Vì `POST /tables/groups/:id/split` nhận cả `visit.split`, route đó tự
kiểm thêm hai điều khi người gọi KHÔNG có `table.group.manage`:

- nhánh `mode: "ALL_TO_SINGLE"` (rã cả cụm, kể cả cụm trống) trả 403 `PERMISSION_DENIED`;
- nhánh `keepTableIds` trả 403 `SPLIT_REQUIRES_SEATED_VISIT` nếu cụm không đang có một Visit mở — kiểm SAU khi đã lock
  chủ sở hữu trong transaction, vì giữa lúc đọc trạng thái và lúc ghi khách có thể đã rời bàn.

Phục vụ vẫn KHÔNG có: `reservation.*`, `waitlist.*`, `visit.checkin`, `visit.walkin`, `visit.end`, `visit.mark_paid`,
`payment.collect`, `report.read`, `audit.read`, `venue.configure`, `user.*` và mọi `customer.*`.

Số permission của `WAITER` sau 0032: 5.

### Phục vụ xếp bàn trống và hoàn tác (migration 0070, 21/12/2026)

`0070_waiter_table_layout_permission.sql` tạo `table.group.service` và cấp thêm `operation.undo` cho `WAITER`.

| Permission            | OWNER | ADMIN (WRITE) | RECEPTIONIST              | WAITER    | BAR   | Phạm vi                                      |
| --------------------- | ----- | ------------- | ------------------------- | --------- | ----- | -------------------------------------------- |
| `table.group.service` | Có    | Có            | Không (có quyền rộng hơn) | Có        | Không | Ghép / tách cụm bàn TRỐNG của hôm nay        |
| `operation.undo`      | Có    | Có            | Có                        | Có        | Không | Hoàn tác thao tác của chính phiên đăng nhập  |
| `table.group.manage`  | Có    | Có            | Có                        | **Không** | Không | Cụm bàn của mọi ngày                         |
| `table.assign`        | Có    | Có            | Có                        | **Không** | Không | Gán, đổi bàn của booking                     |

Giới hạn ngày, bàn đã đặt và việc bỏ `holdId` do máy chủ kiểm, xem **Table groups — cụm bàn (C1)**.

### Quản lý thiết bị và phiên (TU-33)

Cơ chế Single Active Session không đổi. TU-33 thêm phần nhìn và điều khiển các phiên đó.

Migration `0028_session_device_management.sql` thêm `auth_sessions.device_id` và hai permission `session.read`,
`session.revoke`.

**Định danh thiết bị.** Client sinh một mã ngẫu nhiên, lưu trong `localStorage`, gửi ở header `X-Device-Id`. Mã không
hợp lệ hoặc thiếu thì server tự sinh một mã mới chứ không từ chối đăng nhập.

`device_id` **không bao giờ là yếu tố xác thực**: client tự khai nó nên nó chỉ đáng tin ở mức "cùng một trình duyệt".
Quyền truy cập vẫn do cookie session quyết định. Cố ý không dùng IP (toàn quán đi ra bằng một IP NAT, và một điện thoại
chuyển wifi sang 4G lại đổi IP giữa ca) và cố ý không dùng browser fingerprinting.

`device_label` lưu nhãn rút gọn kiểu `Chrome trên Android`, không lưu nguyên User-Agent: nhân viên chỉ cần nhận ra máy
nào là máy mình.

`GET /auth/sessions` trả mỗi phiên dạng:

```json
{
  "sessions": [
    {
      "sessionId": 41,
      "userId": 9874,
      "username": "letan01",
      "displayName": "Lễ tân 1",
      "roles": ["RECEPTIONIST"],
      "accessLevel": null,
      "portal": "receptionist",
      "deviceRef": "letan-ta",
      "deviceLabel": "Chrome trên Android",
      "loggedInAt": "2026-11-18T12:00:00.000Z",
      "lastSeenAt": "2026-11-18T12:04:31.000Z",
      "expiresAt": "2026-11-19T00:00:00.000Z",
      "status": "ACTIVE",
      "isCurrent": false
    }
  ]
}
```

`deviceRef` là 8 ký tự đầu của `device_id`. Response gửi kèm `Cache-Control: no-store` và **không bao giờ** chứa
`token_hash` hay token thật. `lastSeenAt` được cập nhật có tiết lưu (mặc định 60 giây một lần) ngoài đường đi của
request, nên nó là thông tin phụ trợ chứ không phải nguồn trạng thái xác thực.

**Hai quyền tách biệt.** `session.read` là chẩn đoán; `session.revoke` đẩy một nhân viên ra khỏi hệ thống giữa ca. Admin
Read-Only có `session.read` nhưng không có `session.revoke`.

Thẩm quyền của `POST /auth/sessions/:id/revoke`, kiểm trong transaction tại repository chứ không chỉ ở middleware:

| Tình huống                                | Kết quả                                        |
| ----------------------------------------- | ---------------------------------------------- |
| OWNER buộc đăng xuất ADMIN hoặc nhân viên | 200                                            |
| ADMIN WRITE buộc đăng xuất nhân viên      | 200                                            |
| ADMIN buộc đăng xuất OWNER                | 403 `OWNER_PROTECTED`                          |
| ADMIN buộc đăng xuất ADMIN khác           | 403 `ADMIN_TARGET_DENIED`                      |
| ADMIN READ_ONLY buộc đăng xuất bất kỳ ai  | 403                                            |
| Nhân viên buộc đăng xuất bất kỳ ai        | 403 `PERMISSION_DENIED`                        |
| Buộc đăng xuất phiên của chính mình       | 409 `CANNOT_REVOKE_SELF` (dùng `/auth/logout`) |
| Phiên đã bị thu hồi                       | 409 `SESSION_ALREADY_REVOKED`                  |
| Phiên không tồn tại trong organization    | 404 `SESSION_NOT_FOUND`                        |

Phiên bị thu hồi mang `revoke_reason = 'FORCED_LOGOUT'`, SSE của nó bị đóng ngay sau commit, và nó không tự khôi phục.

**Audit.** `AUTH_SESSION_FORCE_REVOKED` ghi `actor_user_id` là người **thực hiện** và `entity_id` là người **bị tác
động**, kèm `revokedDeviceRef`. `AUTH_SESSION_REVOKED` của luồng thay thế phiên ghi thêm `replacedDevices` và
`newDeviceRef`. Không bản ghi nào chứa token, cookie, mật khẩu hay User-Agent gốc.

**Khởi động lại API không làm ai bị đăng xuất.** Nguồn trạng thái phiên là bảng `auth_sessions`; không có phiên hợp lệ
nào chỉ tồn tại trong bộ nhớ process. `notifySessionsRevoked` chỉ là đường đóng SSE sớm hơn, không phải nơi lưu trạng
thái.

**Dữ liệu chưa lưu.** Hệ thống chưa có cơ chế lưu nháp. Khi một phiên bị thay thế hoặc bị buộc đăng xuất, nội dung đang
gõ dở trong form là mất, và trang đăng nhập nói đúng điều đó thay vì để nhân viên tự suy ra rằng dữ liệu còn. Booking đã
lưu trước đó không bị ảnh hưởng.

### OWNER and ADMIN access model

Migration `0024_owner_admin_access_model.sql` renames the existing `OWNER_ADMIN` role row to `OWNER` in place, preserving its role id and every membership foreign key. It adds role `ADMIN`, nullable `membership_roles.access_level` constrained to `WRITE | READ_ONLY`, and permission `user.read`. It does not create `SUPER_ADMIN`, separate editor/viewer roles, or new staff roles.

| Role / level    | Admin portal | Business mutation             | Account administration                                             | Full phone                                        | Venue configuration |
| --------------- | ------------ | ----------------------------- | ------------------------------------------------------------------ | ------------------------------------------------- | ------------------- |
| OWNER           | Yes          | Yes                           | Create/manage ADMIN and staff; change ADMIN level; reset passwords | Yes                                               | Yes                 |
| ADMIN WRITE     | Yes          | Yes                           | Create/manage/reset staff only                                     | Yes                                               | No                  |
| ADMIN READ_ONLY | Yes          | No                            | Read scoped account list; may change own password                  | Yes                                               | No                  |
| RECEPTIONIST    | No           | Existing receptionist matrix  | No                                                                 | Last three digits only; call permission unchanged | No                  |
| CUSTOMER_CARE   | No           | Existing customer-care matrix | No                                                                 | Last three digits only                            | No                  |
| CASHIER         | No           | Existing cashier matrix       | No                                                                 | Last three digits only                            | No                  |
| WAITER          | No           | Order only (TU-32)            | No                                                                 | None, not even the last three digits              | No                  |

ADMIN grants are resolved on every request. For `READ_ONLY`, the backend returns only `customer.view_masked`, both explicit phone-reveal permissions, `audit.read`, `report.read`, `user.read`, `session.read` and `order.read`; mutation permissions are removed. UI state is advisory and never bypasses this server calculation. Changing an ADMIN access level revokes every existing session with `ACCESS_LEVEL_CHANGED`, so an old session cannot retain WRITE authority or keep an SSE subscription.

## Venue settings

| Method | Path        | Access                             | Request / response                                                  |
| ------ | ----------- | ---------------------------------- | ------------------------------------------------------------------- |
| GET    | `/settings` | Authenticated session              | `{quickTimes:string[],upcomingMinutes:number,noShowMinutes:number,businessDayStartLocal:string,businessDayCutoffLocal:string,autoOutCancelCount:boolean,autoCounts:{…},socialEnabled:boolean}` |
| PUT    | `/settings` | Session + CSRF + `venue.configure` | Full body and response use the same camelCase shape                 |
| PUT    | `/settings/auto-counts` | Session + CSRF + `guest_count.auto.configure` | One or more `{<count>:boolean}`; response is the full settings |
| PUT    | `/settings/social` | Session + CSRF + `venue.social.configure` | `{enabled:boolean}`; response is the full settings; see **Khu Social** |
| GET    | `/settings/optional-tables` | Authenticated session | `{available,visible,codes}`; `available` is false for a venue without optional tables |
| PUT    | `/settings/optional-tables` | Session + CSRF + `table.spare.configure` | `{visible:boolean}`; shows or hides the venue's optional tables; response as GET |

**Optional tables (29/12/2026, migrations `0106_optional_tables.sql` and `0112_optional_tables_mid9_blank.sql`).** 21GAM: C3, A7; MID9: G4, V8; Blank: N5, N6. Hidden means `dining_tables.status = 'RETIRED'`: the table leaves the catalog and the floor, and moving a booking that still holds one to another time is refused `TABLE_HIDDEN` until its table is changed. Hiding is all or nothing: any table in use answers 409 `OPTIONAL_TABLE_IN_USE` with `tables:[{code,reason,date?}]`, `reason` being `OCCUPIED`, `BOOKED` or `GROUPED`. Other venues get 404 `OPTIONAL_TABLES_UNAVAILABLE`; a non-boolean gets 400 `INVALID_OPTIONAL_TABLES`.

Both endpoints derive organization and venue exclusively from the authenticated actor. There is no venue selector in the URL or body. `GET` is read-only, sends `Cache-Control: no-store`, never initializes missing rows and uses `['21:00','21:30','22:00','22:30']` only as the fallback when the venue has no valid `quick_times` row. The existing `GET /venues/:id/settings` compatibility endpoint and its snake_case wrapper remain unchanged.

`PUT` requires `quickTimes`, `upcomingMinutes` and `noShowMinutes`, and optionally the shift pair `businessDayStartLocal` / `businessDayCutoffLocal` and `autoOutCancelCount`; unknown or missing required fields return 400. `quickTimes` contains 1–24 unique `HH:mm` values inside 19:00–01:00 inclusive. `upcomingMinutes` is an integer from 1 through 240. `noShowMinutes` is an unsigned-smallint value and must also remain greater than the venue's unchanged `late_warning_minutes`. Invalid settings use `INVALID_SETTINGS_PAYLOAD`, `INVALID_QUICK_TIMES`, `INVALID_UPCOMING_MINUTES` or `INVALID_NO_SHOW_MINUTES`. Only OWNER receives `venue.configure`; ADMIN and staff receive 403.

The update locks the venue and writes `venue_settings.quick_times`, `venues.upcoming_warning_minutes`, `venues.no_show_warning_minutes`, `venues.business_day_start_local`, `venues.business_day_cutoff_local`, the venue version/change sequence and a redacted `VENUE_SETTINGS_UPDATED` audit in one transaction. `late_warning_minutes` is not modified. Failure of any write rolls everything back. Other venues are unaffected. Each committed update bumps `change_seq`; current floor polling and the settings query's 15-second polling refetch server-derived state without introducing another realtime channel. The booking forms show the database quick times as shortcuts and never replace the time already entered by the user. The pickers offer the slots the API accepts, which is the 5-minute step described under Transport; they do not offer a 30-minute-only list.

**`autoCounts` (21/12/2026, migration `0071_auto_count_switches.sql`).** One switch per number of the guest-count sheet: `bookedTables`, `bookedGuests`, `returningGuests`, `newGuests`, `walkInTables`, `reservedTables` (the "Đã đặt" cell, `live.bookedTables`), `inUseTables`, `outTables`, `cancelledTables`. `true` (also when nothing is stored): counted by the system. `false`: the receptionist types it, 0 until typed. `PUT /settings/auto-counts` changes only the keys it is sent; anything else is 400 `INVALID_AUTO_COUNTS`. OWNER, ADMIN and RECEPTIONIST hold `guest_count.auto.configure`; the rest of `/settings` stays `venue.configure`.

Typed numbers travel as `manual:{<count>:number}` on `PUT /reception/guest-counts`: optional, a missing key keeps the stored number, and a key that is counted automatically is ignored. `GET /reception/guest-counts` returns the effective numbers in their usual places plus `auto`, the switch map. The Zalo text prints the same numbers, and its `Tổng bàn/ Tổng khách` line is re-added from them (walk-in guests have no cell, so they are always counted).

`autoOutCancelCount` stays for web builds opened before this change: it reads `outTables && cancelledTables`, and sending it on `PUT /settings` sets both. Top-level `outTables` / `cancelledTables` on the guest-count `PUT` are accepted for the same reason.

### Shareholders and staff (`/referrers`)

`GET /referrers` lists the shareholders and staff of the caller's venue (`?all=1` includes hidden ones). `POST /referrers` adds one: `{kind:"SHAREHOLDER",displayName}` or `{kind:"STAFF",displayName,staffRole}`; `PATCH /referrers/:id` renames, changes a staff role or hides with `isActive:false`. Both need `booking.referrer.manage`; since 22/12/2026 a SHAREHOLDER row also needs `booking.shareholder.manage` (migration 0072; OWNER, ADMIN and, since migration 0077, RECEPTIONIST), else 403 `PERMISSION_DENIED`. `PATCH` decides by the kind stored on the row, checked under the row lock, never by the request body. Since 21/12/2026 shareholders are editable per venue; migration 0078 keeps the six names seeded by 0068 for MID9 only and removes them from every other venue (hidden when a booking already uses them, deleted otherwise). Every other venue, including newly provisioned ones, starts with an empty list. Bookings keep the label they were saved with.

Since migration 0079 (22/12/2026) this is the venue's only shareholder list. The Shareholders page reads the same rows: `GET /le-tan/co-dong` returns the active ones with `{id,version}` of the `/referrers` row plus `customerId`, full phone number (audited) and visit count when the row is linked to a customer profile. `POST /le-tan/co-dong {name,phoneNumber?}` adds a row; with a phone number it links the customer who owns that number (created if missing), and the same name without a phone gets that phone. `DELETE /le-tan/co-dong/:id?version=` hides the row, like `PATCH /referrers/:id {isActive:false}`. Marking a customer 💎 (booking icon `shareholder`, or `isShareholder` on the profile) puts them on the list of the caller's venue; unmarking the profile hides them in every venue. Hiding the last active row of a customer clears the 💎 mark. Adding, removing and changing `isShareholder` on a profile need `booking.shareholder.manage` on top of `customer.profile.update`, else 403 `PERMISSION_DENIED`; the 💎 icon on a booking only needs the right to save that booking.

### The operating shift (TU-38)

`businessDayStartLocal` and `businessDayCutoffLocal` are the venue's own shift, returned as
`HH:MM:SS` and accepted as `HH:MM` or `HH:MM:SS`. Everything that decides which operating day a
booking, visit or turn belongs to reads them — see **The shift on the API side** under Table
turns for how.

They are optional and travel as a pair. A request carrying one without the other is 400
`INCOMPLETE_BUSINESS_DAY_SHIFT`: a shift is a pair, and validating one half against the stored
other half would let a two-step edit arrive at a combination neither request asked for. A
request carrying neither keeps the stored pair, so a client that does not manage the shift
sends exactly the three fields it always did and cannot blank it by omission.

Two rules beyond the format, which is 400 `INVALID_BUSINESS_DAY_SHIFT`:

- 400 `SHIFT_CANNOT_SERVE_BOOKING_WINDOW` when the shift does not cover the 19:00–01:00 arrival
  window. A venue opening at 20:00 would accept a booking for 19:00 it could never seat, and
  one closing at 23:00 would accept 00:30 the same way. Containment is measured in minutes from
  the opening rather than on the clock, because a shift may wrap past midnight. A zero-length
  shift is refused for the same reason.
- 409 `SHIFT_CHANGE_WITH_OPEN_VISITS` when the venue has an unclosed visit. Moving the cutoff
  moves which operating day "now" belongs to, which would strand a party already at a table:
  their visit would suddenly belong to another day, and the end-of-shift sweep would close it
  at a different moment than the staff expect. The shift is movable between services, not
  during one. Both checks run inside the locking transaction, so a refusal writes nothing at
  all — the thresholds in the same request are not half-applied.

Only a change is audited: the `VENUE_SETTINGS_UPDATED` entry carries
`business_day_start_local` and `business_day_cutoff_local` with their before values when the
shift moved, and omits them otherwise, so an entry on every save cannot bury the one change
that moves the operating day. A committed change calls `invalidateVenueShift`, so the booking
rules see the new shift on the next request rather than after the cache TTL.

The settings screen edits the pair as two `HH:mm` fields, validates both rules in the browser
so the reason sits beside the field rather than arriving in a toast, and sends the pair only
when it moved — an unchanged shift is the server's to keep, and always sending it would trip
the open-visits guard for no reason.

#### Driving it in a browser

`api/scripts/seed-e2e-owner.ts` seeds an OWNER plus the minimum venue the Cấu hình screen
needs. It refuses any database but `gam21_platform_it_test` — checked against
`SELECT DATABASE()`, not just the variable — refuses `NODE_ENV=production`, takes the
credentials from the environment and never prints the password, and is idempotent through
upserts on fixed ids. The account it creates is wiped by the integration fixture like
everything else in that database, so re-run it after a test run.

```powershell
cd Bar_management/api
# .env.e2e.local holds DB_NAME, E2E_OWNER_USERNAME and E2E_OWNER_PASSWORD; `.env.*` is ignored by Git.
node --env-file=.env --env-file=.env.e2e.local --import tsx scripts/seed-e2e-owner.ts
node --env-file=.env --env-file=.env.e2e.local --import tsx src/server.ts
```

The seeded tables carry `pos_x`, `pos_y`, `width` and `height`: the web catalog adapter
refuses a table with partial geometry (`CATALOG_GEOMETRY_MISSING`) rather than guessing where
to draw it, so a seed without them loads the API fine and then breaks every floor screen.

Floor Projection and booking views continue to read thresholds directly from `venues`. Changing `upcomingMinutes` therefore changes the server-side `UPCOMING` boundary; it no longer moves any calling boundary, because `canCall` depends only on whether a phone is stored. Changing `noShowMinutes` changes the visual no-show warning and the TU-12 cutoff. It never automatically changes the persisted booking to `NO_SHOW`, cancels a hold or releases a table; manual no-show behavior remains authoritative.

## Tables and catalog

| Method | Path                        | Permission                            | Request / response                                                                                                                                                                                                                               |
| ------ | --------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/tables/catalog`           | `customer.view_masked` or `order.read` | `{venue,zones,tables,combinations}`                                                                                                                                                                                                             |
| GET    | `/tables?date=YYYY-MM-DD`   | `customer.view_masked`                | Atomic `{businessDate,serverNow,changeSeq,tables:FloorTableProjection[],groups:FloorGroupProjection[]}`                                                                                                                                          |
| GET    | `/tables/service?date=YYYY-MM-DD` | `order.read`                    | Same shape, guest data removed. See **Floor projection for WAITER** below.                                                                                                                                                                      |
| PATCH  | `/tables/:id/status`        | `table.assign`                        | Body `{businessDate,state,expectedVersion?,reason?}`; see limitation below                                                                                                                                                                       |
| PATCH  | `/tables/:id/configuration` | `venue.configure`                     | Body `{isSpare?:boolean,status?:"ACTIVE"                                                                                                                                                                                                         | "OUT_OF_SERVICE",version,reason}`; returns `{table:{id,code,isBackup,status,version}}` |
| POST   | `/tables/groups/:id/split`  | `table.group.manage` or `visit.split` | Body `{keepTableIds}`, or `{version,mode:"ALL_TO_SINGLE"}` to dissolve a cluster; `{operationId,changeSeq,summary,undoable:false,splitGroupId,group,keptTableIds,releasedTableIds,owner}`. See **Table groups** below for the cluster endpoints. |

`FloorTableProjection` retains the legacy table fields additively and exposes `{tableId,tableCode,catalogStatus,isSpare,displayState,arrivalPhase,arrivalTime,minutesLate,claim,groupId,groupDisplayCode,groupMemberTableIds}`. `displayState` is `EMPTY`, `BOOKED`, `UPCOMING`, `LATE`, `NO_SHOW`, `IN_USE` or `OUT_OF_SERVICE`; it is computed with the venue thresholds and server clock. `NO_SHOW` is visual while the reservation may remain `BOOKED` with an active allocation. Active visits have precedence over holds. Reservation and waitlist holds for another business date are excluded; an unreleased visit from an earlier date remains visible and is marked stale.

Every command that allocates a table applies one occupancy policy, the same one this projection reads: an unreleased
`HOLD` blocks only the business date being allocated, so each operating day is planned independently; a command that
seats a party now blocks on any unreleased `USAGE` whatever date it carries; and a command that only plans a day blocks
on a `USAGE` that date would really carry, so planning a later day beside a table still in use today stays allowed. No
release time is inferred. This covers walk-in, create-and-assign, assign, booking and visit merge, visit move, waitlist
seating and undo compensation, which all answer with `TABLE_ALREADY_OCCUPIED`.

Both floor screens send `expectedTableIds` with the full set of tables shown for the selected owner before a split.
The server checks the locked allocations and returns 409 `GROUP_STATE_CHANGED` if that set has changed. Older clients
can omit this field. `keepTableIds` are the tables that stay with the party and must all belong to
the group; every other table of the group is released with reason `SPLIT`. It must release at least one table
(`SPLIT_RELEASES_NO_TABLE`); as with merge and assignment, the capacity of the kept tables is not checked. The group is dissolved and the kept tables are re-allocated, forming a new
group with a fresh symbol when two or more stay. Allocation history is append-only: released rows are kept. The route
accepts `Idempotency-Key`, so a retry with the same key and payload replays the committed split, while the same key
with a different payload is refused `IDEMPOTENCY_KEY_REUSED`. A split is not undoable, so its audit row carries
`is_undoable = 0` and undo stays closed with `NOT_UNDOABLE`.

`claim` is null or a whitelisted `{kind,reservationId,visitId,waitlistEntryId,holdId,guestName,phoneLast3,partySize,guestMix,note,turnNo,flags,groupId,groupDisplayCode,groupMemberTableIds,startsAt,deadlineAt,holdOverdue,paid,origin,sourceCode,version}`. `kind` is `RESERVATION`, `VISIT` or `WAITLIST_HOLD`. `turnNo` is currently null. `flags` only contains the structured values `BIRTHDAY`, `NEW` or `RETURNING`; notes are never parsed. A `VISIT` claim that was checked in from a booking keeps that booking's `reservationId`, `flags`, `sourceCode` and masked `phoneLast3`, resolved through `reservations.visit_id`; an independent Walk-in or Waitlist visit reports `reservationId` null, no flags and no source. `canCall` is true for any claim that has somewhere to log a call - a `reservationId`, a `waitlistEntryId` or a `visitId` - together with a `phoneLast3`. It no longer depends on the claim kind or the derived display state. `note` (29/12/2026) is the booking, waitlist or visit note with every phone number redacted, `null` when blank; a visit without a note of its own shows the note of the booking or waitlist entry it came from. The response never includes raw notes, full phone numbers, ciphertext or HMAC fields.

### Floor projection for WAITER — `GET /tables/service?date=`

`WAITER` has no `customer.view_masked`, so `GET /tables?date=` answers 403 for that role. Module Phục vụ 1 adds a
separate read model on `order.read` instead of branching inside the receptionist endpoint: the receptionist payload does
not change by a single byte, so the Điều phối screen cannot break while the Phục vụ screen is edited. Both endpoints
call the same `getFloorProjection`, so the two screens can never show two different table states.

`toWaiterFloorProjection` (`api/src/modules/tables/waiter-floor-projection.ts`) is a pure function that strips guest
identity **before the payload leaves the server**. This is the enforcement point, not a display option: hiding a name
with CSS or a `hideGuestNames` flag in the browser still sends it over the wire, into DevTools, into the query cache and
to anyone who calls the endpoint directly with their own session cookie.

`claim` keeps only `{kind,visitId,partySize,note,startsAt,deadlineAt,holdOverdue,paid,version,groupId,groupDisplayCode,groupMemberTableIds}`,
plus `flags: []`, `origin: null`, `sourceCode: null` and `turnNo: null` to keep the shared projection contract shape.
Absent at any depth: `guestName`, `phoneLast3`, `honorific`, `iconKeys`, `canCall`, `reservationId`,
`waitlistEntryId`, `holdId`, `lateConfirmedAt` and the legacy `activeVisit` block. The claim field list is written by
hand as an **allow-list**, not as `Omit<...>`, so a future guest field added to `FloorClaimProjection` does not flow
into the WAITER payload on its own. `note` is on that list since 29/12/2026 (Phục vụ reads the table note), with phone
numbers already redacted by the shared projection. One exception since 22/12/2026: `social.groups` carries
`label` and `guestName`, because standing groups have no table code to be told apart by; never a phone, never `guestMix`.

Every table keeps the operational fields Phục vụ works from: `tableId`, `tableCode`, `catalogStatus`, `isSpare`,
`displayState`, `arrivalPhase`, `arrivalTime`, `minutesLate`, `staleFromPreviousDay`, `seatedTurnCount`, `claimOwner`
and the cluster membership. A merged cluster therefore reports the **same `visitId` on every member table**, which is
what makes "tap any cell, open the one shared session" true in the data rather than in the UI.

`GET /tables/stream` accepts `customer.view_masked` **or** `order.read`. An SSE frame carries only a venue change
cursor and no data, so Phục vụ listening on it opens no guest data; the client then refetches its own endpoint and gets
its own projection.

The only payment signal available today is `claim.paid` (`visits.paid_marked_at`). The payment module does not exist
yet, so "waiting for the cashier" and "already paid" are not distinguishable at the data layer; the Phục vụ screen maps
both to a view-only state. That is a limit of the current data, not a design choice, and it is the one thing Module 2
has to split.

Frontend side of this module: `docs/frontend-phucvu.md`.

The endpoint performs two fixed-count reads inside one read-only `REPEATABLE READ` transaction. `serverNow` is the application clock instant used for every derived state and `changeSeq` is returned as a decimal string. Groups use persisted IDs and symbol numbers; display codes are zero-padded group numbers (`1 => G01`, `26 => G26`, `50 => G50`). The legacy `state` and `activeVisit` fields remain during rollout, but `activeVisit.note` is always null. GET has no lifecycle write side effects.

Catalog venue fields include `id,version,name,timezone,businessDayStartLocal,businessDayCutoffLocal,upcomingWarningMinutes,lateWarningMinutes,noShowWarningMinutes,waitlistHoldDefaultMinutes,waitlistClaimLeaseSeconds,reservationHoldPolicy,reservationWindowMinutes,groupSymbolCount,changeSeq`. The centralized arrival defaults are 10/15/30 minutes. Zones contain `id,version,code,name,isBookable,isWaitingArea`. Catalog tables contain `id,version,code,displayName,zoneId,zoneCode,kind,capacity,seqNo,isSpare,status,x,y,width,height`. Combinations contain `id,code,displayName,memberIds,capacity`.

**Direct status changes are unsupported in v1.** The status route accepts `AVAILABLE`, `RESERVED` or `IN_USE`, verifies table organization/venue (404 outside scope), checks `expectedVersion` if present (409 `VERSION_CONFLICT`), then returns 409 `TABLE_STATE_DERIVED`. It never creates an allocation, modifies the table or writes a mutation audit event. Use assign, check-in, move and close instead. Use the owner-only configuration route for manual `OUT_OF_SERVICE` / `ACTIVE` changes.

Spare configuration is persistent rather than per-day. `reason` is required, at most 500 characters. Provide at least one of `isSpare` or `status`; status supports `ACTIVE` and `OUT_OF_SERVICE`. The table must have no unreleased allocations (holds or visits, on any date), and at least one supplied value must change. `venue.configure` is granted only to OWNER. Successful configuration changes audit the actor and bump the table version. Sending `isBackup` to the status route returns 400 `FIXED_SPARE_TABLE`.

## Table groups — cụm bàn (C1)

A cluster of merged tables is part of the **floor layout**, not part of a booking. A receptionist merges two or more
tables before anyone has booked or arrived, and the cluster lives until a receptionist splits it. Three states stay
separate and nothing here conflates them: **layout** (single table, or member of a cluster — this section),
**operation** (empty / booked / in use — `table_allocations`, unchanged) and **history** (the bookings and visits that
happened — append-only, never rewritten by a layout change).

| Method | Path                                   | Permission                            | Request                                                                                                  | Response                                                                                                              | Error codes                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | -------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/tables/groups?includeDissolved=true` | `customer.view_masked`                | —                                                                                                        | `{groups:LayoutGroupView[]}`                                                                                          | —                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `/tables/groups/:id`                   | `customer.view_masked`                | —                                                                                                        | `{group:LayoutGroupView}`                                                                                             | `INVALID_GROUP_ID`, `TABLE_GROUP_NOT_FOUND`                                                                                                                                                                                                                                                                                                                                                                      |
| POST   | `/tables/groups`                       | `table.group.manage` or `table.group.service` | `{tableCodes:["B3","B4","B5"]}` or `{tableIds:[101,102,103]}`, optional `name`, `spareOverrideConfirmed` | 201 `{operationId,changeSeq,summary,undoable:false,group:LayoutGroupView}`                                            | `INVALID_TABLE_CODES`, `DUPLICATE_TABLE_CODE`, `MERGE_REQUIRES_MULTIPLE_TABLES`, `TABLE_NOT_FOUND`, `TABLE_ALREADY_GROUPED`, `SPARE_TABLE_OVERRIDE_REQUIRED`, `INVALID_SPARE_OVERRIDE`, `ZONE_NOT_BOOKABLE`, `TABLE_KIND_MISMATCH`, `CROSS_ZONE_MERGE_DISABLED`, `TABLE_NOT_ADJACENT`, `TABLE_GROUP_MIXED_STATE`, `TABLE_GROUP_MULTIPLE_CLAIMS`, `TABLE_GROUP_CONFLICT`, `GROUP_SYMBOL_UNAVAILABLE`, `PERMISSION_DENIED`, `TABLE_RESERVED_FOR_BOOKING` |
| POST   | `/tables/groups/:id/members`           | `table.group.manage` or `table.group.service` | `{version, tableCodes                                                                                    | tableIds}`, optional `spareOverrideConfirmed`, `absorbGroups` (13/12/2026: the added tables are a WHOLE other idle cluster, which is dissolved with `left_reason='GROUP_MERGED'` in the same transaction; audit `absorbedGroups`) | `{operationId,changeSeq,summary,undoable:false,group:LayoutGroupView}`                                                                                                                                                                                                                                                                                                                                           | as POST `/tables/groups`, plus `INVALID_VERSION`, `TABLE_GROUP_VERSION_CONFLICT`, `TABLE_GROUP_ALREADY_DISSOLVED`, `TABLE_ASSIGNMENT_UNCHANGED` |
| POST   | `/tables/groups/:id/members/remove`    | `table.group.manage` or `table.group.service` | `{version, tableIds}` or `{version, tableCodes}`, optional `businessDate` | `{operationId,changeSeq,summary,undoable:false,groupId,status:"ACTIVE"\|"DISSOLVED",group,releasedTableIds,businessDate}`; fewer than two tables left dissolves the cluster | `INVALID_VERSION`, `TABLE_NOT_IN_GROUP`, `TABLE_GROUP_IN_USE`, `TABLE_GROUP_VERSION_CONFLICT`, `TABLE_GROUP_ALREADY_DISSOLVED`, `TABLE_NOT_ADJACENT`, `PERMISSION_DENIED`, `TABLE_RESERVED_FOR_BOOKING` |
| POST   | `/tables/groups/:id/dissolve`          | `table.group.manage` or `table.group.service` | `{}` or `{version}`                                                                                      | `{operationId,changeSeq,summary,undoable:false,groupId,groupCode,status:"DISSOLVED",releasedTableIds,releasedTables}` | `INVALID_GROUP_ID`, `TABLE_GROUP_NOT_FOUND`, `TABLE_GROUP_ALREADY_DISSOLVED`, `TABLE_GROUP_IN_USE`, `TABLE_GROUP_VERSION_CONFLICT`, `TABLE_GROUP_CONFLICT`, `PERMISSION_DENIED`, `TABLE_RESERVED_FOR_BOOKING`                                                                                                                                                                                                                                          |
| POST   | `/tables/groups/:id/split`             | `table.group.manage` or `visit.split` | `{keepTableIds}` **or** `{version, mode:"ALL_TO_SINGLE"}`                                                | the BA-021 split result, or the dissolve result for `ALL_TO_SINGLE`                                                   | BA-021 codes below, plus `INVALID_SPLIT_MODE` and the dissolve codes                                                                                                                                                                                                                                                                                                                                             |
| GET    | `/tables/stream`                       | `customer.view_masked`                | —                                                                                                        | `text/event-stream`                                                                                                   | —                                                                                                                                                                                                                                                                                                                                                                                                                |

**Narrow permission `table.group.service` (21/12/2026, migration 0070).** The four cluster commands (create, `/members`,
`/members/remove`, `/dissolve`) also accept `table.group.service`, held by WAITER, OWNER and ADMIN WRITE. A caller
**without** `table.group.manage` is limited by the server, whatever the client sends:

- today's layout only: any other `businessDate` answers 403 `PERMISSION_DENIED`;
- no table held today, by a booking or a waitlist hold: 409 `TABLE_RESERVED_FOR_BOOKING`,
  `Bàn A4 có lịch đặt. Nhờ Lễ tân đổi.`, `details.conflictingTableIds`. Every table involved counts: added, removed, the
  rest of the cluster, and clusters being absorbed. It is read under lock after the tables are locked, so a booking that
  lands mid-edit is seen;
- empty tables only: a table with a seated party answers 409 (`TABLE_GROUP_IN_USE` or `TABLE_GROUP_MIXED_STATE`). Adding
  a table to a seated party goes through `POST /visits/:id/merge`.

`/tables/groups/:id/split` is unchanged and does not accept `table.group.service`. On all five commands a caller without
`customer.view_masked` never receives `holdId`, neither in a response (including an idempotent replay) nor in error
`details`.

`mode:"ALL_TO_SINGLE"` is the shipped client's spelling of Tách bàn on a cluster and delegates to the same dissolve
implementation, so the two paths cannot drift apart. A body with neither `mode` nor `keepTableIds` still answers
`TABLES_REQUIRED`.

`LayoutGroupView` is `{groupId,groupCode,symbolNo,displayCode,name,status,version,zoneId,tableIds,tableCodes,
tables:[{id,code,capacity}],totalCapacity,formedAt,dissolvedAt,inUseBy}`. `groupCode` is `TG-<groupId>`; `displayCode`
is the floor mark (`1 => G01`); turns closed before this change kept the older `◆A` form in `group_code_snapshot` and the clients normalise it on read. `status` is `ACTIVE` or `DISSOLVED`. `totalCapacity` is summed from the
member tables' own `dining_tables.capacity` — never a constant and never a configured default. `inUseBy` is null, or
`{kind:"HOLD"|"USAGE",holdId,visitId}` for the one booking or visit currently using the cluster. `version` is the
**cluster's layout version**, not a guest's: merge and split commands carry this one, commands on a guest carry
`claim.version`.

### Request and response example

```http
POST /api/v1/tables/groups
Content-Type: application/json
Origin: https://app.example.com
X-CSRF-Token: <memory-only token>
Idempotency-Key: 8e0f1b2c-3d4e-5f60-7182-93a4b5c6d7e8

{"tableCodes":["B3","B4","B5"]}
```

```json
{
  "operationId": 412,
  "changeSeq": 1884,
  "summary": "Đã ghép B3 + B4 + B5 thành cụm G01 (12 chỗ).",
  "undoable": false,
  "group": {
    "groupId": 101,
    "groupCode": "TG-101",
    "symbolNo": 1,
    "displayCode": "G01",
    "name": "G01",
    "status": "ACTIVE",
    "version": 1,
    "zoneId": 2,
    "tableIds": [101, 102, 103],
    "tableCodes": ["B3", "B4", "B5"],
    "tables": [
      { "id": 101, "code": "B3", "capacity": 4 },
      { "id": 102, "code": "B4", "capacity": 4 },
      { "id": 103, "code": "B5", "capacity": 4 }
    ],
    "totalCapacity": 12,
    "formedAt": "2026-11-10T13:02:11.421Z",
    "dissolvedAt": null,
    "inUseBy": null
  }
}
```

```http
POST /api/v1/tables/groups/101/dissolve
{"version":1}
```

```json
{
  "operationId": 418,
  "changeSeq": 1891,
  "undoable": false,
  "summary": "Đã tách cụm G01, trả lại B3, B4, B5.",
  "groupId": 101,
  "groupCode": "TG-101",
  "status": "DISSOLVED",
  "releasedTableIds": [101, 102, 103],
  "releasedTables": ["B3", "B4", "B5"]
}
```

### Validation rules

Merging takes a list of tables and nothing else: **no guest name, phone, party size or arrival time is required or
accepted**. The list must name at least two distinct tables that exist and are `ACTIVE`; a repeated code or id answers
`DUPLICATE_TABLE_CODE`. Codes are resolved against `dining_tables` — nothing is inferred from the shape of a code.

- **One cluster per table.** A table already in an active cluster answers `TABLE_ALREADY_GROUPED` with
  `details.conflictingTableIds`. This is enforced by `uq_group_member_active (venue_id, active_table_key)` in the
  database, not in application code, so two devices merging the same table concurrently cannot both win.
- **At least two physical tables.** One table is not a cluster (`MERGE_REQUIRES_MULTIPLE_TABLES`).
- **One claim, or none.** Every member must share one booking or visit, or all be empty. Mixing an empty table with an
  occupied one answers `TABLE_GROUP_MIXED_STATE`; two different bookings answer `TABLE_GROUP_MULTIPLE_CLAIMS`. Both
  carry `details.conflictingTableIds`.
- **Spare tables need a confirmation.** A spare table may join a cluster, but only with
  `spareOverrideConfirmed: true`; without it the server answers `409 SPARE_TABLE_OVERRIDE_REQUIRED` and writes nothing.
  The confirmation and the spare codes are recorded in the audit row. A spare table remains unbookable **directly**:
  assign and walk-in still answer `SPARE_TABLE_NOT_BOOKABLE`.
- **Adjacency comes from data.** Members must form one connected group over the venue's configured
  `table_adjacencies` edges (`TABLE_NOT_ADJACENT`). Migration `0003` ships that table empty on purpose, so a venue with
  no configured edges has nothing to check against and the rule is skipped rather than silently blocking every merge.
- **Zones.** Mixing `TABLE` with `BAR_SEAT` answers `TABLE_KIND_MISMATCH`; a zone that does not take guests answers
  `ZONE_NOT_BOOKABLE`. Cross-zone merging is gated by the feature flag below.

### Lifecycle

A cluster exists until someone with the permission calls dissolve. It is **never** dissolved automatically by paying,
Close Visit, a cancelled booking, a No-show, the end of a shift, the business-day rollover or a server restart — it is a
row, not memory. One cluster therefore serves several parties one after another.

Dissolve requires the cluster to be `ACTIVE`, runs in one transaction, and refuses `409 TABLE_GROUP_IN_USE` (with
`details.holdId` / `details.visitId`) while a party is seated on it or a booking is holding it: splitting then would
break that claim apart. The receptionist closes or moves the party first; dissolve never closes a visit on its own.

Nothing in a layout change touches history. `table_group_members` is append-only — leaving sets `left_at`, it never
deletes — and dissolve writes **no** `table_allocations` row at all. Past bookings keep pointing at the tables they
actually used; no old booking is rewritten to look like a single-table booking. The audit row
(`TABLE_GROUP_FORMED` / `TABLE_GROUP_MEMBERS_ADDED` / `TABLE_GROUP_DISSOLVED`, `entity_type = table_group`) snapshots
the membership at that moment, which is how a past party is traced back to the cluster it sat on after the cluster is
gone.

### Booking and visit integration

Booking, walk-in, assign and move **expand a requested table to every member of the active cluster it touches**, in the
same transaction, so a cluster is never half-booked and the client never has to know its membership — there is no window
between reading membership and acting on it. When the expanded set is exactly one cluster, the allocations record that
cluster's id, so the floor shows one identity rather than a second implicit group over the same tables. Check-in
inherits the hold's group, so it needs no expansion.

`table_groups` carries `origin`. `LAYOUT` is the cluster described here. `CLAIM` is the pre-existing implicit cluster of
one booking or visit: it is scoped to one business date and still auto-dissolves once nothing uses it, including at the
business-day cutoff. A `LAYOUT` symbol is reserved venue-wide for as long as it is active, so a cluster that outlives its
business date can never share a floor mark with a later `CLAIM` group.

### Floor projection

`GET /tables?date=` now returns a cluster with **no guest** in `groups[]`, which is what was impossible before.
`FloorGroupProjection` gains `{origin,version,name,zoneId,totalSeats,isOutOfService,displayState,claim,businessDate}`.
`displayState` is derived with the same `deriveTableDisplayState` as a table, from the cluster's single claim, so the
cluster tile and its member tables can never disagree; with no claim it is `EMPTY`. `isOutOfService` is true when any
member is out of service. Each member table reports `groupId`, `groupDisplayCode` and the full
`groupMemberTableIds`, so touching one table identifies the whole cluster, and gains
`claimOwner: "GROUP" | "TABLE" | null` saying where the claim is drawn. A member table's own `claim` and `displayState`
are unchanged, so the cluster marking never replaces a table's operational state.

### Cross-zone merging

Since 19/12/2026 (Hưng) tables in different zones may be merged — for a cluster, a booking, a walk-in or a seated guest.
Every other rule still applies: two tables minimum, one cluster per table, one claim or none, same kind (table vs bar
seat), zone bookability, adjacency, spare confirmation. `ALLOW_CROSS_ZONE_TABLE_MERGE` is no longer read.

### Realtime (SSE)

`GET /tables/stream` is a `text/event-stream` on the same cookie session, trusted-origin and permission checks as the
rest of `/api/v1`; no token is ever placed in the URL. Frames are `hello` on connect and `floor-changed` thereafter,
each `{"venueId":1,"changeSeq":"1884"}`.

The cursor is `venues.change_seq`, which every mutation already bumps **inside its transaction**, so a rolled-back
transaction can never produce an event: the number it would have published was never committed. A frame says "your
snapshot is stale", never what changed, so no customer data travels on the stream and an out-of-order or replayed frame
cannot overwrite newer state — the client refetches the authoritative projection, and a frame older than one already
seen is dropped by the monotonic cursor. On reconnect the client refetches before it trusts anything. `retry: 2000`
and a comment heartbeat every `REALTIME_HEARTBEAT_MS` keep proxies from closing an idle stream; `X-Accel-Buffering: no`
stops a buffering reverse proxy from spending the latency budget. Tuning: `REALTIME_POLL_INTERVAL_MS` (default 500) and
`REALTIME_HEARTBEAT_MS` (default 20000). The clients keep their 15-second poll as the fallback for a blocked stream.

Every connection is bound to the authenticated server-side session ID established by the handshake. Before each
`floor-changed` frame, the server re-reads the session/account/portal role and rechecks `customer.view_masked`; a lost
session never receives that protected frame. Replacement, logout and account lock also publish an in-process revocation
notice immediately after their database commit, closing matching streams without waiting for the heartbeat. Expiry or
an out-of-process database revocation is detected by the same pre-event check and by the periodic heartbeat validation.
The final non-PII frame is `event: session-ended` with one of the documented session error codes, after which the server
ends the connection. Reconnect performs the complete HTTP authentication and permission middleware again. The browser
closes native `EventSource` on an error instead of allowing an authentication failure to create an infinite retry loop;
protected polling remains the fallback and surfaces the exact 401 code.

### Capacity is guidance, not a limit

A table's capacity no longer blocks a booking and does not require confirmation. Booking, walk-in, assignment, merge,
and visit-move requests proceed normally when the party is larger than the selected tables' suggested capacity. The
legacy `capacityOverrideConfirmed` field is still accepted during rolling deployments but is no longer required.

Since 24/12/2026 the same holds for waitlist seating (arrived guests and advance bookings) and for undo compensation:
neither returns `INSUFFICIENT_TABLE_CAPACITY` any more. The web shows "Vượt sức chứa: X chỗ cho Y khách" next to the
save button and keeps the button enabled.

Every other rule is untouched. Party size must still be a positive whole number; a table still cannot be double-booked
(`TABLE_ALREADY_OCCUPIED`), confirmation or no confirmation; a spare table is still not bookable directly; and the
BA-021 split does not check capacity either.

### Compatibility with the previous API

All of this is additive. `POST /tables/groups/:id/split` with `{keepTableIds}` behaves exactly as before. `groups[]` and
`FloorTableProjection` only gain optional fields, and clients that ignore them keep working. `table_allocations.group_id`
keeps its meaning. `AppError` responses may now carry `error.details`; a client that reads only `code` and `message` is
unaffected. The intentional behaviour change is that booking, walk-in, assign, merge and move no longer return a
capacity error.

### Migration

`0017_independent_table_group_layout.sql` is additive and loses no data:

- `table_groups` gains `origin` (`DEFAULT 'CLAIM'`, so every existing row keeps its existing meaning), `name`,
  `version`, a stored `active_layout_symbol` and `uq_table_groups_active_layout_symbol`.
- `table_group_members` is created with `uq_group_member_active (venue_id, active_table_key)`, foreign keys to venue,
  group and table, and an append-only `left_at` / `left_by_user_id` / `left_reason`.
- Permission `table.group.manage` is granted to OWNER, ADMIN WRITE, and RECEPTIONIST. ADMIN READ_ONLY loses it during per-request permission resolution.

No row is updated or deleted. Migrations are forward-only (doc 10 §2); there is no down step. Apply with
`npm run db:migrate` from `Bar_management/api`, with `DB_NAME` pointing at the target database. Test databases that
hold layout clusters must delete `table_group_members` before `table_groups`; the integration and E2E fixtures already
do.

### Testing

```powershell
cd Bar_management/api
$env:RUN_MYSQL_INTEGRATION='1'
$env:DB_NAME='gam21_platform_it_test'
$env:NODE_ENV='test'
npx vitest run test/table-layout-group.mysql.test.ts
```

`test/table-layout-group.mysql.test.ts` covers merge, split, lifecycle across Close Visit / Cancel / No-show / the
business-day sweep, capacity confirmation, permission and spare tables, the cross-zone flag, concurrency (two devices on
one table, two devices splitting one cluster, a double-clicked request, a rolled-back merge) and the older `CLAIM`
grouping. `test/floor-change-stream.test.ts` covers the stream's cursor rules. On the web side,
`src/services/http/floor-stream.test.ts` covers the SSE client and
`src/features/floor/layout-cluster.test.ts` the cluster selection and confirmation dialogs.

A browser run on real phone and tablet viewports, against this API and a disposable MySQL test database:

```powershell
$env:DB_NAME='gam21_platform_test'
$env:DB_PORT='3306'
pnpm -C web e2e:c1
```

`web/e2e/c1-table-group-mobile.mjs` drives 360, 390, 430, 768 and 1024px with touch emulation. At every width it checks
that merge and split are reachable, that each control measures at least 44px on its short side (measured from the
rendered box, not from class names) and that the page does not scroll sideways. At 390 and 768 it runs the whole flow:
merge B3+B4+B5 with no guest details, one tap on a member identifying the cluster, a second browser context seeing the
split in under two seconds without a reload, re-merging the released tables, the capacity refusal and its confirmation,
and that a cluster serving a party is offered the BA-021 keep-tables split rather than a dissolve. It then revokes
`table.group.manage` to check the control is disabled and the server still answers 403, and marks a table spare to check
the confirmation gate. It reseeds the fixture before each viewport, so no result depends on the order they ran in.

The run needs `pnpm` (it drives the workspace filters), a Chromium that Playwright can launch, and `DB_NAME` ending in
`_test`; it refuses any database outside the approved disposable list. Set `PW_CHROMIUM_PATH` to use an installed
Chrome.

## Bookings

| Method | Path                                         | Permission                                              | Request / response                                                                                                                                                      |
| ------ | -------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/bookings[?date=YYYY-MM-DD]`                | `customer.view_masked`                                  | `{businessDate,bookings:BookingView[]}`; thiếu `date` = ngày kinh doanh server tự xác định (TU-50)                                                                      |
| GET    | `/bookings/sources`                          | `customer.view_masked`                                  | `{sources:[{code,name}]}`; active organization sources                                                                                                                  |
| GET    | `/bookings/search?date=YYYY-MM-DD&last3=123` | `customer.view_masked`                                  | Fast reception search: exact last 3 digits, scoped to session venue/date; returns masked booking/waitlist matches, real assigned `tableIds`, and a deduplicated summary |
| GET    | `/bookings/search?date=YYYY-MM-DD&name=...`  | `customer.view_masked`                                  | Optional accent-insensitive reception name search; same masked response                                                                                                 |
| GET    | `/bookings/search?date=YYYY-MM-DD&q=...`     | `customer.view_masked`                                  | Backward-compatible booking search response `{businessDate,query,bookings}`; up to 100 results                                                                          |
| GET    | `/bookings/export[?date=YYYY-MM-DD]`         | `customer.view_masked`                                  | UTF-8 `text/plain` Zalo summary and booking statistics, no phone fields; thiếu `date` = ngày kinh doanh server tự xác định (TU-50), trả kèm header `X-Business-Date`     |
| GET    | `/bookings/:id`                              | `customer.view_masked`                                  | `{booking:BookingView}`                                                                                                                                                 |
| POST   | `/bookings`                                  | `reservation.create`                                    | Body `BookingInput`; 201 `{booking}`                                                                                                                                    |
| POST   | `/bookings/direct`                           | `reservation.create` + `table.assign`                   | Body `BookingInput` plus `tableIds`; 201 `{booking}` with assigned table codes                                                                                          |
| PUT    | `/bookings/:id`                              | `reservation.update`                                    | Body `BookingInput` plus `version`; `{booking}`                                                                                                                         |
| POST   | `/bookings/swap-seated`                      | `visit.move` (+ `table.assign` khi có booking)          | Body `{first:{kind,id,version},second:{kind,id,version},warningsConfirmed?}`, `kind` = `VISIT` hoặc `RESERVATION`, ít nhất một bên là `VISIT`; `{first,second}` mỗi bên `{kind,id,version,tableCodes}`. Xem mục đổi chỗ bên dưới. |
| POST   | `/bookings/:id/assign`                       | `table.assign`                                          | Body `{version,tableIds}`; `{booking}`                                                                                                                                  |
| POST   | `/bookings/:id/merge`                        | `visit.combine` + `table.assign` (WAITER has only the first, so it gets 403 `PERMISSION_DENIED`) | Body `{version,tableIds}`; `{booking,group:{id,symbolNo,tableIds}}`                                                                                                     |
| POST   | `/bookings/:id/cancel`                       | `reservation.cancel`                                    | Body `{version,reasonNote?}`; `{booking}`                                                                                                                               |
| POST   | `/bookings/:id/purge`                        | `booking.purge`                                         | Body `{version}` (booking version); `{purged:true}`; see **Xóa hẳn lượt nhập nhầm** |
| POST   | `/bookings/:id/no-show`                      | `reservation.mark_no_show`                              | Body `{version}`; `{booking}`                                                                                                                                           |
| POST   | `/bookings/:id/late-confirm`                 | `reservation.update`                                    | Body `{version}`; returns `{bookingId,lateConfirmed,lateConfirmedAt,version,changeSeq}` only                                                                            |
| POST   | `/bookings/:id/call`                         | `booking.phone.call`                                    | Empty object; 201 `{callId,bookingId,initiatedAt,telUri}` with `Cache-Control: no-store`                                                                                |
| POST   | `/bookings/:id/calls/:callId/outcome`        | `booking.phone.call`                                    | Body `{outcome,bookingVersion?}`; records one result for the call                                                                                                       |
| GET    | `/bookings/:id/calls`                        | `booking.phone.call`                                    | `{calls}`, newest first, never a phone number                                                                                                                           |
| POST   | `/bookings/:id/check-in`                     | `visit.checkin`                                         | Body `{version,partySize?,guestMix?}`; `{booking}`                                                                                                                                           |
| POST   | `/bookings/:id/phone:reveal`                 | Both `booking.phone.reveal` and `customer.phone.reveal` | `{phoneNumber}`; OWNER and ADMIN only                                                                                                                                   |
| POST   | `/bookings/walk-ins`                         | `visit.walkin`                                          | Body `{partySize,guestMix?,businessDate,tableIds,guestName?,phoneNumber?}`; 201 `{visitId}`                                                                              |

`BookingInput`:

```json
{
  "guestName": "Khách đặt bàn",
  "partySize": 4,
  "guestMix": { "local": 2, "russian": 1, "european": 0, "asian": 0, "foreignUnknown": 1 },
  "expectedAt": "2030-10-24T20:00:00+07:00",
  "businessDate": "2030-10-24",
  "sourceCode": "HOTLINE",
  "note": "Ghi chú tùy chọn",
  "phoneNumber": "0987654321",
  "classification": "NEW",
  "isBirthday": false,
  "iconKeys": ["star", "pin"],
  "honorific": "MR",
  "socialPlatform": "IG"
}
```

At least one of `guestName` or `phoneNumber` is required; ở quán bật `features.guestMix` (MID9, Blank) thì `guestName` và `guestMix` đều bắt buộc, xem "Quốc tịch khách" bên dưới. A supplied name is trimmed and limited to 120 characters; whitespace-only names are absent. A supplied phone is normalized and validated by the existing Vietnamese-phone policy. Phone-only creation resolves one organization-scoped Customer by deterministic phone HMAC, never invents a name, and preserves an existing Customer name. `partySize` is 1-500, `sourceCode` must exist and be active, and `note` is at most 500 characters. On update, omitted `phoneNumber` retains the existing phone, while null or blank removes it; removing the last contact identity is rejected. Update sends the complete non-sensitive booking fields, not a partial patch. Cancel `reasonNote` is at most 300 characters.

**Xóa hẳn lượt nhập nhầm (22/12/2026, migration 0074).** Khách vào, đã nhập, xem rồi về mà chưa gọi món. `POST /bookings/:id/purge` và `POST /visits/:id/purge` cần quyền `booking.purge` (OWNER, ADMIN, RECEPTIONIST), body `{version}`, trả `{purged:true}`, không hoàn tác được. Từ 25/12/2026 booking chưa check-in của ngày sau cũng xóa được; khách đang ngồi thì chỉ trong ngày đang chạy. Booking đã check-in thì xóa cả lượt khách, và ngược lại; bàn trống lại ngay, các máy khác nhận qua SSE. Gỡ booking, lượt khách, bàn chờ, chỗ giữ, phân bổ bàn, vòng bàn, cuộc gọi và nhật ký của lượt đó khỏi các bảng vận hành, nên không hiện ở màn nào, không vào Bàn Huỷ, báo cáo hay text. Từ 24/12/2026 (migration 0084) nguyên các dòng đó được chép sang `purged_entry_rows` trong cùng transaction, kèm người xóa và giờ xóa ở `purged_entries`; chỉ trang Nhật ký đọc được (Q42, đoạn dưới; xem `docs/database.md`). Hồ sơ khách chỉ bị gỡ theo khi sinh ra từ chính lượt này (lúc nhập, khi sửa booking hoặc khi gán khách), không ai khác sửa, không phải cổ đông và không còn chỗ nào trỏ tới (kể cả một dòng cổ đông đang ẩn, `booking_referrers.customer_id`); còn nghi ngờ thì giữ. `operation_log` còn một dòng `ENTRY_PURGED` không có tên hay số điện thoại để Hoàn tác không nhảy qua lần xóa; `/operations/audit` trả dòng này trong nhóm Hủy booking; dòng `CUSTOMER_PHONE_*` của lượt cũng chuyển sang bảng lưu trữ. Từ chối bằng 409: `ENTRY_HAS_SALES` (đã có đơn, phiếu, hóa đơn, kể cả đã hủy), `ENTRY_NOT_PURGEABLE` (ngày đã qua, booking đã hủy, khách đã trả bàn, hoặc lượt còn gắn với lượt khác), `VERSION_CONFLICT`. Không tìm thấy trả 404 `BOOKING_NOT_FOUND` hoặc `VISIT_NOT_FOUND`. Gửi lại yêu cầu tạo cũ (cùng `Idempotency-Key`) của lượt đã xóa trả 410 `ENTRY_PURGED`, không tạo lượt mới.

**Booking đã xóa hẳn trong Nhật ký (Q42, 25/12/2026).** `GET /operations/purged-entries?from=&to=&before=&limit=` (`audit.read`, đúng quán, cùng hạn lưu với nhật ký) trả `{entries,nextCursor}`: người xóa, giờ xóa, nội dung booking hoặc lượt khách, ba số cuối và `phoneAccess` (ai mở số, gọi, hay xuất text có số, kể cả sau khi xóa). `POST /operations/purged-entries/:id/phone:reveal` `{reason}` cần thêm `booking.phone.reveal` và `customer.phone.reveal`, dùng chung hạn mức với các đường mở số khác và ghi một dòng `CUSTOMER_PHONE_REVEAL`. Không đường nào khác đọc hai bảng lưu trữ.

**Quốc tịch khách bắt buộc (27/12/2026, migration 0105).** Áp dụng cho quán bật `features.guestMix`; 21GAM giữ quy tắc cũ.

- `guestMix` nhận thêm `asianDetail`: `{chinese,indian,japanese,korean}` hoặc `null`. `asian` vẫn là tổng khách Á; Á khác = `asian` trừ bốn số. Không gửi `asianDetail` hoặc gửi `null` = chưa tách nước, vẫn nhận. Tổng chi tiết lớn hơn `asian` trả 400 `INVALID_GUEST_MIX`.
- Tạo và sửa booking: thiếu tên trả 400 `GUEST_NAME_REQUIRED`. Tạo, sửa booking, walk-in, bàn chờ, khách đứng: thiếu `guestMix` trả 400 `GUEST_MIX_REQUIRED`, câu báo nhắc tải lại app. `foreignUnknown` không nhận khi nhập mới; khi sửa bản ghi cũ chỉ được giữ hoặc giảm.
- Check-in booking cũ chưa có quốc tịch vẫn được.

**Sửa số khách (27/12/2026).** `PATCH /bookings/:id/guests` (booking Đã đặt) và `PATCH /visits/:id/guests` (lượt đang ngồi, kể cả walk-in), quyền `reservation.update`, body `{version,partySize,guestMix}`. Ghi booking và lượt khách liên kết trong một giao dịch, tăng `change_seq`, nhật ký `RESERVATION_GUESTS_UPDATED` hoặc `VISIT_GUESTS_UPDATED` có số trước và sau. Không kiểm sức chứa, không đổi tiền hay bill. Lỗi: 409 `VERSION_CONFLICT`, `VISIT_ALREADY_CLOSED`, `BOOKING_NOT_EDITABLE`; 400 `INVALID_PARTY_SIZE`, `INVALID_GUEST_MIX`, `GUEST_MIX_REQUIRED`.

**Gắn khách (27/12/2026, cả ba quán).** Thay quy tắc 11/12/2026: chỉ có tên thì KHÔNG tạo hồ sơ, `customer_id` để trống và tên nằm ở `contact_name`; không tự gắn hay gộp vì trùng tên. Có SĐT thì tìm hoặc tạo hồ sơ theo SĐT như trước.

- Tạo/sửa booking, walk-in, bàn chờ, khách đứng nhận thêm `customerId` (khách cũ vừa chạm trong gợi ý), cần quyền `customer.directory.lookup`. Hồ sơ phải thuộc đúng quán và còn ACTIVE; hồ sơ đã gộp thì đi theo hồ sơ còn lại. Không thấy trả 404 `CUSTOMER_NOT_FOUND`. `customerId` và `phoneNumber` chỉ về hai hồ sơ khác nhau trả 409 `CUSTOMER_PHONE_MISMATCH`.
- `POST /bookings/:id/customer` và `POST /visits/:id/customer`, cổng Lễ tân và Quản trị, quyền `reservation.update` và `customer.directory.lookup`, kèm `Idempotency-Key`. Body `{version,confirmTransfer?}` cộng đúng một trong ba: `customerId` là số (gắn), `customerId: null` (bỏ gắn), `phoneNumber` kèm `name?` (tìm hoặc tạo hồ sơ). Trả `{id,version,customer}`, `customer` là `{id,name,phoneLast3}` hoặc `null`.
- Lượt đang gắn hồ sơ chỉ có tên mà nhập số mới thì số được thêm vào chính hồ sơ đó. Đổi sang hồ sơ khác trả 409 `CUSTOMER_TRANSFER_CONFIRM_REQUIRED` cho tới khi gửi `confirmTransfer: true`; chỉ lượt này chuyển, hai hồ sơ không gộp. Lượt đã khai nhập nhầm trả 409 `ENTRY_NOT_LINKABLE`.
- Booking, lượt khách và mục chờ liên kết đổi cùng lúc. Booking chưa phân loại thì tự điền O/N theo lịch sử của hồ sơ; lựa chọn tay không bị ghi đè. Booking 💎 chỉ bật nhãn cổ đông cho hồ sơ khi gắn khách.

**Khách theo tệp (22/12/2026, migration 0073).** `guestMix` là `{local,russian,european,asian,foreignUnknown}` (Việt, Nga, Âu, Á, NNN chưa rõ của dữ liệu cũ), ở quán tắt `features.guestMix` là tùy chọn cạnh `partySize` ở tạo/sửa booking, `/bookings/direct`, `/bookings/walk-ins` và `POST /waitlist` (khách Walk-in). Đã gửi thì phải đủ năm số nguyên từ 0 và cộng lại bằng `partySize`, sai trả 400 `INVALID_GUEST_MIX`. Không gửi hoặc `null` khi tạo = chưa phân loại. Khi sửa booking: không gửi thì giữ tệp đang lưu nếu `partySize` không đổi, `partySize` đổi thì về chưa phân loại; `null` là bỏ phân loại. Check-in nhận cùng luật đó: chỉ gửi `version` thì giữ số khách và tệp đang lưu; gửi `partySize` (1-500, sai trả 400 `INVALID_PARTY_SIZE`) kèm hoặc không kèm `guestMix` thì số mới ghi vào booking và lượt khách trong cùng giao dịch check-in, booking tăng một phiên bản, dòng nhật ký `RESERVATION_CHECKED_IN` có `changedFields`; gửi `guestMix` mà thiếu `partySize` trả 400 `INVALID_GUEST_MIX`. Check-in bị từ chối thì số khách đang lưu không đổi; hủy check-in giữ số vừa đếm. Tệp đi theo khách qua check-in, hủy check-in và vào bàn từ bàn chờ. Mọi view trả `partySize` cho Lễ tân (`BookingView`, `WaitlistEntryView`, `claim` và `sessions[]` của `GET /tables`) có thêm `guestMix`, `null` là chưa phân loại; `GET /tables/service` của Phục vụ không có trường này.

`BookingView` is `{id,guestName,hasGuestName,phoneLast3,partySize,guestMix,expectedAt,businessDate,classification,guestType,isBirthday,iconKeys,honorific,socialPlatform,status,source,sourceCode,tableCodes,note,version,displayStatus,minutesLate,autoNoShowDue,canCall}`. `guestName` uses the existing display fallback `Khách`; `hasGuestName=false` distinguishes that label from stored identity so later edits do not persist the fallback as a customer name. `status` is `BOOKED`, `CHECKED_IN`, `CANCELLED` or `NO_SHOW`. For an active `BOOKED` reservation, display timing uses the current venue thresholds: `upcoming_warning_minutes` controls the pre-arrival window, `late_warning_minutes` controls the late boundary and `no_show_warning_minutes` controls the visual no-show boundary. Their seeded defaults are 10/15/30 minutes. Display `NO_SHOW` is non-terminal: `status` stays `BOOKED`, allocations and holds remain active, and `autoNoShowDue` stays false until an authorized user performs the manual no-show action. Search matches guest names or exactly three trailing phone digits. List, detail, search and mutation responses never contain a full stored phone or cryptographic fields. Export contains no phone fields, including suffixes.

**Đổi chỗ khách đang ngồi (13/12/2026).** `POST /bookings/swap-seated` ưu tiên khách đã tới quán: khách đang ngồi đổi chỗ với một booking `BOOKED` cùng ngày hoặc với một khách đang ngồi khác, trong một giao dịch. Cụm bàn đứng yên, chỉ người ngồi đổi: mỗi bên nhận đúng các bàn và `group_id` của bên kia, không cụm nào bị giải tán hay tạo mới. Không kiểm tra sức chứa (`capacityOverride` vẫn được ghi vào nhật ký nếu vượt). Booking phiên sau trên các bàn đó ở lại bàn; bên nhận bàn lấy số phiên còn trống (booking đổi `session_no` nếu trùng). Booking chỉ định bàn (`is_designated`) hoặc bàn mới có booking `BOOKED` khác hẹn cách dưới 60 phút trả 409 `SWAP_CONFIRMATION_REQUIRED` với `details.warnings` (`DESIGNATED`, `NEAR_BOOKING`); gửi lại với `warningsConfirmed: true` để vẫn đổi. Lỗi khác: `SWAP_SAME_CLAIM`, `SWAP_NEEDS_SEATED_GUEST` (hai booking dùng `/bookings/swap-tables`), `SWAP_DIFFERENT_DATE`, `SWAP_NEEDS_TABLES`, `SWAP_SHARED_TABLE`, `VERSION_CONFLICT`, `TABLE_ALREADY_OCCUPIED` (bàn mới đã kín cả ba phiên). Nhật ký ghi `VISIT_TABLES_SWAPPED` cho lượt khách và `RESERVATION_TABLES_SWAPPED` cho booking (`swappedWithVisitId` / `swappedWithReservationId`), không hoàn tác được qua `/operations/undo`: đổi chỗ thêm một lần nữa để quay lại.

Booking creation does not allocate tables or create a visit. Assign creates/replaces a hold; check-in requires an assigned booking and converts the hold to a visit/usage allocation. Cancel/no-show are explicit staff actions for `BOOKED` reservations and release their holds. Warnings after 15 and 30 minutes do not cancel or release anything. `NO_SHOW_WORKER_ENABLED` remains false.

Direct creation atomically creates the reservation, its hold, allocations and (for multiple tables) a group, with `RESERVATION_CREATED_AND_ASSIGNED` auditing. It requires a nonempty selection in one bookable zone, compatible table kinds, ACTIVE/non-spare tables, sufficient capacity and no same-date allocation conflicts. Any validation or audit failure rolls back the entire operation, including the reservation. Single Bar seats have capacity one. It does not create a visit; check in later through the normal route.

Merges preserve existing tables, add at least one table, require compatible kinds in one zone and sufficient combined capacity, and create/reuse an active group symbol. Reassignment may select multiple same-kind tables across bookable zones without adjacency configuration; multiple targets receive a shared group. Assignments reject spare/inactive tables and occupied allocations. The backend locks table rows and revalidates concurrent requests; a lost race returns 409 rather than double seating. No fixed seating duration is assumed.

Walk-ins require the current business date during operating hours; errors are `WALK_IN_OUTSIDE_BUSINESS_HOURS` or `BUSINESS_DATE_NOT_CURRENT`. A reservation for another date does not authorize a walk-in for that date. Name and phone are optional; an omitted name is stored/displayed as `Khách Walk-in`. An optional phone is protected through the existing encrypted customer identity and is never returned by this endpoint. The mutation locks and validates ACTIVE/non-spare tables in one bookable zone with compatible kinds and sufficient total capacity, rejects any unreleased allocation (including confirmed booking holds), creates a canonical group for multiple tables without an adjacency requirement, then writes the Visit, USAGE allocations, `WALK_IN_CREATED` audit and one venue `change_seq` increment atomically. An `Idempotency-Key` replay shares the same transaction and produces one domain effect.

### Booking icons, honorific and Social platform (migration 0016)

Migration `0016_add_booking_icons_social_honorific.sql` added `is_boss_table`,
`is_designated`, `social_platform` and `honorific` to `reservations`. No new
migration is needed to use them: `iconKeys` is the wire form of the two boolean
columns, so a venue already on 0016 needs no schema change.

`POST /bookings`, `POST /bookings/direct` and `PUT /bookings/:id` accept:

| Field            | Values                                                                           | Stored as                        |
| ---------------- | -------------------------------------------------------------------------------- | -------------------------------- |
| `iconKeys`       | array of `star` (⭐ Bàn sếp) and `pin` (📌 Chỉ định); `[]` or `null` clears both | `is_boss_table`, `is_designated` |
| `honorific`      | `MR`, `MS`; `null` or `""` clears it                                             | `honorific`                      |
| `socialPlatform` | `FB`, `IG`, `TIKTOK`, `THREADS`, `GG_REVIEW`; `null` or `""` clears it           | `social_platform`                |

`BookingView` returns `iconKeys` (always an array, `[]` when nothing is set),
`honorific` and `socialPlatform` (both nullable). A booking written before 0016
has all four columns at their defaults and reads back as `{"iconKeys":[],"honorific":null,"socialPlatform":null}`.

Rules:

- `🎂 Sinh nhật` is **not** an icon key — it stays the existing `isBirthday` boolean.
  🔥 Khách quen and 🆕 Khách mới are derived from `classification` and are not sent either.
  Any other key is refused rather than dropped in silence.
- `socialPlatform` is only stored while `sourceCode` is `SOCIAL`. For every other
  source the server writes `NULL`, whether the client sent a platform or not, and
  an update that moves a booking off `SOCIAL` clears the stored platform. A CHECK
  constraint cannot read the source code through the `booking_sources` foreign key,
  so this is enforced by the API.
- An omitted field keeps the stored value on update; an explicit `null` (or `[]`
  for `iconKeys`) clears it. A change to any of the three alone counts as a change,
  so such an edit is not rejected with `BOOKING_NOT_CHANGED`.
- The atomic Floor Projection claim also carries `honorific` and `iconKeys`, for a
  `RESERVATION`, a `WAITLIST_HOLD` and the `VISIT` a booking was checked in to, so
  the floor can render `Mr Nam` and the ⭐/📌 markers without a second request.

Errors, all 400:

| Code                      | Cause                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `INVALID_ICON_KEYS`       | not an array, more entries than there are icon keys, or a key outside `star`/`pin` |
| `INVALID_HONORIFIC`       | a value outside `MR`/`MS` (case-sensitive)                                         |
| `INVALID_SOCIAL_PLATFORM` | a value outside `FB`/`IG`/`TIKTOK`/`THREADS`/`GG_REVIEW`                           |

`POST /bookings/walk-ins` does not accept these three fields; a walk-in carries no
icons, honorific or platform.

### Late confirmation (TU-12)

`BookingView` and the atomic Floor Projection expose nullable `lateConfirmedAt`; neither exposes the confirming user or any unmasked phone data. The late-confirm response is intentionally minimal and contains no note, phone, ciphertext, HMAC or CRM fields. Late confirmation requires a current-business-date `BOOKED` reservation with an active table claim, no visit, a matching optimistic-lock version, and server time after `expectedAt` but before the no-show threshold. It increments the reservation version and venue change sequence once and writes `RESERVATION_LATE_CONFIRMED`. An exact retry of that successful input version is idempotent; unrelated stale versions return 409. Other 409 cases include wrong business date, terminal/check-in state, missing active claim and pre-arrival use. A new confirmation at/after the no-show threshold returns 409 `LATE_CONFIRM_NO_SHOW_THRESHOLD_REACHED`.

**Business Decision — Option A:** `LATE_CONFIRMED` does not extend a booking. It is rendered only before the configured no-show threshold. At exactly `expectedAt + no_show_warning_minutes`, `NO_SHOW` wins even when a prior confirmation exists. This is a display warning only: the reservation remains `BOOKED`, its confirmation history, hold, allocations and table group remain intact, and check-in is still allowed under the normal permission/business-date rules. Only the existing manual no-show or cancel workflow terminates the lifecycle and releases the tables.

### Calling a booking contact (TU)

The atomic Floor Projection and `BookingView` expose only `canCall` plus the existing `phoneLast3`. The server computes `canCall`: it is true whenever the guest has a valid encrypted phone, and false otherwise. Reception has to be able to ring a guest at any point of the night - before the pre-arrival window, past the no-show threshold, after check-in, and on a booking that was just cancelled - so calling no longer depends on the business date, the reservation status, a table claim or the derived display state. Venue thresholds still drive the display states themselves; they no longer move a calling boundary.

A waiting guest and a seated guest are called the same way, through `/waitlist/:id/call` and `/visits/:id/call`. They exist because `booking_call_logs.reservation_id` used to be `NOT NULL`, so a Walk-in on the waiting list - exactly the guest to ring when a table frees up or a hold runs out - could not be called at all. Migration 0023 makes that column nullable and adds `waitlist_entry_id` and `visit_id`, with a check constraint keeping exactly one of the three set. Their outcome route accepts only `CONTACTED` and `NO_ANSWER`: `LATE_CONFIRMED` moves a reservation, and these targets may have none. The per-user rate limiter counts booking, waitlist and visit ids in separate buckets, and `POST /bookings/:id/call` and the two new routes let a call through when no limit is configured, instead of the 503 that silenced the whole venue.

`POST /bookings/:id/call` accepts no phone number. BA-023 gives OWNER, ADMIN WRITE and RECEPTIONIST the dedicated sensitive permission `booking.phone.call`; ADMIN READ_ONLY does not receive it at runtime. The endpoint keeps the per-user/booking rate limiter and actor organization/venue scope, rechecks that a dialable phone exists, decrypts only after authorization, creates one `booking_call_logs` row, and returns a private/no-store RFC 3966 `tel:` response. Neither the URI nor the full number is written to `operation_log`, the floor projection, normal application logs or browser storage. The user must directly press the call action; the client creates a transient `tel:` link and does not retain it in application state or web storage. A `tel:` URI necessarily sends the full number to the receiving browser and OS/dialer, may be visible in developer tools, and does not prove that a call connected. The outcome dialog therefore requires a human result. Backend-controlled telephony/hidden-number calling is not implemented.

Recording an outcome is independent from starting another call: an existing `callId` can still receive `CONTACTED`, `NO_ANSWER` or `LATE_CONFIRMED` after time-based call eligibility expires. `LATE_CONFIRMED` runs inside the same database transaction as the call outcome. If the booking is already late-confirmed, the endpoint validates the current booking version and records the new call result without repeating the TU-12 transition.

Each accepted call creates a distinct history row; FX-04 idempotency is intentionally not applied. Opening a `tel:` URI does not set an outcome. The UI offers `CONTACTED`, `NO_ANSWER` and `LATE_CONFIRMED` after returning, and retains a manual “Ghi kết quả cuộc gọi” action if `visibilitychange` is unavailable. Repeating the same outcome update for one `callId` returns the stored result without creating another row; trying to replace it with a different result returns `BOOKING_CALL_OUTCOME_CONFLICT`. `LATE_CONFIRMED` additionally requires `bookingVersion` and invokes the existing TU-12 transition. A concurrent booking change may therefore reject the result instead of forcing an invalid state transition. Other important errors are `BOOKING_CALL_NOT_ALLOWED`, `BOOKING_PHONE_UNAVAILABLE`, `BOOKING_CALL_NOT_FOUND`, `INVALID_CALL_OUTCOME`, `VERSION_CONFLICT`, 401 and 403.

## Booking classification

Payload tạo/sửa booking nhận `classification`: `RETURNING`, `NEW` hoặc `UNCLASSIFIED`. Trường không hợp lệ trả
`INVALID_BOOKING_CLASSIFICATION`. Nếu client cũ bỏ qua trường này, create dùng `UNCLASSIFIED` còn update giữ nguyên
giá trị hiện tại. Response list/detail luôn trả một trong ba giá trị; database `NULL` cũ được ánh xạ thành
`UNCLASSIFIED`. Classification thuộc booking, không thuộc customer profile.

### `GET /bookings/export[?date=YYYY-MM-DD]`

Yêu cầu session hợp lệ và quyền `customer.view_masked`. Response là `text/plain; charset=utf-8`, lấy booking,
allocation, trạng thái cụm ghép đang hiệu lực và bộ đếm waitlist trong cùng một MySQL transaction read snapshot.
Query và formatter không đọc/xuất số điện thoại, `phoneLast3`, ciphertext, HMAC hay customer ID. O/N đếm booking
theo classification và báo riêng số `UNCLASSIFIED`. Endpoint chỉ trả text; không gửi sang Zalo.

**TU-50 — ngày kinh doanh.** `date` là tuỳ chọn. Thiếu `date` nghĩa là "ca đang chạy": server lấy giờ của chính nó
và quy đổi bằng `getBusinessDate(now, shift)` theo `venues.business_day_cutoff_local`, rồi dùng đúng ngày đó cho cả
truy vấn booking và tiêu đề — nên tiêu đề không thể lệch dữ liệu, và đồng hồ hay ngày đang chọn trên máy Lễ tân
không còn quyết định nội dung text. Có `date` thì giữ nguyên nghĩa cũ (đọc đúng ngày được truyền lên); `date` sai
định dạng vẫn trả `INVALID_BUSINESS_DATE` chứ không âm thầm rơi về ngày hiện tại. Response luôn mang header
`X-Business-Date` nói rõ text thuộc ngày kinh doanh nào. Hàm dùng chung là
`getBusinessDate` trong `api/src/modules/bookings/business-date.ts` (tên cũ `businessDateAt` là alias của chính nó);
`resolveRequestBusinessDate` trong cùng file là chỗ duy nhất áp quy ước "thiếu date = ca đang chạy", và `GET /bookings`,
`GET /tables`, `GET /tables/service`, `GET /waitlist`, `GET /reception/guest-counts` dùng lại nó.

**TU-51 — nội dung text.** `Bàn Out`, `Bàn Huỷ`, `Khách vào trước 21:30` và `Khách vào sau 21:30` là ô trống để Lễ
tân tự điền; formatter không in số nào ở bốn mục đó, kể cả số 0, và query không còn đọc bàn `OUT_OF_SERVICE`.
`Tổng bàn đặt` / `Tổng khách đặt` vẫn tự tính và vẫn đếm theo booking. Thứ tự Khu A là `A0 → A10 → A1 → A2 → …`
(mã ngoài danh sách xếp sau và theo số). Nhãn khách đổi thành `Bàn khách từng đặt bàn O` / `Bàn khách chưa từng đặt
bàn N`, và chú giải 🔥 thành `Khách từng đặt bàn`; cách xác định RETURNING/NEW không đổi.

Dấu `+` chỉ nối những bàn thuộc cùng một **cụm ghép đang hoạt động**: cụm `origin = 'LAYOUT'` chưa bị tách
(`table_groups.dissolved_at IS NULL`) và còn thành viên hiệu lực (`table_group_members.left_at IS NULL`) — đúng nguồn
mà sơ đồ bàn của Lễ tân đọc, theo quyết định C1 ngày 08/11/2026. Cụm `CLAIM` cố ý KHÔNG được dùng: nó được sinh ra
chỉ vì một booking giữ nhiều hơn một bàn. Vì vậy hai bàn cùng một booking mà chưa ghép, và hai bàn đã Tách bàn, đều
hiện thành dòng riêng, dù lịch sử ghép vẫn còn trong `table_group_members`. Hai nửa sofa `B11`/`B12` → `B1` và các ô
ghế quầy `1+2` vẫn là vị trí vật lý của mẫu, không phải ghép bàn.

### Phone protection

Receptionists never receive a full stored phone, including from `phone:reveal`. That route requires both permissions above; an owner can explicitly reveal a number. It applies per-user/booking rate limits, writes a redacted audit record before returning a number, and sets `Cache-Control: no-store, private, max-age=0` plus `Pragma: no-cache`. Audit failure prevents disclosure. Missing encryption/HMAC keys or rate-limit policy fail closed with 503.

Migration 0005 (`0005_revoke_receptionist_phone_reveal.sql`) revokes the historical `booking.phone.reveal` grant from RECEPTIONIST. Migration 0014 adds `booking.phone.call`; migration 0024 grants it to ADMIN WRITE through the ADMIN matrix. Both `booking.phone.reveal` and `customer.phone.reveal` are granted to OWNER and both ADMIN access levels and remain required by the separate `phone:reveal` endpoint. Staff retain masked last-three-digit projections only.

BA-023 records the approved PO decision: Receptionist calling uses the dedicated sensitive `booking.phone.call` permission and the controlled `tel:` response described above. This is an explicit exception for transferring the number to the browser/OS dialer; it does not broaden either general-purpose reveal permission.

## Visits

| Method | Path                      | Permission      | Request / response                                                               |
| ------ | ------------------------- | --------------- | -------------------------------------------------------------------------------- |
| POST   | `/visits/:id/close`       | `visit.end`     | Body `{version,mode:"MANUAL",reason,note?}`; `{visit:ClosedVisitView}`           |
| POST   | `/visits/:id/purge`       | `booking.purge` | Body `{version}` (visit version); `{purged:true}`; see **Xóa hẳn lượt nhập nhầm** |
| POST   | `/visits/:id/move`        | `visit.move`    | Body `{version,tableIds,note?}`; `{visit:MovedVisitView}`                        |
| POST   | `/visits/:id/merge`       | `visit.combine` | Body `{version,tableIds}`; `{visit:MovedVisitView,group:{id,symbolNo,tableIds}}` |
| GET    | `/visits/turns?from=&to=` | `report.read`   | Table-turn ledger over a range of operating days; see **Table turns** below      |
| GET    | `/visits/turns/summary?from=&to=` | `report.read` | Totals, averages and aggregates by business date, month, check-in user and logical table/group scope |

**Khu Social (22/12/2026, migration 0076).** Khách đứng sau 23h, không có bàn cố định. `SOCIAL` là một bàn ảo (`dining_tables.kind = 'SOCIAL'`) chứa không giới hạn nhóm; mỗi nhóm là một lượt khách riêng (`visits.social_no`, số thứ tự trong ngày; nhóm hôm trước còn mở giữ số của nó nên nhóm mới đếm tiếp sau số đó) với đơn và bill riêng, giữ bàn bằng allocation `shared_table = 1`. Bàn thật vẫn chỉ một nhóm mỗi phiên như cũ.

| Method | Path                       | Permission               | Request / response |
| ------ | -------------------------- | ------------------------ | ------------------ |
| PUT    | `/settings/social`         | `venue.social.configure` | `{enabled}`; tắt khi còn nhóm mở trả 409 `SOCIAL_HAS_OPEN_GROUPS`; bật lần đầu khi quán đã có khu hoặc bàn thật mang mã SOCIAL trả 409 `SOCIAL_CODE_IN_USE`; sai kiểu trả 400 `INVALID_SOCIAL_ENABLED` |
| POST   | `/social/groups`           | `visit.walkin`           | `{guestName?,phoneNumber?,partySize,guestMix?}` + `Idempotency-Key`; 201 `{visitId}`; đang tắt trả 409 `SOCIAL_DISABLED` |
| PATCH  | `/social/groups/:visitId`  | `visit.walkin`           | `{version,guestName?,partySize,guestMix?}`; `{visitId,version}`; 404 `SOCIAL_GROUP_NOT_FOUND`, 409 `VISIT_ALREADY_CLOSED`, 409 `VERSION_CONFLICT`, 400 `INVALID_GUEST_NAME` |

- `venue.social.configure` cấp cho OWNER, ADMIN, RECEPTIONIST. Khi sửa nhóm: không gửi `guestName` thì giữ tên, gửi `null` hoặc rỗng thì bỏ tên; không gửi `guestMix` là chưa phân loại.
- Từ 27/12/2026 nhóm chỉ có tên không sinh hồ sơ; hai API trên nhận thêm `customerId`. Hồ sơ khách đi theo tên như khi sửa booking. Hồ sơ chỉ có tên: đổi tên thì đổi theo, bỏ tên thì gỡ khỏi nhóm và `label` thành `Khách lẻ #<socialNo>`. Hồ sơ có SĐT: tên mới chỉ đổi trên nhóm (điền vào hồ sơ nếu hồ sơ chưa có tên), còn bỏ trống tên trả 400 `INVALID_GUEST_NAME`. Nhóm chưa có hồ sơ: tên chỉ lưu trên nhóm.
- `GET /tables` và `GET /tables/service` có `social`: `null` khi tắt, nếu không là `{tableId,groupCount,guestCount,groups}`. Mỗi nhóm: `{visitId,version,socialNo,label,guestName,partySize,guestMix,startedAt,phoneLast3,payment}`. `label` là tên khách, không tên thì `Khách lẻ #<socialNo>`. `payment`: `OPEN` còn món chưa lên bill hoặc bill chưa thu, `PAID` có món và đã thu hết, `NONE` chưa có món. Bản Phục vụ có tên khách nhưng không có `phoneLast3`, `guestMix`.
- Bàn SOCIAL không có trong `tables` hay danh mục bàn. Đặt, xếp, chuyển, ghép, đổi chỗ hay cấu hình bàn này đều trả 409 `SOCIAL_TABLE_NOT_ASSIGNABLE`.
- Đóng, xóa nhầm, xếp vào bàn thật dùng `/visits/:id/close`, `/purge`, `/move`. Đóng tay khi còn món chưa lên bill hoặc bill chưa thu trả 409 `SOCIAL_GROUP_UNPAID`; thu xong bill cuối thì nhóm tự đóng; 05:00 chỉ đóng nhóm không còn khoản chưa thu, nhóm còn nợ ở lại danh sách sang ngày sau. Đóng tay hoàn tác được nếu Social còn bật; chuyển sang bàn thật thì không hoàn tác được.
- Khách Social có trong số khách (Đếm khách, báo cáo, tệp khách), không có trong số bàn, lượt bàn, Walk-in, Đang sử dụng, Bàn Out. `turn` của `ClosedVisitView` là `null`.
- Màn Thu ngân (`visit` của bill và danh sách bill đang mở) có `label`: tên nhóm Social, `null` với bàn thường; `code` là `SOCIAL`. Lịch sử khách (`GET /customers/:id`) có `social:boolean` trên từng lượt.
- `socialLabel:string|null` (cùng chữ với `label`, `null` với bàn thường) đi kèm `tableCodes` ở: phiếu Bar, Bếp (hàng chờ, lịch sử, kết quả chuyển trạng thái), `/preparation/ready-notifications`, `/waiter/notifications`, hàng chờ duyệt hủy `/orders/cancellations`, `/waiter/visits/:id/orders`, `/items`, `/bill` và `visit` của `/waiter/menu`. Đọc lúc trả lời, không lưu vào nhật ký hay phiếu in; không bao giờ có SĐT.
- Thu tiền (mọi bàn) khoá lượt khách trước khi kiểm: món lưu đúng lúc thu tiền thì tiền vẫn vào, `settlement` là `null` và lượt khách ở lại.

Manual close reasons are `GUEST_LEFT` or `ENTRY_ERROR`; note is optional, at most 500 characters. Closing releases the visit allocations and dissolves unused groups. `ClosedVisitView` is `{id,businessDate,status:"CLOSED",endedAt,endReason,version,releasedTables:[{id,code}],turn}`, where `turn` is the table turn this close recorded (see **Table turns** below) or null when the visit already had one. Closing releases the operational state only: it never dissolves a LAYOUT cluster. `MovedVisitView` is `{id,businessDate,version,previousTables:[{id,code}],tables:[{id,code}]}`. Move validates capacity and same-kind targets, allows multiple tables across bookable zones without adjacency configuration, and creates or retains their shared group. It rejects every unreleased USAGE allocation on target tables regardless of business date, plus holds on the visit's business date. Merge follows the group rules above.

`BUSINESS_DAY_WORKER_ENABLED` defaults to `true`; `BUSINESS_DAY_WORKER_INTERVAL_MS` defaults to `30000`. The worker sweeps on startup and then at that interval. Each open visit becomes eligible at the venue's next-day business cutoff (05:00 in `Asia/Ho_Chi_Minh` with the default venue configuration). At or after the cutoff, one transaction ends the visit, releases all its active USAGE allocations, dissolves groups with no remaining allocations, increments the visit version/change sequence and audits `VISIT_AUTO_CLOSED_BUSINESS_DAY` as SYSTEM. Visit/allocation reasons are `BUSINESS_DAY_END`, with null staff actor IDs. Migration 0006 enables these reasons; migration 0007 permits system group dissolution only with `dissolve_reason = 'BUSINESS_DAY_END'` while preserving staff attribution on manual dissolution. The worker revalidates each scanned candidate under a lock and skips stale versions; a later sweep rescans them. Audit failure rolls the transaction back.

Carry-over occupancy remains visible and `staleFromPreviousDay` remains true on the current business-date projection until allocations are actually released. Past-date behavior is unchanged. A future business-date projection excludes earlier `USAGE` allocations and includes only exact-date `USAGE`, while reservation and waitlist holds remain scoped to the selected date. This projection filter never releases or rewrites allocations. It covers the interval before the worker runs and operation with the worker disabled; GET never performs a release. Auto-close takes precedence once its transaction commits, so subsequent current-date floor reads show the tables free and remove empty groups. It closes visits only: unreleased reservation/waitlist holds remain reserved on their own business date, CHECKED_IN reservations retain their status, and linked waitlist entries already closed as SEATED retain their closure metadata, version and WAITLIST_SEATED audit. There is no second waitlist cancellation or seating event at business-day end.

`AFTER_PAYMENT` is recognized but rejected because a trusted payment verifier is unavailable (`PAYMENT_VERIFICATION_UNAVAILABLE`). The API does not provide a payment-confirmation endpoint.

## Table turns — lượt khách (C2)

A table or a cluster earns **+1 turn** when reception checks in a party: booking check-in, walk-in seating or arrived
waitlist seating opens a visit. OPEN visits count immediately from `visits.started_at`. Closing the visit records its
immutable `table_turns` snapshot; normal release preserves the count, while entry correction or business-day auto-close
removes that turn from counted totals. Reports combine open visits and closed snapshots once per visit.

The operating day is the venue's own, which turns over at the 05:00 cutoff: 00:30 on 12/11 belongs to the operating day
of **11/11**, and the badge resets when that day rolls over without deleting anything.

### Why a new table rather than `visits`

`visits` has the guest and the times, but no ordinal, no booking source, and no record of **which** tables or cluster
the party sat on — that lives in `table_allocations`, which is released on close and changes when a cluster is split.
Everything a turn needs is therefore snapshotted into `table_turns` at close time, so editing the booking or splitting
the cluster afterwards cannot rewrite what happened.

### ERD

```
venues ──1:N──> table_turns <──N:1── visits            (uq_turn_visit: one visit is one turn)
                     │ ▲
    dining_tables ───┘ └─── table_groups               (exactly one of table_id / group_id)
                     │
               reservations                            (nullable: a pure walk-in has none)

table_turns
  id                    PK
  organization_id, venue_id      FK venues (organization_id, id)
  business_date         DATE            operating day, 05:00 → 05:00
  scope                 'TABLE'|'GROUP'
  table_id              FK dining_tables (venue_id, id)   -- set when scope = TABLE
  group_id              FK table_groups  (venue_id, id)   -- set when scope = GROUP
  scope_key             GENERATED STORED = IF(scope='GROUP', group_id, table_id)
  turn_no               SMALLINT         ordinal within (venue, business_date, scope, scope_key)
  visit_id              FK visits (venue_id, id)
  reservation_id        FK reservations (venue_id, id), NULL for a walk-in
  table_codes_snapshot  JSON    ["B3","B4","B5"]
  member_table_ids      JSON    [101,102,103]
  group_code_snapshot   VARCHAR(24)  the cluster's mark at the time, NULL for a single table
  guest_name            VARCHAR(120)
  guest_count           SMALLINT
  source_code           VARCHAR(20)  booking source, NULL for a walk-in
  origin                'RESERVATION'|'WALK_IN'|'WAITLIST'
  seated_at             DATETIME(3)  giờ vào, from the visit
  released_at           DATETIME(3)  giờ ra, the instant the allocations carry
  end_reason            VARCHAR(20)
  completed_at          DATETIME(3)  NULL = recorded but not a served turn
  closed_by_user_id     FK users, NULL only for the business-day close
  created_at            DATETIME(3)

  UNIQUE uq_turn_visit    (venue_id, visit_id)
  UNIQUE uq_turn_ordinal  (venue_id, business_date, scope, scope_key, turn_no)
  KEY    ix_turn_badge    (venue_id, business_date, scope, scope_key, completed_at)
  KEY    ix_turn_range    (venue_id, business_date, id)
```

### Scope: one turn for a cluster, never one per table

A `LAYOUT` cluster has a lasting identity, so B3+B4+B5 earns **one** turn against the cluster. Anything else is counted
against a table: its own table when the party sat alone, or the **lowest member id** when the party sat on an ad-hoc
`CLAIM` grouping, whose id is discarded on close and so cannot carry an ordinal from one party to the next. That anchor
is the same cell the client already draws a cluster's badge on, so the number appears once either way.

### What counts

An OPEN visit counts from check-in. Once closed, `completed_at` determines whether the historical row counts:

| Close                                                 | Row written   | Counted              |
| ----------------------------------------------------- | ------------- | -------------------- |
| `GUEST_LEFT` (Trả bàn)                                | yes           | **yes**              |
| `ENTRY_ERROR` (sửa nhập sai)                          | yes           | no                   |
| `BUSINESS_DAY_END` (worker cuối ca)                   | yes           | no — see `[?]` below |
| A booking cancelled or marked No-show before check-in | no row at all | no                   |

A booking that never reached `IN_USE` writes nothing: the turn is written by the close path, which only runs on a visit.

### Idempotency and concurrency

`uq_turn_visit` makes one visit one turn, in the database rather than in a check this code performed first. A repeated
Close Visit is already refused by the visit's own state (`VISIT_ALREADY_CLOSED`); two devices closing the same visit at
once leave exactly one turn, because the loser's insert is refused by that key.

The ordinal is read **without** `FOR UPDATE` and the insert retries on a `uq_turn_ordinal` collision, up to six times.
A locking read took a gap lock on `table_turns` before the close path locks the venue row for `change_seq`, which let
two devices closing two unrelated visits deadlock; the retry keeps the guarantee without the lock. For the same reason
the turn is written **after** `nextVenueChangeSequence`, so concurrent closes serialise on the venue row first. It is
still the same transaction, so a rolled-back close leaves no turn.

### Badge on the floor

`GET /tables?date=` returns `seatedTurnCount` on every table and group: counted CLOSED turns plus OPEN check-ins for
that operating day, from the same visit projection as list/summary. The client draws the badge from turn 2, once per
cluster on its anchor cell, so the number is never
multiplied by the member count. A member of a `LAYOUT` cluster reports the cluster's count, so the cell and the cluster
tile cannot disagree. Check-in and Close Visit bump `venues.change_seq`, which the SSE stream publishes, so open
devices refetch the count from the projection. Normal release preserves the count; ENTRY_ERROR and BUSINESS_DAY_END
remove the closed turn from it.

A cluster that is split keeps its history: the old turns still name the original `group_id` and `group_code_snapshot`,
and they deliberately do **not** migrate to the now-single tables, whose badge is therefore 0.

### `GET /api/v1/visits/turns`

| Method | Path                                                        | Permission    | Request    | Response                                                                   | Error codes                                                                                                                                                 |
| ------ | ----------------------------------------------------------- | ------------- | ---------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/visits/turns?from=&to=&page=&pageSize=&includeUncounted=&checkedInByUserId=&closedByUserId=` | `report.read` | query only | `{from,to,page,pageSize,total,completedTotal,guestTotal,turns:TurnView[]}` | `INVALID_BUSINESS_DATE`, `INVALID_DATE_RANGE`, `DATE_RANGE_TOO_WIDE`, `INVALID_PAGE`, `INVALID_PAGE_SIZE`, `INVALID_INCLUDE_UNCOUNTED`, `INVALID_CHECKED_IN_BY_USER_ID`, `INVALID_CLOSED_BY_USER_ID`, `PERMISSION_DENIED` |

`from` and `to` are operating days, `YYYY-MM-DD`, inclusive, at most 366 days apart. `page` starts at 1, `pageSize` is
1–200 and defaults to 50. `includeUncounted=true` also returns the rows that do not count; the default returns only
counted check-ins, including guests still seated. The legacy `completedTotal` name is retained, but now counts
OPEN and counted CLOSED turns; `guestTotal` includes guests in those turns. Both totals cover the whole filter,
not the page. `checkedInByUserId` is an optional positive safe integer that filters list, totals and summary by
**người check-in**, derived from `visits.created_by_user_id` for booking, walk-in and waitlist seating.
`checkedInByUserId` and `checkedInByDisplayName` are nullable on each turn; `byStaff` uses those fields.
The optional legacy `closedByUserId` filter still selects the releasing user and excludes OPEN turns.
Both filters can be combined. `closedByUserId` and `closedByDisplayName`
are null on system closes. Display names come from current users with an organization and venue membership
(an organization-wide role also qualifies); they are not historical name snapshots. Revoked roles still
provide historical venue association. A user ID without a matching association has a null display name.

It is gated on `report.read`, which **RECEPTIONIST does not hold**: a receptionist reads the badge from the floor
projection, not the statistics ledger.

Each row has `status: "OPEN" | "CLOSED"`. An OPEN row has `turnId=null`, `releasedAt=null`, `endReason=null`,
`closedByUserId=null`, `closedByDisplayName=null` and `counted=true`. Use `visitId` as its stable identity across
release. Open visits and closed ledger snapshots are mutually exclusive per visit. ENTRY_ERROR, MERGED and
BUSINESS_DAY_END closes remain in history with `counted=false`, visible only with `includeUncounted=true`.
List ordering is business date descending, seated time descending, then visit ID descending, so releasing a
party does not move its position. The 17:00-05:00 business-day rules are unchanged.
The listed `turnNo` follows check-in order within the scope/day and skips uncounted turns, matching the floor
badge. Uncounted history can share this display number with a replacement check-in; identity is always `visitId`.
The immutable ledger's stored ordinal and the close mutation's ledger metadata remain unchanged.

```http
GET /api/v1/visits/turns?from=2026-11-11&to=2026-11-11
```

```json
{
  "from": "2026-11-11",
  "to": "2026-11-11",
  "page": 1,
  "pageSize": 50,
  "total": 1,
  "completedTotal": 1,
  "guestTotal": 12,
  "turns": [
    {
      "turnId": 31,
      "status": "CLOSED",
      "turnNo": 1,
      "businessDate": "2026-11-11",
      "scope": "GROUP",
      "groupCode": "G01",
      "groupId": 101,
      "tableId": null,
      "tableCodes": ["B3", "B4", "B5"],
      "memberTableIds": [101, 102, 103],
      "guestName": "Đoàn 12 khách",
      "guestCount": 12,
      "sourceCode": "HOTLINE",
      "origin": "RESERVATION",
      "seatedAt": "2026-11-11T14:31:02.117Z",
      "releasedAt": "2026-11-11T16:04:55.903Z",
      "endReason": "GUEST_LEFT",
      "counted": true,
      "visitId": 77,
      "reservationId": 54,
      "checkedInByUserId": 2,
      "checkedInByDisplayName": "Lễ tân",
      "closedByUserId": 3,
      "closedByDisplayName": "Chủ quán"
    }
  ]
}
```

`POST /visits/:id/close` additionally answers `turn`, which is the turn the close recorded, or `null` when the visit
already had one:

```json
{
  "visit": {
    "id": 77,
    "status": "CLOSED",
    "releasedTables": [{ "id": 101, "code": "B3" }],
    "turn": { "turnId": 31, "scope": "GROUP", "turnNo": 1, "counted": true }
  }
}
```

### `GET /api/v1/visits/turns/summary`

Requires authentication and `report.read`, with the same date, staff and `includeUncounted` validation and
venue/organization scope as the list. Pagination does not truncate aggregates. No write or CSRF token is required.
Dates are existing `business_date` values; the client supplies Monday-Sunday ranges for a business week.

```http
GET /api/v1/visits/turns/summary?from=2026-11-09&to=2026-11-15&checkedInByUserId=2
```

```json
{
  "from": "2026-11-09", "to": "2026-11-15", "completedTotal": 1, "openTotal": 0, "guestTotal": 12,
  "scopeTotal": 18, "physicalTableTotal": 24,
  "averagePerScope": 0.06, "averagePerPhysicalTable": 0.04,
  "byBusinessDate": [{"businessDate": "2026-11-11", "turns": 1, "guests": 12}],
  "byMonth": [{"month": "2026-11", "turns": 1, "guests": 12}],
  "byStaff": [{"checkedInByUserId": 2, "checkedInByDisplayName": "Lễ tân", "turns": 1, "guests": 12}],
  "byScope": [{"scope": "GROUP", "tableId": null, "groupId": 101, "label": "G01", "turns": 1, "guests": 12}]
}
```

### Turn statistics (TU-38)

The same endpoint carries the statistics the Sổ lượt tới quán screen reads; there is no second
report endpoint, and the screen never counts raw ledger rows.

| Query parameter      | Values              | Effect                                                                 |
| -------------------- | ------------------- | ---------------------------------------------------------------------- |
| `from`, `to`         | `YYYY-MM-DD`        | Operating days, inclusive. `from > to` is 400 `INVALID_DATE_RANGE`; a span over 366 days is 400 `DATE_RANGE_TOO_WIDE` |
| `includeUncounted`   | `true` \| `false`   | Buckets also include corrections and system closes. Anything else is 400 `INVALID_INCLUDE_UNCOUNTED` |
| `includeZeroScopes`  | `true` \| `false`   | Adds a `turns: 0, guests: 0` row to `byScope` for every countable scope with no turn in range. Anything else is 400 `INVALID_INCLUDE_ZERO_SCOPES` |
| `checkedInByUserId`  | positive integer    | Filter by check-in user. Otherwise 400 `INVALID_CHECKED_IN_BY_USER_ID` |
| `closedByUserId`     | positive integer    | Filter by closing user. Otherwise 400 `INVALID_CLOSED_BY_USER_ID`      |

Errors: 401 without a session, 403 `PERMISSION_DENIED` without `report.read`, 400 for the
validation above. No write or CSRF token is required and nothing is mutated.

**Per table or cluster (AC01).** `byScope` is one row per unit that earned a turn, grouped by
`(scope, groupId|tableId)`. A fixed (LAYOUT) cluster is one row with one turn per party, never
one row per member table. By default a scope with no turn in the range is absent, exactly as
before; with `includeZeroScopes=true` it appears once with zeroes, labelled from live inventory
(the table's `code`, or the cluster's `name`/symbol code). A measured row always wins over its
inventory twin, so a scope is never listed twice and the totals do not move.

**Venue total (AC02).** `completedTotal` is the number of counted turns in range, and
`byScope`, `byBusinessDate` and `byMonth` each sum to it when `includeUncounted` is off.
Nothing sums `turnNo` or expands cluster members.

**Averages and their denominators (AC03).** `scopeTotal` counts the units that can earn a turn:
ACTIVE non-spare tables that no active LAYOUT cluster owns, plus the active LAYOUT clusters.
`physicalTableTotal` counts ACTIVE non-spare tables. `averagePerScope` is
`completedTotal / scopeTotal` and `averagePerPhysicalTable` is
`completedTotal / physicalTableTotal`, both rounded to two decimals and 0 when the denominator
is 0. Both denominators are live venue inventory at query time, not a snapshot of the range, so
they stay populated for an empty range. The venue's own figure is `averagePerScope`: that is the
unit the ledger counts against. `averagePerPhysicalTable` is there because "trung bình mỗi bàn"
reads as a per-table number to a reader who does not know a cluster counts once.

**Monthly totals (AC04).** `byMonth` groups by `DATE_FORMAT(business_date, '%Y-%m')` in SQL,
ascending, as `YYYY-MM`. Months with no turn have no bucket. A cluster is counted once per party
here too, and a party seated after midnight falls in the month of its operating day.

**What is not counted (AC05).** A booking that was never checked in has no visit and so no turn.
A `CANCELLED` or `NO_SHOW` booking likewise. `BUSINESS_DAY_END` and `ENTRY_ERROR` closes stay
visible with `includeUncounted=true` but never reach `completedTotal`, `guestTotal` or the
averages.

**The operating day (AC06).** Every figure is grouped by the stored `business_date`, which the
check-in path derives from the venue's own `business_day_start_local` and
`business_day_cutoff_local`. Nothing in the statistics path assumes 17:00-05:00: a venue
configured for another shift groups by its own cutoff.

On the web side, `useBusinessShift()` reads those two columns from the catalog and is what
`useBusinessDate()`, the Admin header, the reception shift labels, the floor and reservation
timeline axes and the arrival-time list all derive their hours from. `FALLBACK_BUSINESS_SHIFT`
in `web/src/lib/time.ts` covers only the first render before the catalog resolves.

### The shift on the API side

`api/src/modules/venues/venue-shift.ts` resolves a venue's shift from its own row and is the
only place the hours come from. `getVenueShift(actor, connection?)` returns
`{startLocal, cutoffLocal, startHour, cutoffHour, timeZone}`, caching one row per venue for 60
seconds; passing the caller's connection keeps a read inside a transaction on that
transaction's snapshot instead of opening a second one. `invalidateVenueShift(actor?)` drops
the entry, and `updateVenueSettings` calls it, so a shift change takes effect without waiting
out the TTL. A shift column that is not a `HH:MM[:SS]` time raises 500 `VENUE_SHIFT_INVALID`
rather than defaulting to midnight and filing a whole night against the wrong operating day.

Every rule in `business-date.ts` now takes that shift: `businessDateAt`, `currentBusinessDate`,
`assertBusinessDateNotPast`, `assertCurrentBusinessDate`, `validateBookingSchedule` and
`assertCheckInBusinessDate`. The constants `bookingDayStartHour` and `bookingDayCutoffHour` are
gone. `DEFAULT_VENUE_SHIFT` is the parameter default, which keeps those helpers callable in a
unit test without a venue row; every request path passes the venue's own shift. The error
messages name the venue's hours, so `WALK_IN_OUTSIDE_BUSINESS_HOURS`,
`CHECK_IN_OUTSIDE_BUSINESS_HOURS` and `BUSINESS_DATE_MISMATCH` quote the configured shift
rather than a fixed `17:00–05:00`.

Two hot paths read the cutoff from a venue row they already select — the floor projection and
implicit cluster creation — through `shiftFromCutoff`, so neither gains a round trip.

`web/src/domain/booking-rules.ts` follows: `validateBookingCheckInDate` takes the shift and is
given `useBusinessShift()` by the two screens that call it, so the form refuses exactly what
the server would, naming the same hours. Its `DAY_START` stays a constant deliberately —
`businessMinute` only uses it to move the origin of the slot ordering, so every slot shifts by
the same amount and 00:30 sorts after 23:30 whatever the opening hour. The 19:00–01:00 arrival
window is a separate business rule, not the shift, and both sides still hold it as their own
constants.

The shift columns are editable over `PUT /api/v1/settings` — see **The operating shift
(TU-38)** under Venue settings for the pair semantics and the two guards.

**Performance (AC07, AC08).** The summary runs six aggregate queries whatever the row count:
four over the shared turn projection, one scope inventory and one table count. Migration 0031
adds `ix_visits_org_venue_date (organization_id, venue_id, business_date)` to `visits`, which is
the predicate the projection opens with. Measured on a three-month sample (5 400 turns), a
one-month summary answers in a median of 109ms and a slowest of 119ms against a 2000ms budget;
`test/tu38-turn-statistics-benchmark.mysql.test.ts` prints both the timings and the
`EXPLAIN FORMAT=TREE` plans. No schema or behaviour change touches TU-25, Booking/Visit or NA-34.

Every aggregate counts visit rows, never sums `turnNo` or expands group members. `byScope` groups by
`(scope, groupId|tableId)` and labels from the live OPEN turn if present, otherwise the latest matching ledger row (highest turn ID): group code,
or table snapshot codes joined with ` + `. It sorts by turns descending, then label. Dates sort ascending;
staff sorts by turns descending, then current display name and user ID. Days without turns have no bucket.

By default all returned rows and buckets are counted. With `includeUncounted=true`, buckets include corrections
and system closes; these stay attributed to their check-in user even when the closer is the system.
`completedTotal` and `guestTotal` still count only counted OPEN/CLOSED
turns, matching the existing list totals, so bucket sums can exceed these two totals when this flag is enabled.
`openTotal` counts OPEN turns under the same date, counting and staff filters, before pagination.
OPEN turns are always counted, so `0 <= openTotal <= completedTotal`; counted CLOSED turns equal
`completedTotal - openTotal`. Uncounted CLOSED turns never contribute to either total, even with
`includeUncounted=true`. Filtering by `closedByUserId` yields `openTotal: 0`, because OPEN turns have no closer.
An empty range returns zero totals and empty arrays. Payment verification is unchanged.
The summary uses four aggregate SQL queries regardless of row count; staff associations use `EXISTS` so multiple
roles cannot multiply counts. This addition requires no schema migration.

### Migration

`0018_table_turn_ledger.sql` creates `table_turns` and nothing else: no column is dropped, no row is updated or
deleted, and no existing behaviour changes shape. Migrations are forward-only (doc 10 §2). Apply with
`npm run db:migrate` from `Bar_management/api` with `DB_NAME` on the target database. Turns are not backfilled, because
a past visit's cluster membership and booking source can no longer be reconstructed truthfully — the ledger starts from
the first close after the migration, and that is deliberate rather than an omission.

Test and E2E databases must delete `table_turns` before `visits`, `reservations`, `dining_tables` and `table_groups`;
the shared fixtures and the per-file cleanups already do.

### Counting decisions

- A check-in counts immediately and a normal `GUEST_LEFT` release preserves it. This does not verify payment.
- The existing operating day and its 05:00 cutoff remain unchanged for the 17:00-05:00 service shift.
- BUSINESS_DAY_END and ENTRY_ERROR close rows have `completed_at` null, remain visible with `includeUncounted=true`
  and do not contribute to counted totals or the badge after closing.

### Testing

```powershell
cd Bar_management/api
$env:RUN_MYSQL_INTEGRATION='1'
$env:DB_NAME='gam21_platform_it_test'
$env:NODE_ENV='test'
npx vitest run test/table-turn.mysql.test.ts
```

`test/table-turn.mysql.test.ts` covers the eight recorded fields, a booking cancelled before check-in, the badge rising
per turn and resetting with the operating day, the 00:30 boundary, the date-range query with pagination and permission,
one turn for a cluster, a repeated and a concurrent close, distinct ordinals across two devices, history surviving a
split, Close Visit leaving a cluster standing, an entry correction and the end-of-shift close staying uncounted, and a
rolled-back close leaving nothing behind.

TU-38 adds two files beside it, run the same way:

- `test/tu38-turn-statistics.mysql.test.ts` — per-scope rows for one day with and without
  `includeZeroScopes`, the venue total, both denominators and averages, the empty range,
  monthly totals across two months with a cluster counted once, a booking never checked in
  plus a cancelled and a no-show one, the operating day of a party seated after midnight, and
  the route contract including `report.read` and parameter validation.
- `test/tu38-venue-shift.mysql.test.ts` — reconfigures the fixture venue to 18:00–03:00 and
  checks the request paths change behaviour: the cache is read and invalidated, a walk-in in the
  gap between cutoff and opening is refused over HTTP with the venue's hours in the message, a
  check-in before the opening hour is refused, a waitlist entry for a rolled-over operating day
  is refused, and a booking date mismatch quotes the configured shift.
- `test/business-date.test.ts` — the pure rules against an explicit shift, plus the shift
  helpers and the malformed-column failure.
- `test/tu38-turn-statistics-benchmark.mysql.test.ts` — seeds three months (5 400 turns),
  measures five one-month summaries against the 2000ms budget and prints the
  `EXPLAIN FORMAT=TREE` plan of each aggregate plus both plans for the `target_visits`
  predicate. Add `--disableConsoleIntercept` to see the printed evidence.

## Waitlist

| Method | Path                                  | Permission                                                                                                  | Request / response                                                                                                                                                                                           |
| ------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/waitlist?date=YYYY-MM-DD`           | `customer.view_masked`                                                                                      | `{businessDate,entries:WaitlistEntryView[]}`                                                                                                                                                                 |
| POST   | `/waitlist`                           | `waitlist.create`                                                                                           | Body WALK_IN `{kind?:"WALK_IN",guestName,partySize,guestMix?,businessDate,contactChannel,phoneNumber?,note?}` or ADVANCE `{kind:"ADVANCE_RESERVATION",reservationId,businessDate,contactChannel,note?}`; 201 `{entry}` |
| POST   | `/waitlist/:id/seat`                  | `waitlist.accept_offer` + `reservation.create` + `table.assign`, plus `visit.walkin` when `arrived` is true | Body `{version,tableIds,arrived?}`; `{entry,reservationId,groupId}` where `reservationId` is null for an arrived Walk-in that creates a Visit without a reservation                                          |
| POST   | `/waitlist/:id/cancel`                | `waitlist.cancel`                                                                                           | Body `{version,reasonCode,note?}`; `{entry}`                                                                                                                                                                 |
| POST   | `/waitlist/:id/contact-attempts`      | `waitlist.record_contact`                                                                                   | Body `{version,channel,outcome,note?}`; `{entry}`                                                                                                                                                            |
| POST   | `/waitlist/:id/call`                  | `booking.phone.call`                                                                                        | Empty object; 201 `{callId,targetKind,targetId,initiatedAt,telUri}` with `Cache-Control: no-store`                                                                                                           |
| GET    | `/waitlist/:id/calls`                 | `booking.phone.call`                                                                                        | `{calls}`, newest first, never a phone number                                                                                                                                                                |
| POST   | `/waitlist/:id/calls/:callId/outcome` | `booking.phone.call`                                                                                        | Body `{outcome}`, only `CONTACTED` or `NO_ANSWER`                                                                                                                                                            |
| POST   | `/visits/:id/call`                    | `booking.phone.call`                                                                                        | Empty object; 201 `{callId,targetKind,targetId,initiatedAt,telUri}` with `Cache-Control: no-store`                                                                                                           |
| GET    | `/visits/:id/calls`                   | `booking.phone.call`                                                                                        | `{calls}`, newest first, never a phone number                                                                                                                                                                |
| POST   | `/visits/:id/calls/:callId/outcome`   | `booking.phone.call`                                                                                        | Body `{outcome}`, only `CONTACTED` or `NO_ANSWER`                                                                                                                                                            |

`WaitlistEntryView` is `{id,kind,guestName,phoneLast3,partySize,guestMix,businessDate,queuedAt,status,contactChannel,reservationId,reservationExpectedAt,visitId,note,version}`. `kind` is `ADVANCE_RESERVATION` or `WALK_IN`; omitted kind creates `WALK_IN`. Advance entries require a BOOKED reservation in the actor organization/venue on the same business date, without active holds or allocations; an existing non-terminal entry returns 409. Guest name, party size and `guestMix` come from the reservation and must not be sent for advance entries. `reservationExpectedAt` is the ISO UTC appointment time for advance entries and null for walk-ins. Lists order by priority_class (advance before walk-in), queuedAt, then id. `status` is `WAITING`, `CONTACTING`, `OFFERED`, `HOLD_ACTIVE`, `SEATED`, `DECLINED` or `CANCELLED`. Only `phoneLast3` is returned. Optional WALK_IN `phoneNumber` uses the existing encrypted customer identity and duplicate checks. Phone numbers in creation notes are rejected.

Creation validates guest name (1-120), party size (1-500), date, channel and note (at most 500 characters). Its `contactChannel` values are `IN_PERSON`, `PHONE_CALLBACK`, `ZALO_THREAD`, `FANPAGE_THREAD`, `OTHER`. Creation, cancellation and contact-attempt notes are trimmed and reject phone numbers, including spaced, dotted and dashed forms, with 422 `PHONE_IN_NOTE_FORBIDDEN` before any repository mutation.

Seat supports WALK_IN entries in WAITING and ADVANCE_RESERVATION entries in WAITING, CONTACTING or OFFERED. Both lock the entry and tables, enforce same zone/type, bookable zone, capacity, ACTIVE/non-spare tables and same-date allocation conflicts. For a present WALK_IN, `{arrived:true}` is valid only on the current business date and atomically creates a Visit plus USAGE allocations (and a shared group for multiple tables), marks the entry SEATED, writes `WAITLIST_SEATED`, and increments venue `change_seq`; it does not create a reservation. Without `arrived:true`, WALK_IN creates a BOOKED reservation with classification UNCLASSIFIED; ADVANCE_RESERVATION reuses its BOOKED reservation (same business date, no existing active hold/allocation) and increments its version. Those booking paths create a RESERVATION hold, one HOLD allocation per table and a shared group for multiple tables, then mark the entry HOLD_ACTIVE and audit `WAITLIST_ASSIGNED_TO_RESERVATION`. Later normal booking check-in converts grouped holds to usage, creates the visit and closes the linked waitlist entry as SEATED with SEATED_OTHERWISE metadata and a `WAITLIST_SEATED` audit in the same transaction. `arrived:true` is rejected for ADVANCE_RESERVATION. Cancel/no-show of a reservation closes its open waitlist entry as RESERVATION_CANCELLED. All changes roll back together if auditing fails. No offer/hold automation is introduced.

Cancel supports all non-terminal statuses (`WAITING`, `CONTACTING`, `OFFERED`, `HOLD_ACTIVE`). Allowed `reasonCode` values from the existing schema are `CUSTOMER_DECLINED`, `CUSTOMER_WITHDREW`, `NO_SHOW_AFTER_ACCEPT`, `RESERVATION_CANCELLED`, `SEATED_OTHERWISE`, `DUPLICATE`, `ENTRY_ERROR`, `OTHER`. Note is optional, at most 300 characters. Cancellation clears a contact claim and explicitly releases the entry's active waitlist hold/allocations, dissolves unused groups, records closure metadata and bumps the entry version. Cancelling a booking-linked entry does not cancel the reservation. Audit `WAITLIST_CANCELLED` and all domain changes commit together.

Contact recording uses the existing `waitlist_contact_attempts` table. Its channel values differ from creation: `IN_PERSON`, `PHONE_BY_AUTHORIZED`, `ZALO_THREAD`, `FANPAGE_THREAD`, `OTHER`. Outcomes are `NO_ANSWER`, `CALLBACK_REQUESTED`, `OFFER_PENDING`, `ACCEPTED`, `DECLINED_OFFER`, `KEEP_WAITING`, `WITHDREW`, `WRONG_CONTACT`. Note is optional, at most 300 characters. The entry lock serializes attempt numbering; each completed attempt records the authenticated user, server timestamps, channel/outcome/note, bumps entry version and writes `WAITLIST_CONTACT_RECORDED` atomically. Recording an outcome does not change entry status or create an offer, hold or visit. Terminal entries reject both mutations with 409 `WAITLIST_TERMINAL`; stale versions return 409 `VERSION_CONFLICT` first. Unknown/out-of-scope entries return 404 `WAITLIST_NOT_FOUND`.

## Operations (undo/redo)

| Method | Path                     | Permission       | Request / response                                               |
| ------ | ------------------------ | ---------------- | ---------------------------------------------------------------- |
| GET    | `/operations/undo-state` | `operation.undo` | `{undo,redo}`, each null or `{operationId,action,summary}`       |
| POST   | `/operations/undo`       | `operation.undo` | Body `{operationId}`; `{operationId,changeSeq,summary,undoable}` |
| POST   | `/operations/redo`       | `operation.undo` | Body `{operationId}`; same shape                                 |

Undo is a compensating mutation with its own audit row; nothing is deleted and no past audit row is rewritten. A device
walks back one step at a time from its own latest operation, up to 20 consecutive undos (15/12/2026; the server reads the
latest 40 `operation_log` rows of the caller's organization, venue and server-side `auth_session_id`). `undo` is the next
operation to undo and `redo` the next one to redo, so both can be set at once. Never another device's operation, and
never out of order. The device is resolved from the authenticated session, never from the body or client storage.

Only table reassignment and merge for a booking or a visit, and a manual table release (undo only, no redo), are undoable;
everything else answers `NOT_UNDOABLE`. An operation that is not undoable (check-in, cancellation, swap, table cluster
edits…) stops the walk: steps before it are out of reach. A new operation clears redo. If a party was changed by someone
else between two steps, or its complete active table set no longer matches, the step answers `UNDO_CONFLICT_MODIFIED` and
earlier steps stay out of reach. Restored tables are re-validated under lock. Other errors are
`NOT_LATEST_DEVICE_OPERATION` (not the next step), `UNDO_SESSION_REQUIRED`, `REDO_REQUIRED` and `UNDO_REQUIRED`; capacity
is never checked. Both mutations accept `Idempotency-Key` and advance the venue `change_seq`. There is no time
window.

WAITER holds `operation.undo` since migration 0070 (21/12/2026), with the same rule: only operations of its own session.
A waiter cannot undo a receptionist's operation (409 `NOT_LATEST_DEVICE_OPERATION`).

## Accounts

| Method | Path                           | Permission                                                   | Request / response                                                                               |
| ------ | ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| GET    | `/accounts`                    | `user.read`                                                  | `{accounts:AccountSummary[],roles:[{code,name}]}`; assignable roles depend on actor              |
| POST   | `/accounts`                    | `user.manage`                                                | Body `{username,displayName,password?,roleCode,accessLevel?}`; 201 `{account,temporaryPassword}` |
| POST   | `/accounts/:id/status`         | `user.manage`                                                | Body `{version,status:"ACTIVE"\|"DISABLED"}`; `{account,revokedSessions}`                        |
| POST   | `/accounts/:id/access-level`   | `user.manage`, OWNER target rule                             | Body `{version,accessLevel:"WRITE"\|"READ_ONLY"}`; `{account,revokedSessions}`                   |
| POST   | `/accounts/:id/password-reset` | `user.manage` + target rule                                  | Body `{version,newPassword?}`; `{account,revokedSessions,temporaryPassword}`                     |
| POST   | `/accounts/me/password`        | Session + CSRF (works while a temporary password is pending) | Body `{currentPassword,newPassword}`; `{revokedSessions}`                                        |
| GET    | `/accounts/:id/permissions`    | `user.read`                                                  | `{account,permissions:AccountPermissionView[]}` (TU-34)                                          |
| POST   | `/accounts/:id/permissions`    | `user.manage` + target rule                                  | Body `{version,permissions:{[code]:boolean}}`; `{account,permissions,changed}` (TU-34)           |

`AccountSummary` is `{id,username,displayName,status,membershipStatus,roles,accessLevel,lastLoginAt,version}`; password,
hash, token and reset secret are never returned. Listing and every mutation require an active target role at the
actor's organization and venue. OWNER may create ADMIN (`accessLevel` required) or one of the four staff roles.
ADMIN WRITE may create only `RECEPTIONIST`, `CUSTOMER_CARE`, `CASHIER`, or `WAITER` (TU-32 adds `WAITER`).

### Temporary passwords (TU-34)

`POST /accounts` and `POST /accounts/:id/password-reset` generate a 16-character password when the body omits one, and
return it as `temporaryPassword` exactly once — no endpoint reads it back, and it never reaches `operation_log`. A
generated password sets `users.must_change_password`; a password the admin supplies explicitly does not, because that
is the password they chose rather than a temporary one. While the flag is set the account authenticates normally but
every business endpoint answers
`403 PASSWORD_CHANGE_REQUIRED` until `POST /accounts/me/password` succeeds. Only `GET /auth/me`, `POST /auth/logout`
and that password change accept a session in this state. A successful change clears the flag and revokes all sessions,
so the staff member signs in again with the password they chose.

### Per-account permissions (TU-34, grant model since 16/11)

`effective = (role_permissions ∪ enabled_overrides) ∩ ceiling`. SuperAdmin grants a permission the role does not
carry — that is what the 15/11 minutes mean by level 1 "phân quyền cho mọi vai" — and switches one off again. Three
rails keep the six levels meaningful:

1. **Owner-only work is never granted piecemeal.** `venue.configure` and `customer.anonymize` are the line between
   level 1 and level 2; granting them would make "cấp 2 KHÔNG cấu hình tính năng" meaningless. Promote the person to
   SuperAdmin instead.
2. **Admin Read-Only only ever gains read permissions** (the `READ_ONLY_ADMIN_PERMISSIONS` list). Level 3 is defined
   as read-only, so a write grant would contradict the level itself.
3. **`user.read` cannot be switched off** — it is the only door to the accounts screen.

Anything else is grantable. The price is that "what can role X do" no longer reads off the role matrix alone: the
per-account overrides must be read too. Every tick lands in the audit log (TU-35) as `USER_PERMISSIONS_CHANGED` with
the old and new value, so the grant is attributable.

The intersection is computed inside `listPermissions` — the single place permissions are computed — so
`requirePermission` enforces it on every endpoint, not just the admin screen. A grant takes effect on the target's
next request; no session is revoked.

`AccountPermissionView` is `{code,grantedByRole,enabled,overridden,editable,grantable}`. `grantedByRole` is what the
role carries, `enabled` the effective permission, `grantable` whether it is inside the ceiling, and `editable` is
`grantable` minus the protected set.

Both endpoints are **OWNER only** (`403 PERMISSION_MANAGEMENT_DENIED` for anyone else), which is TU-32's rule: Admin
Edit uses every operational feature but assigns permissions to nobody, not even staff, and Admin Read-Only cannot even
read the table. Writing additionally requires `user.manage`, an unchanged `version` (otherwise `409 VERSION_CONFLICT`),
and the target rules: nobody edits their own permissions (`409 CANNOT_MANAGE_SELF`) and OWNER accounts are untouchable
(`403 OWNER_PROTECTED`). A code outside the ceiling is rejected with `400 PERMISSION_NOT_GRANTABLE` rather than
silently ignored.

## Dev clock (TU-42) — chỉ có trên bản Dev

Router `/api/v1/dev` chỉ được gắn khi `APP_ENV=dev`. Trên Production mọi đường dẫn `/api/v1/dev/*` trả **404** mặc định (không phải 403).

| Method | Path         | Quyền                                      | Request                                                                 | Response 200 | Lỗi |
| ------ | ------------ | ------------------------------------------ | ----------------------------------------------------------------------- | ------------ | --- |
| GET    | `/dev/clock` | Đã đăng nhập (mọi vai)                     | —                                                                       | `DevClockState` | 401 `AUTHENTICATION_REQUIRED` |
| PUT    | `/dev/clock` | Session + CSRF (mọi vai) | Đúng một khoá: `{"preset":"17:00"\|"21:50"\|"23:30"\|"04:55"}`, `{"at":"YYYY-MM-DDTHH:mm"}` (giờ Việt Nam) hoặc `{"mode":"real"}` | `DevClockState` | 400 `INVALID_DEV_CLOCK_PAYLOAD`, `INVALID_DEV_CLOCK_PRESET`, `INVALID_DEV_CLOCK_AT`, `DEV_CLOCK_OUT_OF_RANGE` (quá ±31 ngày) |

`DevClockState` = `{appEnv:"dev", simulated, offsetMs, now, realNow, setBy, setAt, canSeedData}`. `canSeedData` = được gọi `/dev/seed`, `/dev/reset`. `now` là giờ nghiệp vụ (đã cộng `offsetMs`), `realNow` là giờ thật, `setAt` là giờ THẬT lúc đổi.

Ví dụ:

```bash
curl -s -b jar -c jar -H 'Origin: https://dev.gam21ofhanoi.com' -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -X PUT https://dev.gam21ofhanoi.com/api/v1/dev/clock -d '{"preset":"23:30"}'
# {"appEnv":"dev","simulated":true,"offsetMs":45000000,"now":"2026-11-25T16:30:00.000Z",
#  "realNow":"2026-11-25T04:00:00.000Z","setBy":"Owner dev","setAt":"2026-11-25T04:00:00.000Z","canSeedData":true}
```

Mốc chọn nhanh rơi vào ca **đang mở hoặc sắp mở theo giờ thật**: ngày ca = ngày lịch của (giờ thật − mốc cắt ca); giờ trước mốc cắt (04:55) thuộc rạng sáng hôm sau. Bấm 23:30 lúc 10h sáng 25/11 → 23:30 tối 25/11.

Sau một lần PUT thành công:
- độ lệch lưu ở `venue_settings` khoá `dev_clock` (giữ qua restart / tự triển khai);
- `operation_log` thêm dòng `DEV_CLOCK_CHANGED` (nhãn "Đổi giờ giả lập (Dev)", `occurred_at` = giờ thật, `changes` mang giờ giả lập trước/sau);
- mọi máy đang mở `GET /tables/stream` nhận sự kiện SSE `dev-clock-changed` `{offsetMs, now}` và tự tải lại.

**Cái gì đi theo đồng hồ giả lập:** `applicationNow()` ở API, mọi `UTC_TIMESTAMP()` / `NOW()` / `DEFAULT CURRENT_TIMESTAMP` trong SQL (qua `SET timestamp` trên từng kết nối MySQL), worker no-show và cắt ngày vận hành, `serverNow` của sơ đồ bàn, đồng hồ trên trình duyệt.
**Cái gì giữ giờ thật:** hạn phiên đăng nhập (`expires_at`), giới hạn tần suất, TTL bộ nhớ đệm, thời điểm ghi nhật ký của chính thao tác đổi giờ.

## Dev data (TU-43) — chỉ có trên bản Dev

Cùng router `/api/v1/dev` (chỉ gắn khi `APP_ENV=dev`; Production trả **404**).

| Method | Path | Quyền | Request | Response 200 | Lỗi |
| ------ | ---- | ----- | ------- | ------------ | --- |
| POST | `/dev/seed` | Session + CSRF + `venue.configure` | `{"scenario":"empty"\|"quiet"\|"busy"}` | `DevDataResult` | 400 `INVALID_DEV_SCENARIO`; 403 `PERMISSION_DENIED`; 409 `DEV_SEED_OUTSIDE_SHIFT` (đồng hồ ngoài ca), `DEV_DATABASE_REQUIRED` (database không có hậu tố `_dev`), `DEV_RESET_UNCLASSIFIED_TABLE` |
| POST | `/dev/reset` | Session + CSRF + `venue.configure` | `{}` | `DevDataResult` (`scenario:"reset"`) | 403, 409 như trên |

`DevDataResult` = `{scenario, businessDate, simulatedNow, counts:{accountsCreated, seatedParties, bookingsUpcoming, bookingsLate, bookingsUnassigned, waitlist, tableGroups, orders, cancellationRequests, menuItemsAvailable}, notes[], durationMs}`. `notes` liệt kê bước bị bỏ qua (VD chưa có danh mục món).

```bash
curl -s -b jar -H 'Origin: https://dev.gam21ofhanoi.com' -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -X POST https://dev.gam21ofhanoi.com/api/v1/dev/seed -d '{"scenario":"busy"}'
# {"scenario":"busy","businessDate":"2026-11-26","counts":{"seatedParties":26,"bookingsLate":3,"bookingsUpcoming":4,
#  "bookingsUnassigned":4,"waitlist":6,"tableGroups":1,"orders":53,"cancellationRequests":1,...},"notes":[],"durationMs":2945}
```

Sau mỗi lần gọi thành công: dữ liệu vận hành cũ bị xoá trước (không cộng dồn), `operation_log` có dòng `DEV_DATA_SEEDED` / `DEV_DATA_RESET`, mọi máy mở `GET /tables/stream` nhận SSE `dev-data-changed`.

## Audit log (TU-35)

| Method | Path                        | Permission                  | Request / response                                                                            |
| ------ | --------------------------- | --------------------------- | --------------------------------------------------------------------------------------------- |
| GET    | `/operations/audit/filters` | `audit.read`                | `{filters:[{type,label,supported,note?}],retentionDays,canExport}`                            |
| GET    | `/operations/audit`         | `audit.read`                | `?from=&to=&types=&limit=&before=` → `{entries,hasMore,nextCursor,retentionDays,windowStart}` |
| GET    | `/operations/audit/export`  | `audit.read` + export level | Same query; `text/csv; charset=utf-8` as an attachment                                        |

`operation_log` is the audit trail and is append-only: nothing in the codebase updates or deletes a row, and the read
API above adds no write path. Entries come from the writes that already exist — `RESERVATION_CANCELLED`,
`VISIT_TABLES_MOVED`, `VISIT_TABLES_MERGED`, `TABLES_SPLIT`, `TABLE_GROUP_*`, `CUSTOMER_PHONE_REVEAL`,
`AUTH_LOGIN_*`, `AUTH_SESSION_REVOKED` (TU-33 "pushed off by another device"), `ADMIN_ACCESS_LEVEL_CHANGED`,
`USER_PERMISSIONS_CHANGED` and the `USER_ACCOUNT_*` family. `src/modules/operations/audit-actions.ts` maps each action
code to one of the seven filter groups in the prototype; an unmapped action still appears under "Tất cả" rather than
being hidden. The `discount` group has no action codes yet — ordering and payment do not exist — and reports
`supported: false` instead of pretending.

An entry is `{id,occurredAt,actor,actorUsername,action,actionLabel,actionType,target,device,detail}`. `target` is built
from the customer name, table code or account name of the referenced entity; `device` comes from
`auth_sessions.device_label` (TU-33), so a worker with no session reads "Hệ thống". `detail` is filtered through an
allowlist of keys from `changes` — a new key is dropped until someone considers it, so a sensitive field cannot leak
into the screen or the export by accident. **No phone number ever reaches the log**: the reveal action records that a
number was viewed, never the number.

### Nhật ký sự cố (`incident_log`)

| Method | Path                                | Permission   | Request / response                                                                       |
| ------ | ----------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| POST   | `/operations/incidents`             | đã đăng nhập | `{sentAt,events:[{ref,at,own,kind,isError,screen,label,…}]}`, tối đa 50 dòng → `204`     |
| GET    | `/operations/incidents`             | `audit.read` | `?errors=1&userId=&from=&to=&before=&limit=` → `{entries,nextCursor,retentionHours}`     |
| GET    | `/operations/incidents/staff`       | `audit.read` | `{staff:[{id,name}]}` có dòng trong 48 giờ                                               |
| GET    | `/operations/incidents/:id/context` | `audit.read` | `{entries}`: dòng đó và tối đa 29 thao tác ngay trước nó trên cùng phiên, cũ nhất trước  |

Dấu vết thao tác do trình duyệt gửi lên (mở màn, bấm nút, yêu cầu ghi / lỗi / chậm hơn 3 giây, thông báo lỗi, lỗi phần
mềm, màn bị đứng, mất mạng), chỉ để chẩn đoán. Khác `operation_log`: bảng này **tự xoá sau 48 giờ**
(`incident-log.worker.ts`, mỗi 10 phút) và không được dùng làm bằng chứng. Giờ của dòng tính theo giờ máy chủ. `ref` là
mã chống trùng khi gửi lại. Web che tên khách và số điện thoại trước khi gửi, API che số điện thoại lần nữa; không bao
giờ ghi nội dung ô nhập hay query string. Thao tác kéo-thả không có dòng riêng, chỉ có yêu cầu mà nó gửi đi.

### Phân trang nhật ký thao tác

Paging is cursor-based (`before` = last id of the previous page) because a large `OFFSET` makes MySQL read and discard
rows. Queries are bounded by `organization_id`, `venue_id` and `occurred_at`, which is what `ix_oplog_venue_time`
covers, so a one-month window stays an index range scan.

`retentionDays` and the export allowlist are read from `venue_settings` (`audit_retention_days`,
`audit_export_levels`), defaulting to 90 days and `["OWNER","ADMIN_WRITE"]` — the values pending anh Luân's answer to
C3. Reads never return rows older than the retention window. Physical deletion of expired rows is deliberately not
implemented: purging an audit trail is a decision, not a default, and C3 is still open.


## NA-34 - Anonymous visit assignment and duplicate customer review

Requires migration `0030_customer_history.sql`. Admin portal only. Reads use `report.read`; writes use `customer.history.manage`, granted to OWNER/ADMIN WRITE. Anonymous visit reads, assignment and undo are restricted to the server-selected actor venue. Duplicate suggestions are org-wide for OWNER/org-wide ADMIN, while venue-scoped ADMIN sees only pairs with either profile active in visits/reservations/waitlist at the actor venue and counts restricted to that venue. Only OWNER/org-wide ADMIN WRITE may merge or dismiss; venue ADMIN WRITE receives `403 CUSTOMER_ORG_WRITE_REQUIRED`; READ_ONLY writes receive `403 PERMISSION_DENIED`.

Migration 0030 replaces the former `0029_customer_history.sql` filename to keep `0029_user_permission_overrides.sql` unchanged and first in sequence. Its table and permission inserts are idempotent, so databases that already applied the old migration can run 0030 safely. Keep the old `schema_migrations` row and checksum: that leftover row is harmless because the migrator checks current filenames only. Existing dismissal decisions and account permission overrides are preserved. The accounts permission screen lists this permission separately as "Gán lượt khuyết danh / xử lý hồ sơ trùng"; the existing role ceilings and READ_ONLY filter still apply.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/visits/anonymous?from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&pageSize=20` | Counted anonymous visits, newest first, `{visits,page,pageSize,hasMore}`; each row includes visitId, displayCode `L-<visitId>`, tableLabel, guestCount, seatedAt, businessDate, version. Inclusive range, max 366-day span; pageSize 1-50. |
| POST | `/visits/:id/customer-assignment` | `{version,phone,displayName?}` finds ACTIVE customer by org + protected phone HMAC, or creates with required displayName (422 CUSTOMER_NAME_REQUIRED if missing), then assigns atomically. Returns `{visitId,version,customer,customerCreated,undo:{operationId,visitId,version,previousCustomerId:null}}`. |
| POST | `/visits/:id/customer-assignment/undo` | `{version,operationId}` checks persisted assignment and unchanged visit, restores null customer, returns `{visitId,customerId:null,version,operationId}`. Newly created profile remains to avoid deleting identity used elsewhere. Dedicated undo, no redo. |
| GET | `/customers/duplicates?page=1&pageSize=20` | `{pairs:[{source,target}],page,pageSize,total,canMerge,canDismiss}`. Each profile has id/displayName/maskedPhone/version/visitCount/bookingCount. Source ACTIVE without phone, target ACTIVE with phone, identical nonempty normalized name_search and org; excludes MERGED/ANONYMIZED and permanently dismissed pairs. |
| POST | `/customers/duplicates/merge` | `{sourceCustomerId,targetCustomerId,sourceVersion,targetVersion}` locks and rechecks pair, repoints visits/reservations/waitlist_entries and existing merged customer links across the org, increments changed-row versions, marks source MERGED and preserves target identity. Returns IDs/new versions/moved counts/operationId. No undo; UI confirmation required. |
| POST | `/customers/duplicates/dismiss` | Same versioned pair body; permanently persists the decision and audit, returns sourceCustomerId/targetCustomerId/operationId. |

All writes use Origin/CSRF protection, optional `Idempotency-Key`, transactional audits with actor/time/before-after customer IDs, and optimistic versions. Full phone only enters requests; responses use `••• <last3>` or null and never return HMAC/ciphertext. Call logs and waitlist contacts retain parent IDs; immutable dismissal/audit history is not rewritten by merge. Typical errors: 403 permission/scope, 404 entity outside scope or missing, 409 version/undo/pair conflict, 422 validation/name/phone, 503 missing phone keys. Idempotency errors are 400 `INVALID_IDEMPOTENCY_KEY` for malformed keys, 409 `IDEMPOTENCY_IN_PROGRESS` while processing, and 422 `IDEMPOTENCY_KEY_REUSED` for a key bound to another user, venue, path or body; an exact successful retry replays the original response. The complete request/response and UI integration contract is `D:\GAM-APP\docs\contracts\na34-anonymous-visits-and-duplicates.md`.

Assignment, undo, merge and dismissal advance the existing realtime cursors for every venue in the organization in the domain/audit transaction, covering org-wide readers connected through any venue and cross-venue customer references. Rollback and idempotent replay produce no extra cursor advance; other organizations are unaffected.

## Báo cáo kinh doanh và Đối soát (Admin)

Hai endpoint chỉ đọc, quyền `report.read`, nguồn là `bills` (0048) và
`bill_payments` (0049). Chúng thay thế lý do hoãn cũ của hai màn `/admin/reports`
và `/admin/reconciliation` ("đợt 2, chưa có dữ liệu tiền") — dữ liệu đã có từ
migration 0048; thứ thiếu chỉ là mấy câu tổng hợp.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/reports/business?from=YYYY-MM-DD&to=YYYY-MM-DD` | `{range,totals,byDate,bySource}`. Khoảng ngày bao gồm hai đầu, tối đa 366 ngày; `from > to` hoặc ngày sai → 422. `totals.guestMix` và `byDate[].guestMix` là khách theo tệp `{local,russian,european,asian,foreignUnknown,unclassified}`, sáu số cộng lại bằng `guests`; báo cáo gộp (`scope=all`) cộng cả mục này. |
| GET | `/reports/items?from=YYYY-MM-DD&to=YYYY-MM-DD` | Món đã bán: `{range,items,missingItemNights}`, mỗi món `{name,groupName,quantity,amountVnd,sources}`. Cùng khoảng ngày, quyền, `scope=all` và luật chọn nguồn với `/reports/business`. Món app lấy từ bill đã thu, trừ phần đã hoàn. Tên khác hoa thường hoặc dấu cách là một món; mã iPOS đổi tên thì về tên mới nhất. `amountVnd` đã trừ giảm giá riêng của món, chưa trừ giảm giá cả bill, chưa gồm phí và VAT, nên không bằng doanh thu. |
| GET | `/reports/reconciliation?date=YYYY-MM-DD` | Đối soát một ngày kinh doanh: `{expectedVnd,collectedVnd,differenceVnd,byMethod,byCashier,openBills,…}`. |

Ba luật đếm, áp dụng cho cả hai:

1. **Doanh thu chỉ tính bill `PAID`.** `AWAITING_PAYMENT` là tiền chưa thu (trả
   riêng ở `outstandingVnd`), `VOIDED` là bill bỏ, `SUPERSEDED` là bản cũ của
   một bill đã chốt lại. Cộng bất kỳ cái nào trong ba cái đó vào doanh thu là
   báo lãi khống.
2. **Lượt ghé bỏ `end_reason = 'ENTRY_ERROR'`.** Lễ tân đã khai đó là lượt
   không tồn tại.
3. **Mọi tỷ lệ là `null` khi mẫu số bằng 0**, không phải `0`. "Chưa tính được"
   và "bằng không" là hai câu trả lời khác nhau.

`byDate` luôn có đủ mọi ngày trong khoảng, kể cả ngày doanh thu 0: một biểu đồ
bỏ qua ngày trống làm hai ngày cách nhau một tuần trông như hai ngày liền nhau.

`bySource.arrivalRate` lấy mẫu số là `booked - cancelled`. Khách tự hủy không
nói lên chất lượng của nguồn đặt.

**Đối soát so hai bảng, không suy ra từ nhau.** `expectedVnd` cộng
`bills.total_vnd` của bill `PAID`; `collectedVnd` cộng `bill_payments.amount_vnd`
của giao dịch `CAPTURED`. `differenceVnd = collected - expected` và phải bằng 0.
Nếu tính "đã thu" bằng cách cộng lại chính những bill đã đánh dấu thu thì con số
lệch luôn bằng 0 và endpoint này vô dụng — nó sẽ không bao giờ phát hiện được
một bill bị đánh dấu thu mà không có đồng nào vào quầy. `openBills` liệt kê tối
đa 50 bill còn treo, cũ nhất trước; số bill thật ở `openBillCount`.

Các trường bổ sung cho việc 503 (chỉ thêm, không đổi trường cũ):

- `mismatches[]`, `mismatchCount`: từng bill lệch, `reason` là `MISSING_PAYMENT`,
  `BILL_NOT_PAID`, `DATE_MISMATCH` hoặc `AMOUNT_MISMATCH`. Tổng `differenceVnd`
  của các dòng bằng `differenceVnd` của ngày. Ca chỉ khớp khi `mismatchCount = 0`:
  tổng bằng 0 vẫn có thể là hai bill lệch ngược chiều.
- `unbilledVisits[]`, `unbilledVnd`: món đã gọi chưa nằm trên bill nào (trừ món
  huỷ), gồm cả lượt khách đã đóng. Số tiền là ước tính theo VAT hiện tại.
- `receivableVnd = expectedVnd + outstandingVnd + unbilledVnd`.
- `earlierOpen[]`: khoản chưa thu của từng ca trước, không cộng vào ngày đang xem.
- `lateCaptured`: tiền của ca này thu sau giờ cắt ca.
  `collectedForEarlierShifts`: tiền thu trong giờ ca này cho ca trước. Doanh thu
  luôn ở ngày của bill; hai trường này chỉ để đếm két.

Mọi số đọc trong một transaction `REPEATABLE READ`, nên thu tiền đúng lúc đang
đối soát không tạo ra lệch giả.

## Danh bạ khách hàng (Admin · `/admin/customers`)

Hai endpoint chỉ đọc cấp dữ liệu cho màn "Khách hàng" của Trang Quản trị. Trước
đây màn này chỉ chạy ở mock mode; chế độ HTTP hiện thông báo "chưa kết nối".

Quyền đọc là `customer.view_masked`. Hai route này khai báo **sau**
`/customers/duplicates` trong cùng router, vì Express khớp theo thứ tự: nếu
`/customers/:id` lên trước thì `duplicates` rơi vào nó và trả 422.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/customers?q=<tên hoặc 3 số cuối>&guestGroup=<nhóm>` | Tối đa 60 hồ sơ `ACTIVE` của tổ chức, mới ghé trước. `q` rỗng trả danh sách gần nhất; ba chữ số khớp `phone_last3`; còn lại khớp `LOCATE` trên `name_search` (đã bỏ dấu, chữ thường). Mỗi dòng: `{id,displayName,phoneLast3,phoneMasked,visitCount,lastVisitAt}`. `q` dài quá 120 ký tự hoặc gửi nhiều lần → 422. `guestGroup` (tuỳ chọn) là `local`, `russian`, `european` hoặc `asian`; giá trị khác → 422. Khi có nó, trả khách có ít nhất một lượt ghé (không tính `ENTRY_ERROR`) có người của nhóm đó, tối đa 500; lượt chưa phân loại không khớp nhóm nào. Người có `report.read` nhận thêm `totalSpentVnd`. |
| GET | `/customers/:id` | Hồ sơ một khách, hoặc 404 `CUSTOMER_NOT_FOUND`. Gồm các trường của danh sách cộng `{version,notes,createdAt,visits30d,visits90d,averageParty,visitsByMonth,visits,bookings}`. `visitsByMonth` luôn đúng 6 tháng gần nhất, kể cả tháng bằng 0. `visits` và `bookings` là 25 bản ghi mới nhất. Mỗi lượt có `orderedItems:[{name,variantName,quantity}]`: tên lúc gửi đơn, đã gộp các lần gọi lại và trừ phần huỷ. Người có `report.read` nhận thêm `{totalSpentVnd,paidVisitCount,averageSpentVnd}`. |

`totalSpentVnd` là tổng `bill_payments` đã thu (`CAPTURED`) của các lượt khách ghé trong quán, tức số khách thật sự trả: gồm VAT và làm tròn nghìn. Bill chưa thu không tính. Chưa thu bill nào thì là `null`, không phải 0. `averageSpentVnd` chia cho `paidVisitCount`, số lượt có tiền đã thu. Người không có `report.read` (Lễ tân, Thu ngân) không nhận các trường tiền.

Số liệu tổng hợp (`visitCount`, `visits30d`, `visits90d`, `averageParty`,
`visitsByMonth`) tính theo tổ chức và **bỏ** lượt `end_reason = 'ENTRY_ERROR'`:
lễ tân đã khai đó là lượt không tồn tại. Danh sách `visits` thì vẫn hiện lượt
nhập sai, để Admin thấy vì sao số liệu khác sổ bàn, và chỉ gồm lượt ở venue của
phiên đang đăng nhập vì bàn và booking là venue-scope. Hồ sơ `MERGED` /
`ANONYMIZED` không nằm trong kết quả tìm kiếm.

`bookings` trả ở dạng thô giống mọi endpoint booking khác (`tableCodes`), web
map sang `tableIds` bằng danh mục bàn. Không response nào chứa số điện thoại đầy
đủ: chỉ `phone_last3` và `*******<last3>`. `notes` hiện luôn là `null` — bảng
`customers` chưa có cột ghi chú, nên trả `null` thay vì bịa dữ liệu.

## Tra cứu khách hàng của Lễ tân (NA-52 · `/letan`)

Hai endpoint chỉ đọc trích một phần chức năng Khách hàng của Admin sang cho Lễ
tân: tra thông tin và lịch sử đặt bàn / đến quán của khách ở **mọi ngày trước
đó**, không giới hạn ngày kinh doanh hiện tại. Giao diện là việc của NA-53;
NA-52 chỉ có backend.

Khác danh bạ Admin ở trên theo ba điểm: trả **số điện thoại đầy đủ**, không có
tham số ngày, và response bị giới hạn bằng allowlist.

### Ba chốt phân quyền, cả ba ở backend

1. `requireAuthentication` — phải có phiên hợp lệ (không có → 401).
2. Cổng đăng nhập phải là `receptionist` (`/letan`) hoặc `admin` (SuperAdmin và
   Admin). Cổng nằm trong `auth_sessions.portal` do server ghi lúc đăng nhập.
3. Permission `customer.directory.lookup` — mã riêng của NA-52, migration
   `0051_receptionist_customer_lookup.sql` chỉ cấp cho `OWNER`, `ADMIN`,
   `RECEPTIONIST`. Admin Read-Only vẫn giữ (quyền thuần đọc).

Thu ngân, Phục vụ, CSKH và Pha chế nhận **403 `PERMISSION_DENIED`**. Lễ tân cố ý
**không** được cấp `customer.phone.reveal`: mã đó mở số ở booking `phone:reveal`,
đơn chờ và lượt ghé, và theo BD-07 / R-25 chỉ OWNER / ADMIN giữ. Sơ đồ bàn và các
màn khác không đổi — vẫn `customer.view_masked`, vẫn chỉ 3 số cuối.

### Bảng endpoint

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/api/v1/le-tan/khach-hang?q=<tên hoặc số>&sdt=<số>&page=<trang>` | Trả `{page,pageSize,total,hasMore,items[]}`, `pageSize` cố định 20. Mỗi `item`: `{id,name,phoneNumber,visitCount,lastReservationAt,lastVisitAt}`. `sdt` (21/12/2026) là ô số điện thoại riêng: 3 số cuối hoặc đủ 10 số, kết hợp VÀ với `q`; sai dạng → 422. Cần ít nhất một trong `q`, `sdt`, `ngay`. Với `q`: 3 chữ số → `phone_last3`; 10 số bắt đầu bằng `0` → HMAC của số đầy đủ; còn lại → `LIKE` trên `name_search` (bỏ dấu, chữ thường, khớp giữa tên). `q` rỗng, `q` dạng số dở dang, tên dưới 2 ký tự, `q` quá 120 ký tự, `page` không phải số nguyên 1..500 → 422. |
| GET | `/api/v1/le-tan/khach-hang/goi-y?q=<tên hoặc số>` | 24/12/2026: gợi ý khách cũ của quán đang đăng nhập trong form đặt bàn. Trả `{items[]}`, tối đa 6; mỗi `item`: `{id,name,phoneLast3,visitCount,lastVisitAt,isShareholder}`. Cùng luật `q` và lỗi 422 với tra cứu. Không có số đầy đủ, không ghi nhật ký. |
| POST | `/api/v1/le-tan/khach-hang/:id/dien-form` | 24/12/2026: khách vừa chạm trong gợi ý. Cần CSRF và thêm quyền `customer.phone.reveal`. Trả `{customer:{id,name,phoneNumber}}`, `no-store`; ghi `CUSTOMER_PHONE_REVEAL` với `surface: BOOKING_FORM_FILL` trước khi trả. Khách của quán khác → 404 `CUSTOMER_NOT_FOUND`. |
| GET | `/api/v1/le-tan/chua-gan-khach?ngay=<YYYY-MM-DD>&q=<tên>` | 27/12/2026: booking và lượt chưa gắn khách, gồm lượt đã đóng. Cần ít nhất một điều kiện, `q` dài 2–120 ký tự, sai → 422. Trả `{items[]}`, lượt có tên lên trước; mỗi `item`: `{kind,id,version,guestName,partySize,guestMix,businessDate,at,status,tableCodes[]}`, `status` là `BOOKED`, `SEATED` hoặc `CLOSED`. Không có SĐT. |
| GET | `/api/v1/le-tan/khach-hang/:id/lich-su` | Trả `{customer,history[]}`, hoặc 404 `CUSTOMER_NOT_FOUND`. `customer` cùng hình dạng với `item` ở trên. Mỗi dòng `history`: `{kind,id,businessDate,occurredAt,tables[]}` với `kind` là `RESERVATION` hoặc `VISIT` và `tables[]` gồm `{id,code}`. Tối đa 200 dòng mỗi loại, mới nhất trước. |

### Lượt ĐẶT và lượt ĐẾN là hai nguồn dữ liệu khác nhau

`kind: 'RESERVATION'` đọc từ `reservations` (`expected_at`, bàn từ hold);
`kind: 'VISIT'` đọc từ `visits` (`started_at`, bàn từ `table_allocations` kind
`USAGE`, kể cả allocation đã trả lại vì đây là lịch sử chứ không phải trạng thái
hiện tại). Một booking **chưa check-in không bao giờ** sinh ra dòng `VISIT`.
`businessDate` luôn đọc từ cột `business_date` đã lưu, không tính lại từ giờ.
`visitCount` và `lastVisitAt` **bỏ** lượt `end_reason = 'ENTRY_ERROR'`.

Số lượt đếm theo tổ chức (câu hỏi của Lễ tân là "khách này đã tới bao nhiêu
lần"); lịch sử chi tiết lọc theo venue của phiên vì bàn là venue-scope. Hồ sơ
`MERGED` / `ANONYMIZED` nằm ngoài cả hai endpoint.

### Allowlist response

Response chỉ được chứa ba nhóm: **tên khách**, **SĐT đầy đủ**, **lịch sử ngày
giờ đặt / đến kèm bàn**. Không phân hạng khách, không doanh thu, không ghi chú
CRM, không số liệu phân tích, không cả `version` hay `phoneMasked`.
`na52-letan-customer-lookup.mysql.test.ts` so sánh **tập khoá** của mọi object
trong response với bốn hằng allowlist, nên một trường thêm vào sau này sẽ làm
test đỏ ngay cả khi tên trường chưa ai nghĩ ra.

### Audit log, fail closed

Mỗi lần một response chứa SĐT đầy đủ của một khách, backend ghi **đúng một**
dòng `operation_log`: `action = 'CUSTOMER_PHONE_REVEAL'`,
`entity_type = 'customer'`, `entity_id` = khách được xem (`customer_id`),
`actor_user_id` = người xem (`account_id`), `occurred_at` = `created_at`,
`reason_code = 'CUSTOMER_LOOKUP'`. Không bảng mới: ba cột yêu cầu đã có.

Ghi diễn ra **trong cùng transaction và trước khi số được giải mã**. Nếu ghi
audit thất bại thì cả request rollback và endpoint trả lỗi — không bao giờ trả
số mà thiếu nhật ký. Một khách không có số (`phone_ciphertext IS NULL`) không
sinh dòng audit nào, vì không có gì được tiết lộ.

## Waiter menu catalog (Module 2)

Catalog chỉ đọc nằm ở `GET /api/v1/waiter/menu?visitId=<id>` và
`GET /api/v1/waiter/menu/items/:itemId?visitId=<id>`. Cả hai yêu cầu session
hợp lệ và `order.read`; venue luôn lấy từ session. Chi tiết schema, nguồn Excel,
mapping và các dòng cần xác minh nằm trong `docs/menu-catalog-import.md`.

## Waiter ordering — cart and submitted orders (Module 3)

Requires migration `0036_sales_orders.sql`. Three endpoints, all under `/api/v1/waiter`, venue always taken from the
session:

| Method | Path                        | Permission     | Request / response                                                        |
| ------ | --------------------------- | -------------- | ------------------------------------------------------------------------- |
| POST   | `/waiter/orders`            | `order.create` | `{visitId,idempotencyKey,lines:[{variantId,priceId,priceVersion,quantity,note?}]}` → `201 {order}` |
| GET    | `/waiter/visits/:id/orders` | `order.read`   | `{visitId,tableCodes,orderCount,totalAmountVnd,orders[]}`, newest order first |
| GET    | `/waiter/orders/:id`        | `order.read`   | `{order}` with `lines[]` and `tickets[]`                                  |

POST additionally requires Origin/CSRF protection. `order.create` is held by WAITER, CASHIER, ADMIN (WRITE) and OWNER;
RECEPTIONIST has neither `order.create` nor `order.read` and receives 403 on all three.

### What the client may send, and what it may not

Exactly seven fields: `visitId`, `variantId`, `priceId`, `priceVersion`, `quantity`, `note` and `idempotencyKey`. The
amount, item name, unit name and preparation station are **never** read from the request — the server reads them from
the catalog and copies them into the order line. A bill assembled from client-supplied figures is a bill anyone with
DevTools can rewrite. Extra fields in the body are ignored, not trusted.

Shape validation is in the route (`INVALID_VISIT_ID`, `INVALID_VARIANT_ID`, `INVALID_PRICE_ID`,
`INVALID_PRICE_VERSION`, `INVALID_QUANTITY`, `INVALID_LINE_NOTE`, `ORDER_LINES_REQUIRED`, `ORDER_TOO_MANY_LINES`,
`ORDER_DUPLICATE_LINE`); limits are 50 lines per order, quantity 1-99 and note <= 200 characters. Every business rule
lives in the repository, inside the transaction that holds the `visits` row lock - checking it in the route means
checking data that is already stale by the next statement.

### One variant, several lines

The same `variantId` may appear on several lines of one order **when the notes differ**. "Two Macallan, one without
ice" is two lines, and the bar has to receive both; forcing one line per variant would merge two customizations and
lose one of the two messages on the way to the counter. There is deliberately no unique key on
`(order_id, menu_item_variant_id)` - line identity is `(order_id, line_no)`.

What *is* rejected is an exactly duplicated pair: same variant and same note, which the cart should already have merged
into one line with a larger quantity (`400 ORDER_DUPLICATE_LINE`). Notes are compared after normalization - trimmed,
inner whitespace collapsed, accents stripped, lowercased (`normalizeSearchText`, the same helper the rest of the system
uses) - so "It  Da" and "it da" are one customization. The **stored** note is what the waiter typed; normalization is
only for comparison. The cart merges on exactly this key (`cart-model.ts` -> `customizationKey`), so a real client
never sends a pair the server considers duplicate.

### Re-checked on the server, in one transaction

1. The visit exists in the session's venue (`404 VISIT_NOT_FOUND`), is not ended (`409 VISIT_CLOSED`), is not marked
   paid (`409 VISIT_NOT_ORDERABLE`), and still holds an open `USAGE` allocation (`409 VISIT_NOT_SEATED`).
2. Each variant passes the **same** catalog predicates Module 2 uses to show it — item active and `VERIFIED`, variant
   active and sellable, availability not `DISCONTINUED`, a current price row. Both predicates live in
   `api/src/modules/menu/menu-catalog-sql.ts` so the screen and the order path cannot drift apart.
3. `priceId` and `priceVersion` must still be the current price.

Failures are collected across the whole cart, not reported one at a time: a waiter standing next to the table needs to
hear about all three sold-out items in one answer.

- `409 MENU_ITEM_UNAVAILABLE` - something cannot be sold. `details.variants[{variantId,itemName,
  variantDisplayName,reason}]`, where `reason` is `TEMPORARILY_UNAVAILABLE`, `NOT_SELLABLE` or `NOT_IN_CATALOG`. A
  variant belonging to another venue is `NOT_IN_CATALOG` and its name never appears in the response.
- `409 MENU_PRICE_CHANGED` - a price moved. `details.changes[{variantId,itemName,variantDisplayName,submittedPriceId,
  submittedPriceVersion,currentPriceId,currentPriceVersion,currentAmountVnd}]`. The server **does not** reprice and
  **does not** create the order: the guest was quoted a number and has to hear the new one before anything is sent.
- `409 ORDER_LINES_REJECTED` - **both** at once.

`details` always carries both arrays, whichever code came back; an empty array means that kind of problem is absent.
The three codes exist because the screen reacts differently (sold out -> drop from the cart; price changed -> ask the
guest), but one submission reports everything it found. Reporting sold-out items first and price changes only on the
next attempt made the waiter press send twice, next to the table, to learn the whole story. Findings are grouped by
`variantId`, so two lines of the same variant with different notes produce one entry: a variant has one current price
and one availability.

Any of these rolls back the whole order. A partially sent order means the bar makes three drinks while the waiter
believes they sent five.

### Money limits

Money crosses JSON as a `number`, and JavaScript is exact only up to 9.007e15, while `BIGINT UNSIGNED` holds 1.8e19. A
value above the safe range is stored, read back, and silently rounded: the screen shows one total and the bill prints
another, with no error anywhere. So three caps multiply to something still exact:

| Cap | Value | Enforced by |
| --- | ---: | --- |
| lines per order | 50 | route, `ck_sales_orders_counts` |
| quantity per line | 99 | route, `ck_sales_order_lines_quantity` |
| unit price | 1,000,000,000 VND | repository, `ck_sales_order_lines_price` |
| order total | 4,950,000,000,000 VND | repository, `ck_sales_orders_total` |

A catalog price above the unit cap (or one that does not read back as a positive safe integer) is refused with
`409 MENU_PRICE_OUT_OF_RANGE` and `details.variantId`, instead of being copied into an order line; the menu screen also
refuses to put such a variant into the cart. A total that would exceed the cap is `409 ORDER_TOTAL_OUT_OF_RANGE`. Every
amount read back out of the database goes through one guard that throws `500 ORDER_AMOUNT_UNREADABLE` rather than
returning a rounded figure - a screen showing an error gets a phone call, a wrong total does not.

### Price snapshot

`sales_order_lines` stores `item_code`, `item_name`, `variant_display_name`, `unit_code`, `preparation_station`,
`unit_price_vnd`, `price_id`, `price_version` and the line's `note`, plus the catalog ids for stock and reporting. `line_total_vnd` is a
stored generated column, not a number the application writes. Nothing in the codebase updates this table: editing a
submitted order (cancelling an item, changing a quantity) belongs to the next module and will be a new record, not an
overwrite. Repricing a variant after the order is sent leaves the order's totals byte-identical.

### Orders belong to the visit, tickets to the station

One click on "Gửi đơn" creates one order; a visit accumulates many, numbered by `visit_sequence` (unique per visit,
assigned under the visit row lock, so two simultaneous clicks cannot both take number 2). Orders reference `visit_id`,
never `table_id` — a merged cluster of four tables is one visit, and a table-scoped order would point at a table the
party no longer occupies after a move. Moving or merging tables mid-evening leaves every order attached to the visit.

`preparation_tickets` holds one row per (order, station), derived from the `preparation_station` copied into each line.
An order with drinks and food produces two tickets; drinks only produces one. Status is `QUEUED`; preparation state,
printing and cancellation are the next module.

### One click, one order

`idempotencyKey` is required (`400 INVALID_IDEMPOTENCY_KEY` when missing or malformed) and reuses the FX-04 machinery
on `idempotency_keys`: `requireBodyIdempotencyKey` lifts it out of the body into the header that `idempotent()` reads,
so there is one anti-duplication mechanism rather than two. The order, its lines, its tickets, the audit row and the
`idempotency_keys` row commit together.

- Same key, same body → the original `201` is replayed with `Idempotent-Replayed: true`. No second order.
- Same key, different body → `422 IDEMPOTENCY_KEY_REUSED`. The web client regenerates the key whenever the cart
  changes, so a resubmission after an edit is a new request rather than a reused key.
- Two concurrent clicks with the same key → the second waits on the unique-key INSERT and then either replays the
  first response or answers `409 IDEMPOTENCY_IN_PROGRESS`. Exactly one order row exists either way.
- A business failure (sold out, price changed) rolls the key row back too, so fixing the cart and pressing send again
  works instead of being rejected as a reuse.

### Audit

Every order writes one `operation_log` row: `SALES_ORDER_CREATED`, `entity_type = 'sales_order'`, the ordering user,
their membership, their auth session and the idempotency key. `changes` carries `visitId`, `visitSequence`,
`lineCount`, `itemCount`, `totalAmountVnd`, `stations` and, per line, `itemCode`, `variantId`, `unitCode`, `station`,
`quantity`, `unitPriceVnd`, `priceId`, `priceVersion` and `hasNote` — **a boolean, never the note text**. Item notes
are a free-text field a waiter types into and have carried a guest name and phone number before now; the audit screen
is not where that should surface. The note still reaches the bar: it lives on the order line.

`SALES_ORDER_CREATED` has a Vietnamese label but no filter group. The 15/11 minutes name exactly seven groups and
"Giảm giá / hủy món" means something else; the row reads under "Tất cả" rather than being filed under a group that
misnames it. Each order also advances `venues.change_seq` once, for the realtime cursor.

### Bill request ("báo tính tiền", 26/12/2026)

Requires migration `0103_visit_bill_request.sql`. A waiter tells the cashier that a party wants to pay; nothing is
invoiced and no money moves.

| Method | Path | Permission | Response |
| --- | --- | --- | --- |
| PUT | `/waiter/visits/:visitId/bill-request` | `order.create` | `{billRequested: true, changed}` |
| DELETE | `/waiter/visits/:visitId/bill-request` | `order.create` | `{billRequested: false}` |

Both require Origin/CSRF protection and take no body. PUT is refused with `404 VISIT_NOT_FOUND`, `409 VISIT_CLOSED`,
`409 VISIT_ALREADY_PAID`, `409 VISIT_HAS_NO_ITEMS` (nothing with `net_quantity > 0`) or `409 BOTTLE_MINIMUM_NOT_MET`
(same `details` as the provisional bill: on an event day, a waiver has to be written first).

- The first request wins: pressing again, on any device, keeps the original person and time, because the cashier serves
  the longest-waiting table first. `changed: false` says someone had already asked, so that device offers no undo. Anyone who may order for the table may also withdraw someone else's request, and
  withdrawing one that is not there is a silent no-op.
- It belongs to the visit, so moving or merging tables keeps it. It disappears when the visit is paid.
- A new order clears it in the same transaction, because the party is staying. `POST /waiter/orders` then answers
  `order.billRequestCleared: true` so the waiter's device can say so; a rejected order leaves the request untouched.
- `GET /tables/service` carries `billRequest: {requestedAt, byName} | null` on every table and Social group. `byName`
  is the employee. It is deliberately **not** a `waiterPhase` value: devices still running an older web build have no
  colour for an unknown phase.

### Leader approval (đợt 4, 29/12/2026)

Requires migration `0107_leader_orders.sql`. Per venue, off by default; with the switch off every endpoint behaves as
described elsewhere in this file. `PUT /settings/leader-orders {enabled}` (settings permission) is refused with
`409 LEADER_ZONES_INCOMPLETE` while a zone has no leader today and with
`409 PENDING_ORDERS_OPEN` while an order is still waiting.

With the switch on, `POST /waiter/orders` must carry `acceptsPending: true` (otherwise `409 APP_UPDATE_REQUIRED`, nothing
is written). It answers `201 {order}` when the order goes straight through (the zone's leader, a manager, or a standing
Social group) and `202 {pendingOrder, billRequestCleared}` when it waits. A waiting order is in no bill, ticket, stock
figure or report. Approval runs the normal order code in the same transaction.

| Method | Path | Who | Response |
| --- | --- | --- | --- |
| GET | `/waiter/pending-orders?scope=mine\|zone` or `?visitId=` | `order.read` | `{pendingOrders}`, WAITING only |
| POST | `/waiter/pending-orders/:id/approve` | leader of the zone or today's cover | `{pendingOrder, order}` |
| POST | `/waiter/pending-orders/:id/cancel` | same | `{pendingOrder}` |
| POST | `/waiter/pending-orders/:id/withdraw` | the person who sent it | `{pendingOrder}` |
| GET, POST, PUT | `/service-teams`, `/service-teams/:id`, `/service-teams/weeks/:weekStart`, `/service-teams/covers/:businessDate/:zoneCode` | `service_team.manage` | the whole schedule |
| GET | `/service-teams/mine` | `order.read` | `{zones, isManager, membershipId, people}` |
| PUT | `/service-teams/tables/:tableId/assignee` | leader of the zone or manager | 204 |

- Approve takes `{expectedVersion, lines: [{lineNo, quantity, reason?}], confirmedPrices?, idempotencyKey}`. Quantities may
  only go down (`PENDING_LINE_INCREASED`), and a reduced line needs a reason (`DROP_REASON_REQUIRED`).
- Whoever decides second gets `409 PENDING_ORDER_DECIDED`. Someone who does not hold the zone gets `403 NOT_ZONE_LEADER`,
  managers included: a manager assigns someone to the zone for the day. Only WAITER and BAR accounts that can still read
  orders may lead, cover or be in a team (`SERVICE_PERSON_NOT_FOUND`), because nobody else can open the queue.
- Closing a bill, capturing, confirming a transfer or collecting a group with orders still waiting answers
  `409 PENDING_ORDERS_WAITING` with the items in `details.tables`; repeat with `acknowledgePendingOrders: true`.
  Orders still waiting when the visit ends, or at 05:00, become `EXPIRED`. On a table kept past 05:00 because it still
  owes money, orders sent after 05:00 keep waiting.
- While a return is undecided on a line of the bill, capturing, confirming and group collecting answer
  `409 ORDER_CANCELLATION_PENDING`, like closing the bill does. With the switch off only closing is refused, as before.
- `GET /tables/service` adds `pendingOrderCount`, `oldestPendingAt` and `assignee`.
- Lock order: `visits`, `pending_orders`, `sales_orders`, lines, tickets, `venues`.

**Returns before payment.** While the switch is on, both cancellation endpoints and both decide endpoints take
`returnKind`: `NOT_MADE` and `UNOPENED` take the item off the bill, `MADE` keeps it on the bill, `VENUE_FAULT` (managers)
takes it off and records waste. `NOT_MADE` on a ticket the station has accepted needs `confirmMismatch: true`
(`409 RETURN_KIND_MISMATCH`). A waiter's request carries no kind and waits for the leader. The rules live in
`api/src/modules/orders/order-returns.ts`.

`GET /reports/reconciliation` adds `selfApproved`, the day's orders nobody else approved.

### In phiếu Bar/Bếp (đợt 4, 30/12/2026)

Cần migration `0111_print_agents.sql`. Quán chưa khai máy in thì không có gì đổi. Màn Bar/Bếp không bao giờ phụ thuộc máy in.

Chương trình in ở quán (`print-agent/`) gọi bằng `Authorization: Bearer <mã>`, không cookie, không `Origin`:

- `POST /print-agent/claim {stations?, limit?}` → `{jobs: PrintJob[]}`, tối đa 5, cũ nhất trước. Mỗi việc giữ 60 giây; quá hạn mà không
  báo thì lần hỏi sau nhận lại với `reprint: true`. Chỉ lấy phiếu tạo sau `station_printers.enabled_at` và chưa quá 2 giờ, trừ
  khi có người bấm In lại. Phiếu đã `READY` hoặc `COLLECTED` trước khi kịp in thì bỏ qua. `revised: true`: số lượng đã đổi sau khi
  giấy ra, tờ này thay tờ cũ. Nội dung đọc tại lúc nhận: số món còn hiệu lực, không có tên khách, số điện thoại hay giá.
- `POST /print-agent/jobs/:id/result {leaseId, ok, errorCode?}` → `{accepted}`. `leaseId` cũ thì `accepted: false` và không đổi gì.
  Hỏng thì thử lại sau 5, 15, 60 giây, lần thứ tư là `FAILED`.
- Mã sai, đã thu hồi hoặc thiếu: 401. Cùng một mã sai 5 lần, hoặc 20 mã sai khác nhau từ một địa chỉ, trong 15 phút: 429.

Bỏ một món đã in thì có thêm đúng một phiếu `CANCEL`; bỏ trước khi in thì phiếu món tự trừ. Quán không dùng leader mà sửa số
lượng sau khi in thì cả phiếu in lại.

Trang Cấu hình, quyền `venue.settings.manage`: `GET`/`PUT /settings/printers`, `POST /settings/printers/:station/test`,
`POST /settings/print-agents {name}` → `{agent, token}` (mã chỉ trả một lần), `DELETE /settings/print-agents/:id`.

`POST /preparation/:station/tickets/:id/complete {expectedVersion}` chuyển thẳng phiếu tới `READY`, ghi đủ các mốc trung gian;
phiếu đã xong thì trả 200 và không ghi thêm. `GET /preparation/:station/tickets` có thêm `printing.configured` và `printStatus` của từng phiếu: `NOT_PRINTED`, `PRINTED`, `FAILED`.

## Waiter order tracking and adjustment (Module 5)

Requires migration `0040_order_adjustment_and_cancellation.sql`. Four endpoints on top of Module 3's order list:

| Method | Path | Permission | Request / response |
| --- | --- | --- | --- |
| GET | `/waiter/visits/:id/orders` | `order.read` | Module 3's list, now with per-line Module 5 fields |
| PATCH | `/waiter/orders/:orderId/lines/:lineNo` | `order.line.adjust` | `{expectedLineVersion,quantity,reason?,idempotencyKey}` → `{order}` |
| POST | `/waiter/orders/:orderId/lines/:lineNo/cancellations` | `order.cancel.request` | `{expectedLineVersion,quantity,reason,acknowledgeWaste?,idempotencyKey}` → `201 {cancellation}` |
| GET | `/orders/cancellations?status=&limit=` | `order.cancel.approve` | `{status,pendingCount,entries[]}` |
| POST | `/orders/cancellations/:id/approve` \| `/reject` | `order.cancel.approve` | `{expectedVersion,note?,idempotencyKey}` → `{cancellationId,status,version,order}` |

Writes require Origin/CSRF protection and a body `idempotencyKey`, same machinery as Module 3. **No route names a role.**
Granting a new level of staff the right to approve is an INSERT into `role_permissions`, not a code change.

New permissions, and who holds them:

| Permission | WAITER | CASHIER | ADMIN / OWNER |
| --- | --- | --- | --- |
| `order.line.adjust` | yes | yes | yes |
| `order.cancel.request` | yes | yes | yes |
| `order.cancel.approve` | **no** | yes | yes |
| `order.cancel.ready` | **no** | **no** | yes |

A waiter who can approve their own cancellation turns "needs approval" into one extra tap, so WAITER does not get it.
Writing off a drink that was already poured is a manager's call, so `order.cancel.ready` stops at ADMIN/OWNER.

#### Finished items need an approver (Q35, 25/12/2026)

Per-venue switch, **off by default**: `PUT /settings/order-cancellation` `{ "readyNeedsApproval": boolean }` (`venue.settings.manage`),
returned as `orderCancellation` in `GET /settings`. While it is on:

- An approver of finished items holds **both** `order.cancel.approve` and `order.cancel.ready`: OWNER and ADMIN with write access by
  default. Anyone else can be ticked on the Accounts page. CASHIER has only the first one, so it is not an approver.
- A `direct: true` cancellation that wastes anything (ticket `READY`/`COLLECTED`, or units already done) by a non-approver stays
  `PENDING`. The item is still charged until someone decides. Approvers, and unfinished items, are applied at once as before.
- Whole-order cancellation splits in two: unfinished lines are cancelled at once, lines with waste wait as one group. The response
  carries `pendingQuantity`.
- Permission is re-checked with the waste computed at decision time, because an item can become ready while the request waits.
- A request whose item was paid, or whose visit closed, cannot be approved; it can be rejected. The queue reports it as
  `blockedReason: "PAID" | "VISIT_CLOSED"`, next to `decidableCount` and `canDecideReadyWaste`.

#### Bottle minimum on event days (Q27, 25/12/2026)

There is no service charge or surcharge. On a declared event day a walk-in or booked visit has to order a minimum number of bottles.
A venue that declares no day behaves exactly as before, so declaring a day is the per-venue switch.

- `GET /bottle-events`: days from the current business date on, for any signed-in user of the venue (reception shows a reminder).
- `POST /bottle-events`, `PUT /bottle-events/:id` (`version`), `DELETE /bottle-events/:id?version=`: `venue.settings.manage`.
  Body `{ businessDate, name, minBottles, categoryCodes }`. One event per business date; past dates are read-only.
- `GET /bottle-events/visits` (`order.read`): open, unpaid visits of an event day with `requiredBottles`, `orderedBottles`, `short`, `waived`.
- `GET /waiter/visits/:visitId/bill` answers 409 `BOTTLE_MINIMUM_NOT_MET` (same fields in `details`) while a visit is short.
- `POST /bottle-events/visits/:visitId/waivers` `{ reason, idempotencyKey }` (`order.read`) lets it through. A waiver stops counting when
  the visit has fewer bottles than when it was written, or the minimum was raised. Admins read them at `GET /bottle-events/waivers`.

Counting: per visit, so merged tables share one minimum; by the visit's own business date (05:00 cut-off); net quantity of `BOTTLE`
variants in the chosen categories or their children. Standing Social guests are not covered until they get a real table.
Nothing is ever added to a bill. `POST /bills` does not check the minimum; the waiter screens do.

### Per-line state the screen reads

Each line now carries `lineVersion`, `cancelledQuantity`, `netQuantity`, `netTotalVnd`, `preparationStatus`,
`canAdjustQuantity` and `pendingCancellation`. An order summary carries `cancelledItemCount`, `cancelledAmountVnd` and
`netAmountVnd`; the list view carries the same three for the whole visit.

`preparationStatus` is the status of **the station ticket that carries the line**, because Module 4 accepts a ticket
(one per station per order), not a line. Claiming "this line is ACCEPTED" when only the ticket was accepted would be a
promise the data cannot keep.

#### `lastRejection` (L5)

A line also carries `lastRejection`: `{ cancellationId, quantity, reason, rejectedByUserId, rejectedByDisplayName,
rejectedAt, decisionNote }`, or `null`. `decisionNote` is nullable — an approver is not required to explain. The other
fields are not: `ck_sales_order_cancellations_decision` (migration 0040) forces every non-`PENDING` row to carry a
decider and a timestamp.

Before this, the detail endpoint joined only `PENDING` cancellations, so a rejection left no trace at all on the waiter
screen: the request simply vanished and the waiter usually asked again. The field is the **current state**, not the
history:

| Line history (oldest → newest) | `pendingCancellation` | `lastRejection` |
| --- | --- | --- |
| nothing | `null` | `null` |
| REJECTED | `null` | that rejection |
| REJECTED, REJECTED | `null` | the **newer** rejection |
| REJECTED, then a new PENDING | the pending one | `null` |
| REJECTED, then APPROVED | `null` | `null` |

The join takes the line's newest cancellation (`MAX(id)`) and keeps it only if its status is `REJECTED`, which is what
makes the last two rows `null` and also guarantees one row per line — a line with several cancellations is never
duplicated in `lines`. Nothing is deleted: the full history stays in `sales_order_cancellations` and
`sales_order_line_changes`. Both the pending and the rejection join are scoped by `venue_id`, so an approver's name
never crosses a venue boundary.

### Preparation ticket lines (L2)

`GET /api/v1/preparation/:station/tickets` and `.../history` return, per line, `quantity`, `cancelledQuantity` and
`originalQuantity`.

`quantity` is what the station still has to make — `originalQuantity - cancelledQuantity`, read from the
`net_quantity` generated column of migration 0040 — **not** the quantity the guest ordered. It was the ordered quantity
before, so after a cashier approved the cancellation of one of two trays, the kitchen ticket still said "2×" and two
trays got made while the guest paid for one.

It is never negative, and `0` means the line was cancelled in full. Such a line is still returned rather than filtered
out: "no line" and "a line nobody has to make" look identical on screen, and the first one reads like a ticket that
lost an item. The screen renders `0` struck through and dimmed with "Đã hủy toàn bộ, không làm"; a partial cancellation
reads "Đã hủy n, chỉ làm m". Unit and note are kept in every case.

Ticket statistics are untouched by this: `preparation_tickets.item_count` stays the count at submit time and the
cancelled part lives in `cancelled_item_count`.

A decision on a cancellation bumps `venues.change_seq`, which is both the queue snapshot's `changeCursor` and the
trigger behind the `floor-changed` SSE event the queue screen listens to, so Bar/Kitchen refresh within seconds without
anyone pressing reload.

### Changing a quantity

Allowed only while all three hold: the station ticket is still `SUBMITTED`, the line has no approved cancellation, and
no request is pending. Outside that window the only road is a cancellation request with an approver on it.

- `409 ORDER_LINE_VERSION_CONFLICT` — another device changed the line; the response carries `currentVersion`.
- `409 ORDER_LINE_ALREADY_ACCEPTED` — the station took the ticket; carries `station` and `ticketStatus`.
- `409 ORDER_LINE_CANCELLATION_PENDING` — a decision is outstanding on that line.
- `409 ORDER_LINE_PARTIALLY_CANCELLED` — part of the line is already cancelled; order more with a new order instead.

The write updates the line, the order's `item_count`/`total_amount_vnd`, the station ticket's `item_count`, a row in
`sales_order_line_changes` and an audit row — all in one transaction. The ticket's `version` is bumped too, so a
station about to accept a changed count is forced to reload rather than accept a stale number. A no-op (same quantity)
changes nothing and writes no history: a "3 → 3" line only dilutes the log.

### Cancelling an item

An item on an unpaid invoice can be cancelled: that invoice then has `needsRecalculation: true` and refuses payment until
`POST /bills/:billId/recalculate`. Once the invoice is paid, cancelling answers `409 ORDER_LINE_BILLED`. Changing the
quantity is refused as soon as the item is on any invoice.

`POST .../cancellations` creates a record and cancels nothing. It stores who asked, how many, why, and what state the
item was in at that moment (`ticket_status_at_request`) — the approver needs to know where the item was when the waiter
pressed, not only when they opened the queue. `reason` is required (`400 CANCEL_REASON_REQUIRED`). One pending request
per line, enforced by a unique key (`409 ORDER_CANCELLATION_PENDING`): two requests would be approved twice and cancel
double.

Items already made have a separate policy, and the ordinary road refuses them by default. When the ticket is `READY` or
`COLLECTED` the server derives `policy = 'READY_WASTE'` and requires **both** `order.cancel.ready`
(`403 ORDER_CANCEL_READY_DENIED`) and an explicit `acknowledgeWaste: true` (`409 ORDER_LINE_ALREADY_READY`). The client
never chooses the policy; the ticket state does.

Approval updates the cancellation, the line's `cancelled_quantity`, the order's `cancelled_item_count` /
`cancelled_amount_vnd`, the ticket's `cancelled_item_count`, the line-change history and the audit row in one
transaction. The quantity is re-checked at decision time (`409 ORDER_LINE_QUANTITY_EXCEEDED`) because the line may have
shrunk since the request. The server also recomputes waste from the current preparation progress rather than trusting
the request-time policy: `waste_quantity = min(requested quantity, done_quantity)`. That exact value is persisted; the
already-made part is waste, the remainder is an ordinary cancellation, and remaining progress is reduced by the waste
quantity. A `READY`/`COLLECTED` ticket still means the requested quantity has all been made. Rejection touches nothing
but the request itself and records no waste.

### Preparation line progress

`POST /preparation/:station/tickets/:ticketId/lines/:lineNo/progress` stores the shared `doneQuantity` for one line.
The request carries `doneQuantity`, `expectedVersion` and `idempotencyKey`; the response returns the refreshed ticket.
Only the station transition permission may write it, only `ACCEPTED`/`PREPARING` tickets are editable, and the value
must be an integer from zero through the line's current net `quantity`. Each update has its own optimistic version,
append-only event and venue cursor bump so SSE refreshes other devices without coupling progress to ticket status.

**Nothing deletes an order line.** `total_amount_vnd` stays the total the guest was quoted when ordering; the cancelled
part lives in its own column and `netAmountVnd` is the difference. Subtracting from the total would erase the number the
guest actually heard, and a bill whose line vanished cannot be reconciled with the ticket printed at the station.

### Audit

`SALES_ORDER_LINE_ADJUSTED` (no filter group), plus `SALES_ORDER_CANCELLATION_REQUESTED` / `_APPROVED` / `_REJECTED`,
which fill the `discount` group ("Giảm giá / hủy món") that 0027 reserved and left empty. The approval row carries both
`requestedByUserId` and the deciding actor — two different people on one row is the whole point of approval.

Free text never reaches the audit detail column: `changes` carries `hasReason` / `hasNote` booleans, while the reason
itself lives in `sales_order_cancellations.reason` and the decision note in `sales_order_line_changes.reason`. Item
notes and cancellation reasons are free-text fields staff type into, and they have carried a guest name before.

## Bill và thanh toán (Module 6) — TU-45

Closing a bill is the moment a number stops moving. Everything in this section exists to make that moment
reconstructible afterwards: what the guest was charged, who charged it, and under which arithmetic.

### Money is an integer number of đồng

`bills`, `bill_lines` and `bill_charge_lines` store money as `BIGINT UNSIGNED` — the same type `sales_order_lines`
has used since 0036. The đồng has no subunit, so `DECIMAL(13,0)` would represent the same set of values without
being any more exact. The real hazard is *mixing* the two: `mysql2` returns `DECIMAL` to Node as a string and
`BIGINT` as a number, so one `Number(...)` on one side of an addition is where a đồng disappears. The per-line
price ceiling of 1.000.000.000đ and the bill ceiling of 4.950.000.000.000đ keep every valid total inside the
exact-integer range of JavaScript, because money crosses JSON as a `number`.

### The order of arithmetic

```
subtotal = sum(unit_price_vnd * net_quantity)          -- generated column, never recomputed
vat      = floor((subtotal * vat_rate_bp + 5000) / 10000)
preRound = subtotal + vat
total    = ceil(preRound / 1000) * 1000
rounding = total - preRound                            -- 0..999, stored separately
```

Four decisions are locked into those four lines, and all four were confirmed on 26/11:

- **VAT is charged once, on the subtotal**, half-up to the đồng — not per line and then summed. The two differ:
  two lines of 44.995đ and 45.005đ give 99.000đ this way and 100.000đ the other way, because a 1đ difference in
  VAT is enough to cross a thousand boundary. `visit-bill.ts` already chose this for the provisional bill, and
  changing it would make the provisional and the closed bill two different numbers for the same table.
- **Rounding up to the thousand applies only to the final total** (TN-06, 18/11: 230.560đ to 231.000đ). Rounding
  each line first gives a different answer: three lines of 33.333đ become 113.000đ instead of 110.000đ.
- **The rounding difference is stored on its own** (`rounding_adjustment_vnd`), never folded into VAT.
- **The VAT rate is copied onto the bill**, so a rate change next month does not rewrite last month's paper.

`ck_bills_pre_round`, `ck_bills_total`, `ck_bills_rounding` and `ck_bills_total_thousand` enforce the three
rounding steps in the database. The database cannot check `subtotal` against the sum of the lines — a CHECK does
not read another table — so `bill-close.mysql.test.ts` does.

`bills.pricing_policy_snapshot` carries the arithmetic each bill was computed under, as a fixed key set
(`vatRateBasisPoints`, `vatMode`, `vatBasis`, `roundingMode`, `roundingScope`, `roundingUnitVnd`). The key set is
asserted by test: a free-form JSON column is where somebody eventually stores a guest's phone number "just in case".

### One open bill per visit

`bills.open_visit_slot` is a generated column that is the `visit_id` while the bill is `AWAITING_PAYMENT` and NULL
otherwise, with a UNIQUE key over it. Two devices pressing "Chốt bill" on the same table: the second gets
`ER_DUP_ENTRY`, which the route turns into `409 BILL_ALREADY_OPEN` carrying `billId` — so the screen opens the bill
that was just closed instead of creating a second one. The transaction holds `FOR UPDATE` on the `visits` row first,
which serialises bill closing against order submission; the UNIQUE key is the floor under that, and it holds even
when the application layer is wrong.

`daily_seq` is allocated under a `FOR UPDATE` lock on the `venues` row, because the sequence is shared across every
visit in the venue — a per-visit lock would let two tables both read `MAX(daily_seq)` and both ask for 412.

### A closed bill is immutable

Nothing updates `bill_lines` or `bill_charge_lines`. Amending a closed bill is a new `revision`, not an overwrite,
and the reopen endpoint does not exist yet (it sits too close to voiding a paid bill, which is waiting on HU-43).
The price and item name on a bill line are a *second* snapshot: the order line already copied the price at submit
time, but the order line answers "what did the guest order" while the bill line answers "what does this paper say",
and those two diverge the moment an item is cancelled — `listVisitItems` groups by (variant, note, price) and drops
`net_quantity = 0` rows, so one bill line is usually several order lines.

### Ordering stops when the bill is closed

`lockOrderableVisit` rejects a new order on a visit that has an `AWAITING_PAYMENT` bill with
`409 VISIT_BILL_CLOSED`, carrying `billId` and `reopen: { status: "IN_DEVELOPMENT" }`. Letting the guest order more
would mean the paper just printed is already wrong, and the only way to fix it is to void the bill.

### Bill code

`B{yyMMdd}-{seq:4}` over the **business date**, for example `B261126-0412`. The mockup shows `B0412`, which is enough
to read aloud but repeats every day — and this code goes into the transfer description and from there into the bank
statement, where thirty `B0412` rows are a reconciliation nobody finishes. `shortCode` returns `B0412` for places on
screen that are short of room. A bill closed at 02:00 belongs to the previous business date, because the venue
trades 17:00-05:00.

### Table of endpoints

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/bills/preview?visitId=` | `order.read` | The number that *would* be locked, plus `blockers`. Accepts `?session=` as an alias |
| GET | `/bills?businessDate=` | `order.read` | Screen 1: open visits with filter counts. A merged cluster is one row |
| POST | `/bills` | `payment.collect` | Close the bill. `idempotencyKey` in the body, `expectedTotalVnd` optional |
| GET | `/bills/outstanding` | `payment.collect` | `{totalCount,items[]}`: money the current shift's Screen 1 does not show, i.e. visits of earlier business dates still open (`endedAt: null`) and closed visits still owing. At most 100 items |
| GET | `/bills/:billId` | `order.read` | The closed bill, its lines and its ledger |
| GET | `/bills/session/:visitId` | `order.read` | Every bill of one visit, plus the items not on any bill yet |
| POST | `/bills/:billId/void` | `payment.void` | Huỷ bill đã thu, xem "Đợt 3". Quán chưa bật thì `501 BILL_VOID_NOT_AVAILABLE` |

`GET /bills/session/:visitId` exists because of V12. A cashier facing a table that has already paid one invoice
and is still drinking needs *both* facts at once: which bills are settled, and whether anything is still
un-invoiced. Reading `/bills/:billId` one at a time and stitching the picture in the browser produces a patchwork
whenever another till settles a bill between two of those calls. The response carries the visit context
(`sessionCode`, `code`, `tableCodes`, `groupSymbol`, `guests`, `waiterName`, `openedAt`, `roundCount`), a
`status` of `SERVING` / `AWAITING_PAYMENT` / `PAID` / `CLOSED_UNPAID`, the full `bills[]`, and `unbilledLines[]`
— the items that would go onto the next invoice.

Every bill line carries `orderRound` and `state` (`SERVED` once the station ticket is `COLLECTED`, otherwise
`MAKING`; an item still being made is still charged). Lines are grouped by **(round, variant, note, unit price)**,
not by (variant, note, price): the invoice lays items out by round, so a line that spanned two rounds would have to
pick one round's label and show the other round's quantity under it. Two pours an hour apart are two lines.

`roundCount` means different things in different places on purpose: on a **bill** it is the number of rounds on
*that sheet*, on the session and on the Screen 1 row it is the number of rounds in the whole visit. A bill handed
to a guest has to describe itself.

Screen 1 (`GET /bills?businessDate=`) aggregates per visit, not per bill: `unpaidBillCount` says how many unpaid
invoices the visit is holding, `dueTotalVnd` is everything it still owes (all unpaid bills **plus** the live total
of anything not yet invoiced), and the `BillAmounts` fields describe the *oldest* unpaid bill — the one the cashier
settles first. Without the aggregate a visit with two unpaid bills would appear as two cards for one table, which
is what the mockup forbids.

Since 26/12/2026 each row, and `GET /bills/session/:visitId`, also carries `billRequest: {requestedAt, byName} | null`
and `orderingBy: string | null` (the employee who is taking an order right now). Both are employee names, never guests.

A bill keeps its `tableCodes` after the visit ends. Seating is read from the open `USAGE` allocations, and when
none are open any more it falls back to that visit's released ones; a reprinted receipt saying "Bàn —" is a
receipt nobody can reconcile.

`?session=` is accepted because the work item spelled it that way, but `visitId` is the documented name: in this
repository "session" already means the *login* session (`auth_sessions`, `session-lifecycle.ts`), and one word with
two meanings in one API is how a bug sits still for six months. `session` here is the table session (`visits.id`).

`expectedTotalVnd` is optional but worth sending. A guest ordering one more drink between the moment the waiter
shows the provisional total and the moment the cashier presses Close is an ordinary evening; with the field the
server answers `409 BILL_TOTAL_CHANGED` and the new total, and without it the bill is locked at a number the guest
never agreed to.

Who may close a bill: `payment.collect`, which 0027 grants to OWNER, ADMIN and CASHIER. The waiter can *read* the
preview (`order.read`) because the waiter is the person who shows it to the guest, but cannot close it. Sprint 5
asked for "Phục vụ chốt bill" and the 15/11 permission minutes say otherwise; the NA-44 mockup marks that point as
awaiting the BA. Granting the right to take money is one-directional — revoking it mid-shift from someone already
using it is the part nobody wants — so this week follows the permissions that already exist. Moving to
"waiter closes the bill" later is one `INSERT INTO role_permissions` and one label.

### Errors

| Code | HTTP | When |
|---|---|---|
| `BILL_EMPTY` | 422 | No item with `net_quantity > 0` |
| `BILL_ALREADY_OPEN` | 409 | An `AWAITING_PAYMENT` bill exists; carries `billId`, `billCode`, `totalVnd` |
| `BILL_TOTAL_CHANGED` | 409 | `expectedTotalVnd` no longer matches; carries `actualTotalVnd` |
| `ORDER_CANCELLATION_PENDING` | 409 | A cancellation request is still `PENDING`; carries `pendingCount` |
| `VISIT_ALREADY_PAID` / `VISIT_ALREADY_CLOSED` | 409 | The visit is past charging |
| `VISIT_NOT_SEATED` | 409 | No open `USAGE` allocation |
| `BILL_NOT_FOUND` | 404 | Also for a bill in another venue — a 403 would confirm it exists |
| `BILL_VOID_NOT_AVAILABLE` | 501 | Quán chưa bật `voidPaid` |

A pending cancellation blocks closing. `net_quantity` has not been reduced yet, so closing now charges the guest for
an item that is about to be cancelled — and the only way back is voiding a paid bill, which is the thing HU-43 has
not decided.

### What "Đang phát triển" means on the wire

Features that exist in the NA-44 design but are not built are returned, not hidden: `preview.notAvailable` and
`bill.notAvailable` list `DISCOUNT`, `SERVICE_FEE`, `SURCHARGE`, `SPLIT_BILL`, `SPLIT_PAYMENT`, `E_INVOICE` and
`VOID_PAID_BILL`, each with `status: "IN_DEVELOPMENT"` and a Vietnamese label. The mockup wants those cards *on
screen* in a locked state; a feature that disappears gets re-asked every sprint, a feature labelled
"Đang phát triển" does not.

`bill.paymentMethods` lists all three methods with `CREDIT` (Ghi nợ) at `available: false`,
`status: "IN_DEVELOPMENT"` (CH-05). Payment itself is TU-46; this week the list exists so the method picker can be
built against real data.

`bill_charge_lines.signed_amount_vnd` is signed even though all three current charge types are non-negative:
a discount will be a negative row, and changing a column's type once it holds data is a migration nobody wants on a
Friday evening.

### Privacy

A bill carries items, amounts, table codes, the visit id and the **staff member** who acted. It never carries
`customerId`, `contactName`, `guestName`, `phoneE164`, `phoneLast3`, `honorific` or `reservationId` — at any role,
cashier and admin included. A bill is printed, photographed and sent over Zalo; guest data does not belong on it
regardless of who is holding it. The types in `bill.model.ts` are hand-written rather than `Omit<...>` of a wider
type, so a new identifying field added to the visit projection does not flow here on its own.

Item notes are passed through `redactPhoneNumbersInNote` when they are copied into `bill_lines` **and** when they are
read back, because the printed copy does not travel through the API.

### Audit

`BILL_CLOSED` on `entity_type = 'bill'`, carrying `billCode`, `visitId`, `revision`, counts and every money field.
It does **not** carry `lines[]` or any note: the audit log is readable through `audit.read` and exported to CSV, and
item notes are free text staff type in. Same precedent as `SALES_ORDER_CREATED`.

### Realtime

Closing a bill bumps `venues.change_seq` inside the transaction and publishes `floor-changed` over SSE from
`afterIdempotencyCommit` — after the idempotency transaction is durable. That transaction is held across the route
handler, so publishing directly from the handler would announce a change for data that has not committed, and the
other device would refetch and find nothing.

The visit then reads as `AWAITING_PAYMENT` in the waiter floor projection — a seventh phase, distinct from `PAYMENT`
(money received). The mockup is explicit that the cell stays green with a clock badge: the guest is still sitting
there. The distinguishing signal is text (`chờ TT`), not colour.

### HU-44 v1.1 — what changed, and why the shape above is not the final one

The sections above were written against the 22/11 decisions. HU-44 v1.1 (26/11) reversed several of
them, and the code now follows v1.1. The differences are worth stating because they are the kind that
look like bugs if you only read the older text.

**A visit has many bills (V12).** Guests who order again after the invoice has been handed to them do
not get the old invoice amended: the old bill stays exactly as printed and the new items go onto a
*new* bill of the same visit. The visit returns to "serving" meanwhile. So:

- `uq_bills_one_open_per_visit` is gone (migration 0050). Two unpaid bills on one visit is a normal
  state, not a race to prevent.
- Submitting an order is no longer refused while a bill is unpaid. The 22/11 code answered
  `409 VISIT_BILL_CLOSED`; that check is removed.
- What prevents charging twice is no longer "one bill per visit" but `bill_line_sources`: a row per
  (bill line, order line) with the quantity that line contributed. Building a bill reads only the
  *remaining* quantity — `net_quantity` minus everything already billed on a non-voided bill. Without
  that table the second bill repeats every item of the first, which is a money bug, not a display one.
- `bill_lines.source_order_line_id` is **not** that relation. A bill line is the result of grouping
  several order lines (by variant + note + price), and that column only holds the group's `MIN(id)` as
  a back-reference. `bill_line_sources` is the full relation, and it is also what split-bill (TN-11)
  will need.
- A voided bill releases its items: the subquery filters `status <> 'VOIDED'`, so the items go back
  into the queue of things still to invoice.

**The visit closes on the last bill, not on a bill.** `finalizeBill` marks the bill paid, then closes
the visit only when both are true: no other bill of the visit is `AWAITING_PAYMENT`, and no order line
has quantity left to invoice. Missing the second condition would free a table while the guests are
still eating what they just ordered. When the visit does not close, the response carries
`settlement: null` and the screen says nothing about the table.

**"Chốt bill" is now "Xuất hóa đơn", and the QR is on the invoice.** `POST /bills` generates the
VietQR string at issue time and stores it on `bills` (`qr_payload`, `qr_payload_sha256`,
`qr_transfer_note`, `qr_provider`), because the point of the new flow is that the waiter hands the
guest a piece of paper with a scannable code and the guest walks to the till. In the 22/11 code the QR
was built when the cashier picked the transfer method, which is one room too late.

The QR is **optional on the invoice**. The venue has not supplied its Techcombank account yet (HD-06),
and refusing to issue an invoice without it would take the cash flow down with it — cash needs no bank.
So an invoice without configuration still issues, `bill.qr` is null, and `bill.paymentMethods` marks
`BANK_TRANSFER` unavailable with the reason. A payment attempt on such a bill answers
`409 PAYMENT_QR_NOT_CONFIGURED`.

`bill_payments.qr_payload` stays: the transaction copies the string that was actually on the invoice,
so reconciliation reads what the guest scanned rather than what the current configuration would
produce.

**Asking for the QR twice gives back the same transaction.** `POST /bills/:id/payments` with
`BANK_TRANSFER` on a bill that already has a `PENDING` transfer returns that transaction instead of
`409 PAYMENT_ALREADY_PENDING`. The code on the invoice has not changed, so it is the same payment: a
reload, a dropped connection, or a confirmation call that failed halfway must not leave the bill with
no way to be collected until somebody edits the database. `uq_bill_payments_pending` still guarantees
one waiting QR per bill.

**Switching method cancels the waiting transaction.** TN-08-K6 allows the cashier to move from the QR
screen to cash. Capturing by one method now sets any `PENDING` row of another method to `CANCELLED`
with `failure_code = 'METHOD_SWITCHED'`. Left alone it would sit `PENDING` forever, dirtying the shift
report and blocking the next QR on that bill.

**The waiting-payment phase is narrower.** `AWAITING_PAYMENT` on the waiter floor means *an unpaid bill
exists **and** nothing is left to invoice*. A table that has ordered again reads as serving even though
its first bill is unpaid (TN-13-K4) — those guests are being served, not waiting to pay.

### Still on the 22/11 shape, waiting on answers

Two things in the sections above have **not** moved to v1.1, because the decision needed is not mine:

- **Who may issue an invoice.** v1.1 gives "Xuất hóa đơn" to waiters and bartenders as well as
  cashiers (TN-02, VM-01, VM-02), while payment stays cashier-only. `POST /bills` still requires
  `payment.collect`, so a waiter gets 403. The permission code is open question O16 (Hưng → anh Luân);
  naming one here and renaming it later means revoking a permission from someone mid-shift.
- **Voiding a paid bill.** v1.1 makes TN-14 a Sprint 5 MUST with a request-and-approve flow and a
  turn decrement. Đợt 3 đã làm phần huỷ, theo từng quán (xem "Đợt 3" dưới đây). Open question O6
  (where a reopened visit goes when the table already seated the next party) has to be answered first,
  or two visits end up on one table.

### Đợt 3: các tính năng thu tiền theo từng quán

Tám công tắc nằm trong `venue_settings`, khoá `payment_features`, đổi bằng `PUT /settings/payment-features`. Tất cả
**mặc định tắt**. Gọi API của tính năng chưa bật thì `409 PAYMENT_FEATURE_DISABLED` (riêng huỷ bill giữ `501` cũ).
Mọi lệnh ghi tiền cần `idempotencyKey` trong thân.

| Công tắc | Method, path | Quyền | Ghi chú |
|---|---|---|---|
| `transferProof` | POST `/bills/:id/proofs`; GET `/bills/:id/proofs`, `/bills/:id/proofs/:proofId` | `payment.collect`; xem `order.read` | Ảnh lưu trong MySQL. Không chụp được thì gửi `proofSkipReason` |
| `voidPaid` | POST `/bills/:id/void` | `payment.void` | `refundMethod` (`CASH`, `BANK_TRANSFER`), `reason`. Ca cũ: chỉ Chủ quán và Admin có quyền sửa |
| `cashDrawer` | GET `/cash-drawer`; POST `/cash-drawer/shifts`, `…/:id/expenses`, `…/expenses/:id/void`, `…/:id/count`, `…/:id/receive` | `cash_drawer.manage` | Đếm lệch phải có lý do. Người nhận khác người đếm |
| `credit` | GET `/debts`; PUT `/debts/limits/:referrerId`; POST `/debts/requests`, `…/:id/decide`, `/debts/:id/payments`, `…/void` | `payment.collect`; định mức và duyệt vượt: `debt.limit.manage` | Không tự trừ lương |
| `groupCollect` | GET `/bill-groups/candidates`, `/bill-groups/preview`, `/bill-groups/:id`; POST `/bill-groups`, `/bill-groups/:id/void` | `payment.collect`; huỷ: `payment.void` | Tối đa 30 bill. Bill trong nhóm chỉ huỷ được cả nhóm (`409 BILL_IN_GROUP`) |
| `quickCollect` | không có API riêng | `payment.collect` | 26/12/2026, "Thu nhanh một màn": chỉ đổi màn hình Thu ngân. Các API thu tiền giữ nguyên |
| `card` | dùng chung các API thu tiền, `method: "CARD"` | `payment.collect` | `cardReference` 4–40 ký tự. Chuỗi 13–19 chữ số bị từ chối: không nhận số thẻ |
| `splitMerge` | `/bills/session/:visitId/split`, `/bills/split`, `/bill-merges` (xem "Gộp và tách bill" dưới đây) | `payment.collect` | 30/12/2026. Còn bill gộp chưa thu thì không tắt được (`409 BILL_MERGES_OPEN`) |

Tiền ghi nợ tính vào doanh thu của ngày xuất bill; lúc khách trả nợ không cộng thêm. Tiền hoàn trừ vào két của ca
đang mở, còn doanh thu giảm ở ngày của bill.

### Gộp và tách bill (đợt 4, migration 0109)

Mỗi phần món luôn nằm trên đúng một bill. Bill không sửa tại chỗ: tách hay tính lại đều huỷ tạm tính cũ và ra bill mới.

| Method, path | Thân | Trả về |
|---|---|---|
| GET `/bills/session/:visitId/split` | | `draft`: món tách được (`items`), các tờ tách chưa thu (`splitBills`) và mọi bill đang mở (`openBillIds`) |
| POST `/bills/split/preview` | `visitId`, `selection: [{orderLineId, quantity}]` | `preview`: tiền hai phần và `extraRoundingVnd` (0 hoặc 1.000) |
| POST `/bills/split` | như trên, thêm `openBillIds`, `expectedNowTotalVnd`, `note?` | `now` (`isSplit: true`) và `rest` (bill thường) |
| POST `/bills/:id/unsplit` | | `rest`: phần còn lại sau khi nhận lại món; `null` khi bàn chưa có tạm tính |
| POST `/bill-merges/preview` | `payerVisitId`, `visitIds` | `preview`: từng bàn, từng món, tổng |
| POST `/bill-merges` | như trên, thêm `expectedTotalVnd` | `merge` |
| GET `/bill-merges/:id` | | `merge`; mỗi phần có `newItemCount`, `newTotalVnd` là món gọi sau khi gộp |
| POST `/bill-merges/:id/bills` | `visitId`, `expectedAddedVnd` | `merge` |
| POST `/bill-merges/:id/bills/:billId/remove` | | `merge`; còn một bàn, hoặc bỏ bill của bàn trả, thì cả nhóm rã |
| POST `/bill-merges/:id/collect` | như `/bill-groups`, thêm `keepSeatedVisitIds` | `merge`, `group`, `releasedTables` |

- **Khách còn ngồi.** Thu bill tách mà bàn hết nợ thì phải gửi `keepSeated`, thiếu là `409 SEATED_CHOICE_REQUIRED` và chưa
  ghi đồng nào. `true` giữ bàn mở, `false` trả bàn. Áp dụng cho mọi cách thu; "Thu chung" chỉ áp cho bàn có bill tách. Bill
  thường vẫn trả bàn như cũ.
- **Tách tiếp** không đụng tờ tách trước mà chưa thu; món của tờ đó không chọn lại được. Tách nhầm thì `unsplit` rồi tách lại;
  bill thường thì `409 BILL_NOT_SPLIT`.
- **Tính lại tờ tách sau khi trả đồ:** món trả trừ vào phần còn lại trước. Đủ để trừ thì `bill` trả về là chính tờ tách, mã bill
  không đổi.
- **Bill đang gộp** không thu lẻ, không tách, không ghi nợ riêng được: `409 BILL_IN_MERGE`. Mỗi bàn giữ bill của mình, nên
  doanh thu tính cho bàn gọi món. Món gọi sau khi gộp không tự vào bill gộp.
- **Trả đồ.** Món đã thu một phần thì chỉ phần chưa thu trả được; phần đã thu thì quản lý hoàn tiền (mục dưới). Trả cả đơn vẫn bị chặn khi đơn có món đã thu.
- **Lỗi khi máy khác vừa đổi:** `SPLIT_LINES_CHANGED`, `GROUP_TOTAL_CHANGED`, `MERGE_CHANGED`, `MERGE_CLOSED`. Tải lại rồi làm lại.
- **Web cần biết khi nào hỏi:** `isSplit` ở `/bill-groups/preview`, `hasSplitBill` và `merge` ở danh sách bàn cần thu.

### Hoàn tiền từng món (đợt 4, migration 0110)

Quản lý trả tiền vài món trên bill đã thu. Bill vẫn `PAID`, dòng món và tổng giữ số lúc thu. Cần quyền `payment.void`, là quản
lý (`service_team.manage`) và quán đã bật Leader duyệt đơn; không phụ thuộc công tắc `voidPaid`.

| Method, path | Thân | Trả về |
|---|---|---|
| GET `/bills/:id/refund-options` | | `options`: món còn hoàn được ở chính bill này, `methods`, `netTotalVnd` |
| POST `/bills/:id/refunds/preview` | `items: [{orderLineId, quantity, returnKind, confirmMismatch?}]` | `preview`: `amountVnd`, `keptTotalVnd`, `methods` |
| POST `/bills/:id/refunds` | như trên, thêm `method`, `reason`, `expectedAmountVnd`, `idempotencyKey` | `201`, `refund` |

- **Số tiền** = tiền khách đang trả trừ tổng tính lại của phần giữ lại, gồm VAT và làm tròn. Hoàn nhiều lần rồi huỷ bill thì tổng
  trả lại đúng bằng số đã thu.
- **`returnKind`**: `NOT_MADE`, `UNOPENED` (chỉ món bán theo chai), `VENUE_FAULT`. `MADE` bị từ chối (`409 REFUND_ITEM_MADE`). Mỗi
  món hoàn ghi một dòng `sales_order_cancellations` đã duyệt, nên kho và hao hụt đi theo đường trả đồ.
- **Bill trong lần thu chung hay bill gộp** hoàn riêng được. Huỷ cả lần thu chỉ trả phần còn lại; đã hoàn hết thì `409 BILL_FULLY_REFUNDED`.
- **Bill ghi nợ** chỉ có `DEBT_CANCEL`: giảm nợ. Nợ còn lại ít hơn số hoàn thì `409 DEBT_PARTLY_REPAID`.
- **Bill ca trước** theo đúng luật huỷ bill (`VOID_EARLIER_SHIFT_FORBIDDEN`).
- **Lỗi khác:** `REFUND_NOT_ENABLED`, `REFUND_NEEDS_MANAGER`, `REFUND_ITEM_NOT_ON_BILL`, `REFUND_QUANTITY_EXCEEDED`,
  `REFUND_AMOUNT_CHANGED` (tải lại), `REFUND_AMOUNT_ZERO` (làm tròn về 0đ), `RETURN_KIND_MISMATCH` (gửi lại với `confirmMismatch`).
- **Trả đồ trên món đã thu** trả `409 ORDER_LINE_BILLED` kèm `details.billIds`, để màn hình mở thẳng hộp hoàn tiền.
- **Đọc lại:** `refunds`, `refundedVnd` có ở bill, `/bills/settled` (kèm `canRefund`) và `/bill-groups/:id` (chỉ `refundedVnd`).
- **Báo cáo:** mọi số "đã thu" và doanh thu trừ tiền hoàn ở ngày của bill; tiền mặt ra khỏi két đang mở lúc hoàn. Đối soát có
  `refunds.items` và `refunds.cashEffectVnd`. Kế toán có `refundedVnd` ở bill và `refundedQuantity` ở dòng món.

### The browser side: one adapter, no second source of truth

`web/src/services/payment/http-payment.ts` is the only place where the payment screens and these
endpoints meet. The screens speak a visit-centric contract (`PaymentApi`, `getBill(visitId)`, times as
`"20:15"`, ids as strings); the API is bill-centric with ISO timestamps and numeric ids. Every method
in the adapter starts from `GET /bills/session/:visitId` and picks the sheet the next action is aimed
at: the `billCode` the screen passed, or else the oldest unpaid bill. Screens never import
`bills-http-client.ts` directly, so there is exactly one translation to get wrong.

`isPaymentAvailable` is now true in HTTP mode as well as mock. Before the adapter existed the real
build simply had no cashier screen.

Two consequences worth knowing before editing it:

- **The transfer is two calls, with two different idempotency keys.** Creating the transaction and
  confirming that the money arrived are separate facts, and the server binds a key to one
  (user, endpoint, body) triple. The confirm key is the capture key truncated to 56 characters plus
  `-xacnhan`, because the format is `^[A-Za-z0-9_-]{8,64}$` and a colon is rejected outright.
- **The QR drawn on screen is the server's string.** `PayBill.qr` carries `payload`, `transferNote`,
  `beneficiary`, `amountVnd` and `isDemo` straight through, and the cashier screen, the invoice and
  the 80mm print all render that payload with `qrcode.react`. The transfer description comes from
  `qr.transferNote` rather than being rebuilt in the browser. The `DEMO – KHÔNG CHUYỂN TIỀN` band
  stays over a **real** code while `isDemo` is true: a scannable code that sends money to a sample
  account is worse than one that does not scan.

What the adapter cannot do yet, and says so with `501 NOT_IMPLEMENTED_YET` rather than pretending:
`requestCancel`, `listMyCancelRequests`, `listCancelRequests`, `decideCancel`, `cancelPaid`,
`listPaidBills` and `listAudit` — TN-14 has no backend while O6 is open. `listNotifications` returns
an empty list instead of throwing, because the cashier screen polls it and a repeating error there
would bury the errors worth reading. `checkTransfer` does not poll a bank; it re-reads the visit and
answers whether the bill has been settled, which is the only thing the system actually knows.

Still hard-coded on the screen: the receiving bank's display name ("Techcombank"). The venue settings
hold `bank_bin`, `account_number` and `account_name` but no bank label, so wiring it needs a new
setting rather than a new field in a response.

## Kho từng quán và Tổng kho (việc 505)

Tiền tố `/api/v1/inventory`. Quán luôn lấy từ phiên đăng nhập; body có `venueId` hoặc trường lạ bị trả 400. Mọi câu trả lời là `Cache-Control: private, no-store`. Module này chỉ đọc bảng của đơn và phiếu chế biến, không ghi vào đó.

| Endpoint | Quyền | Ghi chú |
| --- | --- | --- |
| `GET /items` | `stock.read` | Danh sách hàng, nhãn mức tồn, hàng cần đếm, số phiếu Bar/Bếp chưa xong |
| `GET /items/:id` | `stock.read` | Một mặt hàng kèm tối đa 200 phiếu và lần đếm mới nhất |
| `GET /history` | `stock.read` | 50 phiếu, 50 lần đếm gần nhất (kể cả đã hủy) và nhà cung cấp đã dùng |
| `POST /items` | `stock.item.manage` | Bỏ trống `code` thì sinh từ tên |
| `PUT /items/:id` | `stock.item.manage` | Có `version`; ẩn hàng bằng `isActive: false` |
| `POST /documents` | `stock.write` | `kind`: `RECEIPT`, `WASTE`, `OTHER_OUT` |
| `POST /documents/:id/void` | `stock.write` | `{version, reason}` |
| `POST /counts` | `stock.write` | `{lines: [{itemId, fullUnits, openTenths}], note?}` |
| `POST /counts/:id/void` | `stock.write` và `stock.variance.read` | Thủ kho không tự hủy được lần đếm |
| `POST /count-lines/:id/review` | `stock.write` và `stock.variance.read` | `{varianceSeen, note?}`; số vừa đổi thì trả `VERSION_CONFLICT` |
| `GET /vat` | `stock.read` | Mức chung của quán, mức từng mặt hàng, và từng món bán kèm mức đang áp dụng cùng nguồn của nó |
| `PUT /vat` | `stock.vat.manage` | `{entries: [...]}`, tối đa 500 dòng, lưu cả loạt hoặc không dòng nào |
| `GET /recipes` | `stock.read` và một trong `stock.recipe.manage`, `stock.variance.read` | Công thức đang dùng của từng món, mốc bắt đầu trừ. `soldQuantity` (30 ngày) chỉ có khi có `stock.variance.read` |
| `PUT /recipes` | `stock.recipe.manage` | `{entries: [...]}`, tối đa 200 món, lưu cả loạt hoặc không món nào |
| `PUT /sales-deduction` | `stock.recipe.manage` | `{enabled, version}`; `version` là `settingsVersion` đang thấy, chưa đặt lần nào thì 0 |
| `GET /variances?scope=all&days` | `stock.read` và `stock.variance.read` | Mọi lần đếm khác sổ trong `days` ngày kinh doanh (1 đến 366, mặc định 30), gồm cả hàng đã ẩn. Quán được gộp như `/overview` |
| `GET /overview?scope=all` | `stock.read` và `stock.variance.read` | Gộp theo mã hàng. Ở cổng chung, quán mà tài khoản không có quyền bị bỏ qua |

Ba lệnh `POST /items`, `/documents`, `/counts` bắt buộc có `Idempotency-Key`.

**Ai thấy gì.** Không có `stock.variance.read` thì câu trả lời không chứa `estimate`, `openVariances`, `expected`, `variance`, `needsReview`, `reviewedAt`, `reviewNote`, `salesCheck`, `missingRecipes` và các dòng `SALES`. Thủ kho chỉ nhận nhãn `level`: `UNKNOWN` (chưa đếm đầu kỳ), `OUT`, `LOW`, `OK`.

**Số lượng** tính theo đơn vị đếm (chai, lon), tối đa ba số lẻ. Trong database là số nguyên phần nghìn của đơn vị gốc.

**Cách tính.** Đáng lẽ còn = lần đếm trước + nhập − hao và xuất khác − (món đã làm × công thức). Lệch = đếm được − đáng lẽ còn. Tính lại mỗi lần xem, bỏ qua phiếu và lần đếm đã hủy.

**Trừ hàng đã bán.** Mặc định tắt ở mọi quán. Bật là ghi mốc hiện tại; đơn gửi trước mốc không bị trừ. Món đã làm = `net_quantity` của dòng đơn + `waste_quantity` của yêu cầu hủy đã duyệt, tính vào lúc gửi đơn. Vì vậy món hủy trước khi làm không trừ, làm xong rồi mới hủy thì có trừ.

- Một dòng của `PUT /recipes`: `{variantId, recipeId, mode, lines: [{itemId, quantity}]}`. `quantity` theo ml, g hoặc cái cho một phần bán ra, tối đa ba số lẻ. `lines` rỗng = món không dùng hàng trong kho. `recipeId` là công thức đang thấy, `null` nếu chưa có.
- Công thức khai lần đầu áp dụng cho cả phần đã bán. Sửa với `mode: "NOW"` thì số cũ giữ nguyên; `"CORRECTION"` thì tính lại các phần đã bán theo công thức vừa thay.
- `salesCheck` của mỗi lần đếm, và của mặt hàng từ lần đếm gần nhất: `OFF` (chưa trừ), `PARTIAL` (bắt đầu trừ ở giữa hai lần đếm), `MISSING` (có món đã bán chưa có công thức, nêu ở `missingRecipes`), `FULL`. Chỉ `FULL` mới báo đếm thiếu. Đếm thừa luôn báo.
- Khi đã trừ, lệch dưới 0,2 đơn vị (hàng đếm phần mười) hoặc dưới 1 đơn vị (hàng đếm nguyên) không bị báo, vì nhỏ hơn mức mắt thường đếm được.
- `salesDeducted` của danh sách là `true` khi mọi hàng đã đếm đều `FULL`; ở `/overview` có thêm cờ này cho từng quán.
- `status` ở `/variances`: `OPEN` (cần xem), `REVIEWED` (đã có người xem đúng số này), `INCONCLUSIVE` (đếm thiếu mà `salesCheck` chưa `FULL`), `SMALL` (dưới mức báo). `olderOpen` là số lần cần xem cũ hơn khoảng đang hỏi. Tiền không có trong câu trả lời: web lấy `variance × lastUnitPriceVnd`, trước VAT.
- `GET /items/:id` có thêm dòng `SALES`: hàng đã dùng cho món bán giữa hai lần đếm, kèm từng món.

**Phiếu của hàng vừa đếm.** Nếu mặt hàng đã được đếm trong ngày kinh doanh này hoặc trong 24 giờ qua, `POST /documents` trả 409 `STOCK_TIMING_REQUIRED` với `details.items[] = {itemId, itemName, lastCountId, countedAt}` và không ghi gì. Gửi lại dòng đó kèm `lastCountId` và `timing`:

- `BEFORE_LAST_COUNT`: hàng đã có mặt lúc đếm, không cộng thêm lần nữa.
- `AFTER_LAST_COUNT`: cộng vào tồn sau lần đếm.

**Mức VAT (Q25, Q54).** Đơn vị là điểm cơ bản, `800` = 8%; nhận từ 800 đến 1000, `null` = theo mức chung của quán. Hai loại dòng của `PUT /vat`:

- `{type: "ITEM", itemId, version, vatRateBasisPoints}` khai cho mặt hàng.
- `{type: "MENU", variantId, version, stockItemId, vatRateBasisPoints}` khai cho một biến thể món bán. Có `stockItemId` thì món theo mức của mặt hàng đó và `vatRateBasisPoints` phải là `null`. Món chưa khai lần nào có `version` là 0.

`source` của món: `STOCK_ITEM`, `OWN`, hoặc `VENUE` khi chưa ai khai (kể cả khi đã nối nhưng mặt hàng còn trống mức). Mức không bao giờ được tính bình quân từ nguyên liệu. `usedByBills: false` nghĩa là bill **chưa** dùng các mức này. `POST /items` và `PUT /items/:id` nhận thêm `vatRateBasisPoints` tùy chọn; không gửi thì giữ mức cũ, gửi mức khác mà thiếu `stock.vat.manage` thì 403.

Lỗi khác: `INVALID_VAT_RATE`, `STOCK_CODE_TAKEN`, `STOCK_UNIT_IN_USE` (hàng đã có số hoặc nằm trong công thức thì không đổi được dung tích), `STOCK_ITEM_UNAVAILABLE`, `STOCK_TENTHS_NOT_ALLOWED`, `STOCK_DOCUMENT_ALREADY_VOIDED`, `STOCK_COUNT_ALREADY_VOIDED`, `VERSION_CONFLICT`.

## Kế toán (Q47, Q48)

Tiền tố `/api/v1/accounting`. Các đường dẫn trong bảng này chỉ có `GET`, tất cả cần `accounting.read`, và quán luôn lấy từ phiên đăng nhập. Khoảng ngày tính theo ngày kinh doanh, tối đa 92 ngày; ngày sai trả 422. Không câu trả lời nào có tên hay số điện thoại khách.

| Endpoint | Trả về |
| --- | --- |
| `GET /today` | Ngày kinh doanh hiện tại của quán |
| `GET /revenue?from&to` | Từng ngày có bill đã thu: trước VAT, VAT, làm tròn, doanh thu, tiền theo hình thức |
| `GET /bills?from&to` | Mọi bill, kể cả chưa thu và đã hủy |
| `GET /bills/:id` | Các món trên một bill |
| `GET /receipts?from&to` | Từng dòng của phiếu nhập kho, thành tiền trước VAT; phiếu đã hủy có `isVoided` |
| `GET /reconciliation?date` | Cùng số với `GET /reports/reconciliation`; tên khách khu Social được thay bằng "Khu Social" |

Quyền này tách khỏi `report.read` vì `report.read` còn mở danh sách lượt khách và hồ sơ khách trùng. File Excel do web tạo từ chính các câu trả lời trên; bộ cột nằm ở `web/src/features/accounting/columns.ts`.

### Đối chiếu iPOS (mã 406)

Tiền tố `/api/v1/accounting/ipos`. Tất cả cần `accounting.read`; `preview`, `imports` (POST), `lines`, `lines/preview` và `undo` cần thêm `ipos.import` và mã CSRF. Số iPOS nằm ở ba bảng riêng (`ipos_imports`, `ipos_bills`, `ipos_bill_changes`), không vào đối soát, két, kho hay Zalo; doanh thu thì xem **Nguồn doanh thu** bên dưới. Quán chưa khai cửa hàng iPOS nhận 404 `IPOS_NOT_CONFIGURED`, trừ `/status`.

| Endpoint | Việc |
| --- | --- |
| `GET /status` | `{ enabled, appFrom }`: quán đã khai cửa hàng iPOS chưa, và đêm đầu tiên lấy số app (`null` là chưa đặt) |
| `GET /app-from/preview?date=` | `{ current, next, nights, beforeVnd, afterVnd }`: số đêm đổi nguồn và doanh thu của các đêm đó trước, sau. Bỏ `date` là bỏ ngày |
| `PUT /app-from` | `{ appFrom, expected }`. Cần `venue.settings.manage` và mã CSRF. Người khác vừa đổi thì trả 409 `IPOS_APP_FROM_CHANGED` |
| `POST /lines/preview` | Đọc file chi tiết có món, chưa ghi: `{ sha256, period, bills, lines, totalVnd, skippedNight }` |
| `POST /lines?sha256=` | Ghi món của các bill trong file, thay món cũ của đúng các bill đó. Trả 201 |
| `GET /nights?from&to` | Từng đêm có bill ở ít nhất một bên: trạng thái, tiền hai bên, lệch tiền món, số bill chưa thu, số bill 0 đồng |
| `GET /nights/:date` | Bill chỉ có một bên, bill lệch tiền, bill khớp và bill 0 đồng của một đêm |
| `GET /differences?from&to` | Như trên cho mọi đêm lệch, không có phần khớp; dùng cho file Excel |
| `POST /preview[?from&to]` | Đọc file, so với số đang lưu, không ghi gì |
| `POST /imports?from&to&sha256` | Nhập file vừa xem trước. 201, hoặc 200 với `importId: null` khi không có gì mới |
| `GET /imports` | 20 lần nhập gần nhất |
| `POST /imports/:id/undo` | Gỡ lần nhập gần nhất. 204 |

Thân của `preview`, `imports`, `lines` và `lines/preview` là file `.xlsx` gửi thẳng, `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, tối đa 2 MB; tên file (đã `encodeURIComponent`) ở header `X-File-Name`. Máy chủ chỉ đọc phần của đúng cửa hàng iPOS đã khai cho quán, và không lưu tên khách, số điện thoại, ghi chú, tên nhân viên hay tên file.

- **Nguồn doanh thu:** mỗi đêm đúng một nguồn (`ipos/night-source.ts`): trước `appFrom` hoặc khi chưa đặt là iPOS, từ `appFrom` là app. `/reports/business`, `/accounting/revenue`, `/accounting/bills` và Google Sheet cùng theo luật này; đối soát, két, kho và tin Zalo chỉ dùng số app.
- **Món của bill:** bảng `ipos_bill_lines`. File chi tiết chỉ có 5 ký tự cuối của mã nên bill được nối bằng 5 ký tự đó, đêm và tổng tiền; không ra đúng một bill thì từ chối cả file (`IPOS_BILL_MISSING`, `IPOS_BILL_AMBIGUOUS`), món cộng lại khác tổng bill cũng vậy (`IPOS_LINES_MISMATCH`). Nhập lại D07 làm bill bị gỡ hoặc đổi tổng tiền thì món cũ của bill đó thôi được tính. `billsWithoutItems` của mỗi đêm là số bill có tiền món mà chưa có món.
- **Đêm:** iPOS tính 15:00 đến 14:59 hôm sau theo giờ ra; app dùng ngày kinh doanh của bill. Đêm chưa kết thúc bị bỏ khỏi lần nhập (`skippedNight`).
- **Tải lại:** bill nhận diện bằng Mã hoá đơn nên file chồng ngày không cộng đôi. Bill trong khoảng ngày mà file mới không còn thì thôi được tính.
- **Khoảng ngày:** lấy từ tiêu đề file (`TITLE`), rồi tên file (`FILE_NAME`). Không có cả hai thì `BILLS`, người nhập phải kiểm lại vì đêm không có bill sẽ bị thiếu.
- **Trạng thái đêm:** `MATCHED`, `DIFFERENT`, `NO_APP_BILLS`, `NO_IPOS_FILE`. So tiền món trước giảm giá, phí và VAT. Hai bên không có mã chung nên cặp bill là gợi ý: cùng bàn cùng tiền, rồi cùng tiền, rồi cùng bàn, giờ trả cách nhau tối đa 30 phút. Có hai ứng viên ngang nhau thì không ghép (`ambiguous`).

Lỗi 422: `IPOS_FILE_UNREADABLE`, `IPOS_FILE_TOO_LARGE`, `IPOS_WRONG_REPORT`, `IPOS_STORE_MISSING`, `IPOS_COLUMN_MISSING`, `IPOS_BAD_VALUE`, `IPOS_DUPLICATE_CODE`, `IPOS_BILL_MISMATCH`, `IPOS_TOTAL_MISMATCH`, `IPOS_NO_BILLS`, `IPOS_BILL_OUTSIDE_PERIOD`, `IPOS_PERIOD_MISMATCH`, `IPOS_PERIOD_INVALID`, `IPOS_NIGHT_NOT_ENDED`, `IPOS_PREVIEW_REQUIRED`. Lỗi 409: `IPOS_FILE_CHANGED`, `IPOS_IMPORT_BUSY`, `IPOS_NOT_LATEST`.

## Đề xuất chi (Đợt 4)

Tiền tố `/api/v1/spending`. Đề xuất chỉ sinh ra từ nhóm Telegram của quán (bot: `docs/deploy.md` mục 21); không endpoint nào duyệt hay ghi đã chi. Quán luôn lấy từ phiên đăng nhập, mọi câu trả lời có `Cache-Control: private, no-store`. Số ở đây không cộng vào doanh thu và két.

| Endpoint | Quyền | Việc |
| --- | --- | --- |
| `GET /proposals?from&to&sender&status&min&max&unknown=1` | `spending.read` | Danh sách, tổng theo trạng thái, người gửi, trạng thái bot. Ngày là ngày lịch giờ Việt Nam của tin, tối đa 92 ngày. `sender` là mã Telegram hoặc `anonymous`. `totals` không bị `status` lọc |
| `GET /proposals/:id` | `spending.read` | Đề xuất, lịch sử, danh sách ảnh |
| `GET /proposals/:id/receipts/:receiptId` | `spending.read` | Ảnh chuyển khoản dạng base64 |
| `PATCH /proposals/:id/amount` | `spending.amount.edit` | `amountVnd`, `expectedVersion`. 409 `SPENDING_PROPOSAL_CHANGED` khi đề xuất vừa đổi |
| `GET /people` | `spending.people.manage` | Người bot đã thấy trong nhóm của quán |
| `PATCH /people/:telegramUserId` | `spending.people.manage` | `canApprove`, `canPay`, `expectedVersion`. 409 `SPENDING_PERSON_CHANGED` |

Hai lệnh `PATCH` ghi nhật ký thao tác (`SPENDING_AMOUNT_UPDATED`, `SPENDING_PERSON_UPDATED`).
