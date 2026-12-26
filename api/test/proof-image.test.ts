import { describe, expect, it } from 'vitest'

import { MAX_PROOF_BYTES, parseProofImage, stripImageMetadata } from '../src/modules/bills/proof-image.js'
import { jpegWithLocation, pngWithText } from './support/proof-images.js'

const code = (run: () => unknown) => {
  try { run() } catch (error) { return (error as { code: string }).code }
  return null
}

describe('ảnh chuyển khoản', () => {
  it('JPEG: bỏ EXIF có vị trí, chú thích và phần gắn sau ảnh; giữ dữ liệu ảnh', () => {
    const source = jpegWithLocation()
    expect(source.includes('GPS-21.03')).toBe(true)
    const { contentType, bytes } = stripImageMetadata(source)
    expect(contentType).toBe('image/jpeg')
    for (const secret of ['Exif', 'GPS-21.03', 'ghi chu rieng', 'VIDEO-SAU-ANH', 'XMP-GIUA-LUOT-QUET']) {
      expect(bytes.includes(secret), secret).toBe(false)
    }
    expect(bytes.includes('JFIF')).toBe(true)
    expect(bytes.includes('DU-LIEU-ANH')).toBe(true)
    expect(bytes.includes('LUOT-QUET-HAI')).toBe(true)
    expect(bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]))
  })

  it('PNG: bỏ tEXt và eXIf, giữ IDAT', () => {
    const { contentType, bytes } = stripImageMetadata(pngWithText())
    expect(contentType).toBe('image/png')
    expect(bytes.includes('GPS-21.03')).toBe(false)
    expect(bytes.includes('tEXt')).toBe(false)
    expect(bytes.includes('eXIf')).toBe(false)
    expect(bytes.includes('IDAT')).toBe(true)
  })

  it('từ chối file không phải ảnh, ảnh cụt và ảnh quá lớn', () => {
    for (const bytes of [
      Buffer.from('<svg onload=alert(1)>'), Buffer.from('GIF89a…'), Buffer.from('%PDF-1.7'),
      jpegWithLocation().subarray(0, 40), pngWithText().subarray(0, 40), Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0]),
    ]) expect(code(() => parseProofImage(bytes.toString('base64')))).toBe('INVALID_PROOF_IMAGE')
    for (const value of [undefined, '', 5, 'không phải base64']) expect(code(() => parseProofImage(value))).toBe('INVALID_PROOF_IMAGE')
    expect(code(() => parseProofImage(Buffer.alloc(MAX_PROOF_BYTES + 10).toString('base64')))).toBe('PROOF_IMAGE_TOO_LARGE')
  })
})
