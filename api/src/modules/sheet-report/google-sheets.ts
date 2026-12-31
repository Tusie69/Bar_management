/** Lớp mỏng gọi Google Sheets API bằng tài khoản dịch vụ. Không log khoá, token hay nội dung phản hồi lạ. */
import { createSign } from 'node:crypto'

import type { ConditionalFormat, ValueRange } from './sheet-layout.js'

export interface SheetInfo {
  sheetId: number
  title: string
  columnCount: number
  conditionalFormats?: ConditionalFormat[]
}

export interface SheetsClient {
  listSheets(): Promise<SheetInfo[]>
  /** Google áp dụng cả lô hoặc không áp dụng gì. */
  batchUpdate(requests: object[]): Promise<void>
  readValues(ranges: string[]): Promise<unknown[][][]>
  writeValues(data: ValueRange[]): Promise<void>
}

export interface ServiceAccountKey {
  client_email: string
  private_key: string
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://sheets.googleapis.com/v4/spreadsheets'
const TIMEOUT_MS = 30_000

export function parseServiceAccountKey(text: string): ServiceAccountKey {
  let parsed: Partial<ServiceAccountKey>
  try {
    parsed = JSON.parse(text) as Partial<ServiceAccountKey>
  } catch {
    throw new Error('File khoá Google không phải JSON hợp lệ.')
  }
  if (typeof parsed?.client_email !== 'string' || typeof parsed.private_key !== 'string') {
    throw new Error('File khoá Google thiếu client_email hoặc private_key.')
  }
  return { client_email: parsed.client_email, private_key: parsed.private_key }
}

export function signedAssertion(key: ServiceAccountKey, now: Date): string {
  const issuedAt = Math.floor(now.getTime() / 1000)
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: TOKEN_URL,
    iat: issuedAt, exp: issuedAt + 3600,
  })}`
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')}`
}

async function readJson(response: Response, action: string): Promise<unknown> {
  const body = await response.json().catch(() => null) as { error?: { message?: string } | string } | null
  if (response.ok) return body
  const detail = typeof body?.error === 'string' ? body.error : body?.error?.message
  throw new Error(`Google từ chối ${action} (HTTP ${response.status})${detail ? `: ${detail}` : ''}`)
}

export async function connectSheets(
  spreadsheetId: string, key: ServiceAccountKey, fetcher: typeof fetch = fetch,
): Promise<SheetsClient> {
  const tokenResponse = await fetcher(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      // Đồng hồ thật, không phải đồng hồ giả lập của bản Dev: Google so với giờ của họ.
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedAssertion(key, new Date()),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const { access_token: token } = await readJson(tokenResponse, 'đăng nhập') as { access_token: string }
  const base = `${API}/${encodeURIComponent(spreadsheetId)}`
  const call = async (action: string, path: string, body?: object): Promise<unknown> => readJson(
    await fetcher(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }), action)

  return {
    async listSheets() {
      const result = await call('đọc danh sách tab', '?fields=sheets(properties(sheetId,title,gridProperties.columnCount),conditionalFormats)') as {
        sheets?: { properties: { sheetId?: number; title: string; gridProperties?: { columnCount?: number } }; conditionalFormats?: ConditionalFormat[] }[]
      }
      return (result.sheets ?? []).map(({ properties, conditionalFormats }) => ({
        sheetId: properties.sheetId ?? 0, title: properties.title,
        columnCount: properties.gridProperties?.columnCount ?? 0, conditionalFormats: conditionalFormats ?? [],
      }))
    },
    async batchUpdate(requests) {
      await call('dựng tab', ':batchUpdate', { requests })
    },
    async readValues(ranges) {
      const query = new URLSearchParams([
        ...ranges.map((range) => ['ranges', range]),
        ['valueRenderOption', 'UNFORMATTED_VALUE'], ['dateTimeRenderOption', 'SERIAL_NUMBER'],
      ])
      const result = await call('đọc tab', `/values:batchGet?${query.toString()}`) as {
        valueRanges?: { values?: unknown[][] }[]
      }
      return ranges.map((_, index) => result.valueRanges?.[index]?.values ?? [])
    },
    async writeValues(data) {
      // RAW: chữ trong cột Kiểm tra không bao giờ được hiểu thành công thức.
      await call('ghi số', '/values:batchUpdate', { valueInputOption: 'RAW', data })
    },
  }
}
