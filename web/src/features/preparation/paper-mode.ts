/**
 * Đợt 4 — "Dùng kèm phiếu giấy": quầy làm theo giấy, màn hình chỉ còn một nút Xong mỗi phiếu.
 *
 * Bấm Xong thì chờ 5 giây rồi mới gửi, như đơn món của Phục vụ (`order-outbox.ts`), để chạm nhầm còn Hoàn tác được.
 */
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react"
import { httpClient, newIdempotencyKey } from "@/services"
import { onBeforeLogout } from "@/state/session"
import { preparationStationLabel } from "./preparation-presentation"
import type { PreparationQueueSnapshot, PreparationStation } from "./preparation-queue-data"

/* ---------------- công tắc theo thiết bị ---------------- */

const CHANGED = "preparation-paper-setting"
const settingKey = (venueId: number | null, station: PreparationStation) =>
  `preparation-paper:${venueId ?? "none"}:${station}`

const readSetting = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === "1"
  } catch {
    return false
  }
}

/** Nhớ trên máy này, theo quán và theo quầy: máy tính bảng ở Bar bật thì máy ở Bếp không đổi. */
export function usePaperMode(venueId: number | null, station: PreparationStation) {
  const key = settingKey(venueId, station)
  const on = useSyncExternalStore(
    (changed) => {
      window.addEventListener("storage", changed)
      window.addEventListener(CHANGED, changed)
      return () => {
        window.removeEventListener("storage", changed)
        window.removeEventListener(CHANGED, changed)
      }
    },
    () => readSetting(key),
    () => false,
  )
  const setOn = (next: boolean) => {
    try {
      localStorage.setItem(key, next ? "1" : "0")
    } catch {
      // Trình duyệt chặn lưu trữ: màn này vẫn dùng được, chỉ không nhớ công tắc.
    }
    window.dispatchEvent(new Event(CHANGED))
  }
  return [on, setOn] as const
}

/** Dòng đỏ đầu màn. `null` khi quán chưa khai máy in, hoặc chương trình in còn báo về. */
export function printerNotice(
  station: PreparationStation,
  printing: PreparationQueueSnapshot["printing"] | undefined,
): string | null {
  if (!printing?.configured || printing.enabled) return null
  return `Máy in ${preparationStationLabel(station)} mất kết nối, làm theo màn hình`
}

/* ---------------- phiếu vừa bấm Xong ---------------- */

export const DONE_WAIT_MS = 5_000
/** Hoàn tác nằm đúng chỗ nút Xong, nên cú chạm thứ hai của một lần chạm đúp không được tính. */
export const UNDO_GUARD_MS = 700

export interface DoneTicket {
  ticketId: number
  version: number
}

export type DoneState =
  | { status: "waiting"; since: number }
  | { status: "sending" }
  | { status: "sent" }
  | { status: "failed"; message: string }

export type DoneSend = (ticket: DoneTicket, leaving: boolean) => Promise<void>

export function createDoneBox(send: DoneSend) {
  let states: ReadonlyMap<number, DoneState> = new Map()
  const waiting = new Map<number, { ticket: DoneTicket; timer: ReturnType<typeof setTimeout> }>()
  const listeners = new Set<() => void>()
  const set = (ticketId: number, state: DoneState | null) => {
    const next = new Map(states)
    if (state) next.set(ticketId, state)
    else next.delete(ticketId)
    states = next
    for (const listener of listeners) listener()
  }
  const deliver = async (ticketId: number, leaving: boolean) => {
    const entry = waiting.get(ticketId)
    if (!entry) return
    clearTimeout(entry.timer)
    waiting.delete(ticketId)
    set(ticketId, { status: "sending" })
    try {
      await send(entry.ticket, leaving)
      set(ticketId, { status: "sent" })
    } catch (cause) {
      set(ticketId, { status: "failed", message: cause instanceof Error ? cause.message : "Chưa gửi được." })
    }
  }
  return {
    getSnapshot: () => states,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    add({ ticketId, version }: DoneTicket) {
      const current = states.get(ticketId)
      if (current && current.status !== "failed") return
      waiting.set(ticketId, {
        ticket: { ticketId, version },
        timer: setTimeout(() => void deliver(ticketId, false), DONE_WAIT_MS),
      })
      set(ticketId, { status: "waiting", since: Date.now() })
    },
    undo(ticketId: number) {
      const state = states.get(ticketId)
      if (state?.status !== "waiting" || Date.now() - state.since < UNDO_GUARD_MS) return
      clearTimeout(waiting.get(ticketId)?.timer)
      waiting.delete(ticketId)
      set(ticketId, null)
    },
    /** Rời màn hay khoá máy: gửi nốt ngay, vì lần sau mở lên không ai nhớ phiếu nào đã bấm. */
    async flush(leaving: boolean) {
      await Promise.all([...waiting.keys()].map((ticketId) => deliver(ticketId, leaving)))
    },
    /** Dọn phiếu đã rời hàng chờ. */
    keepOnly(ticketIds: ReadonlySet<number>) {
      const gone = [...states].filter(
        ([id, state]) => !ticketIds.has(id) && state.status !== "waiting" && state.status !== "sending",
      )
      for (const [id] of gone) set(id, null)
    },
  }
}

/** Một hộp cho mỗi quầy đang mở; đổi quầy hay rời màn thì gửi nốt. */
export function useDoneBox(station: PreparationStation, onSettled: () => void) {
  const [box] = useState(() =>
    createDoneBox(async ({ ticketId, version }, leaving) => {
      if (!httpClient) return
      const idempotencyKey = newIdempotencyKey()
      await httpClient.post(
        `/preparation/${station}/tickets/${ticketId}/complete`,
        { expectedVersion: version, idempotencyKey },
        { idempotencyKey, ...(leaving ? { keepalive: true } : {}) },
      )
    }),
  )
  const states = useSyncExternalStore(box.subscribe, box.getSnapshot, box.getSnapshot)
  const settled = useEffectEvent(onSettled)
  const finished = [...states.values()].filter((state) => state.status === "sent" || state.status === "failed").length
  useEffect(() => {
    if (finished > 0) settled()
  }, [finished])
  useEffect(() => {
    const leave = () => {
      if (document.visibilityState === "hidden") void box.flush(true)
    }
    const hide = () => void box.flush(true)
    document.addEventListener("visibilitychange", leave)
    window.addEventListener("pagehide", hide)
    const stopGuard = onBeforeLogout(async () => {
      await box.flush(false)
      return true
    })
    return () => {
      document.removeEventListener("visibilitychange", leave)
      window.removeEventListener("pagehide", hide)
      stopGuard()
      void box.flush(true)
    }
  }, [box])
  return { box, states }
}
