export interface ClipboardWriter {
  writeText: (text: string) => Promise<void>
}

/** Clipboard API policy isolated for deterministic browser/error tests. */
export async function writeBookingExportToClipboard(
  text: string,
  secureContext: boolean,
  clipboard: ClipboardWriter | null | undefined,
): Promise<void> {
  if (!secureContext || !clipboard?.writeText) {
    throw new Error("Clipboard API không khả dụng trong ngữ cảnh hiện tại.")
  }
  await clipboard.writeText(text)
}

export interface AsyncClipboardWriter extends ClipboardWriter {
  write?: (items: ClipboardItem[]) => Promise<void>
}

type ClipboardItemConstructor = new (items: Record<string, Promise<Blob> | Blob | string>) => ClipboardItem

/**
 * Feedback 09/12/2026: chép text MỚI tải từ máy chủ ngay lúc bấm "Xuất text", không chép bản đã
 * tải sẵn (có thể cũ tới 15 giây, hoặc lâu hơn khi kênh realtime bị chặn) — trước đây Lễ tân vừa
 * lưu bộ đếm khách xong bấm xuất là chép phải số cũ.
 *
 * Trình duyệt chỉ cho ghi clipboard trong lúc còn "cử chỉ người dùng"; chờ mạng rồi mới
 * `writeText` thì iOS từ chối. Vì vậy, khi có `ClipboardItem`, ta gọi `clipboard.write` NGAY trong
 * cử chỉ với một Promise — trình duyệt tự đợi text về rồi mới ghi. Không có thì chờ text rồi
 * `writeText` như cũ. Trả về text đã chép để hiện ô chép tay khi cần.
 */
export async function writeFreshBookingExportToClipboard(
  textPromise: Promise<string>,
  secureContext: boolean,
  clipboard: AsyncClipboardWriter | null | undefined,
  ClipboardItemCtor: ClipboardItemConstructor | undefined = globalThis.ClipboardItem as
    | ClipboardItemConstructor
    | undefined,
): Promise<string> {
  if (!secureContext || !clipboard) {
    throw new Error("Clipboard API không khả dụng trong ngữ cảnh hiện tại.")
  }
  if (clipboard.write && ClipboardItemCtor) {
    const blob = textPromise.then((text) => new Blob([text], { type: "text/plain" }))
    await clipboard.write([new ClipboardItemCtor({ "text/plain": blob })])
    return textPromise
  }
  const text = await textPromise
  await writeBookingExportToClipboard(text, secureContext, clipboard)
  return text
}
