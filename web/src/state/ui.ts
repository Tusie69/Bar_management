/**
 * Client UI state: floor mode/filters/selection, pick-mode on the canvas,
 * global dialogs (conflict / override reason), sheets, undo/redo stacks.
 */
import { create } from "zustand"
import { defaultBookingSlot, isBookingSlot } from "@/domain/booking-rules"
import { guestMixEnabled } from "@/domain/guest-mix-venue"
import type { SessionNo } from "@/domain/models"
import type { ZoneCode } from "@/domain/venue-layout"
import { businessDateOf, type BusinessDate } from "@/lib/time"
import { clock } from "@/services"

export type FloorMode = "live" | "availability"
/** Workspace view on the Điều phối screen (v2). */
export type FloorView = "list" | "timeline" | "map"

export interface PickRequest {
  intent: "walkin" | "assign" | "move" | "combine" | "checkin" | "offer" | "seat-waitlist" | "booking" | "layout"
  title: string
  hint: string
  multi: boolean
  confirmLabel: string
  /** Tables that cannot be chosen (e.g. the source of a move). */
  excludeIds?: number[]
  preselected?: number[]
  /** Thêm các bàn này vào danh sách chạm được, không chọn sẵn (đổi bàn: bàn cũ vẫn chạm lại được để giữ). */
  allowIds?: number[]
  /** Target booking context for reservation assignment. */
  targetDate?: BusinessDate
  targetTime?: string
  targetExpectedAt?: Date
  targetParty?: number
  /** 13/12/2026: chế độ Ghép đang sửa cụm trống này — chạm bàn của cụm thì bỏ/chọn riêng bàn đó. */
  editGroupId?: number
  /** Bàn đã chọn và các bàn gốc của cụm đang sửa, trước khi máy khác thay đổi sơ đồ. */
  layoutKeys?: ReadonlyMap<number, string>
  /** Lượt khách hoặc lịch đặt được mở trong cửa sổ bàn, kể cả phiên sau. */
  layoutOwner?: string
  /** Return true to close pick mode. */
  onConfirm: (tableIds: number[]) => Promise<boolean> | boolean
}

export interface ConflictInfo {
  title: string
  message: string
  by?: string
  hint?: string
}

interface OverrideRequest {
  needs: string
  resolve: (reason: string | null) => void
}

/**
 * A yes/no the server asked for: it refused the write until someone takes
 * responsibility, so the answer travels back as a confirmation flag on the retry.
 * Unlike an override it needs no reason text, and the server still re-checks it.
 */
export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  resolve: (confirmed: boolean) => void
}

export interface BookingPrefill {
  tableIds?: number[]
  date?: BusinessDate
  time?: string
  party?: number
  /** Phiên của bàn (chốt 05/12/2026); thiếu thì form mở ở phiên 1. */
  sessionNo?: SessionNo
  /** Flow B: an advance booking without a table goes straight into Bàn chờ. */
  toWaitlist?: boolean
  /** 29/12/2026: bàn đang mở cửa sổ lúc bấm Đặt bàn; nút Back đưa về lại cửa sổ đó. */
  returnTableId?: number
}

/** v2 inline form on Điều phối (right column). Tables are picked on the map. */
export interface QuickDraft {
  kind: "booking" | "walkin"
  date: BusinessDate
  time: string
  /** Quán chia quốc tịch bắt đầu từ 0: form chưa có khách nào cho tới khi Lễ tân chọn. */
  party: number
  tableIds: number[]
  /**
   * Phiên 1/2/3 của bàn (feedback 04/12/2026). Chỉ bản đặt bàn dùng tới; khách
   * vãng lai luôn vào phiên 1, nên bỏ trống đồng nghĩa phiên 1.
   */
  sessionNo?: SessionNo
  toWaitlist?: boolean
  /** Bàn mà nút Back mở lại cửa sổ sau khi đóng form; thiếu thì về sơ đồ. */
  returnTableId?: number
  /** "Đổi bàn": the next table tapped replaces the selection instead of joining it. */
  replacing?: boolean
}

export interface UndoItem {
  id: number
  summary: string
}

const defaultTime = () => {
  const now = clock.now()
  const minutes = Math.ceil((now.getUTCMinutes() + 1) / 15) * 15
  const shifted = new Date(now.getTime() + 7 * 3600_000)
  let h = shifted.getUTCHours()
  let m = minutes
  if (m >= 60) {
    m = 0
    h = (h + 1) % 24
  }
  if (h >= 5 && h < 17) return "19:00"
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
}

interface UiState {
  floorMode: FloorMode
  view: FloorView
  availDate: BusinessDate
  availTime: string
  availParty: number
  /** Phiên đang xem ở chế độ Xem trước (chốt 05/12/2026): availability trả lời theo phiên. */
  availSession: SessionNo
  zone: ZoneCode | "ALL"
  zoneRefitTick: number
  selectedTableId: number | null
  pick: PickRequest | null
  pickSelection: number[]

  conflict: ConflictInfo | null
  override: OverrideRequest | null
  confirmRequest: ConfirmRequest | null

  bookingOpen: boolean
  bookingPrefill: BookingPrefill
  walkInOpen: boolean
  walkInPrefill: number[]
  reservationDetail: { id: number; bd: BusinessDate } | null
  draft: QuickDraft | null

  undoStack: UndoItem[]
  redoStack: UndoItem[]

  /** 13/12/2026: bàn vừa đặt/mở, nhấp nháy ~2 giây trên sơ đồ. */
  flashTableIds: number[]
  /** 13/12/2026: bàn đã chạm đúp check-in, đang chờ 5 giây trước khi gửi. */
  pendingCheckInTables: number[]

  setFloorMode: (mode: FloorMode) => void
  setView: (view: FloorView) => void
  setAvailability: (patch: Partial<{ date: BusinessDate; time: string; party: number; sessionNo: SessionNo }>) => void
  setZone: (zone: ZoneCode | "ALL") => void
  refitZone: () => void
  selectTable: (id: number | null) => void
  startPick: (req: PickRequest) => void
  cancelPick: () => void

  showConflict: (info: ConflictInfo) => void
  closeConflict: () => void
  askOverride: (needs: string) => Promise<string | null>
  resolveOverride: (reason: string | null) => void
  askConfirm: (request: { title: string; message: string; confirmLabel?: string }) => Promise<boolean>
  resolveConfirm: (confirmed: boolean) => void

  openBooking: (prefill?: BookingPrefill) => void
  closeBooking: () => void
  openWalkIn: (tableIds?: number[], returnTableId?: number) => void
  closeWalkIn: () => void
  setDraft: (patch: Partial<QuickDraft>) => void
  toggleDraftTable: (id: number) => void
  switchDraft: (kind: QuickDraft["kind"]) => void
  openReservation: (id: number | null, bd?: BusinessDate) => void

  pushUndo: (item: UndoItem) => void
  popUndo: () => UndoItem | undefined
  pushRedo: (item: UndoItem) => void
  popRedo: () => UndoItem | undefined
  clearHistory: () => void

  flashTables: (ids: number[]) => void
  setPendingCheckIn: (tableIds: number[], on: boolean) => void
}

/** Bàn vừa đặt nhấp nháy bao lâu. */
export const FLASH_MS = 2000
let flashTimer: ReturnType<typeof setTimeout> | null = null

const activeQuickDraft = (s: Pick<UiState, "bookingOpen" | "walkInOpen" | "draft">): QuickDraft | null =>
  s.bookingOpen || s.walkInOpen ? s.draft : null

export const useUi = create<UiState>((set, get) => ({
  floorMode: "live",
  view: "map",
  availDate: businessDateOf(clock.now()),
  availTime: defaultTime(),
  availParty: 2,
  availSession: 1,
  zone: "ALL",
  zoneRefitTick: 0,
  selectedTableId: null,
  pick: null,
  pickSelection: [],
  conflict: null,
  override: null,
  confirmRequest: null,
  bookingOpen: false,
  bookingPrefill: {},
  walkInOpen: false,
  walkInPrefill: [],
  reservationDetail: null,
  draft: null,
  undoStack: [],
  flashTableIds: [],
  pendingCheckInTables: [],
  redoStack: [],

  setFloorMode: (floorMode) => set({ floorMode, pick: null, pickSelection: [] }),
  setView: (view) => set({ view }),
  setAvailability: (patch) =>
    set((s) => ({
      availDate: patch.date ?? s.availDate,
      availTime: patch.time ?? s.availTime,
      availParty: patch.party ?? s.availParty,
      availSession: patch.sessionNo ?? s.availSession,
    })),
  setZone: (zone) => set((s) => ({ zone, zoneRefitTick: s.zoneRefitTick + 1 })),
  refitZone: () => set((s) => ({ zoneRefitTick: s.zoneRefitTick + 1 })),
  selectTable: (selectedTableId) => set({ selectedTableId }),
  startPick: (pick) =>
    set((s) => ({
      pick,
      pickSelection: pick.preselected ?? [],
      view: "map",
      availDate: pick.targetDate ?? s.availDate,
      availTime: pick.targetTime ?? s.availTime,
      availParty: pick.targetParty ?? s.availParty,
      floorMode:
        pick.intent === "assign" && pick.targetDate && pick.targetDate !== businessDateOf(clock.now())
          ? "availability"
          : s.floorMode,
    })),
  cancelPick: () => set({ pick: null, pickSelection: [] }),

  showConflict: (conflict) => set({ conflict }),
  closeConflict: () => set({ conflict: null }),
  askOverride: (needs) => new Promise((resolve) => set({ override: { needs, resolve } })),
  resolveOverride: (reason) => {
    get().override?.resolve(reason)
    set({ override: null })
  },
  askConfirm: ({ title, message, confirmLabel = "Xác nhận và tiếp tục" }) =>
    new Promise((resolve) => set({ confirmRequest: { title, message, confirmLabel, resolve } })),
  resolveConfirm: (confirmed) => {
    get().confirmRequest?.resolve(confirmed)
    set({ confirmRequest: null })
  },

  openBooking: (bookingPrefill = {}) =>
    set((s) => {
      const activeDraft = activeQuickDraft(s)
      const date = bookingPrefill.date ?? businessDateOf(clock.now())
      return {
        bookingOpen: true,
        walkInOpen: false,
        bookingPrefill,
        selectedTableId: null,
        pick: null,
        pickSelection: [],
        draft: {
          kind: "booking",
          date,
          // Booking arrival must be a quarter-hour slot (19:00 → 01:00). Availability mode keeps defaultTime().
          time: isBookingSlot(bookingPrefill.time)
            ? bookingPrefill.time
            : (defaultBookingSlot(date, clock.now()) ?? "19:00"),
          party: guestMixEnabled
            ? activeDraft?.kind === "booking"
              ? activeDraft.party
              : 0
            : (bookingPrefill.party ??
              activeDraft?.party ??
              (bookingPrefill.tableIds?.length ? Math.min(8, bookingPrefill.tableIds.length * 4) : 4)),
          tableIds: bookingPrefill.tableIds ?? [],
          // 05/12/2026: bấm số phiên trên cửa sổ bàn mở form ở đúng phiên đó.
          ...(bookingPrefill.sessionNo ? { sessionNo: bookingPrefill.sessionNo } : {}),
          toWaitlist: bookingPrefill.toWaitlist,
          returnTableId: bookingPrefill.returnTableId,
        },
      }
    }),
  closeBooking: () => set({ bookingOpen: false, draft: null }),
  openWalkIn: (walkInPrefill = [], returnTableId) =>
    set((s) => {
      const activeDraft = activeQuickDraft(s)
      return {
        walkInOpen: true,
        bookingOpen: false,
        walkInPrefill,
        floorMode: "live",
        selectedTableId: null,
        pick: null,
        pickSelection: [],
        draft: {
          kind: "walkin",
          date: businessDateOf(clock.now()),
          time: defaultTime(),
          party: guestMixEnabled ? (activeDraft?.kind === "walkin" ? activeDraft.party : 0) : (activeDraft?.party ?? 2),
          tableIds: walkInPrefill,
          returnTableId,
        },
      }
    }),
  closeWalkIn: () => set({ walkInOpen: false, draft: null }),
  setDraft: (patch) => set((s) => (s.draft ? { draft: { ...s.draft, ...patch } } : {})),
  toggleDraftTable: (id) =>
    set((s) =>
      s.draft
        ? {
            draft: {
              ...s.draft,
              replacing: false,
              tableIds: s.draft.replacing
                ? [id]
                : s.draft.tableIds.includes(id)
                  ? s.draft.tableIds.filter((x) => x !== id)
                  : [...s.draft.tableIds, id],
            },
          }
        : {},
    ),
  switchDraft: (kind) =>
    set((s) =>
      s.draft
        ? {
            bookingOpen: kind === "booking",
            walkInOpen: kind === "walkin",
            floorMode: kind === "walkin" ? "live" : s.floorMode,
            draft: {
              ...s.draft,
              kind,
              ...(kind === "walkin" ? { date: businessDateOf(clock.now()) } : {}),
              ...(kind === "booking" && !isBookingSlot(s.draft.time)
                ? { time: defaultBookingSlot(s.draft.date, clock.now()) ?? "19:00" }
                : {}),
            },
          }
        : {},
    ),
  openReservation: (id, bd) =>
    set({ reservationDetail: id === null ? null : { id, bd: bd ?? businessDateOf(clock.now()) } }),

  pushUndo: (item) => set((s) => ({ undoStack: [...s.undoStack, item].slice(-20) })),
  popUndo: () => {
    const stack = get().undoStack
    const item = stack[stack.length - 1]
    if (item) set({ undoStack: stack.slice(0, -1) })
    return item
  },
  pushRedo: (item) => set((s) => ({ redoStack: [...s.redoStack, item].slice(-20) })),
  popRedo: () => {
    const stack = get().redoStack
    const item = stack[stack.length - 1]
    if (item) set({ redoStack: stack.slice(0, -1) })
    return item
  },
  clearHistory: () => set({ undoStack: [], redoStack: [] }),

  flashTables: (ids) => {
    if (flashTimer) clearTimeout(flashTimer)
    set({ flashTableIds: ids })
    flashTimer = setTimeout(() => {
      flashTimer = null
      set({ flashTableIds: [] })
    }, FLASH_MS)
  },
  setPendingCheckIn: (tableIds, on) =>
    set((s) => ({
      pendingCheckInTables: on
        ? [...new Set([...s.pendingCheckInTables, ...tableIds])]
        : s.pendingCheckInTables.filter((id) => !tableIds.includes(id)),
    })),
}))
