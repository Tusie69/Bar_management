/** Cấu hình iPOS của từng quán (`venue_settings`, khoá `ipos`). Quán không khai thì không có màn đối chiếu. */
import { readConfigObject, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'

export interface IposConfig {
  /** Mã cửa hàng, cũng là phần đầu của tên sheet trong file xuất. */
  storeId: string
  /** Đổi phần chữ của mã bàn: `VIP` → `V` thì `VIP 02` thành `V2`. */
  prefixes: Record<string, string>
  /** Đổi cả mã, xét trước `prefixes`. */
  codes: Record<string, string>
}

const textMap = (value: unknown): Record<string, string> =>
  typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {}

export async function readIposConfig(scope: VenueScope, executor?: QueryExecutor): Promise<IposConfig | null> {
  const stored = await readConfigObject(scope, 'ipos', executor)
  if (typeof stored.storeId !== 'string' || !/^\d+$/.test(stored.storeId)) return null
  return { storeId: stored.storeId, prefixes: textMap(stored.prefixes), codes: textMap(stored.codes) }
}

/**
 * Khoá so bàn, dùng cho CẢ tên bàn iPOS lẫn mã bàn của app nên `BAR01` và `BAR1` là một.
 * `null` là tên không phải mã bàn, ví dụ bàn quán mời hoặc bàn mang tên người.
 */
export function tableKey(name: string, config: IposConfig): string | null {
  const code = name.split(' - ')[0]!.normalize('NFC').toLocaleUpperCase('vi').replace(/\s+/g, '')
  const parts = /^([A-ZĐ]+)0*(\d+)$/.exec(code)
  const plain = parts ? `${parts[1]}${parts[2]}` : code
  const renamed = config.codes[plain]
  if (renamed) return renamed
  if (parts) return `${config.prefixes[parts[1]!] ?? parts[1]}${parts[2]}`
  return Object.values(config.codes).includes(code) ? code : null
}
