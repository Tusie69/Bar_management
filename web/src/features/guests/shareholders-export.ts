/**
 * 12/12/2026: xuất danh sách cổ đông ra file CSV mở được bằng Excel.
 * Logic thuần, không React, để test không cần DOM.
 */
import type { LookupCustomer } from "@/domain/models"
import { formatNationalPhone } from "@/domain/phone-shape"
import { venueDateString } from "@/lib/time"

/** Ô CSV: bọc ngoặc kép khi cần, nhân đôi ngoặc kép bên trong, chặn công thức Excel (=, +, -, @). */
export function csvCell(value: string | number): string {
  let text = String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const SHAREHOLDER_CSV_HEADER = ["STT", "Tên", "Số điện thoại", "Số lượt đến", "Lần đến gần nhất"] as const

/** Có BOM để Excel đọc đúng tiếng Việt; xuống dòng CRLF. */
export function shareholdersCsv(items: readonly LookupCustomer[]): string {
  const rows = items.map((item, index) => [
    index + 1,
    item.name,
    item.phoneNumber ? formatNationalPhone(item.phoneNumber) : "",
    item.visitCount,
    item.lastVisitAt ? venueDateString(item.lastVisitAt).split("-").reverse().join("/") : "",
  ])
  return `﻿${[SHAREHOLDER_CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`
}

export function shareholdersFileName(now: Date): string {
  return `co-dong-${venueDateString(now)}.csv`
}
