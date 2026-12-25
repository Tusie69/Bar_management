/**
 * Việc 402 — khai tài khoản nhận tiền của quán trên trang Admin. Ghi đúng các khoá mà `qr-config.ts` đọc.
 *
 * Số tài khoản đầy đủ chỉ đi một chiều: nhận vào rồi lưu. Đọc lại, nhật ký và lỗi đều chỉ có số đã che.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { changeVenueConfig, configBody, saveConfigObject, type ConfigChange, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'
import {
  readBackupQrConfiguration, settingString, SETTING_BACKUP_ACCOUNT, SETTING_ACCOUNT_NAME, SETTING_ACCOUNT_NUMBER, SETTING_BANK_BIN, SETTING_IS_DEMO, SETTING_VENUE_SHORT_NAME,
} from './qr-config.js'
import { normalizeBeneficiaryName } from './vietqr.js'

interface StoredAccount {
  bankBin: string | null
  accountNumber: string | null
  accountName: string | null
  venueShortName: string | null
  isDemo: boolean
}

export interface PaymentAccountView {
  bankBin: string | null
  accountNumberMasked: string | null
  accountName: string | null
  /** `null` = chưa khai, nội dung chuyển khoản dùng `defaultShortName`. */
  venueShortName: string | null
  defaultShortName: string
  isDemo: boolean
}

export interface PaymentAccountInput {
  bankBin: string
  /** Vắng = giữ số đang lưu. */
  accountNumber?: string
  accountName: string
  venueShortName: string
  isDemo: boolean
}

/** Chừa đủ chỗ cho mã bill trong 25 ký tự nội dung chuyển khoản. */
const SHORT_NAME = /^[A-Z0-9]{1,12}$/

/** Chỉ chừa bốn số cuối; số ngắn thì chừa hai. */
function masked(accountNumber: string | null): string | null {
  return accountNumber === null ? null : `•••${accountNumber.slice(accountNumber.length >= 8 ? -4 : -2)}`
}

async function readStored(scope: VenueScope, executor: QueryExecutor): Promise<StoredAccount> {
  const [rows] = await executor.execute<(RowDataPacket & { key: string; value: unknown })[]>(
    'SELECT `key`, `value` FROM venue_settings WHERE organization_id = ? AND venue_id = ?',
    [scope.organizationId, scope.venueId],
  )
  const raw = (key: string) => rows.find((row) => row.key === key)?.value
  return {
    bankBin: settingString(raw(SETTING_BANK_BIN)),
    accountNumber: settingString(raw(SETTING_ACCOUNT_NUMBER)),
    accountName: settingString(raw(SETTING_ACCOUNT_NAME)),
    venueShortName: settingString(raw(SETTING_VENUE_SHORT_NAME)),
    isDemo: ![false, 'false'].includes(raw(SETTING_IS_DEMO) as never),
  }
}

export async function readPaymentAccount(scope: VenueScope): Promise<PaymentAccountView> {
  const { accountNumber, ...stored } = await readStored(scope, databasePool)
  const [venues] = await databasePool.execute<(RowDataPacket & { code: string })[]>(
    'SELECT code FROM venues WHERE organization_id = ? AND id = ?',
    [scope.organizationId, scope.venueId],
  )
  return { ...stored, accountNumberMasked: masked(accountNumber), defaultShortName: venues[0]?.code ?? '' }
}

/** Thân của `PUT /settings/payment-account`. Câu lỗi không nhắc lại giá trị đã gửi. */
export function parsePaymentAccount(value: unknown): PaymentAccountInput {
  const fail = (message = 'Thông tin tài khoản nhận tiền không hợp lệ.') => new AppError(400, 'INVALID_PAYMENT_ACCOUNT', message)
  const hasNumber = typeof value === 'object' && value !== null && 'accountNumber' in value
  const body = configBody(
    value, ['bankBin', 'accountName', 'venueShortName', 'isDemo', ...(hasNumber ? ['accountNumber'] : [])], () => fail(),
  )
  const text = (key: string) => {
    const field = body[key]
    if (typeof field !== 'string') throw fail()
    return field.trim()
  }
  const bankBin = text('bankBin')
  if (!/^\d{6}$/.test(bankBin)) throw fail('Mã BIN ngân hàng phải có 6 chữ số.')
  const accountName = text('accountName')
  if (accountName.length > 100 || !normalizeBeneficiaryName(accountName)) throw fail('Tên chủ tài khoản không hợp lệ.')
  const venueShortName = text('venueShortName').toUpperCase()
  if (!SHORT_NAME.test(venueShortName)) throw fail('Tên viết tắt của quán gồm 1–12 chữ không dấu hoặc số, không có khoảng trắng.')
  if (typeof body.isDemo !== 'boolean') throw fail()
  const input = { bankBin, accountName, venueShortName, isDemo: body.isDemo }
  if (!hasNumber) return input
  const accountNumber = text('accountNumber')
  if (!/^\d{4,19}$/.test(accountNumber)) throw fail('Số tài khoản phải có 4–19 chữ số.')
  return { ...input, accountNumber }
}

export async function updatePaymentAccount(actor: AuthenticatedActor, input: PaymentAccountInput): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readStored(actor, connection)
    // Số cũ thuộc ngân hàng cũ: giữ nó dưới một mã ngân hàng khác là chuyển tiền tới tài khoản không ai kiểm.
    const accountNumber = input.accountNumber ?? (input.bankBin === before.bankBin ? before.accountNumber : null)
    if (accountNumber === null) {
      throw new AppError(400, 'ACCOUNT_NUMBER_REQUIRED', 'Nhập số tài khoản khi khai lần đầu hoặc khi đổi ngân hàng.')
    }
    const changes: ConfigChange[] = []
    const change = async (
      key: string, label: string, from: string | boolean | null, to: string | boolean, show: (value: never) => string,
    ) => {
      if (from === to) return
      await saveSetting(connection, actor, key, to)
      const [oldText, newText] = [from === null ? 'chưa khai' : show(from as never), show(to as never)]
      changes.push({
        type: key, before: from === null ? null : oldText, value: newText,
        setting: `${label}: ${oldText} → ${newText}${oldText === newText ? ' (số khác)' : ''}`,
      })
    }
    const plain = (text: string) => text
    await change(SETTING_BANK_BIN, 'Mã ngân hàng', before.bankBin, input.bankBin, plain)
    await change(SETTING_ACCOUNT_NUMBER, 'Số tài khoản', before.accountNumber, accountNumber, (text: string) => masked(text)!)
    await change(SETTING_ACCOUNT_NAME, 'Chủ tài khoản', before.accountName, input.accountName, plain)
    await change(SETTING_VENUE_SHORT_NAME, 'Tên trong nội dung chuyển khoản', before.venueShortName, input.venueShortName, plain)
    await change(SETTING_IS_DEMO, 'Nhãn DEMO trên QR', before.isDemo, input.isDemo, (demo: boolean) => (demo ? 'Có' : 'Không'))
    return changes
  })
}

/** Mỗi khoá là một giá trị JSON đơn, đúng dạng `readQrConfiguration` đang đọc. */
async function saveSetting(connection: PoolConnection, scope: VenueScope, key: string, value: string | boolean): Promise<void> {
  await connection.execute<ResultSetHeader>(
    `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, \`value\`) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`)`,
    [scope.organizationId, scope.venueId, key, JSON.stringify(value)],
  )
}

/* ------------------------- tài khoản dự phòng (đợt 3) ------------------------ */

export interface BackupAccountView {
  bankBin: string
  accountNumberMasked: string
  accountName: string
  isDemo: boolean
}

/** `null` = bỏ tài khoản dự phòng. */
export type BackupAccountInput = Omit<PaymentAccountInput, 'venueShortName'> | null

export async function readBackupAccount(scope: VenueScope): Promise<{ account: BackupAccountView | null }> {
  const stored = await readBackupQrConfiguration(databasePool, scope)
  return {
    account: stored && {
      bankBin: stored.bankBin, accountNumberMasked: masked(stored.accountNumber)!,
      accountName: stored.accountName, isDemo: stored.isDemo,
    },
  }
}

/** Thân của `PUT /settings/backup-payment-account`: `{ account: null }` hoặc `{ account: { … } }`. */
export function parseBackupAccount(value: unknown): BackupAccountInput {
  const { account } = configBody(
    value, ['account'], () => new AppError(400, 'INVALID_PAYMENT_ACCOUNT', 'Thông tin tài khoản dự phòng không hợp lệ.'),
  )
  if (account === null) return null
  // Dùng chung mọi luật kiểm của tài khoản chính; tên viết tắt của quán là một, không khai lại ở đây.
  const parsed = parsePaymentAccount(
    typeof account === 'object' && !('venueShortName' in account) ? { ...account, venueShortName: 'X' } : null,
  )
  return {
    bankBin: parsed.bankBin, accountName: parsed.accountName, isDemo: parsed.isDemo,
    ...(parsed.accountNumber === undefined ? {} : { accountNumber: parsed.accountNumber }),
  }
}

export async function updateBackupAccount(actor: AuthenticatedActor, input: BackupAccountInput): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readBackupQrConfiguration(connection, actor)
    const describe = (account: { bankBin: string; accountNumber: string; accountName: string; isDemo: boolean }) =>
      `${account.bankBin} ${masked(account.accountNumber)} ${account.accountName}${account.isDemo ? ' (DEMO)' : ''}`
    if (input === null) {
      if (!before) return []
      await saveConfigObject(actor, SETTING_BACKUP_ACCOUNT, {}, connection)
      return [{
        type: SETTING_BACKUP_ACCOUNT, before: describe(before), value: null,
        setting: `Tài khoản dự phòng: ${describe(before)} → bỏ`,
      }]
    }
    const accountNumber = input.accountNumber ?? (input.bankBin === before?.bankBin ? before.accountNumber : null)
    if (accountNumber === null) {
      throw new AppError(400, 'ACCOUNT_NUMBER_REQUIRED', 'Nhập số tài khoản khi khai lần đầu hoặc khi đổi ngân hàng.')
    }
    const after = { ...input, accountNumber }
    if (before && (['bankBin', 'accountNumber', 'accountName', 'isDemo'] as const).every((key) => before[key] === after[key])) {
      return []
    }
    await saveConfigObject(actor, SETTING_BACKUP_ACCOUNT, after, connection)
    return [{
      type: SETTING_BACKUP_ACCOUNT, before: before && describe(before), value: describe(after),
      setting: `Tài khoản dự phòng: ${before ? describe(before) : 'chưa khai'} → ${describe(after)}`,
    }]
  })
}
