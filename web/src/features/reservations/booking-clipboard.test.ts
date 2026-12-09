import { describe, expect, it, vi } from "vitest"
import { writeBookingExportToClipboard, writeFreshBookingExportToClipboard } from "./booking-clipboard"

describe("writeBookingExportToClipboard", () => {
  it("copies the approved text unchanged", async () => {
    const writeText = vi.fn(async () => undefined)
    const text = "A7: Tùng 4p 21:30"

    await writeBookingExportToClipboard(text, true, { writeText })

    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledWith(text)
  })

  it("rejects insecure or unavailable clipboard contexts", async () => {
    await expect(writeBookingExportToClipboard("text", false, { writeText: vi.fn() })).rejects.toThrow(
      "Clipboard API không khả dụng",
    )
    await expect(writeBookingExportToClipboard("text", true, null)).rejects.toThrow("Clipboard API không khả dụng")
  })

  it("propagates a browser permission rejection", async () => {
    const denied = new DOMException("Denied", "NotAllowedError")
    await expect(
      writeBookingExportToClipboard("text", true, { writeText: vi.fn(async () => Promise.reject(denied)) }),
    ).rejects.toBe(denied)
  })
})

describe("writeFreshBookingExportToClipboard (09/12/2026)", () => {
  class FakeItem {
    readonly items: Record<string, Promise<Blob> | Blob | string>
    constructor(items: Record<string, Promise<Blob> | Blob | string>) {
      this.items = items
    }
  }
  const Item = FakeItem as unknown as new (items: Record<string, Promise<Blob> | Blob | string>) => ClipboardItem

  it("gọi clipboard.write NGAY (trước khi text về) với Promise, rồi trả text mới", async () => {
    let resolveText: (text: string) => void = () => undefined
    const textPromise = new Promise<string>((resolve) => (resolveText = resolve))
    const write = vi.fn(async () => undefined)
    const writeText = vi.fn(async () => undefined)
    const done = writeFreshBookingExportToClipboard(textPromise, true, { write, writeText }, Item)
    // Còn trong cử chỉ người dùng: write đã được gọi dù text chưa về.
    expect(write).toHaveBeenCalledOnce()
    resolveText("Khách vào trước 21:30: 12")
    expect(await done).toBe("Khách vào trước 21:30: 12")
    const [items] = write.mock.calls[0] as unknown as [FakeItem[]]
    const blob = await (items[0]!.items["text/plain"] as Promise<Blob>)
    expect(await blob.text()).toBe("Khách vào trước 21:30: 12")
    expect(writeText).not.toHaveBeenCalled()
  })

  it("trình duyệt không có ClipboardItem: chờ text mới rồi writeText", async () => {
    const writeText = vi.fn(async () => undefined)
    expect(await writeFreshBookingExportToClipboard(Promise.resolve("mới"), true, { writeText }, undefined)).toBe("mới")
    expect(writeText).toHaveBeenCalledWith("mới")
  })

  it("không tải được text thì báo lỗi, không chép gì", async () => {
    const writeText = vi.fn(async () => undefined)
    await expect(
      writeFreshBookingExportToClipboard(Promise.reject(new Error("mạng")), true, { writeText }, undefined),
    ).rejects.toThrow("mạng")
    expect(writeText).not.toHaveBeenCalled()
  })
})
