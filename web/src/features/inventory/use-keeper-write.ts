import { useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { isApiError, type ApiError } from "@/services"
import { useInventoryWrite, type InventoryWrite } from "./inventory-data"
import type { KeyKeeper } from "./keeper-model"

export type WriteResult = { ok: true } | { ok: false; message: string; error: ApiError | null }

const CREATES: readonly InventoryWrite["type"][] = ["item.create", "document.create", "count.submit"]

/** Một lần gửi mỗi lúc: bấm nhanh hai lần thì lần sau trả `null` và không gửi gì. */
export function useKeeperWrite(keys: KeyKeeper) {
  const { mutateAsync } = useInventoryWrite()
  const queryClient = useQueryClient()
  const busy = useRef(false)
  const [sending, setSending] = useState(false)

  const send = async (write: InventoryWrite): Promise<WriteResult | null> => {
    if (busy.current) return null
    busy.current = true
    setSending(true)
    try {
      await mutateAsync({ write, idempotencyKey: keys.keyFor(write) })
      keys.reset()
      return { ok: true }
    } catch (failure) {
      const error = isApiError(failure) ? failure : null
      const message = error?.message ?? "Chưa lưu được. Hãy thử lại."
      // Mất mạng hoặc máy chủ lỗi giữa chừng: có thể đã lưu rồi. Gửi lại y nguyên thì mã chống trùng lo phần còn lại.
      if (CREATES.includes(write.type) && (!error || error.status === 0 || error.status >= 500)) {
        return { ok: false, error, message: `${message} Bấm lưu lại, đừng sửa gì, để không bị trùng.` }
      }
      // Máy chủ từ chối thường vì danh sách trên máy này đã cũ. "inventory" là khoá chung trong inventory-data.ts.
      await queryClient.invalidateQueries({ queryKey: ["inventory"] })
      return { ok: false, error, message }
    } finally {
      busy.current = false
      setSending(false)
    }
  }
  return { send, sending }
}
