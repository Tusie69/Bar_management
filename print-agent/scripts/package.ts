/**
 * Gom mọi thứ quán cần vào `dist/in-phieu`: chép nguyên thư mục này sang máy ở quán là chạy, không phải cài gì thêm.
 * Chạy trên Windows 64 bit, vì thư mục có kèm bản Node và thư viện vẽ của chính máy đang đóng gói.
 */
import { cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Hãy đóng gói trên Windows 64 bit.')

const root = join(import.meta.dirname, '..')
const target = join(root, 'dist', 'in-phieu')
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const item of ['src', 'assets', 'cau-hinh.mau.json', 'README.md']) cpSync(join(root, item), join(target, item), { recursive: true })
writeFileSync(join(target, 'package.json'), `${JSON.stringify({ type: 'module', private: true })}\n`)
cpSync(process.execPath, join(target, 'node.exe'))

const canvas = realpathSync(join(root, 'node_modules', '@napi-rs', 'canvas'))
const native = dirname(createRequire(join(canvas, 'package.json')).resolve('@napi-rs/canvas-win32-x64-msvc/package.json'))
cpSync(canvas, join(target, 'node_modules', '@napi-rs', 'canvas'), { recursive: true, dereference: true })
cpSync(native, join(target, 'node_modules', '@napi-rs', 'canvas-win32-x64-msvc'), { recursive: true, dereference: true })

// Lỗi bất ngờ làm chương trình thoát thì tự mở lại sau 5 giây. Sai file cấu hình cũng vậy: sửa xong là chạy, khỏi mở lại.
writeFileSync(join(target, 'chay.cmd'), [
  '@echo off', 'chcp 65001 >nul', 'title In phieu Bar - Bep', 'cd /d "%~dp0"',
  ':lai', '"%~dp0node.exe" src\\main.ts', 'timeout /t 5 /nobreak >nul 2>nul || ping -n 6 127.0.0.1 >nul', 'goto lai', '',
].join('\r\n'))
writeFileSync(join(target, 'in-thu.cmd'), [
  '@echo off', 'chcp 65001 >nul', 'cd /d "%~dp0"', 'set /p MAYIN=Dia chi may in: ', 'set /p GIAY=Kho giay (58 hoac 80): ',
  '"%~dp0node.exe" src\\main.ts --test "%MAYIN%" "%GIAY%"', 'pause', '',
].join('\r\n'))
console.log(`Đã gom vào ${target}`)
