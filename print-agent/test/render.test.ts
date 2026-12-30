import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { layoutTicket, renderTicket, wrapText } from '../src/render.ts'
import type { PrintJob } from '../src/ticket.ts'
import { blackCount, fromPng, isBlack, job, toPng } from './support.ts'

const samples = join(import.meta.dirname, 'samples')

const cancel: Partial<PrintJob> = {
  kind: 'CANCEL', tableLabel: 'A5', lines: [{ quantity: 1, name: 'Mojito chanh dây (Ly)', note: 'Ít đá, không đường · Còn lại 1' }],
}
const CASES: [string, Partial<PrintJob>][] = [
  ['phieu-58', {}],
  ['phieu-80', { paperMm: 80 }],
  ['phieu-in-lai-58', { reprint: true, station: 'KITCHEN', tableLabel: 'B6 + B7', lines: [{ quantity: 3, name: 'Khoai tây chiên', note: null }] }],
  ['phieu-sua-58', { reprint: true, revised: true, lines: [{ quantity: 3, name: 'Bia tươi (Ly)', note: null }] }],
  ['phieu-bieu-tuong-58', { lines: [{ quantity: 1, name: 'Trà đào', note: 'không 🥛, thêm 🍋 ⭐ 🧊 ⚠️ 👉 sinh nhật 🎂' }] }],
  ['phieu-huy-58', cancel],
  ['phieu-huy-80', { ...cancel, paperMm: 80 }],
  ['phieu-dai-58', {
    tableLabel: 'Khách đứng #12', orderedBy: 'Nguyễn Trần Hoàng Phương Uyên',
    lines: [{
      quantity: 1, name: 'Cocktail đặc biệt của quán với chanh dây, bạc hà và soda chanh muối (Ly)',
      note: 'Khách dị ứng đậu phộng; làm ít ngọt, để riêng đá, thêm một lát cam và ống hút giấy',
    }],
  }],
]

describe('vẽ phiếu', () => {
  it.each(CASES)('%s giống ảnh mẫu', async (name, extra) => {
    const bitmap = renderTicket(job(extra))
    const file = join(samples, `${name}.png`)
    // Đổi cách vẽ có chủ ý: `UPDATE_SAMPLES=1 pnpm test`, rồi xem lại ảnh trước khi commit.
    if (process.env.UPDATE_SAMPLES) {
      mkdirSync(samples, { recursive: true })
      writeFileSync(file, toPng(bitmap))
    }
    expect(existsSync(file), `thiếu ảnh mẫu ${name}`).toBe(true)
    const sample = await fromPng(file)
    expect([bitmap.width, bitmap.height]).toEqual([sample.width, sample.height])
    expect(Buffer.from(bitmap.bits).equals(Buffer.from(sample.bits)), `${name} khác ảnh mẫu`).toBe(true)
  })

  it('rộng đúng 384 và 576 điểm, số byte khớp kích thước', () => {
    for (const [paperMm, width] of [[58, 384], [80, 576]] as const) {
      const bitmap = renderTicket(job({ paperMm }))
      expect(bitmap.width).toBe(width)
      expect(bitmap.bits.length).toBe((width / 8) * bitmap.height)
      expect(blackCount(bitmap)).toBeGreaterThan(1000)
    }
  })

  it('tên bàn cao ít nhất 8 mm (64 điểm)', () => {
    const { blocks } = layoutTicket(job({ tableLabel: 'H' }))
    const table = blocks.find((block) => block.text === 'H')!
    const bitmap = renderTicket(job({ tableLabel: 'H', station: 'BAR' }))
    let top = Infinity
    let bottom = -1
    for (let y = table.y; y < table.y + table.lineHeight; y += 1) {
      for (let x = 0; x < bitmap.width; x += 1) if (isBlack(bitmap, x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y) }
    }
    expect(bottom - top + 1).toBeGreaterThanOrEqual(64)
  })

  it('phiếu HUỶ có dải đen chữ trắng, phiếu món thì không', () => {
    const blackest = (extra: Partial<PrintJob>) => {
      const bitmap = renderTicket(job(extra))
      let most = 0
      for (let y = 0; y < bitmap.height; y += 1) {
        let row = 0
        for (let x = 0; x < bitmap.width; x += 1) if (isBlack(bitmap, x, y)) row += 1
        // Đường kẻ mỏng cũng đen hết hàng; dải đen thì phải dày.
        if (row > bitmap.width * 0.9) most += 1
      }
      return most
    }
    expect(blackest(cancel)).toBeGreaterThan(20)
    expect(blackest({})).toBeLessThan(12)
    expect(layoutTicket(job(cancel)).blocks.some((block) => block.text === 'HUỶ' && block.inverted)).toBe(true)
  })

  it('giờ trên phiếu là giờ Việt Nam lúc đơn xuống, dù máy tính đặt múi giờ khác', () => {
    const texts = layoutTicket(job({ sentAt: '2027-01-05T18:05:59.000Z' })).blocks.map((block) => block.text)
    expect(texts.join(' ')).toContain('01:05')
  })

  it('in lại có chữ IN LẠI', () => {
    const has = (reprint: boolean) => layoutTicket(job({ reprint })).blocks.some((block) => block.text === 'IN LẠI')
    expect([has(true), has(false)]).toEqual([true, false])
  })

  it('tên và ghi chú dài xuống dòng, không mất chữ, không tràn giấy', () => {
    const name = 'Cocktail đặc biệt của quán với chanh dây, bạc hà và soda chanh muối'
    const note = `Dị ứng ${'đậuphộng'.repeat(20)} hết`
    const { blocks, width } = layoutTicket(job({ lines: [{ quantity: 1, name, note }] }))
    const all = blocks.map((block) => block.text).join('').replaceAll(' ', '')
    expect(all).toContain(name.replaceAll(' ', ''))
    expect(all).toContain(note.replaceAll(' ', ''))
    for (const block of blocks) expect(block.x + block.width, block.text).toBeLessThanOrEqual(width)
  })

  it('dấu gõ rời ra cùng hình với dấu dựng sẵn; ký tự điều khiển và xuống dòng không làm hỏng phiếu', () => {
    const line = (text: string) => job({ lines: [{ quantity: 1, name: text, note: text }] })
    const text = 'Phở bò tái, ít hành'
    expect(renderTicket(line(text.normalize('NFD')))).toEqual(renderTicket(line(text)))
    expect(renderTicket(line('Phở\u0000 bò\n\ttái,\u200b ít   hành\u001b@'))).toEqual(renderTicket(line('Phở bò tái, ít hành@')))
  })

  it('biểu tượng cảm xúc: không cắt đôi, không làm hỏng phiếu, chữ quanh nó còn nguyên', () => {
    const family = '👨‍👩‍👧‍👦'
    const { blocks } = layoutTicket(job({ lines: [{ quantity: 1, name: 'Bánh kem', note: `sinh nhật 🎂 ${family.repeat(12)} nhé` }] }))
    const all = blocks.map((block) => block.text).join('')
    expect(all).toContain('🎂')
    expect(all.split(family)).toHaveLength(13)
    for (const block of blocks) expect(block.text).not.toMatch(/^\u200d|\u200d$/)
    expect(blackCount(renderTicket(job({ lines: [{ quantity: 1, name: '🎂', note: null }] }))))
      .toBeGreaterThan(blackCount(renderTicket(job({ lines: [{ quantity: 1, name: ' ', note: null }] }))))
  })

  it('biểu tượng màu nhạt vẫn ra mực, không thành khoảng trắng', () => {
    const ink = (note: string) => blackCount(renderTicket(job({ lines: [{ quantity: 1, name: 'x', note }] })))
    const empty = ink('a a')
    for (const symbol of ['🥛', '🍋', '⭐', '🟡', '👉', '🍺', '🎂', '🧂', '🧊', '⚠️', '🙏', '👶🏻'])
      expect(ink(`a ${symbol} a`) - empty, symbol).toBeGreaterThan(60)
  })

  it('phiếu vừa sửa số lượng ghi ĐÃ SỬA, BỎ PHIẾU CŨ, không ghi IN LẠI', () => {
    const bands = (extra: Partial<PrintJob>) => layoutTicket(job(extra)).blocks.filter((block) => block.inverted).map((block) => block.text)
    expect(bands({ reprint: true, revised: true })).toEqual(['ĐÃ SỬA', 'BỎ PHIẾU CŨ'])
    expect(bands({ reprint: true, revised: false })).toEqual(['IN LẠI'])
    expect(bands({ reprint: true })).toEqual(['IN LẠI'])
  })

  it('chia dòng theo từ, từ quá dài mới bị cắt', () => {
    const measure = (text: string) => text.length
    expect(wrapText('một hai ba', 7, measure)).toEqual(['một hai', 'ba'])
    expect(wrapText('abcdefghij kl', 4, measure)).toEqual(['abcd', 'efgh', 'ij', 'kl'])
    expect(wrapText('', 4, measure)).toEqual([])
  })
})
