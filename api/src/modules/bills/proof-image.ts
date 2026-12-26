/**
 * Đợt 3, Việc 1 — kiểm và làm sạch ảnh chuyển khoản trước khi lưu.
 *
 * Trình duyệt đã vẽ lại ảnh nên thường không còn thông tin vị trí, nhưng máy chủ không dựa vào điều đó: ảnh được đọc theo
 * đúng cấu trúc JPEG hoặc PNG và chỉ những phần cần để hiện ảnh được giữ lại. File không đúng cấu trúc thì bị từ chối.
 */
import { AppError } from '../../errors/app-error.js'

/** Thân JSON của API giới hạn 1 MB và base64 phình thêm một phần ba, nên đây là mức lớn nhất gửi lên được. */
export const MAX_PROOF_BYTES = 700 * 1024
const MAX_BASE64_LENGTH = Math.ceil(MAX_PROOF_BYTES / 3) * 4

export type ProofContentType = 'image/jpeg' | 'image/png'

export interface ProofImage {
  contentType: ProofContentType
  bytes: Buffer
}

const invalid = () => new AppError(422, 'INVALID_PROOF_IMAGE', 'File không phải ảnh JPEG hoặc PNG, hoặc ảnh bị hỏng.')

function stripJpeg(source: Buffer): Buffer {
  const kept: Buffer[] = [source.subarray(0, 2)]
  let offset = 2
  let hasFrame = false
  while (offset + 4 <= source.length) {
    if (source[offset] !== 0xff) throw invalid()
    const marker = source[offset + 1]!
    if (marker === 0xff) { offset += 1; continue }
    const length = source.readUInt16BE(offset + 2)
    const end = offset + 2 + length
    if (length < 2 || end > source.length) throw invalid()
    if (marker === 0xda) {
      const close = source.lastIndexOf(Buffer.from([0xff, 0xd9]))
      // Bỏ mọi thứ sau dấu kết thúc ảnh: điện thoại hay gắn video hoặc bản đồ độ sâu vào đó.
      if (!hasFrame || close < end) throw invalid()
      kept.push(...scanSegments(source, offset, close))
      kept.push(Buffer.from([0xff, 0xd9]))
      return Buffer.concat(kept)
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) hasFrame = true
    // APP0 (JFIF) và APP14 (hệ màu Adobe) cần để hiện đúng ảnh; EXIF, XMP, ICC và chú thích thì bỏ.
    const isMetadata = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe
    if (!isMetadata) kept.push(source.subarray(offset, end))
    offset = end
  }
  throw invalid()
}

/** Phần dữ liệu điểm ảnh, dừng ở dấu kết thúc đầu tiên; bảng xen giữa các lượt quét của ảnh progressive được giữ. */
function scanSegments(source: Buffer, start: number, close: number): Buffer[] {
  const kept: Buffer[] = []
  let from = start
  let offset = start + 2 + source.readUInt16BE(start + 2)
  while (offset < close) {
    if (source[offset] !== 0xff) { offset += 1; continue }
    const marker = source[offset + 1]!
    if (marker === 0x00 || marker === 0xff || (marker >= 0xd0 && marker <= 0xd7)) { offset += marker === 0xff ? 1 : 2; continue }
    if (marker === 0xd9) break
    const end = offset + 2 + source.readUInt16BE(offset + 2)
    if (end > close) throw invalid()
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      kept.push(source.subarray(from, offset))
      from = end
    }
    offset = end
  }
  kept.push(source.subarray(from, Math.min(offset, close)))
  return kept
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs'])

function stripPng(source: Buffer): Buffer {
  const kept: Buffer[] = [PNG_SIGNATURE]
  let offset = PNG_SIGNATURE.length
  let hasData = false
  while (offset + 12 <= source.length) {
    const end = offset + 12 + source.readUInt32BE(offset)
    if (end > source.length) throw invalid()
    const type = source.toString('latin1', offset + 4, offset + 8)
    if (offset === PNG_SIGNATURE.length && type !== 'IHDR') throw invalid()
    if (type === 'IDAT') hasData = true
    if (PNG_KEPT.has(type)) kept.push(source.subarray(offset, end))
    if (type === 'IEND') {
      if (!hasData) throw invalid()
      return Buffer.concat(kept)
    }
    offset = end
  }
  throw invalid()
}

export function stripImageMetadata(source: Buffer): ProofImage {
  if (source.length > 4 && source[0] === 0xff && source[1] === 0xd8) {
    return { contentType: 'image/jpeg', bytes: stripJpeg(source) }
  }
  if (source.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return { contentType: 'image/png', bytes: stripPng(source) }
  }
  throw invalid()
}

/** Ảnh gửi lên dạng base64 trong thân JSON. Loại ảnh đọc từ nội dung file, không tin lời khai của máy gửi. */
export function parseProofImage(value: unknown): ProofImage {
  if (typeof value !== 'string' || !value) throw invalid()
  if (value.length > MAX_BASE64_LENGTH) {
    throw new AppError(413, 'PROOF_IMAGE_TOO_LARGE', 'Ảnh quá lớn. Mỗi ảnh tối đa 700 KB.')
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid()
  return stripImageMetadata(Buffer.from(value, 'base64'))
}
