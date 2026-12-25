/** Việc 505 — nối `inventory-venue-api` với phiên đăng nhập và bộ nhớ truy vấn. */
import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { hub, venues } from "@/config/admin-hub"
import { httpClient } from "@/services"
import { HttpClient } from "@/services/http/http-client"
import { useSession } from "@/state/session"
import { readVenueHistory, readVenueItem, type VenueContext } from "./inventory-venue-api"

/** Cùng gốc khóa với `inventory-data.ts`, nên ghi xong làm mới một lần là cả bảng gộp lẫn chi tiết đều mới. */
export const INVENTORY_KEY = ["inventory"] as const

export function useVenueContext(): VenueContext | null {
  const principal = useSession((state) => state.principal)
  const permissions = useSession((state) => state.permissions)
  const venueIds = useSession((state) => state.venueIds)
  return useMemo(() => {
    if (!httpClient || !principal) return null
    return {
      current: { venueId: principal.venueId, userId: principal.id, permissions, client: httpClient },
      hub: hub
        ? {
            origin: window.location.origin,
            venueIds: venues.map((venue) => venue.id).filter((id) => venueIds.includes(id)),
          }
        : null,
      createClient: (baseUrl) => new HttpClient(baseUrl),
    }
  }, [permissions, principal, venueIds])
}

function ready(context: VenueContext | null): VenueContext {
  if (!context) throw new Error("Kho cần kết nối máy chủ.")
  return context
}

export const useVenueItem = (context: VenueContext | null, venueId: number, itemId: number) =>
  useQuery({
    queryKey: [...INVENTORY_KEY, "venue", venueId, "item", itemId],
    queryFn: () => readVenueItem(ready(context), venueId, itemId),
    retry: false,
  })

export const useVenueHistory = (context: VenueContext | null, venueId: number) =>
  useQuery({
    queryKey: [...INVENTORY_KEY, "venue", venueId, "history"],
    queryFn: () => readVenueHistory(ready(context), venueId),
    retry: false,
  })
