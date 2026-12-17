# Rê ngón tay để chọn nhiều bàn trong chế độ Ghép bàn

Ngày 16/12/2026. Thiết kế ngắn, đã chốt qua trao đổi với chủ dự án.

## Vì sao

Ghép nhiều ghế bar (MID9: 9 ghế thẳng hàng) phải chạm từng ghế. Chủ dự án muốn rê một đường qua các
ghế để chọn một lượt.

Đã cân nhắc làm ở thao tác giữ–kéo bàn ngoài chế độ Ghép (kéo bàn trống quét qua nhiều bàn rồi thả là
ghép ngay) và **bỏ**: kéo bàn ngoài chế độ Ghép đã mang nghĩa đổi bàn / đổi chỗ, quẹt nhầm gửi thẳng
lên máy chủ, ngón tay che bàn. Trong chế độ Ghép, rê chỉ đổi phần đang chọn, chưa gửi gì cho tới khi
bấm "Xác nhận ghép", nên sai không tốn gì.

## Hành vi

- Chỉ trong chế độ Ghép bàn (`pick.intent === "layout"`, vào bằng chạm đúp bàn trống hoặc nút Ghép).
- **Chạm vào bàn là bắt đầu rê ngay**, không phải giữ (chủ dự án chọn). Muốn cuộn sơ đồ thì đặt tay vào
  khoảng trống giữa các bàn. Chạm rồi nhấc tay không rê vẫn là chạm chọn/bỏ như hiện nay.
- **Kiểu "tô"**: bàn đầu tiên chưa được chọn → cả đường rê là *chọn thêm*; bàn đầu tiên đang được chọn →
  cả đường rê là *bỏ chọn*. Rê ngược lại không tự bỏ bàn.
- **Không sót**: kiểm tra cả đoạn thẳng giữa hai vị trí ngón tay liên tiếp, không chỉ điểm cuối.
- **Không quẹt nhầm**: một bàn chỉ tính khi ngón tay vào phần giữa ô (bỏ ~20% sát mép mỗi cạnh).
- **Bàn thuộc cụm**: rê qua là chọn/bỏ cả cụm, như chạm. Bàn thuộc cụm đang sửa (Sửa cụm): từng bàn.
- **Bàn không chọn được thì bỏ qua**, dòng gợi ý chế độ Ghép báo ngắn: bàn không trống (có khách,
  đã đặt), và bàn khác khu với bàn đầu tiên khi quán tắt ghép khác khu. Dùng chung luật với chạm chọn.
- Chuột (máy tính): nhấn giữ nút chuột rồi rê, cùng hành vi.

## Không làm

- Không đổi thao tác giữ–kéo bàn ngoài chế độ Ghép.
- Không tự xác nhận khi nhấc tay; vẫn bấm "Xác nhận ghép".
- Không đổi luật máy chủ (liền nhau, ký hiệu ghép, sức chứa, khác khu).

## Cách làm (để người viết code quyết chi tiết)

- Logic thuần trong `layout-merge.ts` (hoặc file mới cạnh nó): từ lựa chọn hiện tại, chế độ tô và
  danh sách bàn đi qua → lựa chọn mới + danh sách bàn bị bỏ qua kèm lý do. Có test.
- Hit-test theo đoạn thẳng với ô bàn thu nhỏ 20% trong `floor-canvas.tsx`, dùng toạ độ sơ đồ.
- Trong chế độ Ghép, ô bàn đặt `touch-action: none` để trình duyệt không cuộn khi tay đặt trên bàn;
  khoảng trống giữ cuộn như cũ.
