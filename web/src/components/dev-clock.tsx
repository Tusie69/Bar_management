import { useQueryClient } from "@tanstack/react-query"
import { Clock4, X } from "lucide-react"
import { type PointerEvent, useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNow } from "@/hooks/use-data"
import { clock, httpClient } from "@/services"
import { useSession } from "@/state/session"
import {
  DEV_CLOCK_PRESETS,
  DEV_SCENARIOS,
  devClockAvailable,
  summarizeDevData,
  vnParts,
  type DevClockChange,
  type DevClockState,
  type DevDataResult,
  type DevScenario,
} from "@/services/dev-clock-api"
import { type DevClockDock, loadDock, moveDock, saveDock, snapDock } from "./dev-clock-dock"

const POLL_MS = 30_000
/** Cao của nút (h-6) và khoảng hở giữa nút với bảng, px. */
const PILL_H = 24
const PANEL_GAP = 8
/** Ngón tay đi quá ngần này mới tính là kéo, dưới đó vẫn là chạm. */
const DRAG_SLOP = 6

/**
 * TU-42 — bảng "Đồng hồ Dev" trên mọi cổng của bản Dev. Nút kéo được tới bất cứ đâu, thả ra
 *   thì dính mép gần nhất (như AssistiveTouch) và nhớ chỗ trên máy đó.
 *
 * - Mọi tài khoản xem và đổi được giờ giả lập; chỉ SuperAdmin có nút dữ liệu mẫu.
 * - Đổi giờ: server phát `dev-clock-changed` trên kênh /tables/stream → mọi
 *   máy đang mở chép độ lệch mới và tải lại dữ liệu, không cần F5. Kênh đó
 *   lỗi (tài khoản không có quyền xem sơ đồ) thì vẫn còn poll 30 giây.
 */
export function DevClock() {
  const authStatus = useSession((s) => s.authStatus)
  const queryClient = useQueryClient()
  const [state, setState] = useState<DevClockState | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [custom, setCustom] = useState("")
  // TU-43: Xoá sạch cần bấm hai lần (lần 1 đổi nút thành "Bấm lần nữa để xoá").
  const [confirmReset, setConfirmReset] = useState(false)
  const [dock, setDock] = useState<DevClockDock>(loadDock)
  const [dragging, setDragging] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; from: DevClockDock; free: { width: number; height: number }; moved: boolean } | null>(null)
  const now = useNow(1000)
  const enabled = devClockAvailable() && authStatus === "authenticated" && httpClient !== null

  const apply = useCallback(
    (next: DevClockState) => {
      setState(next)
      const before = clock.now().getTime()
      clock.applyServerOffset(next.offsetMs)
      // clock.subscribe đã làm mới các màn dùng useRealtimeSync; màn Admin,
      // Phục vụ, Bar/Bếp có query riêng nên làm mới tất cả ở đây cho chắc.
      if (Math.abs(clock.now().getTime() - before) > 1000) void queryClient.invalidateQueries()
    },
    [queryClient],
  )

  const refresh = useCallback(async () => {
    if (!httpClient) return
    try {
      apply(await httpClient.get<DevClockState>("/dev/clock"))
    } catch {
      // Mất mạng hoặc phiên hết hạn: AuthBoundary lo phần đăng nhập lại.
    }
  }, [apply])

  useEffect(() => {
    if (!enabled) return
    const first = window.setTimeout(() => void refresh(), 0)
    const timer = window.setInterval(() => void refresh(), POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh()
    }
    document.addEventListener("visibilitychange", onVisible)
    let stream: EventSource | null = null
    if (typeof EventSource !== "undefined" && httpClient) {
      stream = new EventSource(`${httpClient.root}/tables/stream`, { withCredentials: true })
      stream.addEventListener("dev-clock-changed", () => void refresh())
      // TU-43: máy khác vừa dựng hoặc xoá dữ liệu mẫu → tải lại mọi màn.
      stream.addEventListener("dev-data-changed", () => void queryClient.invalidateQueries())
      // Tài khoản không có quyền xem sơ đồ nhận 403: đóng hẳn, dựa vào poll,
      // để EventSource không thử lại mãi.
      stream.onerror = () => {
        if (stream?.readyState === EventSource.CLOSED) stream = null
      }
    }
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
      stream?.close()
    }
  }, [enabled, refresh, queryClient])

  useEffect(() => {
    // Rời bản Dev / đăng xuất: trả đồng hồ trình duyệt về giờ thật.
    if (!enabled && devClockAvailable()) clock.applyServerOffset(0)
  }, [enabled])

  const change = async (body: DevClockChange) => {
    if (!httpClient) return
    setBusy(true)
    try {
      apply(await httpClient.put<DevClockState>("/dev/clock", body))
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không đổi được giờ giả lập.")
    } finally {
      setBusy(false)
    }
  }

  const runData = async (target: DevScenario | "reset") => {
    if (!httpClient) return
    setBusy(true)
    try {
      // Ca đông chạy qua toàn bộ nghiệp vụ thật (đặt bàn, gọi món, phiếu Bar/Bếp) nên
      // có thể mất vài chục giây trên VPS; nới thời gian chờ thay vì báo lỗi giả.
      const result =
        target === "reset"
          ? await httpClient.post<DevDataResult>("/dev/reset", {}, { timeoutMs: 120_000 })
          : await httpClient.post<DevDataResult>("/dev/seed", { scenario: target }, { timeoutMs: 120_000 })
      void queryClient.invalidateQueries()
      toast.success(summarizeDevData(result))
      for (const note of result.notes.slice(0, 3)) toast.info(note)
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không tạo được dữ liệu mẫu.")
    } finally {
      setBusy(false)
      setConfirmReset(false)
    }
  }

  const onPillDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !frameRef.current) return
    const pill = event.currentTarget
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      from: dock,
      free: {
        width: frameRef.current.clientWidth - pill.offsetWidth,
        height: frameRef.current.clientHeight - pill.offsetHeight,
      },
      moved: false,
    }
    pill.setPointerCapture(event.pointerId)
  }

  const onPillMove = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return
      start.moved = true
      setDragging(true)
      setOpen(false)
    }
    setDock(moveDock(start.from, dx, dy, start.free))
  }

  const onPillEnd = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current
    drag.current = null
    if (!start) return
    if (!start.moved) {
      if (event.type === "pointerup") setOpen((value) => !value)
      return
    }
    // Hệ điều hành ngắt cử chỉ (pointercancel) thì toạ độ không còn đáng tin: đậu theo chỗ cuối đã vẽ.
    const last =
      event.type === "pointerup"
        ? moveDock(start.from, event.clientX - start.x, event.clientY - start.y, start.free)
        : dock
    const next = snapDock(last, start.free)
    setDragging(false)
    setDock(next)
    saveDock(next)
  }

  if (!enabled || !state) return null
  const shown = vnParts(now)

  return (
    // Khung trong suốt bằng vùng an toàn của màn hình (dưới băng DEV); nút và bảng đặt theo tỉ lệ trong khung này.
    <div
      ref={frameRef}
      data-testid="dev-clock"
      className="pointer-events-none fixed"
      style={{
        top: "calc(18px + env(safe-area-inset-top))",
        right: "calc(4px + env(safe-area-inset-right))",
        bottom: "calc(4px + env(safe-area-inset-bottom))",
        left: "calc(4px + env(safe-area-inset-left))",
        zIndex: 2147483646,
      }}
      // Bảng đặt bàn bên dưới coi chạm ra ngoài là "đóng" và kéo focus về mình: không để nó thấy thao tác ở đây.
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
    >
      {open ? (
        <div
          data-testid="dev-clock-panel"
          className="pointer-events-auto absolute grid w-72 max-w-full grid-cols-1 gap-3 overflow-y-auto overscroll-contain rounded-xl border border-red-300 bg-card p-3 text-sm shadow-float"
          style={{
            left: `${dock.x * 100}%`,
            transform: `translateX(${-dock.x * 100}%)`,
            // Nút ở nửa dưới thì bảng mở lên, nửa trên thì mở xuống; không bao giờ cao quá chỗ trống phía đó.
            ...(dock.y >= 0.5
              ? {
                  bottom: `calc((100% - ${PILL_H}px) * ${1 - dock.y} + ${PILL_H + PANEL_GAP}px)`,
                  maxHeight: `calc((100% - ${PILL_H}px) * ${dock.y} - ${PANEL_GAP}px)`,
                }
              : {
                  top: `calc((100% - ${PILL_H}px) * ${dock.y} + ${PILL_H + PANEL_GAP}px)`,
                  maxHeight: `calc((100% - ${PILL_H}px) * ${1 - dock.y} - ${PANEL_GAP}px)`,
                }),
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-semibold">Đồng hồ Dev</p>
              <p className="text-xs text-muted-foreground">
                {state.simulated ? `Đang giả lập ${shown.time} · ${shown.day}` : "Đang chạy giờ thật"}
                {state.setBy ? ` · ${state.setBy} đổi lúc ${vnParts(new Date(state.setAt ?? state.realNow)).time}` : ""}
              </p>
            </div>
            <Button variant="ghost" size="icon" aria-label="Đóng đồng hồ Dev" onClick={() => setOpen(false)}>
              <X />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DEV_CLOCK_PRESETS.map((item) => (
              <Button
                key={item.preset}
                variant="outline"
                size="sm"
                disabled={busy}
                className="h-11 flex-col gap-0 leading-tight"
                onClick={() => void change({ preset: item.preset })}
              >
                <span className="tnum font-semibold">{item.preset}</span>
                <span className="text-[11px] text-muted-foreground">{item.label}</span>
              </Button>
            ))}
          </div>
          {/* Ô ngày giờ của điện thoại rộng hơn chỗ còn lại nếu đứng cạnh nút, từng đẩy cả bảng tràn ra ngoài khung. */}
          <Input
            type="datetime-local"
            aria-label="Ngày giờ giả lập (giờ Việt Nam)"
            value={custom || shown.input}
            onChange={(event) => setCustom(event.target.value)}
            className="h-11 w-full min-w-0"
          />
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="h-11"
              disabled={busy || !state.simulated}
              onClick={() => void change({ mode: "real" })}
            >
              Giờ thật
            </Button>
            <Button
              size="sm"
              className="h-11"
              disabled={busy || !(custom || shown.input)}
              onClick={() => void change({ at: (custom || shown.input).slice(0, 16) })}
            >
              Đặt giờ này
            </Button>
          </div>
          {state.canSeedData ? (
            <div className="grid gap-2 border-t pt-3">
              <p className="font-semibold">Dữ liệu mẫu</p>
              <p className="text-xs text-muted-foreground">
                Mỗi nút xoá dữ liệu vận hành cũ rồi dựng lại theo giờ đang chọn ở trên.
              </p>
              <div className="grid grid-cols-3 gap-2">
                {DEV_SCENARIOS.map((item) => (
                  <Button
                    key={item.scenario}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    title={item.hint}
                    className="h-11"
                    data-testid={`dev-seed-${item.scenario}`}
                    onClick={() => void runData(item.scenario)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
              <Button
                variant={confirmReset ? "destructive" : "ghost"}
                size="sm"
                className="h-11"
                disabled={busy}
                data-testid="dev-reset"
                onClick={() => (confirmReset ? void runData("reset") : setConfirmReset(true))}
              >
                {confirmReset ? "Bấm lần nữa để xoá sạch" : "Xoá sạch dữ liệu"}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Chỉ tài khoản SuperAdmin tạo hoặc xoá được dữ liệu mẫu.</p>
          )}
        </div>
      ) : null}
      <button
        type="button"
        onPointerDown={onPillDown}
        onPointerMove={onPillMove}
        onPointerUp={onPillEnd}
        onPointerCancel={onPillEnd}
        // Chạm được nhận ở pointerup: ngay sau một lần kéo, trình duyệt cảm ứng có thể không bắn click cho cú chạm kế.
        // Click chỉ còn dành cho bàn phím (Enter, phím cách), khi đó detail = 0.
        onClick={(event) => {
          if (event.detail === 0) setOpen((value) => !value)
        }}
        aria-label={`Đồng hồ Dev: ${state.simulated ? "giả lập" : "giờ thật"} ${shown.time}. Chạm để chỉnh giờ, giữ và kéo để dời chỗ`}
        style={{
          left: `${dock.x * 100}%`,
          top: `${dock.y * 100}%`,
          transform: `translate(${-dock.x * 100}%, ${-dock.y * 100}%)`,
        }}
        className={
          "tnum pointer-events-auto absolute flex h-6 touch-none items-center gap-1 rounded-full border px-2 text-[10px] font-semibold whitespace-nowrap select-none " +
          // Vùng chạm rộng hơn hình vẽ để ngón tay nắm được nút nhỏ.
          "before:absolute before:-inset-1.5 before:content-[''] " +
          (dragging
            ? "cursor-grabbing shadow-float "
            : "cursor-grab transition-[left,top,transform] duration-200 ease-out motion-reduce:transition-none ") +
          (state.simulated ? "border-red-400 bg-red-600 text-white" : "border-red-300 bg-card text-red-700")
        }
      >
        <Clock4 className="size-3" />
        {state.simulated ? "Giả lập" : "Giờ thật"} {shown.time}
        {state.simulated ? <span className="max-md:hidden">· {shown.day}</span> : null}
      </button>
    </div>
  )
}
