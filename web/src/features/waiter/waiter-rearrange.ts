import type { FloorTableState } from "@/domain/models"

export function waiterCurrentTables(state: FloorTableState | undefined): number[] {
  if (!state) return []
  const ids = state.claim?.tableIds ?? []
  return (ids.length ? [...ids] : [state.tableId]).sort((left, right) => left - right)
}
