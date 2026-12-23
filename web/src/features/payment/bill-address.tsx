/**
 * 403 — địa chỉ quán dưới tên quán trên tạm tính và hoá đơn, cả bản màn hình lẫn bản in 80mm.
 *
 * Quán chưa nhập thì không có dòng nào. Logo đặt ngay trên tên quán khi quán gửi file; hiện cố ý không vẽ gì thay thế.
 */
export function BillAddress({ address, print = false }: { address?: string | null; print?: boolean }) {
  if (!address) return null
  return <div className={print ? "c bill-address" : "bill-address"}>{address}</div>
}
