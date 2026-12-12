# Tách từng bàn khỏi cụm, ngay trên sơ đồ — thiết kế ngắn

Ngày: 13/12/2026 · Người duyệt: Tutuong ("Cả hai cách")

## Vì sao

"Tách bàn" trên một cụm bàn TRỐNG gọi `POST /tables/groups/:id/dissolve`: mọi bàn trong cụm thành bàn đơn.
Lễ tân chỉ muốn bỏ một (hoặc vài) bàn ra, cụm còn lại giữ nguyên ký hiệu. Máy chủ chưa có lệnh nào làm
được việc đó. Cụm đang có khách/booking thì hộp Tách bàn đã chọn được bàn giữ lại (`/split`), không đổi.

## Mục tiêu / không làm

- Bỏ riêng bàn khỏi cụm trống, giữ danh tính cụm (G01…). Còn dưới 2 bàn thì cụm tự giải tán.
- Làm được trên sơ đồ bằng hai cách: chế độ **Sửa cụm** và **kéo bàn ra chỗ trống**.
- Không làm: đổi hộp Tách bàn hiện có (vẫn tách hết), tách cụm có khách bằng thao tác mới (dùng hộp cũ).

## Máy chủ

`POST /api/v1/tables/groups/:id/members/remove` — quyền `table.group.manage`, có Idempotency-Key
(`table.group.remove_members`). Body `{version, tableIds | tableCodes}`.

- Cụm đã giải tán → 409 `TABLE_GROUP_ALREADY_DISSOLVED`; sai version → 409 `TABLE_GROUP_VERSION_CONFLICT`.
- Bàn không thuộc cụm → 409 `TABLE_NOT_IN_GROUP`. Không chọn bàn nào → 400 `INVALID_TABLE_CODES`.
- Cụm đang có khách/được giữ → 409 `TABLE_GROUP_IN_USE` (như dissolve).
- Còn ≥ 2 bàn: các bàn bỏ ra nhận `left_at`, `left_reason='MEMBER_REMOVED'`; phần còn lại phải liền kề
  (cùng luật `assertAdjacency` khi ghép); version +1; nhật ký `TABLE_GROUP_MEMBERS_REMOVED`.
- Còn < 2 bàn: đi đúng đường dissolve trong cùng transaction.
- Trả `{operationId, changeSeq, summary, undoable:false, groupId, status:'ACTIVE'|'DISSOLVED',
  group: LayoutGroupView|null, releasedTableIds}`. Lịch sử chỉ thêm, không xoá.

## Web

- `api.removeTableGroupMembers({groupId, version, tableIds})` cho HTTP và bản mô phỏng.
- **Sửa cụm**: chạm đúp (hoặc nút Ghép bàn) trên một bàn của cụm trống → chế độ Ghép mở với cụm chọn sẵn,
  tiêu đề "Sửa cụm G01". Chạm bàn trong cụm: bỏ/chọn lại riêng bàn đó (bàn bỏ ra viền đỏ đứt). Chạm bàn
  trống ngoài: thêm cả nhóm của nó như cũ. Nút xác nhận: "Tách B5" / "Cập nhật cụm" / "Tách cụm".
  Lưu: chỉ bỏ → remove (hoặc dissolve nếu còn < 2); chỉ thêm → add; cả hai → remove rồi add
  (version +1), hoặc dissolve rồi tạo cụm mới khi phần giữ lại < 2.
- **Kéo ra**: kéo một bàn của cụm trống, thả vào chỗ trống trên sơ đồ → bỏ bàn đó khỏi cụm. Nhãn kéo:
  "Thả ra chỗ trống để tách B5". Toast "Đã tách B5 khỏi cụm G01" + Hoàn tác (ghép lại vào cụm, hoặc tạo
  lại cụm nếu cụm đã giải tán). Thả lại lên chính bàn đó / ngoài sơ đồ: không làm gì.

## Để người làm tự quyết

Màu, chữ phụ, vị trí chip bàn bị bỏ ra trong thanh Sửa cụm.
