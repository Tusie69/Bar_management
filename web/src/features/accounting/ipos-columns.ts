/** Các cột của thẻ Đối chiếu iPOS, dùng chung cho màn hình và file Excel. */
import { methodLabel, toSheet, totalRow, type Column } from "./columns"
import type { IposBill, IposDifferences, IposMoney, IposNight, IposNightDetail, IposPair } from "./ipos-data"
import type { Sheet } from "./xlsx"

const STATUS_LABEL: Readonly<Record<IposNight["status"], string>> = {
  MATCHED: "Khớp",
  DIFFERENT: "Lệch",
  NO_APP_BILLS: "App chưa có bill",
  NO_IPOS_FILE: "Chưa có file iPOS",
}
const statusText = ({ status, unpaidAppBills }: IposNight) =>
  `${STATUS_LABEL[status]}${unpaidAppBills ? `, ${unpaidAppBills} bill chưa thu` : ""}`

const SUMMARY_PARTS: readonly [IposNight["status"], string][] = [
  ["DIFFERENT", "lệch"],
  ["NO_IPOS_FILE", "chưa có file iPOS"],
  ["NO_APP_BILLS", "app chưa có bill"],
  ["MATCHED", "khớp"],
]
export function nightsSummary(nights: readonly IposNight[]): string {
  const parts = SUMMARY_PARTS.flatMap(([status, label]) => {
    const count = nights.filter((night) => night.status === status).length
    return count ? [`${count} đêm ${label}`] : []
  })
  return `${parts.join(", ")}.`
}

/** Trạng thái và số lệch đứng đầu để điện thoại thấy ngay, không phải kéo ngang. */
export const NIGHT_COLUMNS: readonly Column<IposNight>[] = [
  { header: "Đêm", kind: "date", value: (row) => row.night },
  { header: "Trạng thái", kind: "text", value: statusText },
  { header: "Lệch", kind: "money", value: (row) => row.differenceVnd },
  { header: "Bill iPOS", kind: "number", value: (row) => row.ipos?.bills ?? null },
  { header: "Bill app", kind: "number", value: (row) => row.app?.bills ?? null },
  { header: "Tiền món iPOS", kind: "money", value: (row) => row.ipos?.goodsVnd ?? null },
  { header: "Tiền món app", kind: "money", value: (row) => row.app?.goodsVnd ?? null },
  { header: "Tổng tiền iPOS", kind: "money", value: (row) => row.ipos?.totalVnd ?? null },
  {
    header: "Món iPOS",
    kind: "text",
    value: (row) => (row.ipos ? (row.billsWithoutItems ? "Chưa có món" : "Đủ") : null),
  },
]

/** Tổng iPOS thu của cả kỳ, sau giảm giá và phí. */
export function iposTotalText(nights: readonly IposNight[]): string {
  const sides = nights.flatMap(({ ipos }) => (ipos ? [ipos] : []))
  if (!sides.length) return "Kỳ này chưa có số iPOS."
  const sum = (key: "bills" | "totalVnd") => sides.reduce((total, side) => total + side[key], 0).toLocaleString("vi-VN")
  return `iPOS: ${sum("bills")} bill, tổng ${sum("totalVnd")} đ.`
}

export interface MoneyRow {
  label: string
  ipos: number | null
  app: number | null
}
const PARTS: readonly [string, keyof Omit<IposMoney, "methods" | "bills">][] = [
  ["Tiền món", "goodsVnd"],
  ["Giảm giá", "discountVnd"],
  ["Phí dịch vụ", "feeVnd"],
  ["VAT", "vatVnd"],
  ["Làm tròn", "roundingVnd"],
  ["Tổng tiền", "totalVnd"],
]
export const moneyRows = ({ ipos, app }: IposNight): MoneyRow[] =>
  PARTS.map(([label, key]) => ({ label, ipos: ipos?.[key] ?? null, app: app?.[key] ?? null }))
export function methodRows({ ipos, app }: IposNight): MoneyRow[] {
  const methods = new Set([...Object.keys(ipos?.methods ?? {}), ...Object.keys(app?.methods ?? {})])
  return [...methods].map((method) => ({
    label: methodLabel(method)!,
    ipos: ipos ? (ipos.methods[method] ?? 0) : null,
    app: app ? (app.methods[method] ?? 0) : null,
  }))
}
export const moneyColumns = (header: string): Column<MoneyRow>[] => [
  { header, kind: "text", value: (row) => row.label },
  { header: "iPOS", kind: "money", value: (row) => row.ipos },
  { header: "App", kind: "money", value: (row) => row.app },
]

const ambiguousText = (bill: IposBill | null) => (bill?.ambiguous ? "Có nhiều bill giống nhau" : null)
export const SINGLE_COLUMNS: readonly Column<IposBill>[] = [
  { header: "Số bill", kind: "text", value: (row) => row.code },
  { header: "Bàn", kind: "text", value: (row) => row.table },
  { header: "Giờ trả", kind: "datetime", value: (row) => row.closedAt },
  { header: "Tiền món", kind: "money", value: (row) => row.goodsVnd },
  { header: "Tổng tiền", kind: "money", value: (row) => row.totalVnd },
  { header: "Hình thức", kind: "text", value: (row) => methodLabel(row.method) },
  { header: "Ghi chú", kind: "text", value: ambiguousText },
]

/** Một dòng có bill iPOS, bill app, hoặc cả hai. */
interface SideBySide {
  ipos: IposBill | null
  app: IposBill | null
}
const sideColumns: readonly Column<SideBySide>[] = [
  { header: "Bill iPOS", kind: "text", value: (row) => row.ipos?.code ?? null },
  { header: "Bill app", kind: "text", value: (row) => row.app?.code ?? null },
  { header: "Bàn iPOS", kind: "text", value: (row) => row.ipos?.table ?? null },
  { header: "Bàn app", kind: "text", value: (row) => row.app?.table ?? null },
  { header: "Giờ trả iPOS", kind: "datetime", value: (row) => row.ipos?.closedAt ?? null },
  { header: "Giờ trả app", kind: "datetime", value: (row) => row.app?.closedAt ?? null },
  { header: "Tiền món iPOS", kind: "money", value: (row) => row.ipos?.goodsVnd ?? null },
  { header: "Tiền món app", kind: "money", value: (row) => row.app?.goodsVnd ?? null },
]
export const AMOUNT_DIFF_COLUMNS: readonly Column<IposPair>[] = [
  ...sideColumns,
  { header: "Lệch", kind: "money", value: (row) => row.app.goodsVnd - row.ipos.goodsVnd },
]
function matchNote({ otherTable, methodDiffers }: IposNightDetail["matched"][number]): string | null {
  if (otherTable) return methodDiffers ? "Khác bàn, khác hình thức trả" : "Khác bàn"
  return methodDiffers ? "Khác hình thức trả" : null
}
export const MATCHED_COLUMNS: readonly Column<IposNightDetail["matched"][number]>[] = [
  ...sideColumns,
  { header: "Ghi chú", kind: "text", value: matchNote },
]

export interface DisagreementRow extends SideBySide {
  night: string
  kind: "Lệch tiền" | "Chỉ có trên iPOS" | "Chỉ có trên app"
}
export const disagreementRows = (nights: readonly IposDifferences[]): DisagreementRow[] =>
  nights.flatMap(({ night, amountDiff, iposOnly, appOnly }) => [
    ...amountDiff.map(({ ipos, app }): DisagreementRow => ({ night, kind: "Lệch tiền", ipos, app })),
    ...iposOnly.map((ipos): DisagreementRow => ({ night, kind: "Chỉ có trên iPOS", ipos, app: null })),
    ...appOnly.map((app): DisagreementRow => ({ night, kind: "Chỉ có trên app", ipos: null, app })),
  ])
const DISAGREEMENT_COLUMNS: readonly Column<DisagreementRow>[] = [
  { header: "Đêm", kind: "date", value: (row) => row.night },
  { header: "Loại", kind: "text", value: (row) => row.kind },
  ...sideColumns,
  { header: "Ghi chú", kind: "text", value: (row) => ambiguousText(row.ipos ?? row.app) },
]

export const iposSheets = (nights: readonly IposNight[], differences: readonly IposDifferences[]): Sheet[] => [
  toSheet("Theo đêm", NIGHT_COLUMNS, nights, totalRow(NIGHT_COLUMNS, nights)),
  toSheet("Bill lệch", DISAGREEMENT_COLUMNS, disagreementRows(differences)),
]
