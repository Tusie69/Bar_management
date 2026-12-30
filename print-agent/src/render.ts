/**
 * Vẽ phiếu thành ảnh đen trắng. In bằng ảnh chứ không gửi chữ, vì máy in nhiệt mỗi hãng một bảng mã và phần lớn không có đủ
 * dấu tiếng Việt.
 *
 * Máy in 203 dpi có 8 điểm mỗi mm: giấy 58 mm in được 384 điểm, giấy 80 mm in được 576 điểm.
 */
import { join } from 'node:path'

import { createCanvas, GlobalFonts } from '@napi-rs/canvas'

import type { Bitmap, PrintJob } from './ticket.ts'

const WIDTH = { 58: 384, 80: 576 } as const
const MARGIN = 4
const assets = join(import.meta.dirname, '..', 'assets')

type Weight = 500 | 900
const family = (weight: Weight) => ['latin', 'vietnamese', 'latin-ext'].map((subset) => `"Phieu ${weight} ${subset}"`).join(', ')
for (const weight of [500, 900] as const) {
  for (const subset of ['latin', 'vietnamese', 'latin-ext']) {
    if (!GlobalFonts.registerFromPath(join(assets, `roboto-${subset}-${weight}-normal.woff2`), `Phieu ${weight} ${subset}`)) {
      throw new Error(`Không đọc được phông chữ roboto-${subset}-${weight}-normal.woff2 trong thư mục assets.`)
    }
  }
}
// Chữ và biểu tượng ngoài Roboto thì mượn phông có sẵn của Windows. Phông biểu tượng đen trắng đứng trước phông màu: bản màu
// của 🍋 hay ⭐ nhạt tới mức in ra thành khoảng trắng.
const font = (size: number, weight: Weight) => `${size}px ${family(weight)}, "Segoe UI Symbol", "Segoe UI Emoji", "Segoe UI", sans-serif`

const pen = createCanvas(8, 8).getContext('2d')
function measureWith(size: number, weight: Weight): (text: string) => number {
  return (text) => {
    pen.font = font(size, weight)
    return Math.ceil(pen.measureText(text).width)
  }
}

export interface Block {
  text: string
  x: number
  y: number
  width: number
  lineHeight: number
  size: number
  weight: Weight
  /** Chữ trắng trên dải đen dài hết khổ giấy. */
  inverted?: boolean
}

interface Layout {
  width: number
  height: number
  blocks: Block[]
  /** Các đường kẻ ngang, tính theo mép trên. */
  rules: number[]
}

/** Dấu gõ rời ghép lại thành chữ dựng sẵn; bỏ ký tự điều khiển và ký tự ẩn, nhưng giữ dấu nối của biểu tượng cảm xúc. */
const clean = (text: string) =>
  text.normalize('NFC').replace(/\s+/g, ' ').replace(/[\p{Cc}\u200b\u200e\u200f\u2060\ufeff]/gu, '').replace(/ {2,}/g, ' ').trim()

const graphemes = new Intl.Segmenter('vi', { granularity: 'grapheme' })

/** Các khoảng ngang có biểu tượng trong một dòng: chỗ đó chấm điểm theo độ đậm, vì phông màu có nhiều nét nhạt. */
function pictureSpans({ text, x, size, weight }: Block): [from: number, to: number][] {
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)) return []
  const measure = measureWith(size, weight)
  return [...graphemes.segment(text)]
    .filter(({ segment }) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(segment))
    .map(({ segment, index }) => [x + measure(text.slice(0, index)), x + measure(text.slice(0, index + segment.length))])
}

/** Ma trận Bayer 4×4: ngưỡng thay đổi theo vị trí để vùng xám thành chấm thưa hay dày. */
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((step) => 110 + ((step + 0.5) / 16) * 140)

/** Xuống dòng theo từ; một từ dài hơn cả dòng mới bị cắt, và không cắt giữa một ký tự nhìn thấy. */
export function wrapText(text: string, limit: number, measure: (text: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ').filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word
    if (measure(joined) <= limit) {
      line = joined
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const { segment } of graphemes.segment(word)) {
      if (line && measure(line + segment) > limit) {
        lines.push(line)
        line = ''
      }
      line += segment
    }
  }
  if (line) lines.push(line)
  return lines
}

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })

export function layoutTicket(job: PrintJob): Layout {
  const width = WIDTH[job.paperMm]
  const scale = job.paperMm === 80 ? 1.2 : 1
  const blocks: Block[] = []
  const rules: number[] = []
  let y = 0
  /** Một đoạn chữ, tự xuống dòng; `y` đi theo. */
  const write = (text: string, size: number, weight: Weight, options: { x?: number; inverted?: boolean } = {}) => {
    const x = options.x ?? MARGIN
    const scaled = Math.round(size * scale)
    const measure = measureWith(scaled, weight)
    const lineHeight = Math.round(scaled * (options.inverted ? 1.45 : 1.22))
    for (const line of wrapText(clean(text), width - MARGIN - x, measure)) {
      const measured = measure(line)
      blocks.push({
        text: line, x: options.inverted ? Math.floor((width - measured) / 2) : x, y, width: measured, lineHeight, size: scaled, weight,
        ...(options.inverted ? { inverted: true } : {}),
      })
      y += lineHeight
    }
  }

  if (job.kind === 'CANCEL') write('HUỶ', 76, 900, { inverted: true })
  if (job.reprint && job.revised) {
    write('ĐÃ SỬA', 56, 900, { inverted: true })
    write('BỎ PHIẾU CŨ', 40, 900, { inverted: true })
  } else if (job.reprint) write('IN LẠI', 40, 900, { inverted: true })
  y += 4
  // Roboto có chữ hoa cao 0,71 cỡ chữ: cỡ 92 cho tên bàn cao hơn 8 mm.
  write(job.tableLabel, 92, 900)
  write(`${job.station === 'BAR' ? 'BAR' : 'BẾP'} · ${clock.format(new Date(job.sentAt))} · ${job.orderedBy}`, 27, 500)
  y += 8
  rules.push(y)
  y += 14

  const quantitySize = Math.round(42 * scale)
  const quantityWidth = Math.max(
    Math.round(58 * scale), ...job.lines.map((line) => measureWith(quantitySize, 900)(`${line.quantity}×`) + 10))
  for (const line of job.lines) {
    const top = y
    write(`${line.quantity}×`, 42, 900)
    const afterQuantity = y
    y = top + Math.round(4 * scale)
    write(line.name, 35, 900, { x: MARGIN + quantityWidth })
    if (line.note) write(line.note, 31, 500, { x: MARGIN + quantityWidth })
    y = Math.max(y, afterQuantity) + 10
  }
  rules.push(y)
  return { width, height: y + 4, blocks, rules }
}

export function renderTicket(job: PrintJob): Bitmap {
  const { width, height, blocks, rules } = layoutTicket(job)
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.textBaseline = 'alphabetic'
  for (const block of blocks) {
    if (block.inverted) {
      context.fillStyle = '#000'
      context.fillRect(0, block.y, width, block.lineHeight)
    }
    context.fillStyle = block.inverted ? '#fff' : '#000'
    context.font = font(block.size, block.weight)
    context.fillText(block.text, block.x, block.y + Math.round(block.size * (block.inverted ? 1.1 : 0.98)))
  }
  context.fillStyle = '#000'
  for (const rule of rules) context.fillRect(0, rule, width, 3)

  const { data } = context.getImageData(0, 0, width, height)
  const bits = new Uint8Array((width / 8) * height)
  const threshold = (area: { left: number; right: number; top: number; bottom: number }, limit: (x: number, y: number) => number) => {
    for (let row = area.top; row < Math.min(area.bottom, height); row += 1) {
      for (let column = area.left; column < Math.min(area.right, width); column += 1) {
        const index = row * width + column
        const at = index * 4
        const mask = 128 >> (index & 7)
        if (data[at]! * 0.3 + data[at + 1]! * 0.59 + data[at + 2]! * 0.11 < limit(column, row)) bits[index >> 3]! |= mask
        else bits[index >> 3]! &= ~mask
      }
    }
  }
  threshold({ left: 0, right: width, top: 0, bottom: height }, () => 140)
  for (const block of blocks) {
    for (const [left, right] of pictureSpans(block)) {
      threshold({ left, right, top: block.y, bottom: block.y + block.lineHeight }, (x, y) => DITHER[(x & 3) + (y & 3) * 4]!)
    }
  }
  return { width, height, bits }
}
