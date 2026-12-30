import type { Bitmap } from './ticket.ts'

/** Gửi ảnh thành từng dải: nhiều máy in rẻ không nhận được một ảnh cao cả phiếu. */
const BAND = 128

export function toEscPos({ width, height, bits }: Bitmap): Buffer {
  const stride = width / 8
  const parts = [Buffer.from([0x1b, 0x40])]
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top)
    parts.push(Buffer.from([0x1d, 0x76, 0x30, 0, stride & 255, stride >> 8, rows & 255, rows >> 8]))
    parts.push(Buffer.from(bits.subarray(top * stride, (top + rows) * stride)))
  }
  // Đẩy giấy qua thanh xé rồi cắt; máy không có dao cắt thì bỏ qua lệnh cuối.
  parts.push(Buffer.from([0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0]))
  return Buffer.concat(parts)
}
