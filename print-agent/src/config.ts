import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

export interface Config {
  apiUrl: string
  token: string
}

/** Mọi câu báo lỗi ở đây hiện cho nhân viên quán đọc, và không bao giờ chép lại mã. */
export function readConfig(file: string): Config {
  const name = basename(file)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    throw new Error(`Không thấy file ${name}. Hãy chép cau-hinh.mau.json thành cau-hinh.json rồi điền địa chỉ và mã.`)
  }
  let value: unknown
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(`File ${name} bị sai dấu ngoặc hoặc dấu nháy. Hãy chép lại từ cau-hinh.mau.json rồi điền lại.`)
  }
  const { apiUrl, token } = (value ?? {}) as Record<string, unknown>
  const url = typeof apiUrl === 'string' && URL.canParse(apiUrl.trim()) ? new URL(apiUrl.trim()) : null
  // Mã đi kèm mọi lời gọi, nên không gửi qua đường không mã hoá trừ khi API chạy ngay trên máy này.
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) {
    throw new Error(`Địa chỉ "apiUrl" trong ${name} phải bắt đầu bằng https://`)
  }
  const trimmed = typeof token === 'string' ? token.trim() : ''
  if (!/^pa_[A-Za-z0-9_-]{20,100}$/.test(trimmed)) {
    throw new Error(`Ô "token" trong ${name} chưa có mã đúng. Hãy tạo mã ở trang Cấu hình, mục Máy in, rồi dán nguyên mã vào.`)
  }
  return { apiUrl: `${url.origin}${url.pathname}`.replace(/\/+$/, ''), token: trimmed }
}
