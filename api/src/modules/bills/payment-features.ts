/**
 * Đợt 3 — công tắc của các tính năng tiền mới, theo từng quán (`venue_settings`, khoá `payment_features`).
 *
 * Mọi công tắc mặc định TẮT. Tắt thì màn thu tiền và API chạy đúng như trước đợt 3.
 */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { countOpenMerges } from './merge-state.js'
import {
  changeVenueConfig, readConfigObject, saveConfigObject, type ConfigChange, type QueryExecutor, type VenueScope,
} from '../venues/venue-config.js'

const LABELS = {
  transferProof: 'Bắt buộc ảnh chuyển khoản',
  voidPaid: 'Huỷ bill đã thu',
  cashDrawer: 'Tiền đầu ca và đếm két',
  credit: 'Ghi nợ',
  groupCollect: 'Thu chung nhiều bàn',
  card: 'Quẹt thẻ',
  quickCollect: 'Thu nhanh một màn',
  splitMerge: 'Gộp và tách bill',
} as const

export type PaymentFeature = keyof typeof LABELS
export type PaymentFeatures = Record<PaymentFeature, boolean>

const FEATURES = Object.keys(LABELS) as PaymentFeature[]
const FEATURES_KEY = 'payment_features'

export async function readPaymentFeatures(
  scope: VenueScope, executor: QueryExecutor = databasePool,
): Promise<PaymentFeatures> {
  const stored = await readConfigObject(scope, FEATURES_KEY, executor)
  return Object.fromEntries(FEATURES.map((key) => [key, stored[key] === true])) as PaymentFeatures
}

/** Chặn API của một tính năng khi quán chưa bật. */
export async function requirePaymentFeature(
  scope: VenueScope, feature: PaymentFeature, executor: QueryExecutor = databasePool,
): Promise<void> {
  if ((await readPaymentFeatures(scope, executor))[feature]) return
  throw new AppError(409, 'PAYMENT_FEATURE_DISABLED', `Quán chưa bật "${LABELS[feature]}" ở trang Cấu hình.`, { feature })
}

/** Thân của `PUT /settings/payment-features`: chỉ gửi những công tắc cần đổi. */
export function parsePaymentFeatures(value: unknown): Partial<PaymentFeatures> {
  const entries = typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.entries(value) : []
  if (!entries.length || entries.some(([key, on]) => !FEATURES.includes(key as PaymentFeature) || typeof on !== 'boolean')) {
    throw new AppError(400, 'INVALID_PAYMENT_FEATURES', `Chỉ nhận true hoặc false cho: ${FEATURES.join(', ')}.`)
  }
  return Object.fromEntries(entries)
}

const onOff = (on: boolean) => (on ? 'Bật' : 'Tắt')

export async function updatePaymentFeatures(actor: AuthenticatedActor, input: Partial<PaymentFeatures>): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readPaymentFeatures(actor, connection)
    const after = { ...before, ...input }
    if (before.splitMerge && !after.splitMerge) {
      const open = await countOpenMerges(connection, actor)
      if (open) {
        throw new AppError(409, 'BILL_MERGES_OPEN', `Còn ${open} bill gộp chưa thu. Thu hoặc bỏ gộp trước khi tắt.`, { count: open })
      }
    }
    const changes = FEATURES.filter((key) => before[key] !== after[key]).map((key): ConfigChange => ({
      type: 'payment_feature', key, before: before[key], value: after[key],
      setting: `${LABELS[key]}: ${onOff(before[key])} → ${onOff(after[key])}`,
    }))
    if (changes.length) await saveConfigObject(actor, FEATURES_KEY, after, connection)
    return changes
  })
}
