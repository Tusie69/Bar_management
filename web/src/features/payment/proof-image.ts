/** Mức lớn nhất máy chủ nhận là 700 KB; chừa một ít. */
const MAX_BYTES = 680 * 1024
const ATTEMPTS = [
  { side: 1600, quality: 0.75 },
  { side: 1280, quality: 0.65 },
  { side: 960, quality: 0.55 },
] as const

/**
 * Vẽ lại ảnh thành JPEG nhỏ rồi trả về base64. Vẽ lại cũng bỏ luôn thông tin vị trí và máy chụp ngay trên máy của Thu
 * ngân; máy chủ vẫn làm sạch thêm một lần.
 */
export async function shrinkProofImage(file: Blob): Promise<string> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  } catch {
    throw new Error("Không đọc được ảnh này. Chọn ảnh JPEG hoặc PNG khác.")
  }
  try {
    for (const { side, quality } of ATTEMPTS) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext("2d")
      if (!context) break
      // Ảnh PNG trong suốt chuyển sang JPEG sẽ thành nền đen nếu không tô trắng trước.
      context.fillStyle = "#fff"
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality))
      if (blob && blob.size <= MAX_BYTES) return await toBase64(blob)
    }
  } finally {
    bitmap.close()
  }
  throw new Error("Ảnh quá lớn, không thu nhỏ được. Chụp lại màn hình rồi thử lần nữa.")
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}
