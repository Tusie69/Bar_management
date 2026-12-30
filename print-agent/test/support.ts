import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'

import { createCanvas, loadImage } from '@napi-rs/canvas'

import type { Bitmap, PrintJob } from '../src/ticket.ts'

export const job = (extra: Partial<PrintJob> = {}): PrintJob => ({
  id: 1, leaseId: '00000000-0000-4000-8000-000000000001', station: 'BAR', kind: 'TICKET', reprint: false, paperMm: 58,
  printer: { kind: 'NETWORK', address: '127.0.0.1:9100' }, tableLabel: 'A5', sentAt: '2027-01-05T14:34:00.000Z', orderedBy: 'Nhân viên 1',
  lines: [
    { quantity: 2, name: 'Mojito chanh dây (Ly)', note: 'Ít đá, không đường' },
    { quantity: 1, name: 'Bia tươi (Tháp)', note: null },
    { quantity: 12, name: 'Nước suối (Chai)', note: null },
  ],
  ...extra,
})

export const isBlack = (bitmap: Bitmap, x: number, y: number) =>
  ((bitmap.bits[y * (bitmap.width / 8) + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1

export function blackCount(bitmap: Bitmap): number {
  let total = 0
  for (const byte of bitmap.bits) for (let value = byte; value; value &= value - 1) total += 1
  return total
}

export function toPng(bitmap: Bitmap): Buffer {
  const canvas = createCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')
  const image = context.createImageData(bitmap.width, bitmap.height)
  for (let y = 0; y < bitmap.height; y += 1) {
    for (let x = 0; x < bitmap.width; x += 1) {
      image.data.fill(isBlack(bitmap, x, y) ? 0 : 255, (y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)
      image.data[(y * bitmap.width + x) * 4 + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  return canvas.toBuffer('image/png')
}

export async function fromPng(file: string): Promise<Bitmap> {
  const image = await loadImage(file)
  const canvas = createCanvas(image.width, image.height)
  const context = canvas.getContext('2d')
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, image.width, image.height)
  const bits = new Uint8Array((image.width / 8) * image.height)
  for (let index = 0; index < image.width * image.height; index += 1) {
    if (data[index * 4]! < 128) bits[index >> 3]! |= 128 >> (index & 7)
  }
  return { width: image.width, height: image.height, bits }
}

/** Máy in giả: nhận byte, tuỳ chọn trả lời câu hỏi "còn giấy không". */
export interface FakePrinter {
  address: string
  received: () => Buffer
  close: () => Promise<void>
}

export async function fakePrinter(onData?: (chunk: Buffer, socket: Socket) => void): Promise<FakePrinter> {
  const chunks: Buffer[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => { chunks.push(chunk); onData?.(chunk, socket) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return {
    address: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    received: () => Buffer.concat(chunks),
    close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => { resolve() }) }),
  }
}
