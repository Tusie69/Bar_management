/**
 * Việc 403 — phần đầu bill của quán (`venue_settings`, khoá `invoice`). Hiện chỉ có địa chỉ.
 *
 * Địa chỉ không được chụp lại lúc xuất bill, giống tên quán: bản in lại mang địa chỉ đang khai.
 * Logo thêm vào đúng khoá này khi quán gửi file.
 */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  changeVenueConfig, configBody, readConfigObject, saveConfigObject, type QueryExecutor, type VenueScope,
} from './venue-config.js'

export interface VenueInvoice {
  /** Trống = bill không có dòng địa chỉ. */
  address: string
}

const INVOICE_KEY = 'invoice'
/** Khớp `INVOICE_ADDRESS_MAX` của web. */
const ADDRESS_MAX = 120

export async function readVenueInvoice(scope: VenueScope, executor: QueryExecutor = databasePool): Promise<VenueInvoice> {
  const { address } = await readConfigObject(scope, INVOICE_KEY, executor)
  return { address: typeof address === 'string' ? address : '' }
}

/** Thân của `PUT /settings/invoice`. */
export function parseInvoiceUpdate(value: unknown): VenueInvoice {
  const fail = () => new AppError(400, 'INVALID_INVOICE', `Địa chỉ phải là chữ, tối đa ${ADDRESS_MAX} ký tự.`)
  const { address } = configBody(value, ['address'], fail)
  if (typeof address !== 'string') throw fail()
  const text = address.trim().replace(/\s+/g, ' ')
  if (text.length > ADDRESS_MAX) throw fail()
  return { address: text }
}

export async function updateVenueInvoice(actor: AuthenticatedActor, input: VenueInvoice): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readVenueInvoice(actor, connection)
    if (before.address === input.address) return []
    await saveConfigObject(actor, INVOICE_KEY, input, connection)
    return [{
      type: 'invoice', key: 'address', before: before.address, value: input.address,
      setting: `Địa chỉ trên bill: ${before.address || '(trống)'} → ${input.address || '(trống)'}`,
    }]
  })
}
