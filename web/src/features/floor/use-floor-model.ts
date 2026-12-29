import { useCallback, useEffect, useMemo } from "react"
import type { FloorTableState, TableLiveState, TableView } from "@/domain/models"
import { isAccessError, useCatalog, useFloorState } from "@/hooks/use-data"
import type { BusinessDate } from "@/lib/time"
import { setTableCodeResolver } from "@/services/error-messages"

/**
 * - `ready`: trạng thái bàn là của nhịp tải gần nhất.
 * - `stale`: nhịp gần nhất hỏng hoặc máy mất mạng; đang giữ trạng thái tải được trước đó.
 * - `loading` / `error`: chưa có trạng thái bàn nào, KHÔNG được vẽ sơ đồ (bàn sẽ hiện "Trống").
 */
export type FloorHealth = "ready" | "stale" | "loading" | "error"

/** Sơ đồ và danh mục có cùng một bộ bàn không. */
export function sameTables(catalog: ReadonlyMap<number, unknown>, floor: ReadonlyMap<number, unknown>): boolean {
  return catalog.size === floor.size && [...floor.keys()].every((id) => catalog.has(id))
}

/**
 * `keepLastKnown`: khi tải lại hỏng vẫn giữ trạng thái bàn gần nhất của đúng ngày đang xem. Chỉ bật ở
 * màn có hiện `FloorStaleBanner`; màn khác vẫn nhận trạng thái rỗng kèm `error` như trước.
 */
export function useFloorModel(
  businessDate?: BusinessDate,
  { keepLastKnown = false }: { keepLastKnown?: boolean } = {},
) {
  const catalog = useCatalog()
  const floor = useFloorState(businessDate)
  const model = useMemo(() => {
    const dropped = floor.isError && (!keepLastKnown || isAccessError(floor.error))
    const snapshot = floor.isPlaceholderData || dropped ? undefined : floor.data
    // Mất mạng thì thư viện chỉ TẠM DỪNG nhịp tải (`isPaused`), không báo lỗi.
    const failing = floor.isError || floor.isPaused
    const failedBefore = floor.errorUpdateCount > 0
    const health: FloorHealth =
      snapshot && catalog.data
        ? failing
          ? "stale"
          : "ready"
        : failing || failedBefore || catalog.isError || catalog.isPaused
          ? "error"
          : "loading"
    const tables = catalog.data?.tables ?? []
    const byId = new Map<number, TableView>(tables.map((t) => [t.id, t]))
    const states = new Map<number, FloorTableState>((snapshot?.tables ?? []).map((t) => [t.tableId, t]))
    const counts = {} as Record<TableLiveState, number>
    // Physical positions: one per table/seat state. Merged-group dedup lives only in StatusLegend.
    for (const s of states.values()) counts[s.state] = (counts[s.state] ?? 0) + 1
    const codes = (ids: number[]) => ids.map((id) => byId.get(id)?.code ?? `#${id}`)
    const label = (id: number) => {
      const t = byId.get(id)
      if (!t) return `#${id}`
      return t.kind === "BAR_SEAT" ? `Bar ${t.seqNo}` : t.code
    }
    const freeIds = new Set(
      tables
        .filter((t) => {
          const st = states.get(t.id)?.state
          const zone = catalog.data?.zones.find((z) => z.id === t.zoneId)
          return (st === "free" || st === "spare") && zone?.isBookable
        })
        .map((t) => t.id),
    )
    return {
      health,
      loading: catalog.isLoading || floor.isLoading || floor.isPlaceholderData,
      error: catalog.error || floor.error,
      catalog: catalog.data,
      floor: snapshot,
      tables,
      byId,
      states,
      counts,
      codes,
      label,
      freeIds,
    }
  }, [
    catalog.data,
    floor.data,
    catalog.isLoading,
    floor.isLoading,
    floor.isPlaceholderData,
    floor.isError,
    floor.isPaused,
    floor.errorUpdateCount,
    catalog.isError,
    catalog.isPaused,
    keepLastKnown,
    catalog.error,
    floor.error,
  ])

  // Lets a server error name the tables it is complaining about.
  useEffect(() => {
    setTableCodeResolver((id) => model.byId.get(id)?.code ?? null)
    return () => setTableCodeResolver(null)
  }, [model])

  const refetchFloor = floor.refetch
  const refetchCatalog = catalog.refetch
  const hasCatalog = Boolean(catalog.data)
  // 29/12/2026: máy khác vừa hiện hoặc ẩn C3, A7 thì danh mục ở đây cũ hơn sơ đồ; tải lại để bàn mới được vẽ ngay.
  const catalogOutdated = Boolean(model.floor) && hasCatalog && !sameTables(model.byId, model.states)
  const floorLoadedAt = floor.dataUpdatedAt
  useEffect(() => {
    if (catalogOutdated) void refetchCatalog()
  }, [catalogOutdated, floorLoadedAt, refetchCatalog])
  const refetch = useCallback(() => {
    if (!hasCatalog) void refetchCatalog()
    void refetchFloor()
  }, [hasCatalog, refetchCatalog, refetchFloor])

  return useMemo(() => ({ ...model, refetch }), [model, refetch])
}

export type FloorModel = ReturnType<typeof useFloorModel>
