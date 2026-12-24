import { Camera, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import type { BusinessDate } from "@/lib/time"
import { floorPng } from "./floor-png"

async function copyImage(image: Promise<Blob>) {
  try {
    // Start the write during the click, before rendering yields (Safari).
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })])
    return true
  } catch {
    return false
  }
}

export function FloorPhotoButton({
  planId,
  businessDate,
  compact,
  disabled,
}: {
  planId: string
  businessDate: BusinessDate
  compact?: boolean
  disabled?: boolean
}) {
  const [busy, setBusy] = useState(false)
  async function capture() {
    const plan = document.getElementById(planId)
    if (!(plan instanceof SVGSVGElement) || !plan.querySelector("g[role=button]")) {
      toast.error("Sơ đồ chưa sẵn sàng. Vui lòng thử lại.")
      return
    }
    setBusy(true)
    try {
      const image = floorPng(plan)
      const copied = copyImage(image)
      const link = document.createElement("a")
      link.href = URL.createObjectURL(await image)
      link.download = `so-do-${businessDate}-${new Date().toTimeString().slice(0, 8).replaceAll(":", "")}.png`
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      if (await copied) toast.success("Đã sao chép ảnh sơ đồ. Bạn có thể dán ngay.")
      else toast.info("Đã yêu cầu tải ảnh PNG. Trình duyệt không cho phép tự sao chép ảnh.")
    } catch {
      toast.error("Không thể xuất ảnh sơ đồ. Vui lòng thử lại.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      aria-label="Chụp ảnh sơ đồ"
      title="Tải và sao chép ảnh sơ đồ"
      disabled={disabled || busy}
      onClick={capture}
      className={
        compact
          ? "gm-press grid size-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-xs hover:bg-[var(--primary-hover)] disabled:opacity-50"
          : "grid size-11 shrink-0 place-items-center rounded-lg border border-border bg-surface-1 hover:bg-surface-2 disabled:opacity-50"
      }
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className={compact ? "size-4" : "size-5"} />}
    </button>
  )
}
