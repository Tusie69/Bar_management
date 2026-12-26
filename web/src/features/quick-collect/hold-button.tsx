/**
 * Nút chốt tiền: giữ 0,8 giây mới chạy, để chạm nhầm không thành một khoản thu.
 *
 * Giữ được bằng ngón tay, chuột, Enter hoặc Space. Trình đọc màn hình chỉ bấm được một lần, nên lần bấm đó mở Thu / Thôi
 * ngay tại chỗ.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { createHoldPress, type HoldPress } from "./hold-press"

export function HoldButton({
  label,
  lock,
  busy,
  onHold,
}: {
  label: string
  /** Lý do khóa, hiện ngay trên nút; `null` là giữ được. */
  lock: string | null
  busy: boolean
  onHold: () => void
}) {
  const [holding, setHolding] = useState(false)
  const [asking, setAsking] = useState(false)
  const pressRef = useRef<HoldPress | null>(null)
  const fire = useEffectEvent(() => {
    if (!blocked) onHold()
  })
  const blocked = busy || lock !== null

  useEffect(() => {
    const press = createHoldPress({ onHold: () => fire(), onHolding: setHolding })
    pressRef.current = press
    const stop = () => press.cancel()
    document.addEventListener("visibilitychange", stop)
    window.addEventListener("blur", stop)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", stop)
      window.removeEventListener("blur", stop)
    }
  }, [])
  // Số tiền trên nút vừa đổi: lần giữ này là cho số cũ.
  useEffect(() => {
    pressRef.current?.cancel()
    setAsking(false)
  }, [label, blocked])

  const cancel = () => pressRef.current?.cancel()
  if (asking && !blocked) {
    return (
      <div role="group" aria-label={label} className="qc-ask">
        <button type="button" autoFocus className="pay-btn pay-btn-s pay-btn-xl" onClick={() => setAsking(false)}>
          Thôi
        </button>
        <button
          type="button"
          className="pay-btn pay-btn-ok pay-btn-xl"
          onClick={() => {
            setAsking(false)
            onHold()
          }}
        >
          Thu
        </button>
      </div>
    )
  }
  return (
    <button
      type="button"
      disabled={blocked}
      className={cn("pay-btn pay-btn-ok pay-btn-xl pay-btn-w qc-hold", holding && "holding")}
      onPointerDown={(event) => {
        if (event.button !== 0) return cancel()
        // Ngón tay tự bị "bắt" vào nút, trượt ra ngoài cũng không báo; thả ra để biết.
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId)
        pressRef.current?.press(`pointer-${event.pointerId}`)
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        pressRef.current?.press(`key-${event.key}`)
      }}
      onKeyUp={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        cancel()
      }}
      onBlur={cancel}
      onClick={(event) => {
        // `detail` bằng 0: cú bấm của trình đọc màn hình, không phải của ngón tay hay chuột.
        if (event.detail === 0) setAsking(true)
      }}
    >
      <span aria-hidden className="qc-hold-fill" />
      {busy ? <span className="pay-spin" aria-hidden /> : null}
      <span className="qc-hold-text">{busy ? "Đang ghi nhận…" : (lock ?? label)}</span>
    </button>
  )
}
