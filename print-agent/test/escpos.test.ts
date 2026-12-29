import { describe, expect, it } from 'vitest'

import { toEscPos } from '../src/escpos.ts'

describe('lệnh ESC/POS', () => {
  it('khởi tạo, in ảnh theo dải, đẩy giấy, cắt', () => {
    const bits = Uint8Array.from({ length: 2 * 200 }, (_, index) => index & 255)
    const data = toEscPos({ width: 16, height: 200, bits })
    expect([...data.subarray(0, 2)]).toEqual([0x1b, 0x40])
    // GS v 0, 2 byte mỗi hàng, 128 hàng ở dải đầu, 72 hàng ở dải sau.
    const first = 2
    expect([...data.subarray(first, first + 8)]).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 128, 0])
    const second = first + 8 + 256
    expect([...data.subarray(second, second + 8)]).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 72, 0])
    expect(Buffer.concat([data.subarray(first + 8, second), data.subarray(second + 8, second + 8 + 144)]).equals(Buffer.from(bits))).toBe(true)
    expect([...data.subarray(second + 8 + 144)]).toEqual([0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0])
  })
})
