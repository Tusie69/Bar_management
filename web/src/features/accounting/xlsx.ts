/**
 * Ghi file .xlsx ngay trên trình duyệt, không cần thư viện: file xlsx là một file zip chứa vài file XML.
 *
 * Không xuất CSV vì Excel tiếng Việt tách cột bằng dấu chấm phẩy và đọc "1.000" thành 1. Chữ được ghi là chuỗi thuần,
 * nên một tên nhà cung cấp bắt đầu bằng "=" không bao giờ chạy như công thức.
 */
export type CellKind = "text" | "number" | "money" | "date" | "datetime"
export type CellValue = string | number | null
export interface Sheet {
  name: string
  columns: readonly { header: string; kind: CellKind }[]
  rows: readonly (readonly CellValue[])[]
  /** Dòng cuối in đậm, ví dụ dòng tổng. */
  total?: readonly CellValue[]
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const WIDTH: Readonly<Record<CellKind, number>> = { text: 24, number: 12, money: 16, date: 13, datetime: 18 }
/** Vị trí trong `cellXfs` của `styles.xml`; bản in đậm nằm ngay sau năm kiểu thường. */
const STYLE: Readonly<Record<CellKind, number>> = { text: 0, number: 0, money: 1, date: 2, datetime: 3 }
const BOLD = 4

const escapeXml = (text: string) =>
  text
    // XML 1.0 cấm ký tự điều khiển; còn sót một ký tự là Excel báo file hỏng.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

function columnName(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + columnName(index % 26)
}

/** Ngày trong Excel là số ngày từ 30/12/1899. Giờ luôn là giờ Việt Nam, không theo múi giờ của máy đang mở. */
function serial(value: string, kind: "date" | "datetime"): number {
  const time = kind === "date" ? Date.parse(`${value}T00:00:00Z`) : Date.parse(value) + 7 * 3_600_000
  return Math.round((time / 86_400_000 + 25_569) * 86_400) / 86_400
}

function cell(value: CellValue, kind: CellKind, at: string, bold: boolean): string {
  if (value === null || value === "") return ""
  const style = ` s="${STYLE[kind] + (bold ? BOLD : 0)}"`
  if (typeof value === "number") return `<c r="${at}"${style}><v>${value}</v></c>`
  if (kind === "date" || kind === "datetime") return `<c r="${at}"${style}><v>${serial(value, kind)}</v></c>`
  return `<c r="${at}"${bold ? ` s="${BOLD}"` : ""} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
}

function sheetXml(sheet: Sheet): string {
  const row = (values: readonly CellValue[], index: number, bold: boolean) =>
    `<row r="${index}">${values
      .map((value, column) => {
        // Chữ ở dòng tiêu đề và dòng tổng ("Tổng" nằm dưới cột ngày) là chữ, không phải ngày.
        const kind = bold && typeof value === "string" ? "text" : sheet.columns[column].kind
        return cell(value, kind, `${columnName(column)}${index}`, bold)
      })
      .join("")}</row>`
  const headers = sheet.columns.map((column) => column.header)
  const widths = sheet.columns.map(
    ({ header, kind }, index) =>
      `<col min="${index + 1}" max="${index + 1}" width="${Math.max(WIDTH[kind], header.length + 3)}" customWidth="1"/>`,
  )
  const last = `${columnName(sheet.columns.length - 1)}${sheet.rows.length + 1}`
  return (
    `${HEAD}<worksheet xmlns="${MAIN}">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${widths.join("")}</cols><sheetData>${row(headers, 1, true)}` +
    sheet.rows.map((values, index) => row(values, index + 2, false)).join("") +
    (sheet.total ? row(sheet.total, sheet.rows.length + 2, true) : "") +
    `</sheetData><autoFilter ref="A1:${last}"/></worksheet>`
  )
}

const FORMATS = [0, 3, 164, 165]
const xf = (format: number, font: number) =>
  `<xf numFmtId="${format}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`
const STYLES =
  `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>` +
  `<numFmt numFmtId="165" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts>` +
  `<fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="8">${FORMATS.map((id) => xf(id, 0)).join("")}${FORMATS.map((id) => xf(id, 1)).join("")}</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

/** Excel cấm vài ký tự trong tên sheet và giới hạn 31 ký tự. */
const sheetName = (name: string) => escapeXml(name.replace(/[\\/?*[\]:]/g, "-").slice(0, 31))

export function buildXlsx(sheets: readonly Sheet[]): Uint8Array {
  const ids = sheets.map((_, index) => index + 1)
  const types = ids.map(
    (id) =>
      `<Override PartName="/xl/worksheets/sheet${id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  )
  return zip([
    [
      "[Content_Types].xml",
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="${XLSX_TYPE}.main+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types.join("")}</Types>`,
    ],
    [
      "_rels/.rels",
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets
        .map((sheet, index) => `<sheet name="${sheetName(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${ids
        .map((id) => `<Relationship Id="rId${id}" Type="${REL}/worksheet" Target="worksheets/sheet${id}.xml"/>`)
        .join("")}<Relationship Id="rId${ids.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ["xl/styles.xml", STYLES],
    ...sheets.map((sheet, index): [string, string] => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet)]),
  ])
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, start) => {
  let value = start
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  return value
})
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

/** Zip không nén: file lớn hơn một chút nhưng không cần thư viện. */
function zip(files: readonly [string, string][]): Uint8Array {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  for (const [path, content] of files) {
    const name = encoder.encode(path)
    const data = encoder.encode(content)
    // Phần đầu chung của hai bản ghi: phiên bản, cờ UTF-8, không nén, giờ và ngày cố định (01/01/1980), CRC, cỡ, độ dài tên.
    const common = new DataView(new ArrayBuffer(26))
    common.setUint16(0, 20, true)
    common.setUint16(2, 0x0800, true)
    common.setUint16(8, 0x21, true)
    common.setUint32(10, crc32(data), true)
    common.setUint32(14, data.length, true)
    common.setUint32(18, data.length, true)
    common.setUint16(22, name.length, true)
    const shared = new Uint8Array(common.buffer)
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), shared, name, data)
    const tail = new DataView(new ArrayBuffer(14))
    tail.setUint32(10, offset, true)
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), shared, new Uint8Array(tail.buffer), name)
    offset += 30 + name.length + data.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(
    12,
    directory.reduce((sum, part) => sum + part.length, 0),
    true,
  )
  end.setUint32(16, offset, true)
  const all = [...parts, ...directory, new Uint8Array(end.buffer)]
  const result = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
  let position = 0
  for (const part of all) {
    result.set(part, position)
    position += part.length
  }
  return result
}

export function downloadXlsx(fileName: string, sheets: readonly Sheet[]): void {
  const url = URL.createObjectURL(new Blob([buildXlsx(sheets) as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  link.click()
  // Safari còn đọc địa chỉ này sau khi `click()` trả về.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
