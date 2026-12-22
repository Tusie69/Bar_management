import type { ReactElement, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GuestMix } from "@/domain/guest-mix"

/**
 * Bấm nút lưu của hai form Lễ tân và xem đúng lệnh gửi đi. Môi trường test không có DOM, nên `useState` của form
 * đang thử được giữ lại giữa các lần vẽ, còn ô nhập và nút thì lấy thẳng từ cây phần tử form trả về.
 */
const slots = vi.hoisted(() => ({ active: false, next: 0, values: [] as unknown[] }))
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>()
  const useState = (initial?: unknown) => {
    if (!slots.active) return react.useState(initial)
    const slot = slots.next++
    if (slot === slots.values.length) slots.values.push(typeof initial === "function" ? initial() : initial)
    const set = (value: unknown) => {
      slots.values[slot] = typeof value === "function" ? value(slots.values[slot]) : value
    }
    return [slots.values[slot], set]
  }
  return { ...react, useState }
})

const NOW = new Date("2026-12-22T20:00:00+07:00")
const env = vi.hoisted(() => ({ draft: null as unknown, model: null as unknown }))
const api = vi.hoisted(() => ({
  mode: "mock",
  createReservation: vi.fn(async (_input: unknown) => ({ reservationId: 9 })),
  seatWalkIn: vi.fn(async (_input: unknown) => ({ visitId: 9 })),
  addWaitlist: vi.fn(async (_input: unknown) => ({ entryId: 9 })),
}))
vi.mock("@/services", () => ({ api, clock: { now: () => NOW } }))
vi.mock("@/hooks/use-action", () => ({
  useAction: () => ({ pending: false, run: (go: () => Promise<unknown>) => go() }),
}))
vi.mock("@/hooks/use-idempotency-key", () => ({ useIdempotencyKey: () => ["key", () => undefined] }))
vi.mock("@/hooks/use-data", () => ({
  useNow: () => NOW,
  useReferrers: () => ({ data: [] }),
  useVenueSettings: () => ({ data: undefined }),
  useAvailability: () => ({ data: undefined }),
}))
vi.mock("@/state/session", () => ({
  useSession: (pick: (s: unknown) => unknown) => pick({ user: { role: "MANAGER" } }),
  useCan: () => true,
}))
vi.mock("@/state/ui", () => ({
  useUi: () => ({
    draft: env.draft,
    setDraft: (patch: object) => {
      env.draft = { ...(env.draft as object), ...patch }
    },
    closeBooking: () => undefined,
    closeWalkIn: () => undefined,
    flashTables: () => undefined,
  }),
}))
vi.mock("./mobile/context", () => ({
  useM: () => ({ role: "MANAGER", model: env.model, today: "2026-12-22", now: NOW }),
}))
vi.mock("./floor/floor-canvas", () => ({ FloorCanvas: () => null }))

import { GuardedButton } from "@/components/common"
import { GuestMixInput } from "@/components/guest-mix-input"
import { Button } from "@/components/ui/button"
import { QuickForm } from "./floor/quick-form"
import type { FloorModel } from "./floor/use-floor-model"
import { FormScreen } from "./mobile/form"

type Props = Record<string, unknown> & { children?: ReactNode }
type Node = ReactElement<Props>
const MIX: GuestMix = { local: 2, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }

function elements(node: ReactNode): Node[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== "object" || !("props" in node)) return []
  return [node as Node, ...elements((node as Node).props.children)]
}

/** Vẽ một lần, trả mọi phần tử của chính form (không vẽ component con). */
function draw(form: () => ReactNode): Node[] {
  let tree: Node[] = []
  function Form() {
    slots.active = true
    slots.next = 0
    try {
      tree = elements(form())
    } finally {
      slots.active = false
    }
    return null
  }
  renderToStaticMarkup(<Form />)
  return tree
}

const call = (node: Node | undefined, handler: string, value?: unknown) =>
  (node!.props[handler] as (value?: unknown) => unknown)(value)

const table = { id: 1, code: "B3", kind: "TABLE", zoneId: 1, zoneCode: "B", capacity: 6, status: "ACTIVE" }
const model = {
  tables: [table],
  byId: new Map([[1, table]]),
  states: new Map([[1, { tableId: 1, state: "free", sessions: [] }]]),
  catalog: { zones: [{ id: 1, isBookable: true }], combinations: [] },
  floor: { businessDate: "2026-12-22", groups: [] },
  label: () => "B3",
  codes: () => ["B3"],
} as unknown as FloorModel

beforeEach(() => {
  slots.values = []
  env.model = model
  vi.clearAllMocks()
})

describe.each([
  {
    name: "form điện thoại",
    open: (mode: "booking" | "walkin", tableIds: number[]) => () =>
      FormScreen({ req: { mode, tableIds }, onClose: () => undefined }),
    nameInput: (node: Node) => node.type === "input" && node.props.autoComplete === "name",
    save: (node: Node) => node.type === Button && "aria-busy" in node.props,
  },
  {
    name: "form nhanh cạnh sơ đồ",
    open: (kind: "booking" | "walkin", tableIds: number[]) => {
      env.draft = { kind, date: "2026-12-22", time: "22:00", party: 4, tableIds }
      return () => QuickForm({ model, availability: undefined })
    },
    nameInput: (node: Node) => node.props.id === "qf-name",
    save: (node: Node) => node.type === GuardedButton && "aria-busy" in node.props,
  },
])("$name gửi số khách và tệp", ({ open, nameInput, save }) => {
  const submit = async (kind: "booking" | "walkin", tableIds: number[]) => {
    const form = open(kind, tableIds)
    const first = draw(form)
    call(
      first.find((node) => node.type === GuestMixInput),
      "onChange",
      MIX,
    )
    call(first.find(nameInput), "onChange", { target: { value: "Nhóm tệp" } })
    const second = draw(form)
    expect(second.find((node) => node.type === GuestMixInput)!.props.value).toEqual(MIX)
    await call(second.find(save), "onClick")
  }

  it("đặt bàn", async () => {
    await submit("booking", [])
    expect(api.createReservation).toHaveBeenCalledOnce()
    expect(api.createReservation.mock.calls[0][0]).toMatchObject({
      contactName: "Nhóm tệp",
      partySize: 5,
      guestMix: MIX,
    })
  })
  it("walk-in vào bàn", async () => {
    await submit("walkin", [1])
    expect(api.seatWalkIn).toHaveBeenCalledOnce()
    expect(api.seatWalkIn.mock.calls[0][0]).toMatchObject({ tableIds: [1], guestCount: 5, guestMix: MIX })
  })
  it("walk-in vào Bàn chờ", async () => {
    await submit("walkin", [])
    expect(api.addWaitlist).toHaveBeenCalledOnce()
    expect(api.addWaitlist.mock.calls[0][0]).toMatchObject({ kind: "WALK_IN", partySize: 5, guestMix: MIX })
  })
})
