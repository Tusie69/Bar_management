import { describe, expect, it } from 'vitest'

import { READ_ONLY_ADMIN_PERMISSIONS } from '../src/auth/read-only-permissions.js'
import { tableKey, type IposConfig } from '../src/modules/ipos/ipos-config.js'

const mid9: IposConfig = { storeId: '1', prefixes: { VIP: 'V' }, codes: { BAR10: 'B10' } }
const blank: IposConfig = { storeId: '2', prefixes: {}, codes: { VIP1: 'VIP' } }

describe('tên bàn iPOS và mã bàn của app', () => {
  it.each([
    ['VIP 02 - KHU VIP', 'V2', mid9], ['BAR01 - KHU BAR', 'BAR1', mid9], ['BAR01', 'BAR1', mid9], ['BAR10', 'B10', mid9], ['B10', 'B10', mid9],
    ['D06 - TẦNG 2', 'D6', mid9], ['Social 01 - KHU SOCIAL', 'SOCIAL1', mid9],
    ['S03 - KHU S', 'S3', blank], ['Vip 1 - KHU VIP', 'VIP', blank], ['VIP', 'VIP', blank], ['N1 - Ngoài trời', 'N1', blank],
    ['Quán mời', null, blank], ['T1.BAR - KHU BAR', null, blank], ['Đứng', null, blank], ['', null, blank], ['VIP', null, mid9],
  ])('%s thành %s', (name, key, config) => {
    expect(tableKey(name, config)).toBe(key)
  })
})

it('Admin chỉ xem không nhập hay gỡ được file iPOS', () => {
  expect(READ_ONLY_ADMIN_PERMISSIONS).not.toContain('ipos.import')
})
