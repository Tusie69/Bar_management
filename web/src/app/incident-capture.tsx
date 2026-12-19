import type { QueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useSonner } from "sonner"
import { httpClient } from "@/services"
import { captureBrowserEvents } from "@/services/incident/capture"
import { customerNames } from "@/services/incident/customer-names"
import { incidents } from "@/services/incident/recorder"
import { useSession } from "@/state/session"

export function startIncidentCapture(queryClient: QueryClient): () => void {
  // Bản mô phỏng không có máy chủ để lưu.
  if (!httpClient) return () => undefined
  const client = httpClient
  incidents.start({
    transport: {
      ready: () => client.canWrite && useSession.getState().authStatus === "authenticated",
      send: (body, keepalive) => client.sendQuietly("/operations/incidents", body, keepalive),
    },
    names: () => customerNames(queryClient),
    currentUser: () => useSession.getState().principal?.id ?? null,
  })
  const stopBrowser = captureBrowserEvents()
  return () => {
    stopBrowser()
    incidents.stop()
  }
}

/** Ghi lại đúng câu báo lỗi nhân viên nhìn thấy. */
export function NoticeCapture() {
  const { toasts } = useSonner()
  const seen = useRef(new Map<string | number, string>())
  useEffect(() => {
    const visible = new Set(toasts.map((toast) => toast.id))
    for (const id of seen.current.keys()) if (!visible.has(id)) seen.current.delete(id)
    for (const toast of toasts) {
      if (toast.type !== "error" && toast.type !== "warning") continue
      const parts = [toast.title, toast.description].filter((part): part is string => typeof part === "string")
      const message = parts.join(" — ") || "(thông báo không có chữ)"
      if (seen.current.get(toast.id) === message) continue
      seen.current.set(toast.id, message)
      incidents.record({ kind: "NOTICE", isError: toast.type === "error", label: "Máy hiện thông báo", message })
    }
  }, [toasts])
  return null
}
