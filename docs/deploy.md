# Triển khai 21GAM lên VPS Ubuntu

Tài liệu này đủ để dựng lại toàn bộ hệ thống từ một VPS trắng. Mọi lệnh chạy
trên Ubuntu 22.04 hoặc 24.04.

Bản Dev chạy song song trên cùng VPS (tên miền phụ, database riêng): xem
[dev-environment.md](dev-environment.md).

Kiến trúc: **một VPS, một origin.** Nginx phục vụ bundle React tĩnh và đồng
thời proxy `/api/` sang Express trên `127.0.0.1:3000`. Vì web và API cùng tên
miền nên cookie phiên chạy với `SameSite=lax` và không cần CORS cross-site —
đây là lý do không tách API sang subdomain riêng.

```
điện thoại ──HTTPS──> nginx :443 ─┬─ /            → /srv/21gam/web/dist (tĩnh)
                                  ├─ /api/        → 127.0.0.1:3000 (Express)
                                  └─ /api/v1/tables/stream → idem, KHÔNG buffer (SSE)
                                                    Express ──> MySQL 127.0.0.1:3306
```

## 0. Thông tin cần có trước khi bắt đầu

| Mục | Ghi chú |
| --- | --- |
| Tên miền | Đã trỏ bản ghi A về IPv4 của VPS, đã kịp lan truyền |
| IPv4 VPS | Phải mở được cổng 80 và 443 từ Internet |
| SSH | User có `sudo`, cổng SSH, khóa hoặc mật khẩu |
| Mật khẩu MySQL | Tự sinh mới, không dùng lại mật khẩu dev |

Certbot chỉ cấp chứng chỉ khi tên miền đã trỏ đúng về VPS **và** cổng 80 mở.
Kiểm tra trước, đừng chạy certbot rồi mới sửa DNS — Let's Encrypt giới hạn số
lần thất bại.

```bash
dig +short APP_DOMAIN          # phải ra đúng IPv4 của VPS
```

## 1. Chuẩn bị máy

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y nginx mysql-server git curl ufw
```

Node 24 (`.nvmrc` ghi `24`, và `package.json` yêu cầu `>=24 <25`) cùng pnpm
đúng phiên bản trong `packageManager`:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
sudo corepack enable && sudo corepack prepare pnpm@11.25.0 --activate
```

User riêng cho ứng dụng. Home tách khỏi thư mục mã nguồn, vì `/srv/21gam` là
gốc repo và dotfiles của user không nên nằm lẫn trong cây git:

```bash
sudo useradd --system --create-home --home-dir /home/gam21 --shell /bin/bash gam21
sudo mkdir -p /srv/21gam && sudo chown gam21:gam21 /srv/21gam
```

## 2. Tường lửa

Chỉ mở đúng thứ cần. Mở SSH **trước** khi bật ufw, nếu không bạn tự khoá mình
ra ngoài.

```bash
sudo ufw allow OpenSSH            # hoặc: sudo ufw allow <cổng-ssh>/tcp
sudo ufw allow 'Nginx Full'       # 80 và 443
sudo ufw --force enable
sudo ufw status verbose
```

MySQL **không** được mở ra ngoài. Mặc định Ubuntu đã bind `127.0.0.1`; xác nhận:

```bash
sudo ss -ltnp | grep 3306         # chỉ được thấy 127.0.0.1:3306
```

Nếu thấy `0.0.0.0:3306`, sửa `bind-address = 127.0.0.1` trong
`/etc/mysql/mysql.conf.d/mysqld.cnf` rồi `sudo systemctl restart mysql`.

Siết SSH theo nguồn nếu bạn có IP tĩnh:

```bash
sudo ufw delete allow OpenSSH
sudo ufw allow from <IP-cua-ban> to any port 22 proto tcp
```

## 3. Database

```bash
sudo mysql
```

```sql
CREATE DATABASE gam21_platform
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
-- Tự sinh một chuỗi ngẫu nhiên dài (ví dụ `openssl rand -base64 24`) và điền vào đây.
CREATE USER 'gam21'@'127.0.0.1' IDENTIFIED BY '...';
GRANT ALL PRIVILEGES ON gam21_platform.* TO 'gam21'@'127.0.0.1';
FLUSH PRIVILEGES;
```

Múi giờ và SQL mode phải khớp môi trường dev, nếu không logic ngày kinh doanh
và `ONLY_FULL_GROUP_BY` sẽ lệch. Tạo `/etc/mysql/mysql.conf.d/21gam.cnf`:

```ini
[mysqld]
default-time-zone = '+07:00'
character-set-server = utf8mb4
collation-server = utf8mb4_0900_ai_ci
sql-mode = ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION
transaction-isolation = REPEATABLE-READ
binlog-format = ROW
innodb-print-all-deadlocks = ON
```

```bash
sudo systemctl restart mysql
```

Dữ liệu nằm ở `/var/lib/mysql`, là ổ đĩa thật của VPS, nên **restart máy không
mất dữ liệu**. Không chạy MySQL trong container không có volume.

## 4. Mã nguồn và build

```bash
sudo -u gam21 git clone --branch develop https://github.com/Tusie69/Bar_management.git /srv/21gam
cd /srv/21gam && sudo -u gam21 pnpm install --frozen-lockfile
```

`/srv/21gam` phải **rỗng** khi clone. Mọi lệnh `sudo -u gam21` chạy Node hay
pnpm đều cần `env HOME=/home/gam21` nếu shell gọi từ root, nếu không corepack
ghi cache vào `/root`.

### API

```bash
cd /srv/21gam/api
sudo -u gam21 cp ../deploy/env/api.env.production.example .env
sudo -u gam21 chmod 600 .env
sudo -u gam21 nano .env          # điền WEB_ORIGIN, DB_PASSWORD
sudo -u gam21 node scripts/init-local-secrets.mjs --env-file .env
sudo -u gam21 pnpm build
```

`init-local-secrets.mjs` tự sinh `SESSION_CSRF_SECRET` và bộ khóa điện thoại
ngay trên VPS, và không ghi đè giá trị đã có. Sinh khóa tại chỗ thay vì mang từ
máy cá nhân lên: khóa không bao giờ đi qua chat, email hay Git.

API tự từ chối khởi động nếu `NODE_ENV=production` mà `SESSION_CSRF_SECRET`
ngắn hơn 32 ký tự hoặc `SESSION_COOKIE_SECURE` không phải `true`.

### Migration

**Chạy migration lần đầu trên database rỗng thì không cần backup.** Từ lần thứ
hai trở đi, database đã có booking thật, nên:

```bash
sudo -u gam21 /srv/21gam/deploy/scripts/backup-mysql.sh   # BẮT BUỘC trước khi migrate
cd /srv/21gam/api && sudo -u gam21 pnpm db:migrate
```

Migration trong dự án này chỉ thêm bảng và cột, không có `DOWN`. Phương án
rollback là phục hồi bản sao lưu vừa chụp (mục 8), nên đừng bỏ bước backup.

### Dữ liệu nền

Migration chỉ tạo schema và 4 role. Ứng dụng còn cần organization, venue,
cấu hình venue và danh sách nguồn đặt bàn. **Không dùng `pnpm db:seed`**:
`database/seeds/demo.sql` trộn lẫn dữ liệu nền với khách, booking, visit và
waitlist giả — chạy nó là đưa dữ liệu demo lên production.

```bash
sudo -u gam21 mysql --defaults-file=/home/gam21/.my.cnf --default-character-set=utf8mb4 gam21_platform <<'SQL'
INSERT INTO organizations (id, code, name) VALUES (1, "GAM21", "21GAM")
  ON DUPLICATE KEY UPDATE name = VALUES(name);
INSERT INTO venues (id, organization_id, code, name) VALUES (1, 1, "21GAM", "21GAM")
  ON DUPLICATE KEY UPDATE name = VALUES(name);
INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES
  (1, 1, "quick_times", JSON_ARRAY("21:00","21:30","22:00","22:30"))
  ON DUPLICATE KEY UPDATE `value` = VALUES(`value`);
INSERT INTO booking_sources (id,organization_id,code,name,sort_order) VALUES
  (1,1,"HOTLINE","Hotline",0), (2,1,"FANPAGE","Fanpage",1), (3,1,"ZALO","Zalo",2),
  (4,1,"SHAREHOLDER","Cổ đông",3), (5,1,"STAFF","Nhân viên",4), (6,1,"SOCIAL","Social",5),
  (7,1,"OTHER","Khác",6)
  ON DUPLICATE KEY UPDATE name = VALUES(name), sort_order = VALUES(sort_order);
SQL
```

Bảy mã nguồn trên là tập cố định mà frontend (`web/src/domain/enums.ts`) biết;
thêm mã lạ thì giao diện không hiển thị được.

Còn lại là **sơ đồ sàn thật của quán**: `zones` và `dining_tables` (mã bàn, sức
chứa, toạ độ `pos_x`/`pos_y`). Đây là dữ liệu riêng của từng quán, không có giá
trị mặc định đúng. `demo.sql` có sẵn một bộ zone (A, B, C, Quầy Bar) và danh
sách bàn kèm toạ độ — nếu đó đúng là sơ đồ quán bạn thì trích riêng hai lệnh
`INSERT INTO zones` và `INSERT INTO dining_tables` của `organization_id = 1`,
bỏ mọi lệnh khác trong file.

### Tài khoản quản trị đầu tiên

```bash
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21 pnpm auth:bootstrap \
  --username <ten-dang-nhap> --display-name "<Ten hien thi>" \
  --organization-id 1 --venue-id 1 --role-code OWNER
```

Tham số là `--role-code`, không phải `--role`, và mã role là `OWNER` —
migration `0024` đã đổi tên `OWNER_ADMIN` thành `OWNER` ngay trên dòng cũ để
giữ nguyên id và toàn bộ grant. Gõ mã cũ thì lệnh báo "Không tìm thấy
organization, venue hoặc role hợp lệ".

Role `ADMIN` phải khai thêm `--access-level WRITE` hoặc
`--access-level READ_ONLY`; năm role còn lại (`OWNER`, `RECEPTIONIST`,
`CASHIER`, `WAITER`) không nhận tham số đó. Phân biệt sáu cấp: xem
`docs/api.md` mục "Sáu cấp tài khoản (TU-32)".

Lệnh này **bắt buộc chạy trong terminal tương tác**: nó hỏi một chuỗi xác nhận
rồi yêu cầu nhập mật khẩu hai lần, ẩn trên màn hình. Thiết kế như vậy để mật
khẩu không bao giờ nằm trong `argv`, trong lịch sử shell hay trong log. Nghĩa
là không chạy được qua script hay qua SSH không tương tác.

### Quên mật khẩu SuperAdmin

Một SuperAdmin đặt lại được mật khẩu cho SuperAdmin **khác** ở trang Quản trị →
Tài khoản → Đổi mật khẩu. Khi không còn SuperAdmin nào đăng nhập được:

```bash
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21 pnpm auth:reset-password --username <ten-dang-nhap>
```

Lệnh chỉ nhận tài khoản đang có vai trò `OWNER`, hỏi gõ lại username để xác
nhận, rồi hỏi mật khẩu mới hai lần (ẩn, tối thiểu 8 ký tự). Mọi phiên đang đăng
nhập của tài khoản đó bị thu hồi; audit ghi `PASSWORD_RESET_CLI`. Cũng phải
chạy trong terminal tương tác như `auth:bootstrap`.

### Web

```bash
cd /srv/21gam/web
sudo -u gam21 cp ../deploy/env/web.env.production.example .env.production
sudo -u gam21 nano .env.production     # đổi APP_DOMAIN
sudo -u gam21 pnpm build
```

Bundle ra `/srv/21gam/web/dist`, đúng `root` mà nginx trỏ tới. Lần đầu dựng máy
thì `pnpm build` là đúng: chưa có khách nào để làm gián đoạn. Từ lần cập nhật
thứ hai trở đi dùng `build:staged` + `publish-web.sh`, lý do ở mục 9.1.

### Khóa số điện thoại

Bốn biến `PHONE_*` trong `api/.env.production` để trống thì **lưu số điện thoại
hỏng**, trả 503 `PHONE_KEYS_UNAVAILABLE`. Sinh khóa ngay trên VPS:

```bash
cd /srv/21gam/api
node -e "const{randomBytes}=require('crypto');console.log('PHONE_ENCRYPTION_KEYS=1:'+randomBytes(32).toString('base64'));console.log('PHONE_HMAC_KEYS=1:'+randomBytes(32).toString('base64'))"
```

Dán hai dòng in ra vào `.env.production`, đặt cả hai id hoạt động bằng `1`:

```
PHONE_ACTIVE_ENCRYPTION_KEY_ID=1
PHONE_ACTIVE_HMAC_KEY_ID=1
PHONE_REVEAL_RATE_LIMIT_MAX=10
PHONE_REVEAL_RATE_LIMIT_WINDOW_MS=600000
```

Khóa mã hóa **không được đổi hay mất**: mất là không mở lại được số nào đã lưu.
Sao lưu database không chứa khóa, nên khóa phải được cất riêng cùng chỗ với
`SESSION_SECRET`.

Hạn mức là 10 lần trong 10 phút cho mỗi cặp (người dùng, booking), đếm chung cho
cả xem số lẫn gọi khách. Bộ đếm nằm trong RAM của tiến trình API nên mỗi lần
khởi động lại - kể cả lần tự triển khai hằng đêm - là về 0.

Thiếu hai biến `PHONE_REVEAL_RATE_LIMIT_*` thì **xem số** bị chặn hẳn (503
`PHONE_REVEAL_POLICY_UNAVAILABLE`), nhưng **gọi khách vẫn chạy** và không bị
hạn mức. Trước đây thiếu hai biến này là cả quán không gọi được khách nào suốt
đêm; mỗi lần gọi đều đã ghi `booking_call_logs` và `operation_log`, nên vẫn
truy vết được. Dù vậy, vẫn nên đặt đủ hai biến.

### Số điện thoại đi tới máy lễ tân: quyết định đã biết

Lễ tân có quyền `booking.phone.call` nhưng **không** có `booking.phone.reveal`,
nên giao diện không bao giờ hiện số. Tuy vậy `POST /bookings/:id/call` trả về
`telUri` dạng `tel:+84...` trong thân phản hồi, vì trình duyệt phải cầm số mới
mở được trình gọi điện của máy. Mở tab Network của trình duyệt là đọc được.

Đây là **đánh đổi có chủ ý**, không phải lỗi: muốn kín hẳn thì phải có tổng đài
hoặc dịch vụ click-to-call đứng giữa, lúc đó máy chủ quay số và máy lễ tân chỉ
nhận cuộc gọi, không bao giờ thấy số khách. Chừng nào chưa có, mọi lần bấm gọi
đều được ghi lại trong `booking_call_logs` và `operation_log`
(`BOOKING_CALL_INITIATED`) kèm người bấm, nên việc lạm dụng truy ra được.

## 5. Dịch vụ API

```bash
sudo cp /srv/21gam/deploy/systemd/21gam-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 21gam-api
sudo systemctl status 21gam-api
```

`Restart=always` nên API tự dậy lại khi crash, và `enable` nên nó tự chạy sau
khi VPS khởi động lại. Xem log: `sudo journalctl -u 21gam-api -f`.

## 6. Nginx và HTTPS

```bash
sudo cp /srv/21gam/deploy/nginx/21gam.conf.example /etc/nginx/sites-available/21gam.conf
sudo sed -i -e 's/APP_DOMAIN/ten-mien-that/g' -e 's/API_PORT/3000/g' \
  -e 's#WEB_ROOT#/srv/21gam/web/dist#g' /etc/nginx/sites-available/21gam.conf
sudo ln -sf /etc/nginx/sites-available/21gam.conf /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

Cấu hình trên tham chiếu đường dẫn chứng chỉ **chưa tồn tại**, nên nạp thẳng
nó lúc này thì `nginx -t` hỏng. Trình tự đúng là dựng một vhost HTTP tạm chỉ để
ACME xác thực, lấy chứng chỉ, rồi mới nạp cấu hình thật:

```bash
sudo apt install -y certbot python3-certbot-nginx

# vhost tam, chi phuc vu /.well-known
sudo tee /etc/nginx/sites-available/21gam.conf >/dev/null <<'CONF'
server {
    listen 80;
    server_name ten-mien-that;
    root /var/www/html;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 404; }
}
CONF
sudo ln -sf /etc/nginx/sites-available/21gam.conf /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

sudo certbot certonly --webroot -w /var/www/html -d ten-mien-that   --agree-tos --register-unsafely-without-email --non-interactive

# gio moi nap cau hinh that
sudo sed -e 's/APP_DOMAIN/ten-mien-that/g' -e 's/API_PORT/3000/g' -e 's#WEB_ROOT#/srv/21gam/web/dist#g' \
  /srv/21gam/deploy/nginx/21gam.conf.example | sudo tee /etc/nginx/sites-available/21gam.conf >/dev/null
sudo nginx -t && sudo systemctl reload nginx
```

`--register-unsafely-without-email` tránh gửi địa chỉ email sang Let's Encrypt
khi chưa cần. Đánh đổi là không nhận được cảnh báo sắp hết hạn; thêm sau bằng
`sudo certbot update_account --email dia-chi@cua-ban`.

Certbot cài sẵn timer tự gia hạn. Kiểm tra:

```bash
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

### SSE: chỗ dễ sai nhất

`location = /api/v1/tables/stream` phải giữ nguyên `proxy_buffering off`,
`gzip off` và `proxy_read_timeout 1h`. Thiếu một trong ba thì sàn vẫn hiện
nhưng cập nhật trễ hoặc đứt sau 30 giây. API đã gửi `X-Accel-Buffering: no` và
heartbeat mỗi 20 giây (`REALTIME_HEARTBEAT_MS`), nhưng đừng dựa vào mình nó.

Nếu hạ `REALTIME_HEARTBEAT_MS`, giữ nó **nhỏ hơn** `proxy_read_timeout`.

## 7. Sao lưu tự động

Ba thành phần: `deploy/scripts/backup-mysql.sh` chụp và đẩy bản sao lưu,
`deploy/scripts/backup-retention.mjs` quyết định giữ/xoá bản nào, và
`21gam-backup.timer` chạy nó lúc 06:00 hằng ngày.

### 7.1 Bảo mật thông tin đăng nhập

Script đọc thông tin đăng nhập từ MySQL option file thay vì nhận mật khẩu trên
dòng lệnh, vì tham số dòng lệnh hiện ra trong `ps` cho mọi user trên máy. Tạo
file đó một lần, quyền `600`, nội dung là một mục `[client]` khai ba khóa:
`user` là `gam21`, `password` là mật khẩu MySQL bạn đặt ở mục 3, `host` là
`127.0.0.1`.

```bash
sudo -u gam21 install -m 600 /dev/null /home/gam21/.my.cnf
sudo -u gam21 nano /home/gam21/.my.cnf     # tự gõ, đừng dán từ chỗ khác
```

Script **từ chối chạy** nếu quyền file khác `600`/`400`. Một lần `chmod 644` vô
tình là đủ để mọi user trên máy đọc được mật khẩu database.

Tài khoản backup chỉ cần quyền tối thiểu để dump một database. Nếu muốn tách
khỏi user ứng dụng:

```bash
sudo mysql -e "CREATE USER 'gam21_backup'@'127.0.0.1' IDENTIFIED BY '<mật-khẩu>';"
sudo mysql -e "GRANT SELECT, SHOW VIEW, EVENT, TRIGGER, LOCK TABLES
  ON gam21_platform.* TO 'gam21_backup'@'127.0.0.1';"
```

Không cấp `PROCESS` toàn cục: script đã dùng `--no-tablespaces` đúng để không
cần nó. Cấp `PROCESS` chỉ để im một dòng cảnh báo là nới quyền thừa.

Những thứ **không bao giờ** được vào Git: `.my.cnf`, `rclone.conf`,
`deploy/env/*.env`, và mọi file `*.sql.gz`. `.gitignore` đã loại trừ sẵn cả
bốn nhóm; `deploy/env/` dùng allowlist nên chỉ file `*.example` đi vào repo.

### 7.2 Cấu hình backup

```bash
sudo -u gam21 mkdir -p /srv/21gam/deploy/env
sudo -u gam21 cp /srv/21gam/deploy/env/backup.env.example /srv/21gam/deploy/env/backup.env
sudo -u gam21 chmod 600 /srv/21gam/deploy/env/backup.env
sudo -u gam21 nano /srv/21gam/deploy/env/backup.env
```

File này **bắt buộc phải có trước lần auto-deploy kế tiếp**. `auto-deploy.sh`
gọi `backup-mysql.sh` trực tiếp qua `sudo -u gam21 env HOME=...`, không qua
systemd, nên `EnvironmentFile=` của `21gam-backup.service` không có tác dụng ở
đường đi đó. Vì vậy cả ba script `backup-mysql.sh`, `restore-verify.sh` và
`restore-mysql.sh` đều tự nạp file này qua `deploy/scripts/backup-config.sh`,
theo đường dẫn `<repo>/deploy/env/backup.env` (đổi bằng `BACKUP_CONFIG_FILE`).
Hai script phục hồi luôn được gõ tay nên chưa bao giờ có systemd nạp hộ.
Thiếu file thì
`BACKUP_REMOTE` trống, script từ chối chạy, và auto-deploy dừng ở bước sao lưu
**trước khi** chạm vào database — code bị lùi về commit cũ, dữ liệu còn nguyên,
nhưng không bản nào triển khai được cho tới khi file này tồn tại.

Biến đã có trong môi trường thắng file, nên `DB_NAME=... ./backup-mysql.sh` và
`BACKUP_DRY_RUN=1 ...` vẫn còn tác dụng.

Xem `deploy/env/backup.env.example` để biết từng biến. Quan trọng nhất là
`BACKUP_REMOTE`: script **từ chối chạy** nếu nó trống, vì bản sao lưu nằm cùng
ổ đĩa với database không chống được hỏng ổ — mà đó đúng là trường hợp cần tới
backup nhất. Đặt `BACKUP_REMOTE=none` nếu thực sự chấp nhận chỉ lưu local.

### 7.3 Cấu hình remote storage

Dùng `rclone` tới Google Drive của dự án:

```bash
sudo apt install rclone
sudo -u gam21 rclone config
#   n) new remote
#   name> gdrive-21gam
#   storage> drive
#   scope> 1 (full access) hoặc 3 (chỉ file do rclone tạo — đủ dùng và hẹp hơn)
#   dùng "headless / remote setup" vì VPS không có browser
sudo -u gam21 rclone mkdir gdrive-21gam:21GAM/backups
sudo -u gam21 rclone lsd gdrive-21gam:21GAM        # xác nhận kết nối
```

Token OAuth nằm ở `/home/gam21/.config/rclone/rclone.conf`. Đặt quyền `600`.
Nó là chìa khoá vào nơi lưu bản sao lưu nên được bảo vệ ngang mật khẩu
database:

```bash
sudo -u gam21 chmod 600 /home/gam21/.config/rclone/rclone.conf
```

Thư mục Drive chứa dump dữ liệu khách thật, nên chỉ chia sẻ cho người cần:
cấp quyền cho Hưng và Nam ở mức **Viewer**, không phải Editor, để không ai xoá
được bản sao lưu từ giao diện Drive. Không bật link công khai.

### 7.4 Cấu hình scheduler

```bash
sudo chmod +x /srv/21gam/deploy/scripts/*.sh
sudo cp /srv/21gam/deploy/systemd/21gam-backup.service /etc/systemd/system/
sudo cp /srv/21gam/deploy/systemd/21gam-backup.timer /etc/systemd/system/
sudo cp /srv/21gam/deploy/systemd/21gam-backup-failed.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 21gam-backup.timer
```

Kiểm tra timezone ngay sau khi cài. Timer khai `Asia/Ho_Chi_Minh` thẳng trong
`OnCalendar`, nhưng systemd dưới 252 không nhận hậu tố đó:

```bash
systemctl list-timers 21gam-backup.timer   # NEXT phải là 06:00 giờ Việt Nam
timedatectl                                # đối chiếu timezone máy
systemd-analyze calendar '*-*-* 06:00:00 Asia/Ho_Chi_Minh'
```

Nếu lệnh thứ ba báo lỗi cú pháp thì systemd quá cũ: bỏ hậu tố timezone trong
timer và đặt luôn máy về giờ Việt Nam bằng
`sudo timedatectl set-timezone Asia/Ho_Chi_Minh`.

Backup chạy 06:00, sau khi business day worker đóng lượt khách lúc 05:00, nên
mỗi bản chụp đúng một ngày kinh doanh đã khép lại. Timer có `Persistent=true`
nên chạy bù nếu VPS tắt vào đúng giờ đó, và `RandomizedDelaySec=300` để không
đụng các job khác.

Service không cần ai đăng nhập: nó chạy dưới user `gam21` do systemd khởi động.

### 7.5 Chạy tay

```bash
# Xem chính sách retention sẽ làm gì, không chụp và không xoá gì:
sudo -u gam21 BACKUP_DRY_RUN=1 /srv/21gam/deploy/scripts/backup-mysql.sh

# Chạy thật một lần:
sudo systemctl start 21gam-backup.service
sudo journalctl -u 21gam-backup.service -n 40 --no-pager
```

Bắt buộc chạy tay một lần **trước mỗi migration** — xem mục 6.

### 7.6 Kiểm tra backup

```bash
ls -lh /srv/21gam/backups                       # bản local
sudo -u gam21 rclone lsl gdrive-21gam:21GAM/backups   # bản trên Drive
sudo -u gam21 gzip -t /srv/21gam/backups/21gam_YYYYMMDD_HHmm.sql.gz
```

Bản sao lưu tốt phải thỏa cả bốn: tên đúng dạng `21gam_YYYYMMDD_HHmm.sql.gz`,
`gzip -t` không báo lỗi, kích thước tương đương những bản trước, và **có mặt
trên remote**. Script tự kiểm cả bốn: nó so kích thước file trên remote với
local và chạy `rclone check`, rồi mới coi là thành công.

Dòng log cuối cùng nói rõ trạng thái:

```text
HOÀN TẤT: 21gam_20261116_0600.sql.gz đã có bản local và bản remote đã xác minh.
HOÀN TẤT (chỉ local): 21gam_20261116_0600.sql.gz. Chưa có bản ngoài server.
```

Dòng thứ hai nghĩa là chưa đạt yêu cầu go-live.

### 7.7 Retention

Chính sách: **giữ 7 bản daily gần nhất, cộng 1 bản weekly cho mỗi tuần trong 4
tuần gần nhất.** Áp dụng cho cả thư mục local và remote.

Chi tiết trong `deploy/scripts/backup-retention.mjs`:

* giữ bản mới nhất của mỗi ngày, với 7 ngày có backup gần nhất;
* giữ thêm bản mới nhất của mỗi tuần ISO, với 4 tuần có backup gần nhất;
* một bản vừa là daily vừa là weekly không bị đếm hai lần;
* bản weekly **không** bị xoá chỉ vì đã rơi ra khỏi 7 ngày gần nhất;
* bản mới nhất tuyệt đối không bao giờ bị xoá;
* file không khớp mẫu `21gam_YYYYMMDD_HHmm.sql.gz` không bao giờ bị chạm —
  bản `.partial` của lần chạy hỏng, bản `pre-restore`, bản theo tên cũ
  `gam21_platform-*` và file của người khác đều nằm ngoài phạm vi.

Retention chỉ chạy **sau khi** bản mới đã chụp xong và đã xác minh trên remote.
Một lần dump hoặc upload thất bại sẽ thoát trước đó, nên không có đường nào dẫn
tới việc xoá bản cũ trong khi bản mới chưa tồn tại.

Xem chính sách quyết định gì mà không xoá:

```bash
ls -1 /srv/21gam/backups | node /srv/21gam/deploy/scripts/backup-retention.mjs --json
```

Chính sách có test mô phỏng lịch sử nhiều tuần: `api/test/backup-retention.test.ts`.

### 7.8 Xử lý backup thất bại

Khi script thoát khác 0, systemd chạy `21gam-backup-failed.service`, unit này
ghi một dòng vào `/srv/21gam/backups/BACKUP-FAILED.log` và vào journal với
mức `err`. Đặt `BACKUP_ALERT_COMMAND` trong `backup.env` để gửi thêm Zalo,
Telegram hay email.

Chẩn đoán:

```bash
sudo systemctl status 21gam-backup.service
sudo journalctl -u 21gam-backup.service -n 60 --no-pager
cat /srv/21gam/backups/BACKUP-FAILED.log
```

Các lỗi hay gặp:

| Dòng log | Nguyên nhân | Xử lý |
| --- | --- | --- |
| `đang có quyền 644, phải là 600` | option file bị nới quyền | `chmod 600` |
| `mysqldump thoát với mã 2` | sai thông tin đăng nhập hoặc MySQL chưa chạy | kiểm tra `.my.cnf`, `systemctl status mysql` |
| `Dump chỉ N byte, nhỏ hơn ngưỡng` | user backup thiếu quyền trên bảng, hoặc database rỗng | kiểm tra GRANT ở mục 7.1 |
| `rclone copyto thất bại` | token hết hạn, hết dung lượng Drive, mất mạng | `rclone lsd gdrive-21gam:` để thử lại kết nối |
| `Kích thước trên remote khác local` | upload đứt giữa đường | chạy lại; rclone sẽ ghi đè |
| `Một lần backup khác đang chạy` | lần trước còn treo | `systemctl status`, xem có mysqldump nào treo |

Backup thất bại **không** xoá bản cũ, nên một vài ngày hỏng không làm mất
những bản đang giữ. Nhưng mỗi ngày không có bản mới là một ngày dữ liệu không
được bảo vệ: xử lý trong ngày.

## 8. Phục hồi

### 8.1 Diễn tập phục hồi trên database test

Làm việc này **trước** khi cần tới nó thật. Script chỉ chấp nhận database có
hậu tố `_test` và từ chối mọi tên khác, nên nó không thể chạm vào dữ liệu quán.

```bash
sudo mysql -e "CREATE DATABASE gam21_restore_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
sudo mysql -e "GRANT ALL PRIVILEGES ON gam21_restore_test.* TO 'gam21'@'127.0.0.1';"

# Tải bản từ Drive về rồi phục hồi và kiểm chứng:
sudo -u gam21 /srv/21gam/deploy/scripts/restore-verify.sh 21gam_20261116_0600.sql.gz
```

Script kiểm: gzip toàn vẹn, số bảng ≥ 30, có `schema_migrations` và migration
cuối là gì, row count của 21 bảng nghiệp vụ, và ba phép kiểm tham chiếu mồ côi
(`memberships`, `table_allocations`, `role_permissions`). Mọi truy vấn chỉ đếm
và đọc `information_schema`; không câu nào SELECT tên, số điện thoại hay ghi
chú khách, nên kết quả an toàn để chụp ảnh làm bằng chứng nghiệm thu.

Tham số là tên file trên remote — script tự tải về. Đó là chủ ý: diễn tập phải
chứng minh bản **trên Drive** dùng được, vì một bản local tốt không nói gì về
bản đã upload.

Database test phải **trống**: còn bảng thì script dừng, vì đó có thể không
phải database mình tưởng. Diễn tập lại thì `DROP DATABASE` rồi tạo lại.

Khi phục hồi một bản sao lưu **cũ hơn** schema hiện tại — ví dụ bản chụp trước
một migration vừa chạy — những bảng do migration mới tạo sẽ thiếu. Script đối
chiếu `schema_migrations` trong bản phục hồi với các file trong
`api/database/migrations` để phân biệt, và chỉ báo lỗi khi bản dump đã ngang
schema mới nhất mà vẫn thiếu bảng. Thiếu vì bản dump cũ thì nó ghi rõ là không
phải lỗi và vẫn chạy tiếp. Không phân biệt thì diễn tập báo đỏ mỗi lần khôi
phục bản cũ, và người trực học cách bỏ qua màu đỏ — đúng thói quen không được
phép có ở người đang khôi phục dữ liệu thật.

**Xoá database diễn tập ngay sau khi xong.** Nó chứa bản sao đầy đủ dữ liệu
khách, kể cả khi số điện thoại vẫn ở dạng mã hoá:

```bash
sudo mysql -e "DROP DATABASE gam21_restore_test;"
```

### 8.2 Kiểm tra sau khi phục hồi

Bước cuối là khởi động một API test trỏ vào database vừa phục hồi rồi đăng nhập
thật. Nếu bản phục hồi không còn tài khoản nào dùng được (ví dụ bản dump lấy từ
một database test đã bị dọn dữ liệu), seed một tài khoản nghiệm thu:

```bash
# Script từ chối mọi database không kết thúc bằng _test.
cd /srv/21gam/api
DB_NAME=gam21_restore_test DRILL_PASSWORD='<gõ-tay>' node scripts/restore-drill-seed.mjs
```

```bash
# Khởi động API test trỏ vào database vừa phục hồi (PORT khác API thật).
cd /srv/21gam/api
DB_NAME=gam21_restore_test PORT=3099 NODE_ENV=test npx tsx src/server.ts
```

```bash
# Đăng nhập và đọc dữ liệu nghiệp vụ. Mật khẩu đọc từ file, không nằm trên
# dòng lệnh, để nó không vào lịch sử shell hay vào `ps`.
curl -s -c /tmp/c.txt -X POST http://localhost:3099/api/v1/auth/login \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:5173' \
  -d @/tmp/login.json | head -c 300
curl -s -b /tmp/c.txt http://localhost:3099/api/v1/auth/sessions -H 'Origin: http://localhost:5173'
```

```bash
# Dọn: xoá database diễn tập, file đăng nhập tạm và cookie.
sudo mysql -e "DROP DATABASE gam21_restore_test;"
rm -f /tmp/login.json /tmp/c.txt
```

Đừng dán mật khẩu vào lịch sử shell hay vào ảnh nghiệm thu.

**`--set-gtid-purged=OFF` là điều kiện để diễn tập được.** Server bật binlog và
GTID, nên mysqldump mặc định nhúng `SET @@GLOBAL.GTID_PURGED` vào bản dump. Lệnh
đó làm mọi lần restore vào một database khác **trên cùng server** thất bại với
`GTID_PURGED cannot be changed: the added gtid set must not overlap with
GTID_EXECUTED` — mà đó đúng là cách mục 8.1 diễn tập. `backup-mysql.sh` và
`restore-mysql.sh` đều đã truyền cờ này. Đánh đổi: bản dump không mang trạng
thái GTID nên không dùng để khởi tạo một replica; 21GAM chạy một MySQL duy nhất
và mục đích của bản dump là phục hồi dữ liệu.

**Số điện thoại và khoá giải mã.** Bản dump chứa SĐT ở dạng đã mã hoá và
**không** chứa khoá. Sau khi phục hồi, SĐT chỉ đọc được nếu còn
`PHONE_ENCRYPTION_KEYS` và `PHONE_HMAC_KEYS` — hai khoá này phải được cất ở nơi
khác bản backup (mục 5 và `docs/security/phone-encryption-setup.md`). Một bản
sao lưu database đầy đủ nhưng mất khoá nghĩa là mất toàn bộ SĐT khách. Khi diễn
tập, kiểm luôn rằng khoá lấy lại được từ nơi cất bí mật, không chỉ kiểm rằng
database phục hồi được.

### 8.3 Phục hồi database vận hành

Đây là thao tác phá huỷ. Chỉ làm khi đã xác định đúng bản cần phục hồi, tốt
nhất là sau khi diễn tập ở mục 8.1 với chính bản đó.

```bash
sudo systemctl stop 21gam-api
sudo -u gam21 /srv/21gam/deploy/scripts/restore-mysql.sh \
  /srv/21gam/backups/21gam_YYYYMMDD_HHmm.sql.gz
sudo systemctl start 21gam-api
```

Nếu bản cần phục hồi chỉ còn trên Drive, tải về trước:

```bash
sudo -u gam21 rclone copyto gdrive-21gam:21GAM/backups/21gam_YYYYMMDD_HHmm.sql.gz \
  /srv/21gam/backups/21gam_YYYYMMDD_HHmm.sql.gz
```

Script tự chụp một bản an toàn của trạng thái hiện tại trước khi ghi đè, từ
chối chạy khi API còn sống, và bắt gõ đúng tên database để xác nhận.

## 9. Tự động triển khai từ `develop`

VPS tự kéo, không phải GitHub đẩy xuống. Nghĩa là không khóa riêng nào rời
khỏi máy chủ, không cần secret trên GitHub, và không phải mở thêm cổng nào.

Các script đã mang sẵn bit thực thi trong Git, nên không cần `chmod`. Nếu
bạn vẫn `chmod +x` một file mà Git lưu là `100644`, Git coi đó là thay đổi
chưa commit và script sẽ từ chối triển khai.

```bash
sudo cp /srv/21gam/deploy/systemd/21gam-deploy.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 21gam-deploy.timer
```

Cổng kiểm thử chạy test tích hợp MySQL nên cần một database test riêng, tạo
một lần:

```bash
sudo mysql -e "CREATE DATABASE IF NOT EXISTS gam21_platform_it_test
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
sudo mysql -e "GRANT ALL PRIVILEGES ON gam21_platform_it_test.* TO 'gam21'@'127.0.0.1';"
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21   DB_NAME=gam21_platform_it_test NODE_ENV=test pnpm db:migrate
```

### Nó làm gì

Mỗi 2 phút: `git fetch`, nếu `develop` không đổi thì thoát ngay (khoảng 1 giây).
Khi có bản mới:

1. **Cửa sổ giờ.** Từ 17:00 đến 05:00 là giờ mở cửa, script ghi log "đang hoãn"
   rồi thoát. Sáng hôm sau mới đẩy. Đổi bằng `DEPLOY_QUIET_FROM` /
   `DEPLOY_QUIET_UNTIL`, bỏ qua một lần bằng `DEPLOY_FORCE=1`.
2. **Cổng kiểm thử trước khi đụng database**: `typecheck`, `lint`,
   `build:staged` và `test` cho cả api lẫn web. Bản build ra thư mục tạm
   (`api/dist.next`, `web/.dist-next`), không ghi vào bản đang phục vụ khách.
   Hỏng ở bước nào thì lùi code về commit cũ, và cả database lẫn frontend
   đang chạy đều chưa hề bị đụng tới.
3. **Sao lưu**, rồi mới `db:migrate`.
4. Đổi `api/dist` sang `api/dist.prev` và đưa `dist.next` vào chỗ, khởi động
   lại API, **health check** trong 30 giây.
5. Health check hỏng thì **chỉ lùi code**, không đụng database.
6. API mới đã trả health 200 thì mới tới frontend: `publish-web.sh` hợp nhất
   `web/.dist-next` vào `web/dist` rồi đổi `index.html` bằng một lệnh
   `rename()` duy nhất.

Có cơ sở phụ trong `/etc/21gam/venues` (mục 13) thì bước 2 build thêm web cho
từng cơ sở, bước 4 khởi động lại và health check thêm `21gam-api@<slug>`, bước 6
publish thêm `web/dist-<slug>`; một cơ sở hỏng là lùi cả 3. Khi lùi, web chỉ
quay lại ở những cơ sở mà lần này đã kịp publish.

Mỗi lần chạy có tối đa 90 phút. Bị ngắt giữa chừng (quá hạn, máy khởi động lại) thì lần sau tự làm lại từ đầu, và
nhật ký có dòng "lần triển khai trước bị ngắt giữa chừng". Đổi hạn này trong repo thì phải copy lại file service như
lệnh ở trên; script không tự cài nó.

### Vì sao sắp xếp như vậy

Migration của dự án này chỉ thêm bảng và cột, **không có `DOWN`**. Nên cách
hoàn tác duy nhất ở tầng dữ liệu là phục hồi bản sao lưu — mà làm vậy sẽ xoá
mất những booking lễ tân vừa ghi trong mấy phút đó. Vì thế:

* Test chạy **trước** migration, để phần lớn lỗi bị chặn khi database còn
  nguyên vẹn và hoàn tác chỉ là đổi lại commit.
* Sao lưu chụp **ngay trước** migration chứ không phải đầu quy trình, nên nếu
  migration hỏng giữa chừng thì bản sao lưu chỉ cách đó vài giây.
* Health check hỏng sau migration thì chỉ lùi code: schema mới vẫn tương thích
  ngược với code cũ vì nó chỉ thêm chứ không bỏ.
* Không bước nào ghi vào bản đang phục vụ khách cho tới khi bản mới đã chứng
  minh là chạy được, và hoàn tác vì vậy không phải build lại gì (xem mục 9.1).

Nếu migration hỏng, script **dừng hẳn** và không tự phục hồi database — đó là
quyết định của con người, không phải của script. Bản sao lưu vừa chụp nằm
trong `/srv/21gam/backups`, phục hồi theo mục 8.

### Theo dõi

```bash
journalctl -u 21gam-deploy -n 50
```

```bash
sudo systemctl start 21gam-deploy.service
```

```bash
sudo DEPLOY_FORCE=1 /srv/21gam/deploy/scripts/auto-deploy.sh
```

`flock` chặn hai lần chạy chồng nhau, nên gọi tay trong lúc timer đang chạy là
vô hại.

### 9.1 Vì sao web không build thẳng vào `web/dist`

nginx trỏ `root` thẳng vào `/srv/21gam/web/dist`, còn `vite build` **xoá trắng
thư mục đích** trước khi ghi. Build tại chỗ nghĩa là trong suốt thời gian build
(30–60 giây):

* khách mở trang mới nhận 404 vì `index.html` chưa được ghi lại;
* khách đang mở sẵn tab cũ bấm sang một route lazy-load thì chunk cũ đã bị xoá
  còn chunk mới mang tên hash khác — trình duyệt báo *Failed to fetch
  dynamically imported module*. Đây chính là lỗi hay bị gọi là "nhảy bản".

Nên `build:staged` dựng ra `web/.dist-next` (ngoài tầm nginx), rồi
`publish-web.sh` làm ba việc theo đúng thứ tự này:

1. **copy thêm** asset mới vào `dist/assets`, không xoá gì — tên có hash nên
   trùng tên là trùng nội dung;
2. ghi sổ asset của bản này vào `dist/.releases/`;
3. đổi `index.html` bằng `rename()`, **sau khi** mọi chunk nó trỏ tới đã có mặt.

Thứ tự 1 rồi 3 là điểm cốt tử: đảo lại là tự tạo ra đúng cái lỗi đang muốn
tránh. Asset của **5 bản gần nhất** được giữ lại (`WEB_KEEP_RELEASES`), nên tab
mở lâu vẫn tải được chunk của bản cũ, mà thư mục cũng không phình ra vô hạn.

Phụ phẩm có ích: `dist/.releases/prev-index.html` giữ `index.html` của bản
trước, nên hoàn tác chỉ là một lệnh `rename()` nữa — không build lại gì:

```bash
sudo -u gam21 /srv/21gam/deploy/scripts/publish-web.sh rollback /srv/21gam
```

### 9.2 Cache: không có gì phải xoá

Dự án **không cần** bước gọi API xoá cache trong CI/CD, và sẽ không cần kể cả
khi thêm CDN. Toàn bộ nằm ở header do nginx gửi:

| Đường dẫn | Cache-Control | Vì sao |
| --- | --- | --- |
| `/index.html` (và mọi route SPA) | `no-cache` | Luôn hỏi lại server, nên luôn trỏ tới đúng chunk vừa deploy. Đây mới là thứ chặn lỗi "nhảy bản". |
| `/assets/*` | `public, max-age=31536000, immutable` | Tên có hash: nội dung đổi thì tên đổi, nên không bao giờ cần revalidate. |
| `favicon.svg`, `21gam-logo.png` | `public, max-age=3600, must-revalidate` | Trong `web/public`, **không có hash** trong tên nên không được cache vĩnh viễn. |

`no-cache` không phải "không được lưu": trình duyệt vẫn giữ bản cũ nhưng bắt
buộc hỏi lại server trước khi dùng.

Khi sửa các `location` này, nhớ **bẫy của nginx**: chỉ cần một `add_header`
trong `location` là toàn bộ `add_header` khai ở mức `server` bị mất cho những
phản hồi khớp `location` đó, kể cả khi chúng có `always`. Vì thế 4 header bảo
mật (5 ở bản Dev, thêm `X-Robots-Tag`) được lặp lại trong từng `location` có
`add_header` riêng. Bỏ sót một chỗ thì chính trang HTML — thứ mọi khách tải
đầu tiên — lại là thứ duy nhất không được bảo vệ.

## 10. Cập nhật tay

```bash
cd /srv/21gam
sudo -u gam21 /srv/21gam/deploy/scripts/backup-mysql.sh
sudo -u gam21 git pull --ff-only origin develop
sudo -u gam21 pnpm install --frozen-lockfile
cd api && sudo -u gam21 pnpm build:staged && sudo -u gam21 pnpm db:migrate
cd ../web && sudo -u gam21 pnpm build:staged
sudo -u gam21 rm -rf /srv/21gam/api/dist.prev
sudo -u gam21 mv /srv/21gam/api/dist /srv/21gam/api/dist.prev
sudo -u gam21 mv /srv/21gam/api/dist.next /srv/21gam/api/dist
sudo systemctl restart 21gam-api
# Chỉ đưa frontend lên sau khi API mới đã trả health 200.
curl -s -o /dev/null -w '%{http_code}
' http://127.0.0.1:3000/api/v1/health
sudo -u gam21 /srv/21gam/deploy/scripts/publish-web.sh publish /srv/21gam
```

Web là file tĩnh nên không cần restart nginx. Trình duyệt đang mở sẽ lấy bundle
mới ở lần tải lại sau, vì `index.html` được gửi kèm `Cache-Control: no-cache`.

## 11. Nghiệm thu sau khi triển khai

| Mã | Kiểm tra | Cách làm |
| --- | --- | --- |
| AC01 | HTTPS hợp lệ | Mở `https://APP_DOMAIN`, xem ổ khoá; `curl -I https://APP_DOMAIN` trả 200 |
| AC02 | Đăng nhập | Vào bằng tài khoản `auth:bootstrap`, rồi bằng một tài khoản lễ tân |
| AC03 | Ba máy đồng bộ | Ba điện thoại mở Layout; đổi bàn trên máy 1, hai máy kia đổi theo dưới 2 giây |
| AC04 | Bền dữ liệu | `sudo reboot`; sau khi máy lên, Booking/Visit/cụm bàn/lượt khách còn nguyên |
| AC05 | MySQL kín | `nmap -p 3306 APP_DOMAIN` từ máy ngoài: `filtered` hoặc `closed` |
| AC06 | SSE nối lại | Bật chế độ máy bay 10 giây rồi tắt; sàn tự cập nhật lại, không cần F5 |
| AC07 | Sao lưu | `ls /srv/21gam/backups` có file; chạy thử mục 8 trên database tạm |
| AC08 | Mobile/tablet | Mở trên điện thoại và máy tính bảng thật |
| AC10 | Chất lượng | `pnpm -r typecheck && pnpm -r lint && pnpm -r build` |

## 12. Khi có sự cố

| Triệu chứng | Nơi nhìn trước |
| --- | --- |
| API không lên | `sudo journalctl -u 21gam-api -n 50` — thường là `.env` thiếu biến |
| 502 Bad Gateway | API chết hoặc sai cổng: `sudo ss -ltnp \| grep 3000` |
| Đăng nhập xong lại văng ra | `WEB_ORIGIN` không khớp đúng origin trình duyệt đang dùng |
| 403 ở mọi thao tác ghi | Cũng là `WEB_ORIGIN`: middleware so sánh header `Origin` |
| Sàn không tự cập nhật | Kiểm tra `location = /api/v1/tables/stream` còn `proxy_buffering off` |
| Chứng chỉ sắp hết hạn | `sudo certbot renew --dry-run` |

## 13. Thêm một cơ sở

Mỗi cơ sở (21GAM, MID9, Blank) là một **tổ chức riêng** trong cùng database:
khách, tài khoản, booking, nhật ký tách hẳn. Một bộ code, một lần migrate; mỗi
cơ sở chạy một tiến trình API riêng (`ORGANIZATION_ID`/`VENUE_ID`/`PORT`) và
một bản build web riêng (`VITE_VENUE_ID`).

| Cơ sở | Tổ chức / venue | Subdomain | Cổng API | File sơ đồ |
|---|---|---|---|---|
| 21GAM | 1 / 1 | (hiện tại) | 3000 | — (dữ liệu nền mục 4) |
| MID9 | 11 / 11 | `mid9.gam21ofhanoi.com` | 3001 | `api/database/venues/venue-11.json` |
| Blank | 12 / 12 | `blank.gam21ofhanoi.com` | 3002 | `api/database/venues/venue-12.json` |

Id 2 bị bỏ qua vì `database/seeds/demo.sql` dùng tổ chức 2 làm cơ sở giả cho
test cách ly.

### 13.1 Dữ liệu nền cơ sở mới

File sơ đồ sinh từ sơ đồ bàn của web (`web/src/domain/venue-layout/`), nên toạ
độ trong DB và hình trên màn hình cùng một nguồn. Sửa sơ đồ thì sinh lại file
rồi nạp lại:

```bash
pnpm --dir web venues:export          # trên máy dev, commit 2 file JSON
```

Trên máy chủ, **sau khi backup** (mục 7.5):

```bash
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21 pnpm venue:provision --file database/venues/venue-11.json
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21 pnpm venue:provision --file database/venues/venue-12.json
```

Lệnh in database, cơ sở, số khu/bàn sẽ ghi, rồi bắt gõ đúng mã cơ sở (`MID9`,
`BLANK`). Nó ghi trong một transaction: tổ chức, venue, `venue_settings`
(`quick_times`, `export_zone_order` — thứ tự khu trong bản text Zalo), 7 nguồn
đặt bàn như mục "Dữ liệu nền", một tầng, các khu và bàn. Chạy lại an toàn: chỉ
cập nhật dòng có trong file, **không xoá** khu/bàn nào (bàn cũ có thể đã có
booking). Bàn bỏ khỏi sơ đồ vẫn nằm trong DB; muốn ẩn thì chuyển `status` sang
`RETIRED`, không `DELETE`.

**Nạp lại cho quán đang chạy sẽ ghi đè** `quick_times`, `booking_window`, `export_zone_order`, `guest_count_split`,
`highlight_tables`, giờ bắt đầu ngày kinh doanh, tên khu và tên bàn, kể cả giá trị quán đã tự chỉnh. Chỉ đổi vài cột
của bàn thì viết migration nhắm theo mã quán và mã bàn. Sức chứa mới của MID9 và Blank (22/12/2026) đi theo migration
`0086_mid9_blank_table_capacity.sql`, không cần nạp lại sơ đồ. Vị trí bàn của hai quán vẽ theo file sơ đồ trong web,
nên đổi chỗ B1/B2 của Blank có ngay khi triển khai web; toạ độ trong DB chỉ khớp lại ở lần nạp sau.

Lệnh từ chối và không ghi gì khi: file trỏ vào tổ chức/venue 1; tổ chức id đó
đã có với mã khác; venue id đó đã thuộc tổ chức khác.

Tài khoản nhận tiền VietQR (`venue_settings` khoá `payment.vietqr.*`, xem
`api/src/modules/bills/qr-config.ts`) không nạp ở đây: mỗi cơ sở có tài khoản
riêng, khai cùng cách như cơ sở 1 với `venue_id` của cơ sở đó. Chưa khai thì
màn thu tiền báo thiếu QR; thiếu cờ `payment.vietqr.is_demo` thì QR mang nhãn
DEMO.

### 13.2 Tài khoản ở cơ sở mới

Tên đăng nhập là duy nhất trên cả 3 cơ sở. Chủ quán dùng **một** tài khoản cho
cả 3: gắn tài khoản đã có vào tổ chức mới bằng `--existing-user` (không hỏi
mật khẩu, không cần `--display-name`, vẫn bắt gõ chuỗi xác nhận):

```bash
cd /srv/21gam/api && sudo -u gam21 env HOME=/home/gam21 pnpm auth:bootstrap --existing-user \
  --username <ten-dang-nhap-chu-quan> --organization-id 11 --venue-id 11 --role-code OWNER
```

Lặp lại với `--organization-id 12 --venue-id 12` cho Blank. Lệnh báo "đã là
thành viên" nếu chạy lần hai, "Không tìm thấy tài khoản" nếu username sai hoặc
đã khoá. Nhân viên từng cơ sở do chủ quán tạo ở trang Quản trị của cơ sở đó;
đặt tên có tiền tố cho khỏi trùng (`mid9.letan1`, `blank.letan1`).

Cookie phiên là host-only và phiên gắn với tổ chức của API đã cấp nó: đăng nhập
ở `mid9.` không vào được `blank.` hay cơ sở 1, phải đăng nhập riêng từng nơi.

### 13.3 API, web và nginx cho từng cơ sở

Mỗi cơ sở phụ là một file `/etc/21gam/venues/<slug>.env` (mẫu và giải thích
từng khoá: `deploy/venues/`). Tên file là `slug`: `mid9`, `blank`.

1. **DNS**: bản ghi A cho `mid9.gam21ofhanoi.com` và `blank.gam21ofhanoi.com`
   trỏ về IP của VPS. Đợi `dig +short mid9.gam21ofhanoi.com` ra đúng IP.
2. **Dữ liệu và tài khoản**: mục 13.1 và 13.2.
3. **File cơ sở**:

   ```bash
   sudo install -d -m 755 /etc/21gam/venues
   sudo install -m 644 /srv/21gam/deploy/venues/mid9.env.example /etc/21gam/venues/mid9.env
   sudo install -m 644 /srv/21gam/deploy/venues/blank.env.example /etc/21gam/venues/blank.env
   ```

4. **API**: unit template, cơ sở 1 (`21gam-api.service`) giữ nguyên.

   ```bash
   sudo cp /srv/21gam/deploy/systemd/21gam-api@.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now 21gam-api@mid9 21gam-api@blank
   curl -s http://127.0.0.1:3001/api/v1/health; curl -s http://127.0.0.1:3002/api/v1/health
   ```

   `journalctl -u 21gam-api@mid9 -n 5` phải thấy cổng 3001: biến của file cơ
   sở thắng `/srv/21gam/api/.env` vì dotenv không ghi đè biến đã có.

5. **Nginx + HTTPS**: làm như mục 6 cho từng subdomain, mỗi cơ sở một file
   site riêng (`21gam-mid9.conf`, `21gam-blank.conf`) — vhost HTTP tạm, lấy
   chứng chỉ, rồi nạp cấu hình thật với `API_PORT`/`WEB_ROOT` của cơ sở đó:

   ```bash
   sudo certbot certonly --webroot -w /var/www/html -d mid9.gam21ofhanoi.com \
     --agree-tos --register-unsafely-without-email --non-interactive
   sudo sed -e 's/APP_DOMAIN/mid9.gam21ofhanoi.com/g' -e 's/API_PORT/3001/g' \
     -e 's#WEB_ROOT#/srv/21gam/web/dist-mid9#g' /srv/21gam/deploy/nginx/21gam.conf.example \
     | sudo tee /etc/nginx/sites-available/21gam-mid9.conf >/dev/null
   sudo ln -sf /etc/nginx/sites-available/21gam-mid9.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```

   Blank: `blank.gam21ofhanoi.com`, cổng 3002, `/srv/21gam/web/dist-blank`.

6. **Build và đưa web lên lần đầu**:

   ```bash
   sudo DEPLOY_REBUILD=1 DEPLOY_FORCE=1 /srv/21gam/deploy/scripts/auto-deploy.sh
   ```

   Từ đây mỗi lần `develop` đổi, `auto-deploy.sh` tự làm cho cả 3 cơ sở (mục
   9): cổng kiểm thử và migration chạy một lần; web build thêm một bản cho mỗi
   file trong `/etc/21gam/venues` (ra `web/.dist-next-<slug>`); khởi động lại
   `21gam-api` và mọi `21gam-api@<slug>`; chỉ khi **mọi** API health 200 mới
   publish web của từng cơ sở vào `web/dist-<slug>`. Một cơ sở hỏng là lùi
   code và web của cả 3, vì chúng dùng chung một bản build api.

7. **Nghiệm thu từng subdomain**: đăng nhập, sơ đồ đúng cơ sở (MID9 có quầy
   bar 10 ghế, Blank không có quầy bar), tạo một booking thử rồi huỷ, Xuất
   text ra đúng thứ tự khu (MID9: V, D, Quầy Bar, E, G). Đăng nhập ở `mid9.`
   rồi mở `blank.`: phải bị đòi đăng nhập lại.

Backup (mục 7) đã gồm cả 3 cơ sở vì dùng chung database. Cổng 3001/3002, như
3000, không mở ở tường lửa (mục 2): chỉ nginx trên chính máy gọi tới.

## 14. Cổng quản trị chung cho 21GAM, MID9 và Blank

Tên miền `admin.gam21ofhanoi.com` dùng bản web production ở `web/dist`.
Ba đường dẫn `/v/1/admin`, `/v/11/admin`, `/v/12/admin` tương ứng với
API cổng 3000, 3001, 3002. Mỗi tab có quán riêng trên URL. Chuyển quán
tải lại trang và bỏ bộ lọc, mã hồ sơ, dữ liệu tạm của quán trước.

### Chuẩn bị

1. Kiểm tra ba API dùng chung database, tên cookie và cấu hình phiên như mục 13.
   Tài khoản cần membership đang hoạt động và vai trò OWNER hoặc ADMIN tại từng
   quán được quản lý. Xem mục 13.2 nếu cần gắn tài khoản chủ quán đã có. Không tự
   cấp quyền OWNER cho quản trị viên. Mỗi lần đăng nhập sẽ thay thế phiên cũ của
   tài khoản tại các quán được phép đăng nhập, theo quy tắc một phiên mỗi tổ chức.
2. Triển khai code API và web mới cho cả ba cơ sở. Để trống `ADMIN_ORIGIN`
   cho tới khi sẵn sàng chuyển. Giữ nguyên các giá trị `WEB_ORIGIN` hiện có.
3. Bản ghi DNS hiện tại là `admin A 160.187.229.79`, TTL 300 giây. Kiểm tra IP
   này vẫn là IP của VPS trước khi cấp chứng chỉ. Dùng vhost HTTP
   tạm ở mục 6 cho tên miền này để cấp chứng chỉ, rồi thay bằng cấu hình sau.

   ```bash
   sudo certbot certonly --webroot -w /var/www/html -d admin.gam21ofhanoi.com
   sudo install -m 644 /srv/21gam/deploy/nginx/admin.conf.example /etc/nginx/sites-available/21gam-admin.conf
   sudo ln -sf /etc/nginx/sites-available/21gam-admin.conf /etc/nginx/sites-enabled/
   ```

### Chuyển sang cổng chung

Thêm `ADMIN_ORIGIN=https://admin.gam21ofhanoi.com` vào `/srv/21gam/api/.env`.
Sau khi bật, API chỉ nhận đăng nhập quản trị từ cổng mới. Các cổng nhân viên
tiếp tục xác thực riêng. Giữ nguyên header Host, Origin và quy tắc
`proxy_cookie_path` trong cấu hình mẫu để cookie chỉ hoạt động trên host quản trị.

Trên cả 21GAM, MID9 và Blank, thay quy tắc chuyển hướng quản trị cũ bằng
quy tắc dưới đây trong cả hai khối HTTP và HTTPS như mẫu `21gam.conf.example`.
Chỉ áp dụng cho tên miền từng quán. Giữ nguyên cấu hình tên miền quản trị.

```nginx
location ~* ^/admin(/|$) { return 404; }
```

Nếu chỉ sửa đường dẫn, chạy `sudo nginx -t && sudo systemctl reload nginx`.
Khi thay đổi `ADMIN_ORIGIN`, cần khởi động lại cả ba API.

```bash
sudo nginx -t && sudo systemctl restart 21gam-api 21gam-api@mid9 21gam-api@blank && sudo systemctl reload nginx
```

### Kiểm tra và quay lại

- Kiểm tra `/admin`, `/admin/` và `/admin/reports` trên cả HTTP và HTTPS của từng
  quán đều trả 404, không chuyển hướng. Mở các đường dẫn `/v/1/admin`,
  `/v/11/admin`, `/v/12/admin` trên tên miền quản trị.
  Tài khoản chỉ có quyền tại một quán được đưa về trang tổng quan của quán đó
  nếu mở liên kết của quán khác. Đăng xuất rồi tải lại cả ba tab để kiểm tra.
- Trong **Báo cáo**, chọn **Tổng hợp 3 quán**. Cần `report.read` ở cả ba.
  So sánh với từng quán trên cùng khoảng ngày kinh doanh. Mốc hôm nay lấy theo
  quán đang chọn. Doanh thu chỉ tính bill đã thu, tiền chưa thu tách riêng.
  Nguồn đặt gộp theo mã, tỷ lệ và trung bình tính từ tổng gốc.
- Khi cần quay lại quản trị riêng từng quán, bỏ quy tắc 404 ở cả HTTP và HTTPS
  của từng quán, tắt site quản trị, bỏ `ADMIN_ORIGIN`
  rồi chạy lại lệnh kiểm tra, khởi động và nạp nginx ở trên. Người dùng đăng nhập
  lại ở từng quán. Không cần thay đổi schema.

## 15. Báo cáo tự cập nhật lên Google Sheet

Một tác vụ riêng đọc database rồi ghi số tổng của 21GAM, MID9 và Blank vào một file Google Sheet, 15 phút một lần.
Ai mở được file đều thấy cả ba quán. Quy tắc từng cột:
[thiết kế](superpowers/specs/2026-12-25-bao-cao-google-sheet-design.md).

1. **Google Cloud** (<https://console.cloud.google.com>): tạo một project, bật **Google Sheets API**, tạo một
   **service account** (không cần gán vai trò nào), rồi tạo khoá JSON cho nó. Khoá này là mật khẩu: không gửi qua chat,
   không commit.
2. **File Google Sheet**: bấm Chia sẻ, thêm email của service account (dạng `...@....iam.gserviceaccount.com`) với quyền
   **Người chỉnh sửa**. Không cần tạo tab: lần chạy đầu tự dựng.
3. **VPS**: chép khoá lên máy (ví dụ bằng `scp` vào `/tmp/google-sheets.json`), rồi:

   ```bash
   sudo install -o root -g gam21 -m 640 /tmp/google-sheets.json /etc/21gam/google-sheets.json
   rm /tmp/google-sheets.json
   sudo install -o root -g gam21 -m 640 /srv/21gam/deploy/env/sheet-report.env.example /etc/21gam/sheet-report.env
   sudo nano /etc/21gam/sheet-report.env   # điền SHEET_REPORT_ID, SHEET_REPORT_KEY_FILE=/etc/21gam/google-sheets.json
   sudo cp /srv/21gam/deploy/systemd/21gam-sheet-report.* /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

4. **Nạp từ đầu**, một lần, trước khi bật lịch (để các tháng nằm đúng thứ tự trong Tổng hợp):

   ```bash
   sudo -u gam21 bash -c 'set -a; . /etc/21gam/sheet-report.env; cd /srv/21gam/api && node dist/modules/sheet-report/sheet-report.cli.js --all'
   ```

   So doanh thu, số bill, số khách của vài ngày với trang Báo cáo của Admin. Khớp rồi mới bật lịch:

   ```bash
   sudo systemctl enable --now 21gam-sheet-report.timer
   systemctl list-timers 21gam-sheet-report.timer
   ```

Mỗi lần chạy ghi lại cả tháng hiện tại, và cả tháng trước cho đến hết ngày 5. Sửa bill cũ hơn thì chạy tay lệnh ở bước 4
với `--from YYYY-MM-DD --to YYYY-MM-DD` thay cho `--all`.

Quán còn bán trên iPOS thì Doanh thu và Tổng bill là số iPOS (mục 22). Nhập hoặc gỡ file, hay đổi ngày chuyển sang app, thì
trong hai ngày sau đó lần chạy thường tự ghi lại cả các tháng cũ liên quan.

**Thêm tháng cũ vào file đã có, hoặc lần đầu lên bản có số iPOS:** thử trên một bản sao của file trước. Tắt lịch **trước khi**
triển khai (`sudo systemctl stop 21gam-sheet-report.timer`), vì lần chạy kế tiếp ghi ngay vào file thật. Rồi chạy lệnh ở bước 4 với
`--all --refresh-formulas`: tab tháng cũ và khối của nó trong Tổng hợp được chèn đúng thứ tự; ô "Chi tiêu TB/Khách hàng",
"Doanh thu Local", cột Tỉ trọng của doanh thu và bill, dòng tuần đầu tháng và luật tô đỏ cột Kiểm tra của các tab đã dựng được ghi
lại theo công thức mới. Ô khác không bị đụng. Tỉ trọng doanh thu và bill chỉ tính trên đêm lấy số app, vì iPOS không chia nguồn. Xem xong thì bật lại lịch.
Lần chạy theo lịch không bao giờ có cờ này.

Ô "Cập nhật lúc" trong tab Tổng hợp chuyển đỏ là đã hơn 1 giờ không cập nhật trọn vẹn: xem
`journalctl -u 21gam-sheet-report -n 30`. Lỗi hay gặp: HTTP 403 (chưa chia sẻ file cho service account), "không thấy cột"
(có người đổi tên cột tự động; đặt lại tên cũ), "không còn là ngày" (có người chèn hoặc sắp xếp dòng).
Tắt hẳn: `sudo systemctl disable --now 21gam-sheet-report.timer`.

## 16. Bật kho cho một quán

Migration `0088_inventory_ledger.sql` thêm bảng kho, vai Thủ kho, bốn quyền `stock.*` và cổng đăng nhập `/kho`. Nó không sửa đơn, bill hay phiếu Bar/Bếp đang có.

1. Sao lưu, chạy migration, rồi đưa API và web lên như mục 10. Khi máy chủ có nhiều quán thì cả ba quán cùng có bảng; quán chưa tạo tài khoản Thủ kho thì chưa ai dùng.
2. Ở `/admin/accounts` của **đúng quán chạy thử**, tạo tài khoản vai Thủ kho.
3. Nạp danh mục hàng: chạy thử trước, đọc lại tên quán mà lệnh in ra, rồi mới ghi thật. Xem [stock-items-import.md](stock-items-import.md).
4. Thủ kho đăng nhập `/kho` và đếm toàn bộ hàng một lần. Đây là số đầu kỳ; hàng chưa đếm hiện "Chưa đếm đầu kỳ".
5. Admin mở `/admin/inventory`. Lấy vài mặt hàng, tính tay số đầu + nhập − hao và so với màn hình.

Nếu phải lùi: đưa code về bản trước. Bảng kho nằm yên, không ảnh hưởng bán hàng. Phiên Thủ kho đang mở sẽ không dùng được với bản code cũ.

## 17. Khai mức VAT theo hàng và món

Migration `0100_stock_item_vat.sql` chỉ thêm chỗ khai và quyền `stock.vat.manage` (Chủ quán, Admin). Nó không đổi mức VAT của quán nào và không điền sẵn mức cho món nào. Bill vẫn tính theo mức chung ở trang Cấu hình.

1. Chạy migration trước, rồi đưa API và web lên. Code cũ chạy bình thường trên database mới.
2. Muốn Kế toán hoặc Thủ kho tự khai: Admin tick “Khai VAT hàng và món” cho đúng người ở `/admin/accounts`.
3. Mở Tổng kho → **Mức VAT**, chọn quán, bấm **Chưa có mức** để xem món còn phải điền.

## 18. Mở tài khoản Kế toán

Migration `0101_accountant_role.sql` thêm vai Kế toán, quyền `accounting.read` và cổng `/ketoan`.

1. Chạy migration trước, rồi đưa API và web lên.
2. Ở `/admin/accounts` của **đúng quán**, tạo một tài khoản vai Kế toán. Mỗi quán một người, tài khoản không thấy quán khác.
3. Mặc định người này chỉ xem và xuất. Cần khai mức VAT thì tick “Khai VAT hàng và món”.
4. Gửi [huong-dan-ke-toan.md](huong-dan-ke-toan.md).

Nếu phải lùi code: phiên Kế toán đang mở sẽ không dùng được với bản cũ, các vai khác không bị ảnh hưởng.

## 19. Trừ hàng đã bán

Migration `0102_stock_recipes.sql` thêm bảng công thức, mốc bắt đầu trừ và quyền `stock.recipe.manage` (Chủ quán, Admin). Chạy xong thì số tồn của mọi quán vẫn như cũ, vì chưa quán nào bật.

1. Chạy migration trước, rồi đưa API và web lên. Code cũ chạy bình thường trên database mới.
2. Mở Tổng kho → **Công thức món**, chọn quán. Khai món bán nhiều trước; món không dùng hàng trong kho thì bấm **Không dùng hàng trong kho**.
3. Khi mọi món đang bán đều có công thức, bấm **Bắt đầu trừ** lúc quán chưa mở cửa, rồi đếm toàn bộ hàng ngay sau đó.
4. Sau lần đếm kế tiếp, mở Tổng kho → **Lệch kho**, lấy hai ba dòng đầu và so với cách tính tay.

Món lên thực đơn sau này phải được khai công thức. Chưa khai mà đã bán thì app báo “Chưa kết luận được” cho tới khi khai.

Nếu phải tắt: bấm **Ngừng trừ**. Công thức vẫn còn; bật lại thì tính từ lúc bật lại.

## 20. Báo cáo cuối ca tự gửi vào nhóm Zalo

Một tác vụ riêng gửi mỗi quán một tin mỗi ngày qua Zalo Bot. Mặc định tắt. Quy tắc:
[thiết kế](superpowers/specs/2026-12-26-bao-cao-zalo-design.md).

Migration `0104_zalo_report_deliveries.sql` chỉ thêm một bảng mới. Chạy migration trước, rồi làm các bước dưới.

1. **Đặt Bot Token lên VPS.** Mã này là mật khẩu: không gửi qua chat, không commit. Lệnh dưới không hiện mã khi dán và
   không để lại mã trong lịch sử lệnh. Chạy riêng dòng đầu, dán mã xong mới chạy các dòng sau:

   ```bash
   read -rsp 'Bot Token: ' T; echo; printf '%s' "$T" | sudo tee /etc/21gam/zalo-bot-token >/dev/null; unset T
   sudo chown root:gam21 /etc/21gam/zalo-bot-token && sudo chmod 640 /etc/21gam/zalo-bot-token
   sudo install -o root -g gam21 -m 640 /srv/21gam/deploy/env/zalo-report.env.example /etc/21gam/zalo-report.env
   sudo nano /etc/21gam/zalo-report.env   # điền ZALO_REPORT_TOKEN_FILE=/etc/21gam/zalo-bot-token
   ```

2. **Mời bot vào nhóm của từng quán**: Zalo Bot Creator → chọn bot → “Mời Bot vào nhóm” → gửi link vào nhóm; trưởng nhóm
   bấm link rồi **Xác nhận**. Gỡ bot khỏi nhóm thử trước, gói miễn phí có giới hạn số nhóm.

3. **Lấy mã nhóm.** Chạy lệnh dưới, rồi trong từng nhóm tag bot (hoặc trả lời một tin của bot) và nhắn tên quán:

   ```bash
   zalo() { sudo -u gam21 bash -c 'set -a; . /etc/21gam/zalo-report.env; cd /srv/21gam/api && node dist/modules/zalo-report/zalo-report.cli.js "$@"' _ "$@"; }
   zalo --find-chat
   ```

   Điền các mã vào `ZALO_REPORT_CHATS`. Kiểm lại từng mã đúng quán: khai nhầm là gửi doanh thu sang nhóm quán khác.

4. **Xem trước rồi gửi thử một quán:**

   ```bash
   zalo --preview                            # in tin của ca vừa chốt cho ba quán, không gửi
   zalo --resend YYYY-MM-DD --venue 11       # gửi thật một ngày của một quán
   ```

   So từng số với trang Báo cáo và Đối soát của Admin. Khớp rồi mới bật lịch:

   ```bash
   sudo cp /srv/21gam/deploy/systemd/21gam-zalo-report.* /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now 21gam-zalo-report.timer
   ```

Không thấy tin: `journalctl -u 21gam-zalo-report -n 30`. Trong ngày, lỗi tạm thời tự thử lại 10 phút một lần, tới 3 giờ 50
phút sau giờ gửi. `ZALO_401`: sai Bot Token. `ZALO_410`, `ZALO_422`: sai mã nhóm hoặc bot đã bị gỡ khỏi nhóm. `ZALO_429`: hết
hạn mức tin của tháng. Sửa xong thì gửi lại bằng `--resend`. `NO_REPLY`: không rõ Zalo đã nhận chưa, lần sau tự gửi thêm một
tin ghi “(Gửi lại)”.
Tắt hẳn: `sudo systemctl disable --now 21gam-zalo-report.timer`.

## 21. Bot đề xuất chi trên Telegram

Một bot nghe ba nhóm Telegram, mỗi quán một nhóm, và ghi đề xuất chi vào database chung. Mỗi lần đổi
trạng thái, bot thả biểu tượng lên tin đề xuất (👀 đã nhận, 👍 đã duyệt, 👎 từ chối, 🎉 đã chi, 🤔 chưa rõ lệnh nên không đổi
gì) và nhắn một dòng, ví dụ "Số 1 · mua đèn 700k đang ở trạng thái: Đã duyệt.". Trả lời dòng đó cũng như trả lời tin đề
xuất. Quy tắc:
[thiết kế](superpowers/specs/2026-12-29-leader-in-phieu-le-tan-telegram-design.md), Phần 5.

Migration `0108_spending_proposals.sql` chỉ thêm bảng và quyền. Chạy migration và đưa code lên trước, rồi làm lần lượt:

1. **Tạo bot.** Trong Telegram, mở chat với **@BotFather** (có dấu tích xanh), gõ `/newbot`, đặt tên và username. BotFather
   trả về một mã dạng `123456789:abc...`. Mã này là mật khẩu: không gửi qua chat, không chụp màn hình, không commit.

2. **Tắt Group Privacy, trước khi mời bot vào nhóm.** Vẫn ở BotFather: `/setprivacy` → chọn bot → **Disable**. Còn bật thì bot
   không đọc được `/đề xuất` có dấu. Đã lỡ mời bot vào nhóm trước đó thì xoá bot khỏi nhóm rồi mời lại.

3. **Đặt mã bot lên VPS.** Lệnh dưới không hiện mã khi dán và không để lại mã trong lịch sử lệnh. Chạy riêng dòng đầu, dán mã
   xong mới chạy các dòng sau:

   ```bash
   read -rsp 'Ma bot: ' T; echo; printf '%s' "$T" | sudo tee /etc/21gam/telegram-bot-token >/dev/null; unset T
   sudo chown root:gam21 /etc/21gam/telegram-bot-token && sudo chmod 640 /etc/21gam/telegram-bot-token
   ```

4. **Bật bot:**

   ```bash
   sudo cp /srv/21gam/deploy/systemd/21gam-telegram-bot.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now 21gam-telegram-bot
   journalctl -u 21gam-telegram-bot -n 20      # phải thấy "Bot @... đang nhận tin."
   ```

   Thấy dòng "Group Privacy đang bật" thì làm lại bước 2, rồi `sudo systemctl restart 21gam-telegram-bot`.

5. **Tạo ba nhóm và gắn quán.** Mời bot vào từng nhóm, nhắn một tin bất kỳ. Trong cài đặt nhóm, mục **Reactions** phải cho phép
   mọi biểu tượng, hoặc ít nhất 👀 👍 👎 🎉 🤔. Mục **Permissions** phải cho thành viên gửi tin, không thì bot không nhắn được
   dòng trạng thái. Rồi chạy:

   ```bash
   telegram() { sudo -u gam21 bash -c 'cd /srv/21gam/api && node dist/modules/spending/telegram.cli.js "$@"' _ "$@"; }
   telegram groups                  # in mã nhóm, tên nhóm và quán đang gắn
   telegram link <mã nhóm> 1        # 21GAM
   telegram link <mã nhóm> 11       # MID9
   telegram link <mã nhóm> 12       # Blank
   telegram groups                  # đọc lại: từng nhóm phải đúng quán
   ```

   Tin gửi trước khi gắn quán không được ghi. Gắn nhóm khác cho một quán thì nhóm cũ tự gỡ ra.

6. **Khai người duyệt và Kế toán.** Mỗi người nhắn một tin trong nhóm sau khi nhóm đã gắn quán. Chủ quán mở
   `/admin/spending` → **Người duyệt và Kế toán** và bật quyền ở **từng quán**: Chủ quán cần bật ở cả ba, quản lý MID9 và
   Blank chỉ ở hai quán đó. Xem kỹ @username, vì tên hiển thị ai cũng đặt trùng được. Người duyệt phải tắt chế độ admin
   **ẩn danh** trong nhóm, nếu không bot không biết ai đang duyệt.

7. **Thử một vòng** ở một nhóm: `/đề xuất thử 10k` → trả lời tin đó bằng `/duyệt` → Kế toán trả lời tin đó bằng một ảnh. Bot
   thả 👀, 👍, 🎉, nhắn ba dòng trạng thái, và trang Đề xuất chi có đủ ảnh.

**Không thấy bot phản ứng:** `journalctl -u 21gam-telegram-bot -n 30`. Trang Đề xuất chi cũng ghi "Bot nhận tin lần cuối lúc ...",
màu đỏ khi quá 10 phút. Telegram chỉ giữ tin khoảng 24 giờ: bot ngừng lâu hơn thì phải gửi lại đề xuất.

| Mã trong log | Nghĩa |
|---|---|
| `Mã bot sai hoặc đã bị đổi` | Đặt lại file mã ở bước 3 rồi `sudo systemctl restart 21gam-telegram-bot` |
| `TELEGRAM_409` | Một chương trình khác đang dùng cùng mã bot. Không rõ là gì thì đổi mã ngay |
| `TELEGRAM_400` khi thả biểu tượng | Nhóm không cho biểu tượng đó, xem bước 5. Đề xuất vẫn được ghi |
| `Không nhắn được trạng thái: TELEGRAM_400` hoặc `TELEGRAM_403` | Nhóm không cho bot gửi tin, xem bước 5. Đề xuất vẫn được ghi |
| `TELEGRAM_429` | Gọi quá nhiều, bot tự chờ đúng số giây Telegram yêu cầu |
| `NO_REPLY`, `HTTP_5xx` | Mạng hoặc Telegram đang lỗi, bot tự thử lại |
| `TOO_LARGE` | Ảnh gửi dạng file nặng quá 700 KB. Vẫn ghi "Đã chi", mở ảnh trong nhóm Telegram |

**Đổi mã khi lộ:** BotFather → `/revoke` → chọn bot. Mã cũ hỏng ngay. Đặt mã mới như bước 3 rồi
`sudo systemctl restart 21gam-telegram-bot`. Nhóm, người duyệt và đề xuất cũ giữ nguyên.

**Sau khi triển khai code mới:** bot tự chạy lại mỗi ngày một lần để nhận bản mới. Cần ngay thì restart như trên.

**Tắt hẳn:** `sudo systemctl disable --now 21gam-telegram-bot`. Trang Đề xuất chi vẫn xem được dữ liệu cũ.

## 22. Đối chiếu iPOS

Migration `0114_ipos_reconciliation.sql` thêm ba bảng riêng, quyền `ipos.import` (SuperAdmin, Admin Edit, Kế toán) và khai sẵn cửa hàng iPOS của MID9 và Blank. Nó chỉ thêm, không đổi bảng cũ. Không cần biến môi trường hay dịch vụ mới; nginx giữ `client_max_body_size 2m`.

Quán có cấu hình thì khu Kế toán có thẻ **Đối chiếu iPOS**. Kế toán xuất báo cáo D07 - Bảng kê chi tiết hoá đơn bán hàng trên iPOS (tối đa 3 tháng mỗi lần), bấm **Tải file D07**, xem trước rồi **Nhập**. Nhầm file thì bấm **Gỡ** ở lần nhập gần nhất. File iPOS có tên và số điện thoại khách: không đưa vào repo.

Migration `0116_ipos_reused_item_codes.sql` khai `reusedItemCodes` trong cấu hình `ipos` của MID9: các mã món từng dùng cho hai món khác nhau, báo cáo tách theo tên. Gặp thêm mã như vậy thì thêm vào danh sách này.

Migration `0115_ipos_bill_lines.sql` thêm bảng món của từng bill iPOS, cũng chỉ thêm. Món của các bill cũ nạp một lần từ file JSON gốc, sau khi đã nhập D07. Chạy trong `api/`, bỏ `--apply` để kiểm mà không ghi:

```bash
pnpm ipos:lines --venue=MID9 --file=/duong-dan/a.json --file=/duong-dan/b.json --apply
```

File JSON có thông tin khách: để ở thư mục tạm chỉ tài khoản chạy lệnh đọc được, xong thì xoá.

Quán có cấu hình này thì doanh thu mọi đêm lấy số iPOS, cho đến khi Chủ quán hoặc Admin đặt ngày chuyển ở **Tài chính → Đối chiếu iPOS**. Đừng khai cho quán đang thu tiền thật trên app mà chưa định đặt ngày ngay: doanh thu của quán đó sẽ trống cho tới khi có file.

Khai cho quán khác, ví dụ 21GAM: lấy mã cửa hàng là dãy số ở đầu tên sheet trong file D07 của quán đó, sao lưu, rồi chạy bằng tài khoản quản trị MySQL:

```sql
INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`)
VALUES (1, 1, 'ipos', JSON_OBJECT('storeId', '<ma-cua-hang>', 'prefixes', JSON_OBJECT(), 'codes', JSON_OBJECT()));
```

`prefixes` đổi phần chữ của mã bàn, ví dụ `{"VIP": "V"}` để `VIP 02` thành `V2`; `codes` đổi cả mã. Số 0 đứng đầu tự bỏ, nên `A01` khớp `A1` mà không cần khai. Tải lại trang là có thẻ, không phải khởi động lại API.
