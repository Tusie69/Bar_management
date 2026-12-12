# Cơ sở phụ trên cùng VPS

Mỗi file `/etc/21gam/venues/<slug>.env` là một cơ sở: tên file (không đuôi)
là `slug`, dùng cho tên unit `21gam-api@<slug>`, thư mục web
`/srv/21gam/web/dist-<slug>` và bản build tạm `web/.dist-next-<slug>`.

| Khoá | Dùng bởi | Ghi chú |
|---|---|---|
| `ORGANIZATION_ID`, `VENUE_ID` | API | id của cơ sở trong database (MID9 11/11, Blank 12/12) |
| `PORT` | API, auto-deploy | cổng riêng, nginx của subdomain proxy vào đây; auto-deploy health check cổng này |
| `WEB_ORIGIN` | API | đúng origin của subdomain; sai thì mọi thao tác ghi bị 403 (CSRF so header `Origin`) |
| `VITE_VENUE_ID` | auto-deploy → `vite build` | chọn sơ đồ bàn của cơ sở khi build web |
| `VITE_API_BASE_URL` | auto-deploy → `vite build` | web gọi API cùng origin với subdomain |

Chỉ ghi `KHOÁ=giá trị` trên từng dòng, không dấu nháy, không `export`.
auto-deploy đọc các khoá trên bằng `grep`, không `source` file.

Không đặt secret ở đây: DB, khoá điện thoại, `SESSION_CSRF_SECRET` nằm trong
`/srv/21gam/api/.env` dùng chung. systemd nạp file này qua `EnvironmentFile`,
và dotenv không ghi đè biến đã có, nên giá trị ở đây thắng `.env`.

Thêm cơ sở: chép file `.example`, sửa nếu cần, rồi làm theo `docs/deploy.md`
mục 13.
