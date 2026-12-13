/**
 * 13/12/2026: nút + − đếm khách ngay trên sơ đồ, không phải mở bảng Sửa.
 *
 * Mỗi lần bấm cộng/trừ 1 vào ô theo giờ thật (Trước 21:30 / Sau 21:30). Lễ tân hay bấm liền nhiều
 * lần khi một tốp vào: các lần bấm được xếp hàng và gửi lần lượt, mỗi lần dùng phiên bản mới nhất
 * máy chủ vừa trả về, nên không lần nào bị từ chối vì "dữ liệu vừa thay đổi". Số hiện trên thẻ cộng
 * sẵn các lần bấm đang chờ gửi để Lễ tân thấy ngay.
 */
import { useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { toast } from "sonner"
import type { ReceptionGuestCount } from "@/domain/models"
import { qk, useUpdateReceptionGuestCount } from "@/hooks/use-data"
import { fmtTime, type BusinessDate } from "@/lib/time"
import { clock } from "@/services"
import { guestCountSlotAt, stepGuestCount, type GuestCountKey } from "./guest-count-values"

export function useGuestCountStep(businessDate: BusinessDate) {
  const qc = useQueryClient()
  const update = useUpdateReceptionGuestCount()
  const chain = useRef<Promise<void>>(Promise.resolve())
  const [pending, setPending] = useState<Record<GuestCountKey, number>>({ arrivedBefore: 0, arrivedAfter: 0 })

  const step = (delta: 1 | -1) => {
    const key = guestCountSlotAt(fmtTime(clock.now()))
    setPending((p) => ({ ...p, [key]: p[key] + delta }))
    chain.current = chain.current.then(async () => {
      try {
        const current = qc.getQueryData<ReceptionGuestCount>(qk.guestCount(businessDate))
        if (!current) throw new Error("Chưa tải được bộ đếm khách.")
        await update.mutateAsync({ businessDate, version: current.version, ...stepGuestCount(current, key, delta) })
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Chưa lưu được số khách.")
        void qc.invalidateQueries({ queryKey: qk.guestCount(businessDate) })
      } finally {
        setPending((p) => ({ ...p, [key]: p[key] - delta }))
      }
    })
  }

  /** Số đang hiện: số máy chủ cộng các lần bấm chưa gửi xong, không xuống dưới 0. */
  const shown = (count: Pick<ReceptionGuestCount, GuestCountKey>) => ({
    arrivedBefore: Math.max(0, count.arrivedBefore + pending.arrivedBefore),
    arrivedAfter: Math.max(0, count.arrivedAfter + pending.arrivedAfter),
  })

  return { step, shown }
}

export type GuestCountStep = ReturnType<typeof useGuestCountStep>
