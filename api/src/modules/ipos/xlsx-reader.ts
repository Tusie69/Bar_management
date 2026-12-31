/**
 * Đọc một sheet của file `.xlsx` trong bộ nhớ. Không biết gì về iPOS.
 *
 * Không dùng `exceljs`: bản 4.4.0 lỗi với file D07 nhiều ngày của iPOS, vì ô trong file đó không ghi địa chỉ. Tự đọc còn có hai
 * điểm lợi: sheet của quán khác không bao giờ được bung ra, và cỡ sau khi bung bị chặn thật chứ không tin số ghi trong file.
 */
import { inflateRawSync } from 'node:zlib'

import { AppError } from '../../errors/app-error.js'

export type Cell = string | number | null
export interface XlsxFile {
  sheetNames: string[]
  /** Dòng thứ `n` của Excel nằm ở vị trí `n - 1`; dòng trống là mảng rỗng. */
  rows(sheetName: string): Cell[][]
}

const MAX_INFLATED_BYTES = 40 * 1024 * 1024
/** Rộng hơn nhiều lần file ba tháng thật, nhưng đủ chặt để file dựng để phá không chiếm hết bộ nhớ. */
const MAX_ROWS = 50_000
const MAX_COLUMNS = 200
const MAX_CELLS = 2_000_000
const MAX_TAG_LENGTH = 10_000

const unreadable = () => new AppError(422, 'IPOS_FILE_UNREADABLE', 'Không đọc được file này. Hãy chọn file .xlsx vừa xuất từ iPOS.')
export const fileTooLarge = () => new AppError(422, 'IPOS_FILE_TOO_LARGE', 'File quá lớn. Hãy xuất khoảng ngày ngắn hơn rồi tải lại.')

const NAMED: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (text: string) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi,
  (_all, hex?: string, decimal?: string, name?: string) =>
    name ? NAMED[name.toLowerCase()]! : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)))

const attribute = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1]

interface Element { tag: string; content: string | undefined }
/**
 * Lần lượt từng thẻ `<name …>…</name>`. Đi một chiều bằng `indexOf`, thiếu thẻ đóng là báo lỗi ngay: biểu thức chính quy ở đây sẽ
 * quét lại từ đầu cho mỗi thẻ không đóng, và một file 1 KB đủ làm máy chủ đứng nửa phút.
 */
function* elements(xml: string, name: string): Generator<Element> {
  const open = `<${name}`
  const close = `</${name}>`
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at)) {
    const attributes = at + open.length
    if (!/[\s/>]/.test(xml[attributes] ?? '')) {
      at = attributes
      continue
    }
    const tagEnd = xml.indexOf('>', attributes)
    if (tagEnd < 0 || tagEnd - at > MAX_TAG_LENGTH) throw unreadable()
    const tag = xml.slice(attributes, tagEnd)
    at = tagEnd + 1
    if (tag.endsWith('/')) {
      yield { tag, content: undefined }
      continue
    }
    const end = xml.indexOf(close, at)
    if (end < 0) throw unreadable()
    yield { tag, content: xml.slice(at, end) }
    at = end + close.length
  }
}

const textOf = (xml: string) => [...elements(xml, 't')].map(({ content }) => decode(content ?? '')).join('')
function columnOf(reference: string): number {
  const letters = /^([A-Z]{1,3})\d{1,7}$/.exec(reference)?.[1]
  if (letters === undefined) throw unreadable()
  return [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1
}

const tags = (xml: string, name: string) => [...elements(xml, name)].map(({ tag }) => tag)

/** Chỉ tin mục lục ở cuối file: file nhiều ngày của iPOS để trống kích thước ở đầu từng mục. */
function archive(bytes: Buffer): (name: string) => string | null {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw unreadable()
  const entries = new Map<string, { method: number; size: number; offset: number }>()
  let at = bytes.readUInt32LE(end + 16)
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw unreadable()
    const nameEnd = at + 46 + bytes.readUInt16LE(at + 28)
    entries.set(bytes.toString('utf8', at + 46, nameEnd), {
      method: bytes.readUInt16LE(at + 10), size: bytes.readUInt32LE(at + 20), offset: bytes.readUInt32LE(at + 42),
    })
    at = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  let budget = MAX_INFLATED_BYTES
  return (name) => {
    const entry = entries.get(name)
    if (!entry) return null
    const start = entry.offset + 30 + bytes.readUInt16LE(entry.offset + 26) + bytes.readUInt16LE(entry.offset + 28)
    const data = bytes.subarray(start, start + entry.size)
    if (budget <= 0) throw fileTooLarge()
    const content = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: budget })
    budget -= content.length
    return content.toString('utf8')
  }
}

function sheetRows(xml: string, shared: readonly string[]): Cell[][] {
  const rows: Cell[][] = []
  let cellCount = 0
  for (const { tag: rowTag, content: body } of elements(xml, 'row')) {
    const line = Number(attribute(rowTag, 'r') ?? rows.length + 1)
    if (!Number.isInteger(line) || line <= rows.length) throw unreadable()
    if (line > MAX_ROWS) throw fileTooLarge()
    while (rows.length < line - 1) rows.push([])
    const cells: Cell[] = []
    let column = 0
    for (const { tag, content } of elements(body ?? '', 'c')) {
      const reference = attribute(tag, 'r')
      if (reference) column = columnOf(reference)
      if (column < 0 || column >= MAX_COLUMNS) throw unreadable()
      while (cells.length < column) cells.push(null)
      cells[column] = cellValue(attribute(tag, 't'), content, shared)
      column += 1
    }
    cellCount += cells.length
    if (cellCount > MAX_CELLS) throw fileTooLarge()
    rows.push(cells)
  }
  return rows
}

function cellValue(type: string | undefined, content: string | undefined, shared: readonly string[]): Cell {
  if (content === undefined) return null
  if (type === 'inlineStr') return textOf(content)
  const [value] = elements(content, 'v')
  const raw = value?.content
  if (raw === undefined) return null
  if (type === 's') return shared[Number(raw)] ?? null
  if (type === undefined || type === 'n') return Number(raw)
  return decode(raw)
}

/** Lỗi cấu trúc file nào cũng thành một câu người dùng hiểu được. */
function guarded<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw fileTooLarge()
    throw unreadable()
  }
}

export function openXlsx(bytes: Buffer): XlsxFile {
  return guarded(() => {
    const read = archive(bytes)
    const workbook = read('xl/workbook.xml')
    const relations = read('xl/_rels/workbook.xml.rels')
    if (workbook === null || relations === null) throw unreadable()
    const targets = new Map(tags(relations, 'Relationship')
      .map((tag) => [attribute(tag, 'Id'), attribute(tag, 'Target')]))
    const sheets = new Map(tags(workbook, 'sheet')
      .map((tag) => [decode(attribute(tag, 'name') ?? ''), targets.get(attribute(tag, 'r:id'))]))
    return {
      sheetNames: [...sheets.keys()],
      rows: (sheetName) => guarded(() => {
        const target = sheets.get(sheetName)
        const xml = target === undefined ? null : read(target.startsWith('/') ? target.slice(1) : `xl/${target}`)
        if (xml === null) throw unreadable()
        const shared = [...elements(read('xl/sharedStrings.xml') ?? '', 'si')].map(({ content }) => textOf(content ?? ''))
        return sheetRows(xml, shared)
      }),
    }
  })
}
