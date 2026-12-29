import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { readConfig } from '../src/config.ts'

const folder = mkdtempSync(join(tmpdir(), 'cau-hinh-'))
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })
const token = `pa_${'a'.repeat(43)}`
const read = (content: string) => {
  const file = join(folder, 'cau-hinh.json')
  writeFileSync(file, content)
  return readConfig(file)
}

describe('file cấu hình', () => {
  it('đọc địa chỉ và mã; chịu được dấu BOM của Notepad và dấu / thừa', () => {
    expect(read(`\uFEFF${JSON.stringify({ apiUrl: 'https://quan.example/', token: ` ${token} ` })}`))
      .toEqual({ apiUrl: 'https://quan.example', token })
    expect(read(JSON.stringify({ apiUrl: 'http://127.0.0.1:3000', token })).apiUrl).toBe('http://127.0.0.1:3000')
  })

  it('sai thì nói bằng tiếng Việt và không lộ mã', () => {
    const message = (content: string) => { try { read(content); return '' } catch (error) { return (error as Error).message } }
    expect(message('{ hỏng')).toContain('cau-hinh.json')
    expect(message(JSON.stringify({ apiUrl: 'http://quan.example', token }))).toContain('https://')
    for (const bad of [`${token}\nX: 1`, 'DÁN MÃ VÀO ĐÂY', '']) {
      const text = message(JSON.stringify({ apiUrl: 'https://quan.example', token: bad }))
      expect(text).toContain('mã')
      if (bad) expect(text).not.toContain(bad)
    }
    expect(() => readConfig(join(folder, 'khong-co.json'))).toThrow(/khong-co\.json/)
  })
})
