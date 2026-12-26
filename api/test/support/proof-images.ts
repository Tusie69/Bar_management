/** Ảnh dựng tay: đủ cấu trúc để bộ làm sạch đọc, có gài thông tin riêng để kiểm là đã bị bỏ. */
function segment(marker: number, body: Buffer | string): Buffer {
  const payload = Buffer.from(body as string)
  const length = Buffer.alloc(2)
  length.writeUInt16BE(payload.length + 2)
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload])
}

export function jpegWithLocation(tag = ''): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, 'JFIF\0'),
    segment(0xe1, 'Exif\0\0GPS-21.03'),
    segment(0xfe, 'ghi chu rieng'),
    segment(0xdb, 'bang luong tu'),
    segment(0xc2, 'khung anh'),
    segment(0xda, 'quet'), Buffer.from(`DU-LIEU-ANH${tag}`), Buffer.from([0xff, 0x00, 0x12, 0xff, 0xd0, 0x34]),
    segment(0xe1, 'XMP-GIUA-LUOT-QUET'),
    segment(0xda, 'quet'), Buffer.from('LUOT-QUET-HAI'),
    Buffer.from([0xff, 0xd9]),
    Buffer.from('VIDEO-SAU-ANH'),
  ])
}

function chunk(type: string, body: string | Buffer): Buffer {
  const payload = Buffer.from(body as string)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length)
  return Buffer.concat([length, Buffer.from(type), payload, Buffer.alloc(4)])
}

export function pngWithText(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', 'GPS-21.03'), chunk('eXIf', 'GPS-21.03'),
    chunk('IDAT', 'du lieu'), chunk('IEND', ''),
  ])
}
