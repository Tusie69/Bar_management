/**
 * 20/12/2026 (Hưng): nút tải lại ở góc dưới bên phải sơ đồ bàn Lễ tân, CHỈ khi app được mở từ biểu
 * tượng "Thêm vào Màn hình chính". Ở chế độ đó không có thanh địa chỉ, không kéo xuống để làm mới
 * được, nên sau mỗi lần deploy Lễ tân không có cách nào lấy bản mới ngoài tắt hẳn app. Mở trong
 * trình duyệt thì đã có nút tải lại của trình duyệt, nên nút này không hiện.
 *
 * Bấm là tải lại ngay, không hỏi (Hưng chọn). Nút cùng cỡ, cùng kiểu với Hoàn tác / Làm lại ở góc
 * dưới bên trái để hai cụm nút đối xứng.
 */
import { RotateCw } from "lucide-react"
import { useState } from "react"
import { cn } from "@/lib/utils"
import { isStandaloneApp } from "./standalone"

/** `dock`: cùng kiểu các nút trong dọc nút bên phải (MID9). Mặc định: kiểu Hoàn tác ở góc. */
export function StandaloneReloadButton({ className, dock }: { className?: string; dock?: boolean }) {
  // Chế độ hiển thị không đổi trong suốt phiên, đọc một lần là đủ.
  const [standalone] = useState(() => isStandaloneApp())
  const [reloading, setReloading] = useState(false)
  if (!standalone) return null
  return (
    <button
      type="button"
      aria-label="Tải lại trang"
      data-testid="standalone-reload"
      disabled={reloading}
      onClick={() => {
        setReloading(true)
        window.location.reload()
      }}
      className={cn(
        dock
          ? "gm-press grid size-9 min-h-[36px] min-w-[36px] shrink-0 place-items-center rounded-xl text-tx-strong hover:bg-surface-3/70 disabled:opacity-60"
          : "gm-press gm-glass-chrome grid size-[34px] shrink-0 place-items-center rounded-xl text-tx-1 enabled:hover:bg-surface-1 disabled:opacity-60",
        className,
      )}
    >
      <RotateCw className={cn("size-[18px]", reloading && "animate-spin")} strokeWidth={1.85} aria-hidden />
    </button>
  )
}
