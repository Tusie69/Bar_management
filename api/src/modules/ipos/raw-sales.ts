/** Dữ liệu gốc (JSON) iPOS xuất ở "Xuất file dữ liệu", chỉ dùng một lần cho các bill cũ. Mọi trường không nêu ở đây đều bị bỏ. */
import { cleanText, type BillLines, type ItemLine } from './item-lines.js'

type Raw = Record<string, unknown>

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value)

function listOf(value: unknown, what: string): Raw[] {
  if (!Array.isArray(value) || !value.every(isRaw)) throw new Error(`File không đúng dạng: ${what} không phải danh sách.`)
  return value
}

export function linesFromRawSales(raw: unknown): BillLines[] {
  return listOf(raw, 'bill').map((sale) => {
    const code = typeof sale.tran_id === 'string' ? sale.tran_id : ''
    if (!code) throw new Error('File có bill không có mã.')
    const whole = (row: Raw, field: string): number => {
      const value = row[field]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`Bill ${code}: ${field} không hợp lệ.`)
      return Math.round(value)
    }
    const lines: ItemLine[] = []
    const add = (row: Raw) => {
      const itemName = cleanText(row.item_name, 160)
      if (!itemName) throw new Error(`Bill ${code}: có món không tên.`)
      lines.push({
        lineNo: lines.length + 1, itemCode: cleanText(row.item_id, 64), itemName, groupName: cleanText(row.item_type_name, 120) || null,
        unit: cleanText(row.unit_id, 40) || null, quantity: whole(row, 'quantity'), unitPriceVnd: whole(row, 'price'), amountVnd: whole(row, 'amount'),
      })
    }
    for (const row of listOf(sale.sale_detail, `món của bill ${code}`)) {
      add(row)
      // Món thêm đều 0 đồng: đếm được số lượng mà không làm đổi tiền của món chính.
      for (const topping of listOf(row.toppings ?? [], `món thêm của bill ${code}`)) add(topping)
    }
    return {
      code, feeVnd: whole(sale, 'service_charge_amount'), discountVnd: whole(sale, 'discount_extra_amount'), totalVnd: whole(sale, 'total_amount'), lines,
    }
  })
}
