/** Dựng tĩnh các màn có lối vào phụ thuộc `services/connected`. Chế độ máy chủ do file test đặt trước khi nạp. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { TooltipProvider } from "@/components/ui/tooltip"
import { FloorToolbar } from "@/features/floor/floor-toolbar"
import { TableDetail } from "@/features/floor/table-detail"
import type { FloorModel } from "@/features/floor/use-floor-model"
import { MobileContext } from "@/features/mobile/context"
import { ListScreen } from "@/features/mobile/list"
import { SuccessView } from "@/features/payment/pay-actions"
import ReservationsPage from "@/features/reservations/reservations-page"
import type { Receipt } from "@/services/payment"

function html<P extends object>(component: ComponentType<P>, props: P) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, createElement(TooltipProvider, null, createElement(component, props))),
    ),
  )
}

export const reservations = () => html(ReservationsPage, {})
export const floorToolbar = () => html(FloorToolbar, {})

export function phoneList() {
  const value = {
    today: "2026-12-26",
    now: new Date("2026-12-26T21:00:00+07:00"),
    model: { catalog: undefined, tables: [], label: String },
  }
  return html(() => createElement(MobileContext.Provider, { value: value as never }, createElement(ListScreen)), {})
}

export function tableDetail() {
  const zone = { id: 1, code: "B", name: "Khu B" }
  const table = {
    id: 1,
    code: "B7",
    kind: "TABLE",
    zoneId: 1,
    zoneCode: "B",
    capacity: 4,
    status: "ACTIVE",
    version: 1,
  }
  const state = { tableId: 1, state: "free", claim: null, groupId: null }
  const model = {
    catalog: { zones: [zone], tables: [table], venue: {} },
    floor: { businessDate: "2026-12-26", tables: [state], groups: [] },
    tables: [table],
    byId: new Map([[1, table]]),
    states: new Map([[1, state]]),
    groups: [],
    label: () => "B7",
    labels: () => "B7",
    group: () => null,
    zoneOf: () => zone,
  } as unknown as FloorModel
  return html(TableDetail, { tableId: 1, model, onBack: () => {} })
}

export function paidReceipt() {
  const receipt = { method: "CASH", billCode: "B1", sessionCode: "S1", code: "B7", tables: ["B7"], dueVnd: 1000 }
  return html(SuccessView, { receipt: receipt as unknown as Receipt, onToList: () => {} })
}
