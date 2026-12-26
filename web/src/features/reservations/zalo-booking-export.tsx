import { ClipboardCopy } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { useBookingExport, useBusinessDate } from "@/hooks/use-data"
import type { BusinessDate } from "@/lib/time"
import { api } from "@/services"
import { writeFreshBookingExportToClipboard } from "./booking-clipboard"

export interface ZaloBookingExportAction {
  copy: () => Promise<void>
  loading: boolean
}

/**
 * Preloads the approved backend export (so the button is ready), but a click always
 * fetches the text again and hands the Clipboard API a Promise while the browser
 * still has the user's transient activation (important on iOS) — feedback 09/12/2026.
 * The dialog is rendered only after clipboard access fails, as a manual-copy
 * fallback; it is never a preview step in the successful path.
 */
export function ZaloBookingExport({
  businessDate,
  enabled = true,
  children,
}: {
  businessDate: BusinessDate
  enabled?: boolean
  children: (action: ZaloBookingExportAction) => ReactNode
}) {
  // TU-50: đang xem đúng ca hiện tại thì để server quyết ngày kinh doanh; chỉ khi Lễ tân chủ
  // động chọn một ngày khác mới gửi ngày đó lên.
  const currentBusinessDate = useBusinessDate()
  const exportText = useBookingExport(businessDate, enabled, businessDate === currentBusinessDate)
  const [fallbackText, setFallbackText] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const copy = async () => {
    // Feedback 09/12/2026: luôn lấy text mới từ máy chủ lúc bấm, không dùng bản tải sẵn — bản tải
    // sẵn có thể chưa có số Lễ tân vừa lưu ở bộ đếm khách hay booking vừa sửa trên máy khác.
    // Bản tải sẵn còn không có SĐT; chỉ lần bấm này mới lấy số và được ghi nhật ký (P2-05).
    const fresh = api.exportDailyBookingText(businessDate === currentBusinessDate ? undefined : businessDate)
    // Không để lỗi tải text thành "unhandled rejection" khi nhánh clipboard tự xử lý.
    fresh.catch(() => undefined)

    try {
      await writeFreshBookingExportToClipboard(fresh, globalThis.isSecureContext, navigator.clipboard)
      toast.success("Đã sao chép danh sách bàn đặt")
    } catch {
      const text = await fresh.catch(() => null)
      if (!text) {
        toast.error("Không tải được danh sách bàn đặt.", { description: "Kiểm tra mạng rồi bấm Xuất text lại." })
        return
      }
      setFallbackText(text)
      toast.error("Không thể tự động sao chép.", { description: "Hãy sao chép thủ công trong cửa sổ vừa mở." })
    }
  }

  const selectAll = () => {
    textareaRef.current?.focus()
    textareaRef.current?.select()
  }

  return (
    <>
      {children({ copy, loading: exportText.isLoading })}
      <Dialog open={fallbackText !== null} onOpenChange={(open) => !open && setFallbackText(null)}>
        <DialogContent className="max-h-[92dvh] sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Sao chép danh sách bàn đặt</DialogTitle>
            <DialogDescription>
              Trình duyệt đã từ chối clipboard. Chọn toàn bộ nội dung bên dưới và sao chép thủ công.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            ref={textareaRef}
            aria-label="Nội dung danh sách bàn đặt để sao chép thủ công"
            readOnly
            value={fallbackText ?? ""}
            className="h-[52dvh] min-h-80 resize-none overflow-auto font-mono text-sm whitespace-pre"
          />
          <DialogFooter>
            <Button onClick={selectAll}>
              <ClipboardCopy /> Chọn toàn bộ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
