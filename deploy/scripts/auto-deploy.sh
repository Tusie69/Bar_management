#!/usr/bin/env bash
# Tự động triển khai nhánh develop lên VPS.
#
# Chạy theo 21gam-deploy.timer (mỗi 2 phút). Không làm gì cả nếu develop không
# đổi, nên gọi thường xuyên là vô hại.
#
#   Chạy tay ngay:        sudo systemctl start 21gam-deploy.service
#   Bỏ qua cửa sổ giờ:    sudo DEPLOY_FORCE=1 /srv/21gam/deploy/scripts/auto-deploy.sh
#   Build lại tại chỗ:    sudo DEPLOY_REBUILD=1 DEPLOY_FORCE=1 .../auto-deploy.sh
#   Xem log:              journalctl -u 21gam-deploy -n 50
#
# DEPLOY_REBUILD dùng khi mã nguồn trên máy đã khớp develop nhưng bản build thì
# chưa — chẳng hạn vừa có ai đó `git pull` bằng tay. Không có nó, script thấy
# commit trùng nhau rồi thoát, và máy cứ phục vụ bundle cũ trong khi `git log`
# nói mọi thứ đã mới.
#
# Thứ tự các bước được chọn để một lần hỏng không làm sập quán:
#   1. Cổng kiểm thử (typecheck, lint, build, test) chạy TRƯỚC migration.
#      Code hỏng thì database chưa bị đụng tới, hoàn tác chỉ là đổi lại commit.
#   2. Sao lưu chạy trước migration, không phải trước git pull: nếu migration
#      hỏng giữa chừng thì bản sao lưu chỉ cách đó vài giây.
#   3. Migration của dự án này chỉ thêm bảng và cột, không có DOWN. Nên khi
#      health check hỏng SAU migration, script chỉ lùi CODE chứ không đụng
#      database: schema mới vẫn tương thích ngược với code cũ, còn khôi phục
#      database sẽ xoá mất những booking vừa ghi trong lúc đó.
#   4. Không bước nào ghi vào bản đang phục vụ khách cho tới khi bản mới đã
#      chứng minh là chạy được. api build ra dist.next rồi đổi tên; web build
#      ra .dist-next rồi publish-web.sh hợp nhất và đổi index.html bằng một
#      lệnh rename duy nhất, sau khi api mới trả health 200. Hoàn tác vì vậy
#      cũng không phải build lại gì.
set -uo pipefail

REPO=/srv/21gam
APP_USER=gam21
BRANCH="${DEPLOY_BRANCH:-develop}"
SERVICE=21gam-api
HEALTH_URL=http://127.0.0.1:3000/api/v1/health
# Giờ mở cửa: không tự triển khai trong khoảng này, đợi tới sáng.
QUIET_FROM="${DEPLOY_QUIET_FROM:-17}"
QUIET_UNTIL="${DEPLOY_QUIET_UNTIL:-5}"

log() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
die() { log "THẤT BẠI: $*"; exit 1; }
as_app() { sudo -u "$APP_USER" env HOME="$(getent passwd "$APP_USER" | cut -d: -f6)" "$@"; }

# Hai lần chạy chồng nhau sẽ build cùng một cây thư mục và phá nhau.
#
# Timer chạy mỗi 2 phút nên nếu bận thì bỏ qua là đúng: lần sau nó gọi lại
# ngay. Nhưng người gõ lệnh bằng tay thì không có "lần sau", mà lần timer chạy
# không-làm-gì chỉ giữ lock khoảng một giây — thua cuộc đua đó rồi bị từ chối
# là vô lý. Nên chạy tay thì đợi, chạy tự động thì bỏ qua.
exec 9>/var/lock/21gam-deploy.lock
if [ -n "${DEPLOY_FORCE:-}${DEPLOY_REBUILD:-}" ]; then
  flock -w 600 9 || { log "chờ 10 phút mà lần triển khai khác vẫn chưa xong, bỏ cuộc"; exit 1; }
else
  flock -n 9 || { log "một lần triển khai khác đang chạy, bỏ qua"; exit 0; }
fi

hour=$(date +%-H)
in_quiet_window() {
  if [ "$QUIET_FROM" -gt "$QUIET_UNTIL" ]; then
    [ "$hour" -ge "$QUIET_FROM" ] || [ "$hour" -lt "$QUIET_UNTIL" ]
  else
    [ "$hour" -ge "$QUIET_FROM" ] && [ "$hour" -lt "$QUIET_UNTIL" ]
  fi
}

cd "$REPO" || die "không vào được $REPO"

as_app git fetch -q origin "$BRANCH" || die "git fetch hỏng"
current=$(as_app git rev-parse HEAD)
target=$(as_app git rev-parse "origin/$BRANCH")
if [ "$current" = "$target" ] && [ -z "${DEPLOY_REBUILD:-}" ]; then exit 0; fi

# Có thay đổi thật. Giờ mới xét cửa sổ giờ, để log nói rõ là đang hoãn chứ
# không phải không thấy gì.
if [ -z "${DEPLOY_FORCE:-}" ] && in_quiet_window; then
  log "develop đã có ${target:0:7} nhưng đang trong giờ mở cửa (${QUIET_FROM}:00-${QUIET_UNTIL}:00), hoãn"
  exit 0
fi

if [ -n "$(as_app git status --porcelain)" ]; then
  die "cây làm việc có thay đổi chưa commit, không tự ghi đè"
fi

if [ "$current" = "$target" ]; then
  log "build lại tại chỗ ở ${current:0:7} (DEPLOY_REBUILD)"
else
  log "triển khai ${current:0:7} -> ${target:0:7}"
  as_app git log --oneline "$current..$target" | sed 's/^/    /'
fi

# Hoàn tác KHÔNG build lại. Bản build cũ của api còn nguyên ở dist.prev, còn
# index.html cũ của web nằm trong dist/.releases cùng với asset mà nó trỏ tới
# — trả về chỗ cũ mất một giây. Build lại mất vài phút, và đó là vài phút
# trang trắng ngay giữa lúc đang chữa cháy.
rollback() {
  log "hoàn tác về ${current:0:7}"
  as_app git reset -q --hard "$current"
  as_app pnpm install --frozen-lockfile >/dev/null 2>&1
  # Chỉ trả về khi đã kịp đổi thư mục. Hỏng ở cổng kiểm thử thì api/dist vẫn
  # đang là bản cũ, không có gì phải làm.
  if [ -d "$REPO/api/dist.prev" ]; then
    as_app rm -rf "$REPO/api/dist.broken"
    as_app mv "$REPO/api/dist" "$REPO/api/dist.broken"
    as_app mv "$REPO/api/dist.prev" "$REPO/api/dist" || log "CẢNH BÁO: không trả được api/dist cũ về chỗ"
  fi
  if [ -f "$REPO/web/dist/.releases/prev-index.html" ]; then
    as_app "$REPO/deploy/scripts/publish-web.sh" rollback "$REPO" | sed 's/^/    /'
  fi
  as_app rm -rf "$REPO/web/.dist-next" "$REPO/api/dist.next"
  systemctl restart "$SERVICE"
  log "đã quay lại bản cũ"
}

as_app git merge -q --ff-only "origin/$BRANCH" || die "không fast-forward được, cần xử lý tay"
as_app pnpm install --frozen-lockfile >/dev/null || { rollback; die "pnpm install hỏng"; }

# --- Cổng kiểm thử: chạy trước khi đụng vào database ---
#
# build:staged ghi ra api/dist.next và web/.dist-next, KHÔNG ghi vào bản đang
# chạy. Trước đây bước này gọi `pnpm build`, mà vite xoá trắng web/dist trước
# khi ghi — chính là thư mục nginx đang phục vụ. Hậu quả: một commit bị test
# chặn vẫn kịp xoá sạch frontend, và quán chỉ còn trang trắng cho tới khi
# rollback build xong. Dựng ở thư mục tạm thì build hỏng không ai nhìn thấy.
as_app rm -rf "$REPO/api/dist.next" "$REPO/api/dist.prev" "$REPO/web/.dist-next"
for part in api web; do
  for step in typecheck lint build:staged; do
    if ! (cd "$REPO/$part" && as_app pnpm "$step" >"/tmp/21gam-deploy-$part-${step%%:*}.log" 2>&1); then
      log "$part pnpm $step hỏng:"
      tail -15 "/tmp/21gam-deploy-$part-${step%%:*}.log" | sed 's/^/    /'
      rollback
      die "cổng kiểm thử chặn bản này"
    fi
  done
done
# Database test phải được migrate TRƯỚC khi chạy test. Thiếu bước này thì bất
# kỳ commit nào kèm migration mới cũng rớt cổng kiểm thử: code mới ghi giá trị
# mà CHECK constraint cũ chưa cho phép, và lỗi hiện ra như một bug nghiệp vụ
# chứ không phải như một database lạc hậu. Chỉ đụng vào database test.
if ! (cd "$REPO/api" && as_app env NODE_ENV=test DB_NAME=gam21_platform_it_test       pnpm db:migrate >/tmp/21gam-deploy-testmigrate.log 2>&1); then
  log "migrate database test hỏng:"; tail -10 /tmp/21gam-deploy-testmigrate.log | sed 's/^/    /'
  rollback; die "không chuẩn bị được database test"
fi

# Chạy cả test tích hợp MySQL, trên database test riêng. dotenv không ghi đè
# biến môi trường đã có, nên các biến truyền ở đây thắng api/.env. Fixture còn
# tự từ chối chạy nếu DB_NAME khác gam21_platform_it_test, nên database thật
# không thể bị truncate kể cả khi script này sai.
#
# Hai biến cuối bắt buộc phải ghi đè, nếu không 110 test rớt với lỗi 401:
#   SESSION_COOKIE_SECURE=true khiến cookie phiên chỉ đi qua HTTPS, mà
#   supertest gọi app qua HTTP thường nên cookie không bao giờ quay lại và mọi
#   request sau đăng nhập đều 401.
#   WEB_ORIGIN của production là https://<tên miền>, trong khi fixture gửi
#   Origin của môi trường dev; middleware so sánh hai giá trị này.
if ! (cd "$REPO/api" && as_app env RUN_MYSQL_INTEGRATION=1 NODE_ENV=test       DB_NAME=gam21_platform_it_test SESSION_COOKIE_SECURE=false       WEB_ORIGIN=http://localhost:5173 pnpm test >/tmp/21gam-deploy-test.log 2>&1); then
  log "api test hỏng:"; tail -20 /tmp/21gam-deploy-test.log | sed 's/^/    /'
  rollback; die "test chặn bản này"
fi
if ! (cd "$REPO/web" && as_app pnpm test >/tmp/21gam-deploy-webtest.log 2>&1); then
  log "web test hỏng:"; tail -20 /tmp/21gam-deploy-webtest.log | sed 's/^/    /'
  rollback; die "test chặn bản này"
fi
log "cổng kiểm thử: đạt"

# --- Từ đây mới đụng tới dữ liệu ---
as_app "$REPO/deploy/scripts/backup-mysql.sh" | sed 's/^/    /' || die "sao lưu hỏng, dừng trước migration"
(cd "$REPO/api" && as_app pnpm db:migrate >/tmp/21gam-deploy-migrate.log 2>&1) || {
  log "migration hỏng:"; tail -15 /tmp/21gam-deploy-migrate.log | sed 's/^/    /'
  die "migration hỏng giữa chừng. Bản sao lưu vừa chụp nằm trong /srv/21gam/backups; phục hồi bằng deploy/scripts/restore-mysql.sh"
}

# Đổi thư mục build của api thay vì ghi đè lên dist đang chạy. `tsc` không dọn
# outDir, nên ghi đè để lại file .js của những source đã xoá nằm lại mãi — và
# một import cũ sót lại vẫn nạp được chúng. Rename không giết process đang
# chạy: Linux giữ inode đã mở cho tới khi process đóng.
as_app mv "$REPO/api/dist" "$REPO/api/dist.prev" || { rollback; die "không đổi được api/dist"; }
as_app mv "$REPO/api/dist.next" "$REPO/api/dist" || { rollback; die "không đưa được bản build mới của api vào chỗ"; }

systemctl restart "$SERVICE"

healthy=0
for _ in $(seq 1 15); do
  sleep 2
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$HEALTH_URL")" = "200" ]; then
    healthy=1; break
  fi
done
if [ "$healthy" != "1" ]; then
  log "health check không lên sau 30 giây"
  journalctl -u "$SERVICE" -n 15 --no-pager | sed 's/^/    /'
  # Chỉ lùi code. Schema mới tương thích ngược, còn khôi phục database sẽ xoá
  # mất booking vừa ghi.
  rollback
  die "bản mới không chạy được, đã quay lại ${current:0:7}"
fi

# Frontend lên SAU KHI api mới đã trả health 200. Đảo thứ tự lại là có một
# khoảng bản web mới gọi API chưa tồn tại. Cả lần triển khai này chỉ có duy
# nhất một bước khách nhìn thấy: một lần đổi index.html, nguyên tử.
as_app "$REPO/deploy/scripts/publish-web.sh" publish "$REPO" | sed 's/^/    /' || {
  rollback; die "không đưa được bản web mới vào chỗ"
}
as_app rm -rf "$REPO/api/dist.prev"

log "xong: ${target:0:7} đang chạy, health 200"
