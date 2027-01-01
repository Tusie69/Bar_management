/** Cấu hình iPOS của từng quán (`venue_settings`, khoá `ipos`). Quán không khai thì không có màn đối chiếu. */
import { readConfigObject, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'

export interface IposConfig {
  /** Mã cửa hàng, cũng là phần đầu của tên sheet trong file xuất. */
  storeId: string
  /** Đổi phần chữ của mã bàn: `VIP` → `V` thì `VIP 02` thành `V2`. */
  prefixes: Record<string, string>
  /** Đổi cả mã, xét trước `prefixes`. */
  codes: Record<string, string>
  /** Mã món iPOS từng dùng cho hai món khác nhau: báo cáo món phải tách theo tên, không gộp theo mã. */
  reusedItemCodes: string[]
  /** Đêm đầu tiên lấy doanh thu từ app (`YYYY-MM-DD`). Trống là mọi đêm còn lấy số iPOS. */
  appFrom: string | null
  /** Lúc đổi `appFrom` lần cuối, để Google Sheet biết phải ghi lại các tháng cũ. */
  appFromChangedAt: string | null
}

const textMap = (value: unknown): Record<string, string> =>
  typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {}

function dateText(value: unknown): string | null {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null
}

export function iposConfigFrom(stored: Record<string, unknown>): IposConfig | null {
  if (typeof stored.storeId !== 'string' || !/^\d+$/.test(stored.storeId)) return null
  return {
    storeId: stored.storeId, prefixes: textMap(stored.prefixes), codes: textMap(stored.codes),
    reusedItemCodes: Array.isArray(stored.reusedItemCodes) ? stored.reusedItemCodes.filter((code): code is string => typeof code === 'string') : [],
    appFrom: dateText(stored.appFrom),
    appFromChangedAt: typeof stored.appFromChangedAt === 'string' ? stored.appFromChangedAt : null,
  }
}

export async function readIposConfig(scope: VenueScope, executor?: QueryExecutor): Promise<IposConfig | null> {
  return iposConfigFrom(await readConfigObject(scope, 'ipos', executor))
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
