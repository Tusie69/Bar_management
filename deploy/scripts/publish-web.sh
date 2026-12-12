#!/usr/bin/env bash
# Đưa bản build web đã dựng sẵn vào thư mục nginx đang phục vụ, không để lại
# một mili-giây nào thiếu file.
#
#   publish  <repo>   hợp nhất web/.dist-next vào web/dist rồi đổi index.html
#   rollback <repo>   trả index.html về bản ngay trước đó
#
#   publish  <repo> <slug>   cùng việc đó cho một cơ sở phụ (deploy/venues):
#   rollback <repo> <slug>   web/.dist-next-<slug> vào web/dist-<slug>
#
# VẤN ĐỀ script này giải quyết
#
# nginx trỏ root thẳng vào web/dist, còn `vite build` mặc định XOÁ TRẮNG thư
# mục đích trước khi ghi. Build tại chỗ nghĩa là trong suốt thời gian build:
#   - khách mở trang mới nhận 404 vì index.html chưa được ghi lại,
#   - khách đang mở sẵn tab cũ bấm sang route lazy-load thì chunk cũ đã bị xoá
#     còn chunk mới mang tên hash khác, trình duyệt báo "Failed to fetch
#     dynamically imported module" — đúng cái lỗi hay bị gọi là "nhảy bản".
#
# CÁCH LÀM
#
#   1. Bản mới được dựng ở web/.dist-next, NGOÀI tầm nginx (xem script
#      build:staged trong web/package.json). Build hỏng cũng không ai thấy.
#   2. Asset mới được COPY THÊM vào dist/assets, không xoá gì. Tên có hash nên
#      trùng tên là trùng nội dung, và bản cũ vẫn phục vụ được các tab đang mở.
#   3. index.html đổi bằng rename() — nguyên tử. Khách thấy đúng bản cũ hoặc
#      đúng bản mới, không bao giờ thấy một bản trỏ tới chunk chưa tồn tại.
#   4. Asset của WEB_KEEP_RELEASES bản gần nhất được giữ lại, cũ hơn thì xoá.
#      Vừa cứu các tab mở lâu, vừa không để thư mục phình ra vô hạn.
#
# Thứ tự 2 rồi 3 là điểm cốt tử: chunk phải có mặt TRƯỚC khi index.html trỏ
# tới nó. Đảo lại là tự tạo ra đúng cái lỗi đang muốn tránh.
set -uo pipefail

CMD="${1:-publish}"
REPO="${2:-/srv/21gam}"
SLUG="${3:-}"
WEB="$REPO/web"
# Không có slug: cơ sở 1, đúng hành vi cũ. Có slug: thư mục riêng của cơ sở đó,
# cùng cách đổi index.html nguyên tử và cùng sổ giữ bản, nhưng không đụng dist/.
if [ -n "$SLUG" ]; then
  case "$SLUG" in
    *[!a-z0-9-]*) printf 'slug chỉ gồm a-z, 0-9, -: %s\n' "$SLUG"; exit 1 ;;
  esac
  STAGE="$WEB/.dist-next-$SLUG"
  LIVE="$WEB/dist-$SLUG"
else
  STAGE="$WEB/.dist-next"
  LIVE="$WEB/dist"
fi
RELDIR="$LIVE/.releases"
PREV_INDEX="$RELDIR/prev-index.html"
KEEP="${WEB_KEEP_RELEASES:-5}"

log() { printf '%s [publish-web%s] %s\n' "$(date '+%H:%M:%S')" "${SLUG:+ $SLUG}" "$*"; }
die() { log "THẤT BẠI: $*"; exit 1; }

case "$CMD" in
  publish|rollback) ;;
  *) die "lệnh không hiểu: $CMD (chỉ có publish hoặc rollback)" ;;
esac

# --- rollback: trả index.html cũ về, asset cũ vẫn còn nhờ bước giữ bản ---
#
# Không build lại gì cả. Build lại lúc đang chữa cháy là thêm vài phút trang
# trắng vào đúng lúc không chịu nổi.
if [ "$CMD" = rollback ]; then
  [ -f "$PREV_INDEX" ] || die "không có bản index.html trước đó để quay về"
  cp -p "$PREV_INDEX" "$LIVE/.index.html.rollback" || die "không copy được bản cũ"
  mv -f "$LIVE/.index.html.rollback" "$LIVE/index.html" || die "không đổi được index.html"
  rm -f "$PREV_INDEX"
  log "đã trả index.html về bản trước"
  exit 0
fi

# --- publish ---
[ -f "$STAGE/index.html" ] || die "$STAGE không có index.html, chưa build xong?"

mkdir -p "$LIVE" "$RELDIR" || die "không tạo được $RELDIR"

# Lần chạy đầu tiên trên một máy đã phục vụ khách từ trước: dist có sẵn một
# bản đang chạy nhưng CHƯA có sổ nào. Không nhận nó làm "bản 0" thì bước dọn ở
# dưới coi toàn bộ asset của bản đang chạy là rác và xoá sạch — rồi rollback
# trỏ vào chunk đã bị xoá, đúng cái lỗi script này sinh ra để chặn. Phải đứng
# TRƯỚC bước copy, để sổ này ghi đúng hiện trạng cũ chứ không lẫn file mới.
if [ -f "$LIVE/index.html" ] && ! ls "$RELDIR"/[0-9]*.txt >/dev/null 2>&1; then
  seed="$RELDIR/0000000000-0.txt"
  (cd "$LIVE" && find assets -type f 2>/dev/null | sort) > "$seed"
  log "nhận bản đang chạy làm bản 0 ($(wc -l < "$seed") asset)"
fi

# Bước 1: copy mọi file TRỪ index.html.
#
# assets/ dùng cp -n: tên có hash nên file trùng tên là file trùng nội dung,
# ghi đè chỉ tạo ra một khoảnh khắc file đọc dở. Phần còn lại (favicon, logo —
# không có hash) thì phải ghi đè, nhưng ghi qua file tạm rồi rename để không
# ai đọc được nửa file.
copied=0
while IFS= read -r -d '' rel; do
  rel="${rel#./}"
  src="$STAGE/$rel"
  dest="$LIVE/$rel"
  mkdir -p "$(dirname "$dest")" || die "không tạo được thư mục cho $rel"
  case "$rel" in
    assets/*)
      [ -e "$dest" ] && continue
      cp -p "$src" "$dest" || die "không copy được $rel"
      ;;
    *)
      cp -p "$src" "$dest.tmp.$$" || die "không copy được $rel"
      mv -f "$dest.tmp.$$" "$dest" || die "không đổi được $rel"
      ;;
  esac
  copied=$((copied + 1))
done < <(cd "$STAGE" && find . -type f ! -name index.html -print0)
log "thêm $copied file mới vào dist"

# Bước 2: ghi sổ asset của bản này, để bước dọn biết asset nào còn được dùng.
manifest="$RELDIR/$(date +%s)-$$.txt"
(cd "$STAGE" && find assets -type f 2>/dev/null | sort) > "$manifest"
[ -s "$manifest" ] || log "cảnh báo: bản này không có file nào trong assets/"

# Bước 3: giữ lại index.html đang chạy rồi đổi sang bản mới, nguyên tử.
if [ -f "$LIVE/index.html" ]; then
  cp -p "$LIVE/index.html" "$PREV_INDEX.tmp.$$" && mv -f "$PREV_INDEX.tmp.$$" "$PREV_INDEX"
fi
cp -p "$STAGE/index.html" "$LIVE/.index.html.new" || die "không copy được index.html mới"
mv -f "$LIVE/.index.html.new" "$LIVE/index.html" || die "không đổi được index.html"
log "index.html đã trỏ sang bản mới"

# Bước 4: dọn asset của những bản quá cũ.
#
# Tên sổ bắt đầu bằng unix timestamp 10 chữ số nên sort chữ cái cũng là sort
# thời gian. Giữ $KEEP sổ mới nhất, xoá sổ cũ hơn, rồi xoá asset không còn sổ
# nào nhắc tới.
ls -1 "$RELDIR" 2>/dev/null | grep -E '^[0-9]+-[0-9]+\.txt$' | sort -r | tail -n "+$((KEEP + 1))" |
  while IFS= read -r old; do rm -f "$RELDIR/$old"; done

kept=$(cat "$RELDIR"/*.txt 2>/dev/null | sort -u)
# Chốt an toàn: sổ rỗng thì KHÔNG xoá gì. Một lỗi ở bước ghi sổ không được
# phép biến thành xoá sạch asset của bản đang chạy.
if [ -n "$kept" ]; then
  removed=0
  while IFS= read -r orphan; do
    [ -n "$orphan" ] || continue
    rm -f "$LIVE/$orphan" && removed=$((removed + 1))
  done < <(comm -23 <(cd "$LIVE" && find assets -type f 2>/dev/null | sort) <(printf '%s\n' "$kept"))
  find "$LIVE/assets" -type d -empty -delete 2>/dev/null
  log "giữ $KEEP bản gần nhất, xoá $removed asset quá cũ"
else
  log "cảnh báo: không đọc được sổ bản nào, bỏ qua bước dọn"
fi

rm -rf "$STAGE"
log "xong"
