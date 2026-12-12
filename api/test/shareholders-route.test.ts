/** 12/12/2026: màn Cổ đông — kiểm tra đầu vào `POST /api/v1/le-tan/co-dong`. */
import { describe, expect, it } from 'vitest'

import { parseShareholderCreate } from '../src/modules/visits/receptionist-customer-lookup.route.js'

describe('parseShareholderCreate', () => {
  it('nhận tên + SĐT, cắt khoảng trắng, SĐT rỗng thành null', () => {
    expect(parseShareholderCreate({ name: '  Anh Tùng ', phoneNumber: ' 0901234678 ' }))
      .toEqual({ name: 'Anh Tùng', phoneNumber: '0901234678' })
    expect(parseShareholderCreate({ name: 'Chị Lan', phoneNumber: '' })).toEqual({ name: 'Chị Lan', phoneNumber: null })
    expect(parseShareholderCreate({ name: 'Chị Lan' })).toEqual({ name: 'Chị Lan', phoneNumber: null })
  })

  it('từ chối thiếu tên, trường lạ, kiểu sai', () => {
    for (const body of [null, [], { name: '' }, { name: '  ' }, { name: 'A', isShareholder: true }, { name: 'A', phoneNumber: 1 }, { name: 'x'.repeat(121) }]) {
      expect(() => parseShareholderCreate(body)).toThrow()
    }
  })
})
