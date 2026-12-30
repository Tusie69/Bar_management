/** Tiếng báo khi có việc mới (Thu ngân: bàn báo tính tiền; leader: đơn chờ duyệt). Bật sẵn, tắt thì nhớ theo máy. */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import { beep } from "./preparation-audio"

const settingKey = (name: string) => `21gam.${name}-sound`
const playedKey = (name: string) => `21gam.${name}-played`

export function useAlertSound(name: string): { enabled: boolean; setEnabled(next: boolean): void } {
  const key = settingKey(name)
  const enabled = useSyncExternalStore(
    useCallback(
      (changed) => {
        window.addEventListener("storage", changed)
        window.addEventListener(key, changed)
        return () => {
          window.removeEventListener("storage", changed)
          window.removeEventListener(key, changed)
        }
      },
      [key],
    ),
    () => localStorage.getItem(key) !== "off",
    () => true,
  )
  const setEnabled = useCallback(
    (next: boolean) => {
      localStorage.setItem(key, next ? "on" : "off")
      window.dispatchEvent(new Event(key))
    },
    [key],
  )
  return { enabled, setEnabled }
}

/** `seen` là `null` ở lần tải đầu: mở màn khi đã có ba việc chờ thì không kêu dồn. */
export function freshKeys(
  seen: ReadonlySet<string> | null,
  keys: readonly string[],
): { seen: Set<string>; fresh: string[] } {
  return { seen: new Set([...(seen ?? []), ...keys]), fresh: seen ? keys.filter((key) => !seen.has(key)) : [] }
}

let context: AudioContext | null = null

/** Trình duyệt (nhất là iPad) chỉ cho phát tiếng từ bộ phát đã được mở trong một lần chạm. */
function unlockSound(): void {
  if (typeof window.AudioContext !== "function") return
  context ??= new AudioContext()
  if (context.state !== "running") void context.resume().catch(() => undefined)
}

/** Mở hai tab thì một việc vẫn chỉ kêu một tiếng. */
async function playOnce(name: string, keys: readonly string[]): Promise<void> {
  const run = () => {
    if (context?.state !== "running") return
    const played = (localStorage.getItem(playedKey(name)) ?? "").split(",")
    const rest = keys.filter((key) => !played.includes(key))
    if (!rest.length) return
    localStorage.setItem(playedKey(name), [...played, ...rest].slice(-50).join(","))
    beep(context)
  }
  if (navigator.locks) await navigator.locks.request(settingKey(name), run)
  else run()
}

/** Kêu một tiếng khi có việc mới. `keys` là `undefined` khi chưa tải xong. */
export function useAlert(name: string, keys: readonly string[] | undefined, enabled: boolean): void {
  const seen = useRef<Set<string> | null>(null)

  useEffect(() => {
    document.addEventListener("pointerdown", unlockSound)
    return () => document.removeEventListener("pointerdown", unlockSound)
  }, [])

  useEffect(() => {
    if (!keys) return
    const next = freshKeys(seen.current, keys)
    seen.current = next.seen
    if (enabled && next.fresh.length) void playOnce(name, next.fresh)
  }, [enabled, keys, name])
}
