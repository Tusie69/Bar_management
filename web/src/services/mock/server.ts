/**
 * MockGamApi: an in-memory implementation of GamApi that enforces the
 * business rules from database/05, 06, 07, 08, 09 so the prototype behaves
 * like the planned backend. Nothing here talks to a network or to MySQL.
 *
 * What is simulated (and labelled as such in the UI):
 * - latency, the change feed / realtime push, a second device ("iPad cửa"),
 *   the 30-second system job that raises late / no-show / hold warnings.
 */
import { guestMixEnabled } from "@/domain/guest-mix-venue"
import { foldVietnamese, NOTE_PHONE_ERROR, noteHasPhoneNumber, normalizePhone } from "@/lib/text"
import type { UnlinkedEntry } from "@/domain/models"
import { MockCustomerHistory } from "./customer-history"
import { addDays, atBusinessTime, businessDateOf, fmtTime, fromVenueLocal, MS, type BusinessDate } from "@/lib/time"
import { isPhoneLookupReady } from "@/domain/phone-shape"
import { roleCan, PERMISSION_LABEL, type Permission } from "@/domain/access"
import {
  BOOKING_FIRST_SLOT,
  BOOKING_LAST_SLOT,
  BOOKING_MINUTE_STEP,
  BOOKING_WINDOW_MESSAGE,
  isShiftBoundary,
  isWithinBookingReceptionWindow,
  normalizeShiftBoundary,
  shiftServesBookingWindow,
} from "@/domain/booking-rules"
import {
  ROLE_LABEL,
  type RoleCode,
  type AllocationReleaseReason,
  type HoldReleaseReason,
  type ReservationCloseReason,
  type WaitlistCloseReason,
  type BookingSourceCode,
} from "@/domain/enums"
import { callTargetKey } from "@/domain/call-target"
import { PURGE_ENTRY_TEXT, type PurgeEntryInput } from "@/domain/entry-purge"
import { redactFloorForWaiter } from "@/domain/waiter-privacy"
import type {
  CallOutcome,
  CallTarget,
  ChangeEvent,
  CustomerForBooking,
  CustomerSuggestion,
  CustomerGuestGroup,
  CustomerSummary,
  LookupCustomersResult,
  FloorState,
  CustomerProfileUpdateInput,
  ShareholderCreateInput,
  LookupCustomer,
  ShareholderView,
  LookupHistoryResult,
  MutationResult,
  PhoneReveal,
  ReceptionGuestCount,
  ReceptionGuestCountManualValues,
  ReportQuery,
  ReservationView,
  OrderingCategory,
  PaymentAccountView,
  VenueSettingsView,
  SessionNo,
  SessionUser,
  TableTurnQuery,
  TableTurnsParams,
} from "@/domain/models"
import type { ReservationRow, TableHoldRow, VisitRow, WaitlistEntryRow } from "@/domain/schema"
import { GROUP_SYMBOL_COUNT_MAX, symbolByNo } from "@/domain/symbols"
import { groupCodeFromSymbol } from "@/domain/group-code"
import { socialLabel, type SocialPayment } from "@/domain/social"
import { addToGuestTotals, emptyGuestMixTotals, guestMixError, type GuestMix } from "@/domain/guest-mix"
import { HIGHLIGHT_TABLES, TABLES } from "@/domain/venue-layout"
import { clock } from "../clock"
import {
  ApiError,
  type AddWaitlistInput,
  type CheckInInput,
  type CombineInput,
  type CreateTableGroupInput,
  type DissolveTableGroupInput,
  type AddTableGroupMembersInput,
  type RemoveTableGroupMembersInput,
  type CreateReservationInput,
  type GamApi,
  type MoveInput,
  type SeatedSwapSide,
  type RecordContactInput,
  type ReservationQuery,
  type SeatWaitlistInput,
  type SplitInput,
  type UpdateReservationInput,
  type VenueConfigPatch,
  type VenueSectionUpdates,
  type VenueSettingsUpdate,
  type WaiterVisitTablesInput,
  type UndoCheckInResult,
  type WalkInInput,
  type CreateSocialGroupInput,
  type UpdateSocialGroupInput,
  type SeatSocialGroupInput,
  type EntryRef,
  type LinkCustomerInput,
  type LinkedCustomerView,
  type OptionalTableBlocker,
  type OptionalTablesView,
  type UpdateGuestsInput,
} from "../contracts"
import {
  ORG_ID,
  VENUE_ID,
  hasLayoutDayPlan,
  layoutGroupsOn,
  type CollectionName,
  type MockAllocation,
  type MockCustomer,
  type MockDb,
  type MockOperation,
  type MockReservation,
} from "./db"
import {
  activeAllocations,
  activeEntryForReservation,
  activeHoldForEntry,
  activeReservationHold,
  availability,
  blockingAllocations,
  blocksAt,
  catalog,
  customerProfile,
  customerSummary,
  lookupCustomer,
  lookupHistory,
  describeAllocation,
  floorState,
  groupSymbolNo,
  holdTableIds,
  operationView,
  projectTableTurns,
  report,
  reservationView,
  reservationWarning,
  searchMatches,
  shiftOverview,
  allocationViews,
  venueConfig,
  venueOf,
  visitTableIds,
  visitView,
  waitlistView,
} from "./derive"
import {
  DEMO_USERS,
  REMOTE_USER_ID,
  paymentTableSignature,
  seedDb,
  seedPaymentBills,
  type SeededPaymentBillInput,
} from "./seed"
import { mockTableTurns, mockTableTurnSummary } from "./table-turns"
import {
  createBrowserMockSyncTransport,
  parseMockSnapshot,
  stringifyMockSnapshot,
  type MockSyncPacket,
  type MockSyncTransport,
} from "./mock-sync"
import { Tx } from "./tx"
import { formatDailyBookingText } from "./booking-export"
import { runtimeConfig } from "@/config/runtime"
import { apiErrorMessage } from "../error-messages"
import { calcBillTotals, formatVnd, MOCK_VAT_RATE_BASIS_POINTS, sortOpenBills, vatLabelOf } from "../payment/calc"
import type {
  BillPayStatus,
  CancelEffect,
  CancelRequest,
  PaidBillSummary,
  PayBill,
  PayBillCancelHistoryEntry,
  PayBillSummary,
  VisitBillRequest,
  PayLine,
  PaymentAuditAction,
  PaymentAuditEntry,
  PaymentMethod,
  PaymentNotification,
  PaymentNotificationType,
  PreviewBill,
  Receipt,
  SessionBills,
  VisitPayStatus,
} from "../payment/contracts"
import { MAX_SESSION_NO, SESSION_NUMBERS } from "@/domain/models"
import type { BookingReferrer, ReferrerView, StaffRole } from "@/domain/models"
import { MAX_REFERRER_NAME_LENGTH, referrerKindOf, referrerLabel, STAFF_ROLES } from "@/domain/referrers"
import {
  allAutoCounts,
  AUTO_COUNT_KEYS,
  type AutoCountKey,
  type AutoCounts,
  type ManualCounts,
} from "@/domain/auto-counts"
import type { ReferrerInput, ReferrerUpdate } from "../contracts"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ACTIVE_ENTRY = ["WAITING", "CONTACTING", "OFFERED", "HOLD_ACTIVE"] as const

interface CommitMeta {
  action: string
  entityType: string
  undoable: boolean
  actorUserId?: number
  reasonCode?: string | null
  reasonNote?: string | null
  compensates?: number | null
  silent?: boolean
}

interface CommitOut<T> {
  entityId: number
  summary: string
  extra?: T
}

type InvoiceIssuerRole = "WAITER" | "BAR" | "CASHIER" | "OWNER" | "ADMIN"

interface IssuedBillRecord {
  billCode: string
  billStatus: BillPayStatus
  lines: PayLine[]
  issuedAt: string
  issuedAtDate: Date
  issuedBy: string
  issuedByRole: InvoiceIssuerRole
  pendingAt?: string
  pendingAtDate?: Date
  paidAt?: string
  paidAtDate?: Date
  paidMethod?: PaymentMethod
  paidBy?: string
  manualConfirm?: boolean
  cancelPending?: boolean
  cancelHistory?: PayBillCancelHistoryEntry[]
}

interface PaymentVisitMeta {
  /** Mon goi chua chot vao hoa don (V12: preview/order round tiep theo). */
  unbilledLines: PayLine[]
  /** Cac hoa don da chot theo thu tu thoi gian cu -> moi. */
  bills: IssuedBillRecord[]
  nextBillSeq: number
  requestedAt?: string
  requestedAtDate?: Date
  billRequest?: VisitBillRequest
  waiterName: string
  versionOffset: number
  closedTables?: string[]
  closedClusterCode?: string
  lastClosedAllocIds?: number[]
}

interface CancelRequestInternal extends CancelRequest {
  requestedByUserId: number
}

interface MockSyncedState {
  db: MockDb
  seq: number
  armed: boolean
  guestCounts: Map<BusinessDate, ReceptionGuestCount>
  quickTimes: string[]
  autoCounts: AutoCounts
  socialEnabled: boolean
  callLog: {
    callId: number
    targetKey: string
    initiatedAt: Date
    initiatedBy: string
    outcome: "CONTACTED" | "NO_ANSWER" | "LATE_CONFIRMED" | null
    outcomeAt: Date | null
    outcomeBy: string | null
  }[]
  paymentMeta: Map<number, PaymentVisitMeta>
  paymentPaidLog: PaymentNotification[]
  paymentEventLog: PaymentNotification[]
  paymentIdempotency: Map<string, { fingerprint: string; receipt: Receipt }>
  paymentIssueIdempotency: Map<string, { fingerprint: string; bill: PayBill }>
  cancelRequests: CancelRequestInternal[]
  cancelRequestSeq: number
  paymentAuditLog: PaymentAuditEntry[]
  paymentAuditSeq: number
  paymentAttemptKeys: string[]
}

/** Chỗ của một phiên thu tiền. Nhóm Social không có bàn, `code` là tên nhóm. */
interface PaymentPlace {
  code: string
  tables: string[]
  clusterCode?: string
  social?: true
}

export interface DemoControls {
  simulateRemoteActivity(): Promise<string>
  armConflictOnce(): void
  readonly conflictArmed: boolean
  reset(): Promise<void>
}

export class MockGamApi implements GamApi, DemoControls {
  readonly mode = "mock" as const
  private history = this.createCustomerHistory()
  private createCustomerHistory() {
    return new MockCustomerHistory(
      () => this.db,
      () => this.session,
      () => this.now,
      (action, entity, id, before, after) => {
        this.systemLog(action, entity, id, action, this.session.id)
        const op = this.db.ops[this.db.ops.length - 1]
        op.actorKind = "USER"
        op.actorUserId = this.session.id
        op.actorMembershipId = this.session.id
        op.changes = [{ type: entity, id, before, after }]
        op.entityVersionBefore = typeof before.version === "number" ? before.version : null
        op.entityVersionAfter = typeof after.version === "number" ? after.version : null
        return op.id
      },
    )
  }
  getAnonymousVisits: GamApi["getAnonymousVisits"] = (query) => this.history.getAnonymousVisits(query)
  assignAnonymousVisit: GamApi["assignAnonymousVisit"] = (input) =>
    this.runSerializedMutation("none", () => this.history.assignAnonymousVisit(input))
  undoAnonymousAssignment: GamApi["undoAnonymousAssignment"] = (input) =>
    this.runSerializedMutation("none", () => this.history.undoAnonymousAssignment(input))
  getDuplicateCustomers: GamApi["getDuplicateCustomers"] = (query) => this.history.getDuplicateCustomers(query)
  mergeDuplicateCustomers: GamApi["mergeDuplicateCustomers"] = (input) =>
    this.runSerializedMutation("none", () => this.history.mergeDuplicateCustomers(input))
  dismissDuplicateCustomers: GamApi["dismissDuplicateCustomers"] = (input) =>
    this.runSerializedMutation("none", () => this.history.dismissDuplicateCustomers(input))
  private db: MockDb
  private session: SessionUser
  private seq: number
  private listeners = new Set<(event: ChangeEvent) => void>()
  private armed = false
  private guestCounts = new Map<BusinessDate, ReceptionGuestCount>()
  private quickTimes = ["21:00", "21:30", "22:00", "22:30"]
  /** 21/12/2026: công tắc tự đếm Bàn out / Bàn hủy trong Cài đặt. */
  private autoCounts: AutoCounts = allAutoCounts()
  /** 20/12/2026: danh mục tag phụ (như bảng `booking_referrers` của máy chủ). */
  private referrers: ReferrerView[] = defaultMockReferrers()
  /** 22/12/2026: khu Social cho khách đứng, mặc định tắt như máy chủ. */
  private socialEnabled = false
  /** Đợt 2: cấu hình theo quán. Bill của bản mô phỏng vẫn tính theo `MOCK_VAT_RATE_BASIS_POINTS`. */
  private paymentAccount: PaymentAccountView = {
    bankBin: null,
    accountNumberMasked: null,
    accountName: null,
    venueShortName: null,
    defaultShortName: "21GAM",
    isDemo: true,
  }
  private venueSections: Pick<
    VenueSettingsView,
    "vatRateBasisPoints" | "features" | "invoice" | "ordering" | "orderCancellation"
  > = {
    vatRateBasisPoints: MOCK_VAT_RATE_BASIS_POINTS,
    features: { guestMix: guestMixEnabled },
    invoice: { address: "" },
    ordering: { defaultCategoryCode: null, quickNotes: null },
    orderCancellation: { readyNeedsApproval: false },
  }
  /** 22/12/2026: mã cổ đông -> hồ sơ khách đã nối (cột `customer_id` của máy chủ). */
  private shareholderCustomers = new Map<number, number>()
  /** In-memory stand-in for booking_call_logs, so the history panel has data. */
  private callLog: {
    callId: number
    /** `booking:11`, `waitlist:4`, `visit:9` - ba không gian id riêng. */
    targetKey: string
    initiatedAt: Date
    initiatedBy: string
    outcome: "CONTACTED" | "NO_ANSWER" | "LATE_CONFIRMED" | null
    outcomeAt: Date | null
    outcomeBy: string | null
  }[] = []
  private readonly businessDayWorkerEnabled: boolean
  private paymentMeta = new Map<number, PaymentVisitMeta>()
  private paymentPaidLog: PaymentNotification[] = []
  private paymentEventLog: PaymentNotification[] = []
  private paymentIdempotency = new Map<string, { fingerprint: string; receipt: Receipt }>()
  private paymentIssueIdempotency = new Map<string, { fingerprint: string; bill: PayBill }>()
  private cancelRequests: CancelRequestInternal[] = []
  private cancelRequestSeq = 1
  private paymentAuditLog: PaymentAuditEntry[] = []
  private paymentAuditSeq = 1
  private paymentAttemptKeys: string[] = []
  private paymentFault: { nextConfirm?: "net" | "dup"; qrFound?: boolean; billDelayMs?: number } = {}
  private readonly instanceId = crypto.randomUUID()
  private syncRev = 0
  private readonly syncTransport: MockSyncTransport | null
  private unsubSync: (() => void) | null = null
  private mutationQueue: Promise<void> = Promise.resolve()
  private tickTimer: ReturnType<typeof setInterval>

  constructor(
    options: { businessDayWorkerEnabled?: boolean; crossTabSync?: boolean; syncTransport?: MockSyncTransport } = {},
  ) {
    this.businessDayWorkerEnabled = options.businessDayWorkerEnabled ?? true
    this.syncTransport =
      options.syncTransport ??
      (options.crossTabSync !== false && typeof window !== "undefined" ? createBrowserMockSyncTransport() : null)
    this.db = seedDb(clock.now())
    this.initPaymentBills()
    this.seq = venueOf(this.db).changeSeq
    if (this.syncTransport) {
      this.pullSharedState(false)
      this.unsubSync = this.syncTransport.subscribe((packet) => this.handleRemoteSyncPacket(packet))
    }
    this.tickTimer = setInterval(() => this.tick(), 5_000)
    clock.subscribe(() => this.tick())
    const first = DEMO_USERS[0]
    this.session = { ...first }
  }

  dispose() {
    clearInterval(this.tickTimer)
    this.unsubSync?.()
    this.unsubSync = null
  }

  /* ================= infrastructure ================= */

  private get now() {
    return clock.now()
  }

  async getTableTurns(params: TableTurnsParams) {
    await this.latency("q")
    this.require("report.read")
    return mockTableTurns(projectTableTurns(this.db), params)
  }

  async getTableTurnSummary(params: TableTurnQuery) {
    await this.latency("q")
    this.require("report.read")
    return mockTableTurnSummary(projectTableTurns(this.db), params, this.scopeInventory())
  }

  /**
   * TU-38 — the countable scopes the averages divide by. The mock floor has no fixed
   * cluster, so a scope is an ACTIVE non-spare table, exactly as the API computes it from
   * `dining_tables` minus the tables a LAYOUT cluster owns.
   */
  private scopeInventory() {
    const venueId = this.venue.id
    const tables = [...this.db.tables.values()].filter(
      (table) => table.venueId === venueId && table.status === "ACTIVE" && !table.isSpare,
    )
    return {
      scopes: tables.map((table) => ({
        scope: "TABLE" as const,
        tableId: table.id,
        groupId: null,
        label: table.code,
      })),
      physicalTableTotal: tables.length,
    }
  }

  private get venue() {
    return venueOf(this.db)
  }

  private async latency(kind: "q" | "m") {
    const [min, max] = kind === "q" ? [50, 130] : [140, 320]
    await sleep(min + Math.random() * (max - min))
    this.pullSharedState(true)
  }

  private async runSerializedMutation<T>(kind: "q" | "m" | "none", fn: () => Promise<T> | T): Promise<T> {
    if (kind !== "none") {
      const [min, max] = kind === "q" ? [50, 130] : [140, 320]
      await sleep(min + Math.random() * (max - min))
    }
    const runInLock = async () => {
      this.pullSharedState(true)
      return await fn()
    }
    if (this.syncTransport?.withLock) {
      return this.syncTransport.withLock(runInLock)
    }
    const queued = this.mutationQueue.then(runInLock)
    this.mutationQueue = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }

  private blankFloorTables(date: BusinessDate) {
    const occupied = new Set<number>()
    for (const row of this.db.reservations.values()) {
      if (row.businessDate !== date || row.status !== "BOOKED") continue
      const hold = activeReservationHold(this.db, row.id)
      if (hold) for (const id of holdTableIds(this.db, hold.id)) occupied.add(id)
    }
    const today = businessDateOf(this.now)
    for (const visit of this.db.visits.values()) {
      if (visit.endedAt || visit.businessDate > date || (date > today && visit.businessDate !== date)) continue
      for (const id of visitTableIds(this.db, visit.id)) occupied.add(id)
    }
    const tables = [...this.db.tables.values()].filter((t) => !t.isSpare && t.status !== "RETIRED")
    return {
      current: tables.filter((t) => occupied.has(t.id)).length,
      total: tables.length,
    }
  }

  private readReceptionGuestCount(businessDate: BusinessDate): ReceptionGuestCount {
    const stored = this.guestCounts.get(businessDate)
    const base = stored
      ? structuredClone(stored)
      : {
          businessDate,
          arrivedBefore: 0,
          arrivedAfter: 0,
          arrivedTotal: 0,
          bookedTables: 0,
          bookedGuests: 0,
          returningGuests: 0,
          newGuests: 0,
          version: 0,
          updatedAt: null,
        }
    // Số tự đếm luôn tính lại lúc đọc; số nào tắt tự đếm thì lấy số Lễ tân điền (chưa điền là 0).
    const { manual, ...rest } = base as typeof base & { manual?: ManualCounts }
    const auto = this.autoCounts
    const pick = (key: AutoCountKey, counted: number) => (auto[key] ? counted : (manual?.[key] ?? 0))
    const booking = this.bookingCounts(businessDate)
    const live = this.liveTableCounts(businessDate)
    const totals = this.shiftTotals(businessDate)
    return {
      ...rest,
      ...(runtimeConfig.venueId === 12 ? { floorTables: this.blankFloorTables(businessDate) } : {}),
      bookedTables: pick("bookedTables", booking.bookedTables),
      bookedGuests: pick("bookedGuests", booking.bookedGuests),
      returningGuests: pick("returningGuests", booking.returningGuests),
      newGuests: pick("newGuests", booking.newGuests),
      live: {
        walkInTables: pick("walkInTables", live.walkInTables),
        bookedTables: pick("reservedTables", live.bookedTables),
        inUseTables: pick("inUseTables", live.inUseTables),
      },
      exits: {
        auto: auto.outTables && auto.cancelledTables,
        outTables: pick("outTables", totals.outTables),
        cancelledTables: pick("cancelledTables", totals.cancelledTables),
      },
      auto: { ...auto },
    }
  }

  /**
   * Yêu cầu 10/12/2026 (Đức): bản mock của `getBookingCounts` phía máy chủ. Bàn đặt = booking
   * trong ngày Đã đặt / Đã tới (nhiều bàn vẫn là 1); Khách đặt = cộng số khách; O / N = số booking
   * Lễ tân chọn O / N lúc nhập.
   */
  private bookingCounts(
    bd: BusinessDate,
  ): Pick<ReceptionGuestCount, "bookedTables" | "bookedGuests" | "returningGuests" | "newGuests"> {
    const rows = [...this.db.reservations.values()].filter(
      (row) => row.businessDate === bd && (row.status === "BOOKED" || row.status === "CHECKED_IN"),
    )
    return {
      bookedTables: rows.length,
      bookedGuests: rows.reduce((sum, row) => sum + row.partySize, 0),
      returningGuests: rows.filter((row) => row.customerClassification === "RETURNING").length,
      newGuests: rows.filter((row) => row.customerClassification === "NEW").length,
    }
  }

  /**
   * 08/12/2026 (a Hưng): bản mock của `getLiveTableCounts` phía máy chủ — đếm theo tốp khách.
   * Walk-in: lượt khách không booking trỏ tới, mở trong ngày, kể cả đã trả bàn, bỏ lượt nhập sai.
   * Đã đặt: booking BOOKED đang giữ ít nhất một bàn. Đang sử dụng: lượt đang ngồi còn giữ bàn.
   */
  private liveTableCounts(bd: BusinessDate): ReceptionGuestCount["live"] {
    const bookedVisitIds = new Set(
      [...this.db.reservations.values()].map((row) => row.visitId).filter((id): id is number => id !== null),
    )
    const visits = [...this.db.visits.values()].filter((visit) => visit.businessDate === bd)
    return {
      walkInTables: visits.filter(
        (visit) => !bookedVisitIds.has(visit.id) && visit.endReason !== "ENTRY_ERROR" && !this.isSocialVisit(visit),
      ).length,
      bookedTables: [...this.db.reservations.values()].filter((row) => {
        if (row.businessDate !== bd || row.status !== "BOOKED") return false
        const hold = activeReservationHold(this.db, row.id)
        return Boolean(hold && holdTableIds(this.db, hold.id).length)
      }).length,
      inUseTables: visits.filter((visit) => visit.endedAt === null && visitTableIds(this.db, visit.id).length > 0)
        .length,
    }
  }

  async getReceptionGuestCount(businessDate: BusinessDate): Promise<ReceptionGuestCount> {
    await this.latency("q")
    this.require("customer.view_masked")
    return this.readReceptionGuestCount(businessDate)
  }

  async updateReceptionGuestCount(
    input: ReceptionGuestCountManualValues & { businessDate: BusinessDate; version: number },
  ): Promise<ReceptionGuestCount> {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.update")
      const current = this.readReceptionGuestCount(input.businessDate)
      if (input.version !== current.version) {
        throw new ApiError(409, "GUEST_COUNT_VERSION_CONFLICT", "Bộ đếm khách vừa được cập nhật trên máy khác.")
      }
      const saved: ReceptionGuestCount = {
        businessDate: input.businessDate,
        arrivedBefore: input.arrivedBefore,
        arrivedAfter: input.arrivedAfter,
        // Yêu cầu 12/12/2026: Tổng đã tới luôn = Trước 21:30 + Sau 21:30, không lấy số máy gửi lên.
        arrivedTotal: input.arrivedBefore + input.arrivedAfter,
        ...this.bookingCounts(input.businessDate),
        version: current.version + 1,
        updatedAt: this.now,
        live: this.liveTableCounts(input.businessDate),
      }
      saved.manual = { ...this.guestCounts.get(input.businessDate)?.manual }
      for (const key of AUTO_COUNT_KEYS) {
        const typed = input.manual?.[key]
        if (!this.autoCounts[key] && typed !== undefined) saved.manual[key] = typed
      }
      this.guestCounts.set(input.businessDate, structuredClone(saved))
      this.seq += 1
      this.venue.changeSeq = this.seq
      this.emit({
        latestSeq: this.seq,
        action: "RECEPTION_GUEST_COUNT_UPDATED",
        entityType: "guest_count",
        actorKind: "USER",
        actorUserId: this.session.id,
        summary: "Đã cập nhật bộ đếm khách",
      })
      return this.readReceptionGuestCount(input.businessDate)
    })
  }

  private require(p: Permission) {
    if (!roleCan(this.session.role, p)) {
      throw new ApiError(
        403,
        "PERMISSION_DENIED",
        `${ROLE_LABEL[this.session.role]} không có quyền "${PERMISSION_LABEL[p]}".`,
        { permission: p },
      )
    }
  }

  private fail(message: string, code: "VALIDATION_FAILED" | "INVALID_STATE" = "VALIDATION_FAILED"): never {
    throw new ApiError(422, code, message)
  }

  /** Bản mock của `parseGuestMix` phía máy chủ: cùng mã lỗi và câu lỗi. */
  private assertGuestMix(guestMix: GuestMix | null | undefined, partySize: number) {
    const error = guestMix ? guestMixError(guestMix, partySize) : null
    if (error) throw new ApiError(400, "INVALID_GUEST_MIX", error)
  }

  /** Bản mock của `requireGuestMix`: quán đếm khách theo quốc tịch thì bắt buộc; "Chưa rõ" cũ chỉ được giữ hoặc giảm. */
  private requireGuestMix(guestMix: GuestMix | null | undefined, stored: GuestMix | null = null) {
    if (!guestMixEnabled) return
    if (!guestMix || guestMix.foreignUnknown > (stored?.foreignUnknown ?? 0))
      throw new ApiError(
        400,
        "GUEST_MIX_REQUIRED",
        "Cần nhập quốc tịch cho đủ số khách. Nếu không thấy ô quốc tịch, hãy tải lại app.",
      )
  }

  private lastTouch(col: CollectionName, id: number, afterOpId = 0): MockOperation | null {
    for (let i = this.db.ops.length - 1; i >= 0; i--) {
      const op = this.db.ops[i]
      if (op.id <= afterOpId) break
      if (op.undo.some((e) => e.col === col && e.id === id)) return op
    }
    return null
  }

  private actorText(op: MockOperation | null) {
    if (!op) return "thiết bị khác"
    const u = op.actorUserId ? this.db.users.get(op.actorUserId) : undefined
    return u
      ? `${u.displayName} (${u.deviceLabel}) lúc ${fmtTime(op.occurredAt)}`
      : `hệ thống lúc ${fmtTime(op.occurredAt)}`
  }

  private checkVersion(col: CollectionName, row: { id: number; version: number }, version: number, label: string) {
    if (row.version !== version) {
      const op = this.lastTouch(col, row.id)
      throw new ApiError(
        409,
        "VERSION_CONFLICT",
        `${label} vừa được ${this.actorText(op)} thay đổi. Màn hình đã tải lại bản mới, vui lòng kiểm tra rồi thao tác lại.`,
        { by: this.actorText(op) },
      )
    }
  }

  private codes(ids: number[]) {
    return ids.map((id) => this.db.tables.get(id)?.code ?? `#${id}`).join(" + ")
  }

  private emitLocal(event: ChangeEvent) {
    this.listeners.forEach((l) => l(event))
  }

  private serializeSyncedState(): string {
    const state: MockSyncedState = {
      db: this.db,
      seq: this.seq,
      armed: this.armed,
      guestCounts: this.guestCounts,
      quickTimes: this.quickTimes,
      autoCounts: this.autoCounts,
      socialEnabled: this.socialEnabled,
      callLog: this.callLog,
      paymentMeta: this.paymentMeta,
      paymentPaidLog: this.paymentPaidLog,
      paymentEventLog: this.paymentEventLog,
      paymentIdempotency: this.paymentIdempotency,
      paymentIssueIdempotency: this.paymentIssueIdempotency,
      cancelRequests: this.cancelRequests,
      cancelRequestSeq: this.cancelRequestSeq,
      paymentAuditLog: this.paymentAuditLog,
      paymentAuditSeq: this.paymentAuditSeq,
      paymentAttemptKeys: this.paymentAttemptKeys,
    }
    return stringifyMockSnapshot(state)
  }

  private applySyncPacket(packet: MockSyncPacket, emitEvent: boolean) {
    const state = parseMockSnapshot<MockSyncedState>(packet.snapshot)
    this.db = state.db
    this.seq = state.seq
    this.armed = state.armed
    this.guestCounts = state.guestCounts
    this.quickTimes = state.quickTimes
    this.autoCounts = { ...allAutoCounts(), ...state.autoCounts }
    this.socialEnabled = state.socialEnabled ?? false
    this.callLog = state.callLog
    this.paymentMeta = state.paymentMeta
    this.paymentPaidLog = state.paymentPaidLog
    this.paymentEventLog = state.paymentEventLog
    this.paymentIdempotency = state.paymentIdempotency
    this.paymentIssueIdempotency = state.paymentIssueIdempotency
    this.cancelRequests = state.cancelRequests
    this.cancelRequestSeq = state.cancelRequestSeq
    this.paymentAuditLog = state.paymentAuditLog
    this.paymentAuditSeq = state.paymentAuditSeq
    this.paymentAttemptKeys = state.paymentAttemptKeys
    this.syncRev = packet.rev
    if (emitEvent) this.emitLocal(packet.event)
  }

  private handleRemoteSyncPacket(packet: MockSyncPacket) {
    if (packet.senderId === this.instanceId) return
    if (packet.rev <= this.syncRev) return
    if (packet.businessDate !== businessDateOf(this.now)) return
    this.applySyncPacket(packet, true)
  }

  private pullSharedState(emitEvent: boolean) {
    if (!this.syncTransport) return
    const latest = this.syncTransport.readLatest()
    if (!latest) return
    if (latest.senderId === this.instanceId || latest.rev <= this.syncRev) return
    if (latest.businessDate !== businessDateOf(this.now)) return
    this.applySyncPacket(latest, emitEvent)
  }

  private pushSharedState(event: ChangeEvent) {
    if (!this.syncTransport) return
    const storedRev = this.syncTransport.readLatest()?.rev ?? 0
    this.syncRev = Math.max(this.syncRev, storedRev) + 1
    this.syncTransport.publish({
      rev: this.syncRev,
      senderId: this.instanceId,
      businessDate: businessDateOf(this.now),
      snapshot: this.serializeSyncedState(),
      event,
    })
  }

  private emit(event: ChangeEvent) {
    this.emitLocal(event)
    this.pushSharedState(event)
  }

  private commit<T = object>(meta: CommitMeta, fn: (tx: Tx) => CommitOut<T>): MutationResult & T {
    const tx = new Tx(this.db)
    let out: CommitOut<T>
    try {
      out = fn(tx)
    } catch (e) {
      tx.rollback()
      throw e
    }
    const actorId = meta.actorUserId ?? this.session.id
    this.seq += 1
    this.venue.changeSeq = this.seq
    const op: MockOperation = {
      id: this.db.nextId.ops++,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      changeSeq: this.seq,
      occurredAt: this.now,
      actorKind: actorId === 0 ? "SYSTEM" : "USER",
      actorUserId: actorId === 0 ? null : actorId,
      actorMembershipId: null,
      authSessionId: null,
      requestId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      action: meta.action,
      entityType: meta.entityType,
      entityId: out.entityId,
      entityVersionBefore: null,
      entityVersionAfter: null,
      changes: null,
      reasonCode: meta.reasonCode ?? null,
      reasonNote: meta.reasonNote ?? null,
      isUndoable: meta.undoable,
      compensatesOperationId: meta.compensates ?? null,
      summary: out.summary,
      businessDate: businessDateOf(this.now),
      undo: tx.entries(),
      compensatedBy: null,
    }
    this.db.ops.push(op)
    if (!meta.silent) {
      this.emit({
        latestSeq: this.seq,
        action: meta.action,
        entityType: meta.entityType,
        actorKind: op.actorKind,
        actorUserId: op.actorUserId,
        summary: out.summary,
      })
    }
    return {
      ...(out.extra as T),
      operationId: op.id,
      changeSeq: this.seq,
      summary: out.summary,
      undoable: meta.undoable,
    }
  }

  private systemLog(
    action: string,
    entityType: string,
    entityId: number,
    summary: string,
    actorUserId: number | null = null,
  ) {
    this.seq += 1
    this.venue.changeSeq = this.seq
    this.db.ops.push({
      id: this.db.nextId.ops++,
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      changeSeq: this.seq,
      occurredAt: this.now,
      actorKind: actorUserId === null ? "SYSTEM" : "USER",
      actorUserId,
      actorMembershipId: null,
      authSessionId: null,
      requestId: null,
      idempotencyKey: null,
      action,
      entityType,
      entityId,
      entityVersionBefore: null,
      entityVersionAfter: null,
      changes: null,
      reasonCode: null,
      reasonNote: null,
      isUndoable: false,
      compensatesOperationId: null,
      summary,
      businessDate: businessDateOf(this.now),
      undo: [],
      compensatedBy: null,
    })
    this.emit({
      latestSeq: this.seq,
      action,
      entityType,
      actorKind: actorUserId === null ? "SYSTEM" : "USER",
      actorUserId,
      summary,
    })
  }

  /* ================= claim helpers ================= */

  private assertBookingSlot(at: Date) {
    const minute = Number(fmtTime(at).slice(3))
    if (minute % BOOKING_MINUTE_STEP !== 0 || at.getSeconds() !== 0 || at.getMilliseconds() !== 0)
      throw new ApiError(400, "EXPECTED_AT_OFF_SLOT", `Giờ đến phải theo bước ${BOOKING_MINUTE_STEP} phút.`)
  }

  /** Booking endpoints and visit moves do not accept the demo walk-in overrides. */
  private assertBookingTables(
    tableIds: number[],
    _partySize: number,
    _sameZone = false,
    wholeLayout = true,
    bd: BusinessDate = businessDateOf(this.now),
  ) {
    if (!tableIds.length) throw new ApiError(400, "TABLE_REQUIRED", "Cần chọn ít nhất một bàn.")
    if (wholeLayout) this.layoutGroupFor(tableIds, bd)
    const tables = tableIds.map((id) => this.db.tables.get(id))
    if (tables.some((table) => !table || table.status !== "ACTIVE")) {
      throw new ApiError(400, "TABLE_NOT_FOUND", "Có bàn không tồn tại hoặc ngừng hoạt động.")
    }
    const selected = tables.filter((table) => table !== undefined)
    const nonBookable = selected.find((table) => !this.db.zones.get(table.zoneId)?.isBookable)
    if (nonBookable) throw new ApiError(409, "ZONE_NOT_BOOKABLE", `Khu của bàn ${nonBookable.code} không nhận khách.`)
    const spare = selected.find((table) => table.isSpare)
    if (spare) throw new ApiError(409, "SPARE_TABLE_NOT_BOOKABLE", `Bàn ${spare.code} là bàn sơ cua.`)
    // Mock-only pending Tu (K1 Section 5): allow cross-zone and table+bar combinations so the UI can be reviewed.
    // The server on HTTP still limits this (returning TABLE_ZONE_MISMATCH / TABLE_KIND_MISMATCH).
  }

  /**
   * Chốt 05/12/2026: hai phiên của cùng một bàn không được trùng giờ hẹn trong một ngày.
   * Ô bàn chỉ in được một phiên và chọn phiên có giờ gần nhất — hai phiên cùng giờ thì ô bàn
   * phải bốc thăm, và Lễ tân chạm vào ô sẽ mở nhầm khách. Máy chủ thật chặn bằng
   * `findSameTimeSessionConflicts`; mock chặn ở đây để dev gặp đúng lỗi đó.
   */
  private assertSessionTimeFree(tableIds: number[], bd: BusinessDate, expectedAt: Date, excludeReservationId?: number) {
    for (const tableId of tableIds) {
      for (const alloc of blockingAllocations(this.db, tableId, bd, false)) {
        if (alloc.holdId === null) continue
        const hold = this.db.holds.get(alloc.holdId)
        const reservationId = hold?.reservationId ?? null
        if (reservationId === null || reservationId === excludeReservationId) continue
        const reservation = this.db.reservations.get(reservationId)
        if (!reservation || (reservation.status !== "BOOKED" && reservation.status !== "CHECKED_IN")) continue
        if (reservation.expectedAt.getTime() !== expectedAt.getTime()) continue
        throw new ApiError(
          409,
          "SESSION_TIME_TAKEN",
          `Bàn đã có phiên ${alloc.sessionNo ?? 1} hẹn đúng giờ này. Hai phiên của một bàn phải khác giờ hẹn.`,
        )
      }
    }
  }

  private assertClaimable(
    tableIds: number[],
    o: {
      bd: BusinessDate
      at: Date
      partySize?: number
      ignore?: (a: MockAllocation) => boolean
      overrideReason?: string
      /** Phiên đang đặt. Thiếu nghĩa là "lệnh không theo phiên": mọi chỗ giữ đều chặn. */
      sessionNo?: SessionNo
    },
  ) {
    if (tableIds.length === 0) this.fail("Chọn ít nhất một bàn.")
    this.layoutGroupFor(tableIds, o.bd)
    if (new Set(tableIds).size !== tableIds.length) this.fail("Danh sách bàn bị trùng.")
    const spare: string[] = []
    for (const id of tableIds) {
      const t = this.db.tables.get(id)
      if (!t || t.status === "RETIRED") throw new ApiError(404, "NOT_FOUND", `Không tìm thấy bàn #${id}`)
      if (t.status !== "ACTIVE")
        throw new ApiError(409, "TABLE_CONFLICT", `${t.code} đang ngưng phục vụ.`, { tableCode: t.code })
      const zone = this.db.zones.get(t.zoneId)!
      if (!zone.isBookable)
        this.fail(`${zone.name} đang cấu hình là khu chờ, chưa nhận khách ngồi. Đổi ở Cài đặt nếu PO duyệt.`)
      const blocking = blockingAllocations(this.db, id, o.bd, o.bd === businessDateOf(this.now))
        .filter((a) => !o.ignore?.(a))
        .filter((a) => blocksAt(this.db, a, o.at))
        // Feedback 04/12/2026: chỗ giữ của PHIÊN KHÁC không chặn phiên đang đặt. Khi lệnh không
        // nói phiên nào (chuyển bàn, xếp khách chờ…) thì giữ nguyên luật cũ: mọi chỗ giữ đều chặn.
        .filter((a) => o.sessionNo === undefined || (a.sessionNo ?? 1) === o.sessionNo)
      if (blocking.length > 0) {
        const by = this.actorText(this.lastTouch("allocations", blocking[0].id))
        const policy =
          this.venue.reservationHoldPolicy === "SEQUENTIAL"
            ? " Chính sách giữ bàn hiện tại: SEQUENTIAL (chờ PO duyệt)."
            : ""
        throw new ApiError(409, "TABLE_CONFLICT", `${t.code} ${describeAllocation(this.db, blocking[0])}.${policy}`, {
          tableCode: t.code,
          by,
        })
      }
      if (t.isSpare) spare.push(t.code)
    }
    const needs: string[] = []
    if (spare.length) needs.push(`dùng bàn sơ cua ${spare.join(", ")}`)
    if (needs.length) {
      if (!roleCan(this.session.role, "table.assign_override")) {
        throw new ApiError(403, "PERMISSION_DENIED", `Cần Chủ quán duyệt để ${needs.join(" và ")}.`, {
          permission: "table.assign_override",
          needs,
        })
      }
      if (!o.overrideReason?.trim()) {
        throw new ApiError(409, "OVERRIDE_REQUIRED", `Cần ghi lý do để ${needs.join(" và ")}.`, { needs })
      }
    }
  }

  /**
   * Chốt 05/12/2026 (a Hưng): "Tự đẩy walk-in sang 1 phiên còn trống khác. Chỉ khi cả 3 phiên
   * đã có khách đặt thì mới báo bận với khách." Từ 14/12/2026 là cả 5 phiên. Bản sao của `pickFreeWalkInSession` phía API.
   *
   * `null` nghĩa là thật sự bận: hoặc bàn đang có khách ngồi (một bàn chỉ một phiên đang sử
   * dụng), hoặc cả 5 phiên của ngày đó đã có chỗ giữ.
   */
  private pickWalkInSession(tableIds: number[], bd: BusinessDate): SessionNo | null {
    const blocking = tableIds.flatMap((id) =>
      blockingAllocations(this.db, id, bd, bd === businessDateOf(this.now)).filter((a) =>
        blocksAt(this.db, a, this.now),
      ),
    )
    if (blocking.some((a) => a.kind === "USAGE")) return null
    const taken = new Set(blocking.map((a) => a.sessionNo ?? 1))
    return SESSION_NUMBERS.find((sessionNo) => !taken.has(sessionNo)) ?? null
  }

  private newAllocation(
    tx: Tx,
    p: {
      tableId: number
      kind: "HOLD" | "USAGE"
      holdId?: number | null
      visitId?: number | null
      groupId?: number | null
      startsAt: Date
      bd: BusinessDate
      holdStart?: Date
      /** Phiên 1/2/3 của bàn (feedback 04/12/2026). Thiếu thì là phiên 1. */
      sessionNo?: SessionNo
    },
  ) {
    const v = this.venue
    const plannedUntil =
      v.reservationHoldPolicy === "WINDOWED" && p.kind === "HOLD"
        ? new Date((p.holdStart ?? p.startsAt).getTime() + (v.reservationWindowMinutes ?? 120) * MS.MIN)
        : null
    return tx.insert("allocations", {
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      tableId: p.tableId,
      kind: p.kind,
      holdId: p.holdId ?? null,
      visitId: p.visitId ?? null,
      groupId: p.groupId ?? null,
      startsAt: p.startsAt,
      plannedUntil,
      businessDate: p.bd,
      sessionNo: p.sessionNo ?? 1,
      releasedAt: null,
      releasedByUserId: null,
      releaseReason: null,
      createdByUserId: this.session.id,
      createdAt: this.now,
    })
  }

  private release(tx: Tx, a: MockAllocation, reason: AllocationReleaseReason) {
    const row = tx.edit("allocations", a.id)
    row.releasedAt = this.now
    row.releasedByUserId = this.session.id
    row.releaseReason = reason
  }

  private newGroup(tx: Tx, bd: BusinessDate): number {
    const used = new Set(
      [...this.db.groups.values()]
        // Cụm mặt bằng mặc định giữ ký hiệu mọi ngày; cụm của sơ đồ ngày D và cụm booking chỉ trong ngày D.
        .filter(
          (g) =>
            !g.dissolvedAt &&
            (g.layoutTableIds ? g.layoutDay === undefined || g.layoutDay === bd : g.businessDate === bd),
        )
        .map((g) => g.symbolNo),
    )
    for (let s = 1; s <= this.venue.groupSymbolCount; s++) {
      if (!used.has(s)) {
        return tx.insert("groups", {
          organizationId: ORG_ID,
          venueId: VENUE_ID,
          businessDate: bd,
          symbolNo: s,
          formedAt: this.now,
          formedByUserId: this.session.id,
          dissolvedAt: null,
          dissolvedByUserId: null,
        }).id
      }
    }
    throw new ApiError(
      409,
      "NO_SYMBOL_AVAILABLE",
      `Đã dùng hết ${this.venue.groupSymbolCount} ký hiệu ghép trong ca. Tách một nhóm trước hoặc tăng số ký hiệu ở Cài đặt.`,
    )
  }

  private dissolveOrphanGroups(tx: Tx, groupIds: (number | null)[]) {
    for (const gid of new Set(groupIds)) {
      if (!gid) continue
      const stillUsed = activeAllocations(this.db).some((a) => a.groupId === gid)
      const g = this.db.groups.get(gid)
      if (!stillUsed && g && !g.dissolvedAt && !g.layoutTableIds) {
        const row = tx.edit("groups", gid)
        row.dissolvedAt = this.now
        row.dissolvedByUserId = this.session.id
      }
    }
  }

  // Mock-only C1: booking targets the whole independent layout; allocation release never destroys it.
  private expandLayoutTables(tableIds: number[], bd: BusinessDate = businessDateOf(this.now)) {
    if (new Set(tableIds).size !== tableIds.length) this.fail("Danh sách bàn bị trùng.")
    // 13/12/2026: booking ngày `bd` kéo theo cụm trên sơ đồ của chính ngày đó.
    const dayLayout = layoutGroupsOn(this.db, bd)
    const membersOn = (id: number) =>
      dayLayout.map((g) => g.layoutTableIds!).find((members) => members.length > 1 && members.includes(id))
    return [...new Set(tableIds.flatMap((id) => membersOn(id) ?? [id]))]
  }

  private layoutGroupFor(tableIds: number[], bd: BusinessDate = businessDateOf(this.now)) {
    const groups = layoutGroupsOn(this.db, bd).filter((g) => g.layoutTableIds!.some((id) => tableIds.includes(id)))
    if (!groups.length) return null
    const g = groups[0]
    if (
      groups.length > 1 ||
      g.layoutTableIds!.length !== tableIds.length ||
      g.layoutTableIds!.some((id) => !tableIds.includes(id))
    )
      this.fail("Chọn toàn bộ nhóm mặt bằng, hoặc tách nhóm trước khi đổi thành viên.")
    return g.id
  }

  private createHoldForReservation(
    tx: Tx,
    r: ReservationRow,
    tableIds: number[],
    existingGroupId: number | null = null,
  ) {
    const hold = tx.insert("holds", {
      organizationId: ORG_ID,
      venueId: VENUE_ID,
      holdKind: "RESERVATION",
      reservationId: r.id,
      waitlistEntryId: null,
      status: "ACTIVE",
      startsAt: r.expectedAt,
      customerConfirmedAt: null,
      deadlineAt: null,
      deadlineBasis: null,
      defaultMinutesSnapshot: null,
      deadlineSetByUserId: null,
      deadlineReason: null,
      deadlineWarnedAt: null,
      convertedAt: null,
      convertedVisitId: null,
      releasedAt: null,
      releasedByUserId: null,
      releaseReasonCode: null,
      releaseReasonNote: null,
      createdByUserId: this.session.id,
      createdAt: this.now,
    })
    const groupId =
      tableIds.length > 1
        ? (existingGroupId ?? this.layoutGroupFor(tableIds, r.businessDate) ?? this.newGroup(tx, r.businessDate))
        : null
    tableIds.forEach((tableId) =>
      this.newAllocation(tx, {
        tableId,
        kind: "HOLD",
        holdId: hold.id,
        groupId,
        startsAt: this.now,
        bd: r.businessDate,
        holdStart: r.expectedAt,
        // Phiên đi theo booking, không theo bàn.
        sessionNo: r.sessionNo ?? 1,
      }),
    )
    return hold
  }

  private releaseHoldInternal(
    tx: Tx,
    hold: TableHoldRow,
    reason: HoldReleaseReason,
    allocReason: AllocationReleaseReason,
    note?: string,
  ) {
    const h = tx.edit("holds", hold.id)
    h.status = "RELEASED"
    h.releasedAt = this.now
    h.releasedByUserId = this.session.id
    h.releaseReasonCode = reason
    h.releaseReasonNote = note ?? null
    const allocs = activeAllocations(this.db).filter((a) => a.holdId === hold.id)
    allocs.forEach((a) => this.release(tx, a, allocReason))
    this.dissolveOrphanGroups(
      tx,
      allocs.map((a) => a.groupId),
    )
  }

  /** Hồ sơ còn dùng, đi theo hồ sơ đã gộp. */
  private activeCustomer(id: number): MockCustomer {
    let c = this.db.customers.get(id)
    while (c?.status === "MERGED" && c.mergedIntoCustomerId) c = this.db.customers.get(c.mergedIntoCustomerId)
    if (!c || c.status !== "ACTIVE") throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy hồ sơ khách này.")
    return c
  }

  /** O nếu khách từng có lượt đến hợp lệ (trừ chính lượt đang gắn), N nếu chưa. */
  private classificationOf(customerId: number, exceptVisitId: number | null = null): "RETURNING" | "NEW" {
    return [...this.db.visits.values()].some(
      (v) => v.customerId === customerId && v.id !== exceptVisitId && v.endReason !== "ENTRY_ERROR",
    )
      ? "RETURNING"
      : "NEW"
  }

  /** Khách của lượt: hồ sơ vừa chạm chọn, hoặc hồ sơ của SĐT. Chỉ có tên thì `null` (chưa gắn). */
  private upsertCustomer(
    tx: Tx,
    name: string | undefined,
    phone: string | undefined,
    customerId?: number,
  ): number | null {
    if (customerId !== undefined) {
      const chosen = this.activeCustomer(customerId)
      if (!phone) return chosen.id
      const digits = normalizePhone(phone)
      const e164 = digits.startsWith("0") ? `+84${digits.slice(1)}` : digits
      const owner = [...this.db.customers.values()].find((c) => c.phoneE164 === e164 && c.status === "ACTIVE")
      if ((owner && owner.id !== chosen.id) || (chosen.phoneE164 && chosen.phoneE164 !== e164))
        throw new ApiError(
          409,
          "CUSTOMER_PHONE_MISMATCH",
          "Khách đã chọn và số điện thoại là hai khách khác nhau. Hãy bỏ chọn khách hoặc sửa số.",
        )
      if (!chosen.phoneE164) {
        const row = tx.edit("customers", chosen.id)
        row.phoneE164 = e164
        row.phoneLast3 = e164.slice(-3)
      }
      return chosen.id
    }
    if (!phone) return null
    let e164 = normalizePhone(phone)
    if (e164.startsWith("0")) e164 = `+84${e164.slice(1)}`
    if (!/^\+84\d{9}$/.test(e164)) this.fail("Số điện thoại không hợp lệ (10 số, bắt đầu bằng 0).")
    for (const c of this.db.customers.values()) {
      if (c.phoneE164 === e164 && c.status === "ACTIVE") return c.id
    }
    return tx.insert("customers", {
      organizationId: ORG_ID,
      displayName: name ?? null,
      nameSearch: name ? foldVietnamese(name) : null,
      phoneLast3: e164.slice(-3),
      status: "ACTIVE",
      mergedIntoCustomerId: null,
      anonymizedAt: null,
      createdAt: this.now,
      phoneE164: e164,
      notes: null,
    }).id
  }

  private res(id: number): MockReservation {
    const r = this.db.reservations.get(id)
    if (!r) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy booking.")
    return r
  }

  private visit(id: number): VisitRow {
    const v = this.db.visits.get(id)
    if (!v) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy lượt ghé.")
    return v
  }

  private entry(id: number): WaitlistEntryRow {
    const e = this.db.waitlist.get(id)
    if (!e) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy mục chờ.")
    return e
  }

  private hold(id: number): TableHoldRow {
    const h = this.db.holds.get(id)
    if (!h) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy giữ bàn.")
    return h
  }

  /** Demo: a second device grabs the table right before our confirm. */
  private maybeTriggerConflict(tableId: number, bd: BusinessDate, at: Date) {
    if (!this.armed) return
    this.armed = false
    const t = this.db.tables.get(tableId)
    if (!t || blockingAllocations(this.db, tableId, bd).some((a) => blocksAt(this.db, a, at))) return
    const today = businessDateOf(this.now)
    const remote = this.db.users.get(REMOTE_USER_ID)!
    if (bd === today) {
      this.commit({ action: "WALKIN_SEATED", entityType: "visit", undoable: false, actorUserId: remote.id }, (tx) => {
        const v = tx.insert("visits", {
          organizationId: ORG_ID,
          venueId: VENUE_ID,
          origin: "WALK_IN",
          customerId: null,
          contactName: null,
          guestCount: 2,
          startedAt: this.now,
          businessDate: today,
          endedAt: null,
          endedByUserId: null,
          endReason: null,
          mergedIntoVisitId: null,
          paidMarkedAt: null,
          paidMarkedByUserId: null,
          note: null,
          createdByUserId: remote.id,
          createdAt: this.now,
        })
        this.newAllocation(tx, { tableId, kind: "USAGE", visitId: v.id, startsAt: this.now, bd: today })
        return { entityId: v.id, summary: `Walk-in ${t.code} · 2 khách` }
      })
    } else {
      this.commit(
        { action: "RESERVATION_CREATED", entityType: "reservation", undoable: false, actorUserId: remote.id },
        (tx) => {
          const r = tx.insert("reservations", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            customerId: null,
            contactName: "Khách qua Fanpage",
            contactNameSearch: "khach qua fanpage",
            sourceId: [...this.db.sources.values()].find((s) => s.code === "FANPAGE")!.id,
            partySize: 2,
            expectedAt: at,
            businessDate: bd,
            customerClassification: "UNCLASSIFIED",
            status: "BOOKED",
            note: null,
            visitId: null,
            checkedInAt: null,
            checkedInByUserId: null,
            closedAt: null,
            closedByUserId: null,
            closeReasonCode: null,
            closeReasonNote: null,
            lateWarnedAt: null,
            lateConfirmedAt: null,
            lateConfirmedByUserId: null,
            noShowWarnedAt: null,
            createdByUserId: remote.id,
            createdAt: this.now,
            updatedByUserId: null,
            updatedAt: this.now,
          })
          this.createHoldForReservation(tx, r, [tableId])
          return { entityId: r.id, summary: `Booking ${fmtTime(at)} · ${t.code}` }
        },
      )
    }
  }

  /* ================= session & subscription ================= */

  setSession(user: SessionUser) {
    this.session = { ...user }
  }

  /**
   * BA-022: the demo server has no account store. It lists its demo users so the
   * admin account screen renders, and refuses the mutations, which only the real
   * backend performs.
   */
  async listAccounts() {
    await this.latency("q")
    this.require("user.read")
    return {
      accounts: DEMO_USERS.filter((u) => u.id !== REMOTE_USER_ID).map((u) => ({
        id: u.id,
        username: u.displayName.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        displayName: u.displayName,
        status: "ACTIVE" as const,
        membershipStatus: "ACTIVE",
        roles: [u.role],
        accessLevel: u.role === "ADMIN" ? ("WRITE" as const) : null,
        lastLoginAt: null,
        version: 1,
      })),
      roles: (Object.keys(ROLE_LABEL) as RoleCode[]).map((code) => ({ code, name: ROLE_LABEL[code] })),
    }
  }

  /**
   * TU-35: chế độ demo không có nhật ký thật.
   *
   * Trả về đúng bộ nhóm lọc và một trang rỗng, thay vì bịa vài dòng mẫu: một
   * nhật ký giả trông y như thật là thứ nguy hiểm nhất trong màn này — nó
   * được dùng để truy trách nhiệm.
   */
  async getAuditFilters() {
    await this.latency("q")
    this.require("audit.read")
    return {
      filters: [
        { type: "booking_cancel", label: "Hủy booking", supported: true },
        { type: "table_move", label: "Đổi bàn", supported: true },
        { type: "phone_reveal", label: "Xem SĐT đầy đủ", supported: true },
        {
          type: "discount",
          label: "Giảm giá / hủy món",
          supported: false,
          note: "Chưa có module gọi món và thanh toán nên chưa có thao tác nào thuộc nhóm này.",
        },
        { type: "login", label: "Đăng nhập", supported: true },
        { type: "permission", label: "Đổi quyền", supported: true },
        { type: "account", label: "Tài khoản", supported: true },
      ],
      retentionDays: 90,
      canExport: false,
    }
  }

  /** Bản mô phỏng không có bảng lưu trữ. */
  async listPurgedEntries() {
    await this.latency("q")
    this.require("audit.read")
    return { entries: [], nextCursor: null }
  }

  async revealPurgedPhone(): Promise<string> {
    throw new ApiError(404, "NOT_FOUND", "Không tìm thấy booking đã xóa hẳn này ở quán.")
  }

  async listAuditEntries() {
    await this.latency("q")
    this.require("audit.read")
    return {
      entries: [],
      hasMore: false,
      nextCursor: null,
      retentionDays: 90,
      windowStart: new Date(Date.now() - 90 * 86_400_000).toISOString(),
    }
  }

  /** Không có máy chủ thì không có máy nhân viên nào gửi về: để trống, không bịa dòng mẫu. */
  async listIncidents() {
    await this.latency("q")
    this.require("audit.read")
    return { entries: [], nextCursor: null, retentionHours: 48 }
  }

  async listIncidentStaff() {
    await this.latency("q")
    this.require("audit.read")
    return { staff: [] }
  }

  async getIncidentContext() {
    await this.latency("q")
    this.require("audit.read")
    return { entries: [] }
  }

  async exportAuditCsv(): Promise<never> {
    await this.latency("q")
    this.require("audit.read")
    return this.fail("Chế độ demo không có nhật ký để xuất. Dùng máy chủ thật.")
  }

  /**
   * TU-34: bảng checkbox ở chế độ demo được suy từ ma trận vai trò, không có
   * override. Đủ để xem layout; mọi thay đổi vẫn phải làm trên máy chủ thật.
   */
  async getAccountPermissions(userId: number) {
    await this.latency("q")
    this.require("user.read")
    const account = (await this.listAccounts()).accounts.find((item) => item.id === userId)
    if (!account) return this.fail("Không tìm thấy tài khoản trong dữ liệu mẫu.")
    const role = (account.roles[0] ?? "RECEPTIONIST") as RoleCode
    return {
      account,
      permissions: (Object.keys(PERMISSION_LABEL) as Permission[]).sort().map((code) => {
        const grantedByRole = roleCan(role, code)
        // Demo không có override: trần = mọi quyền trừ việc riêng của OWNER.
        const grantable = code !== "venue.configure" && code !== "customer.anonymize"
        return { code, grantedByRole, enabled: grantedByRole, overridden: false, editable: grantable, grantable }
      }),
    }
  }

  async updateAccountPermissions(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không lưu được quyền. Dùng máy chủ thật để đổi quyền tài khoản.")
  }

  async createAccount(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không tạo được tài khoản. Dùng máy chủ thật để quản lý tài khoản.")
  }

  async removeAccount(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ mô phỏng không xóa được tài khoản.")
  }

  async setAccountStatus(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không khóa/mở được tài khoản. Dùng máy chủ thật để quản lý tài khoản.")
  }

  async getAdminVenues(): Promise<never> {
    await this.latency("q")
    this.require("user.read")
    return this.fail("Chế độ demo chỉ có một quán. Dùng máy chủ thật để tích nhiều quán.")
  }

  async setAdminVenues(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo chỉ có một quán. Dùng máy chủ thật để tích nhiều quán.")
  }

  async purgeAccount(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không hỗ trợ xoá cứng tài khoản.")
  }

  async setAdminAccessLevel(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không đổi được cấp truy cập. Dùng máy chủ thật để quản lý tài khoản.")
  }

  async resetAccountPassword(): Promise<never> {
    await this.latency("q")
    this.require("user.manage")
    return this.fail("Chế độ demo không đặt lại được mật khẩu. Dùng máy chủ thật để quản lý tài khoản.")
  }

  async changeOwnPassword(): Promise<never> {
    await this.latency("q")
    return this.fail("Chế độ demo không đổi được mật khẩu. Dùng máy chủ thật để quản lý tài khoản.")
  }

  listDemoUsers(): SessionUser[] {
    return DEMO_USERS.filter((u) => u.id !== REMOTE_USER_ID).map((u) => ({ ...u }))
  }

  subscribe(listener: (event: ChangeEvent) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /* ================= queries ================= */

  async getCatalog() {
    await this.latency("q")
    return catalog(this.db)
  }

  private readVenueSettings() {
    return {
      quickTimes: [...this.quickTimes],
      upcomingMinutes: this.venue.upcomingWarningMinutes,
      noShowMinutes: this.venue.noShowWarningMinutes,
      businessDayStartLocal: this.venue.businessDayStartLocal,
      businessDayCutoffLocal: this.venue.businessDayCutoffLocal,
      autoCounts: { ...this.autoCounts },
      socialEnabled: this.socialEnabled,
      ...structuredClone(this.venueSections),
    }
  }

  async getVenueSettings() {
    await this.latency("q")
    return this.readVenueSettings()
  }

  async getFloorState(at: Date, businessDate?: BusinessDate) {
    await this.latency("q")
    return this.floorWithSocial(at, businessDate)
  }

  /**
   * Module Phục vụ 1 — sơ đồ cho vai WAITER.
   *
   * Ở chế độ HTTP việc lược dữ liệu khách do máy chủ làm. Mock không có máy
   * chủ, nên nó phải tự lược ngay tại đây: nếu không, bản demo sẽ hiện tên
   * khách trên màn Phục vụ và người xem demo sẽ tin đó là thiết kế.
   */
  async getWaiterFloor(businessDate: BusinessDate) {
    await this.latency("q")
    const floor = this.floorWithSocial(this.now, businessDate)
    const tables = floor.tables.map((table) => ({ ...table, billRequest: this.billRequestOf(table.claim?.visitId) }))
    return {
      catalog: catalog(this.db),
      floor: redactFloorForWaiter({ ...floor, tables }),
    }
  }

  /** Module Phục vụ 1: mock không có quyền nên catalog hai vai giống nhau. */
  async getWaiterCatalog() {
    await this.latency("q")
    return catalog(this.db)
  }

  async getAvailability(at: Date, partySize: number, sessionNo: SessionNo = 1) {
    await this.latency("q")
    return availability(this.db, this.now, at, partySize, sessionNo)
  }

  async getShiftOverview() {
    await this.latency("q")
    return shiftOverview(this.db, this.now)
  }

  async listReservations(q: ReservationQuery): Promise<ReservationView[]> {
    await this.latency("q")
    const search = q.search?.trim()
    let rows = [...this.db.reservations.values()]
    if (search) {
      const m = searchMatches(this.db, search)
      rows = rows.filter((r) => r.businessDate === q.businessDate && m.reservation(r)).slice(0, m.digits ? 20 : 50)
    } else {
      rows = rows.filter((r) => r.businessDate === q.businessDate)
    }
    return rows
      .sort((a, b) => a.expectedAt.getTime() - b.expectedAt.getTime())
      .map((r) => reservationView(this.db, r, this.now))
  }

  async searchReception(businessDate: BusinessDate, query: { last3?: string; name?: string }) {
    const needle = query.last3 ?? query.name ?? ""
    const matches = searchMatches(this.db, needle)
    const bookings = [...this.db.reservations.values()]
      .filter((row) => row.businessDate === businessDate && matches.reservation(row))
      .map((row) => {
        const view = reservationView(this.db, row, this.now)
        return { id: view.id, displayName: view.displayName, phoneLast3: view.phoneLast3, tableIds: view.tableIds }
      })
    const waitlist = [...this.db.waitlist.values()]
      .filter(
        (row) =>
          row.businessDate === businessDate && ["WAITING", "CONTACTING", "OFFERED", "HOLD_ACTIVE"].includes(row.status),
      )
      .filter((row) => {
        const reservation = row.reservationId ? this.db.reservations.get(row.reservationId) : undefined
        if (reservation) return matches.reservation(reservation)
        const customer = row.customerId ? this.db.customers.get(row.customerId) : undefined
        return query.last3
          ? customer?.phoneLast3 === query.last3
          : foldVietnamese(customer?.displayName ?? row.contactName ?? "").includes(foldVietnamese(query.name ?? ""))
      })
      .map((row) => {
        const reservation = row.reservationId ? this.db.reservations.get(row.reservationId) : undefined
        const customer = row.customerId ? this.db.customers.get(row.customerId) : undefined
        return {
          id: row.id,
          reservationId: row.reservationId,
          displayName: customer?.displayName ?? reservation?.contactName ?? row.contactName ?? "Khách chờ",
          phoneLast3:
            customer?.phoneLast3 ?? (reservation ? reservationView(this.db, reservation, this.now).phoneLast3 : null),
          tableIds: holdTableIds(
            this.db,
            activeHoldForEntry(this.db, row.id)?.id ?? activeReservationHold(this.db, reservation?.id ?? 0)?.id ?? 0,
          ),
          status: row.status,
        }
      })
    const ids = new Set(bookings.map((row) => row.id))
    const linked = waitlist.filter((row) => row.reservationId !== null && ids.has(row.reservationId)).length
    return {
      businessDate,
      query,
      bookings,
      waitlist,
      summary: {
        bookingCount: bookings.length,
        waitlistCount: waitlist.length,
        totalCount: bookings.length + waitlist.length - linked,
      },
    }
  }

  /** TU-50: thiếu ngày thì mock đứng thay server và tự quy đổi ngày kinh doanh. */
  async exportDailyBookingText(requested?: BusinessDate): Promise<string> {
    this.require("customer.view_masked")
    const bd = requested ?? businessDateOf(this.now)
    const reservations = await this.listReservations({ businessDate: bd })
    const cat = catalog(this.db)
    // TU-51: cụm ghép ĐANG hoạt động của một bàn là cụm layout chưa bị tách, giống hệt nguồn
    // mà sơ đồ bàn đọc. Cụm đã tách (`dissolvedAt`) là lịch sử và không sinh ra dấu `+`.
    // 13/12/2026: theo sơ đồ cụm của chính ngày xuất.
    const dayLayout = layoutGroupsOn(this.db, bd)
    const activeGroupId = (tableId: number) =>
      dayLayout.find((group) => group.layoutTableIds!.includes(tableId))?.id ?? null
    const codeOf = (tableId: number) => this.db.tables.get(tableId)?.code ?? null
    // Fix 13/12/2026: cụm CLAIM đang mở (kéo bàn trống thả lên bàn có khách) cũng là ghép trên sơ đồ.
    const claimGroupId = (tableId: number) =>
      [...this.db.allocations.values()].find((allocation) => {
        if (allocation.tableId !== tableId || allocation.releasedAt !== null || allocation.groupId === null)
          return false
        const group = this.db.groups.get(allocation.groupId)
        if (!group || group.dissolvedAt !== null || group.layoutTableIds) return false
        return allocation.kind === "HOLD" ? allocation.businessDate === bd : allocation.businessDate <= bd
      })?.groupId ?? null
    // Feedback 04/12/2026: mọi dòng trong text sinh từ sơ đồ bàn, nên mock gửi cả sơ đồ lên
    // formatter — kể cả ngày chưa có booking nào.
    const layout = cat.tables.map((table) => ({
      code: table.code,
      zoneCode: table.zoneCode,
      zoneName: cat.zones.find((zone) => zone.id === table.zoneId)?.name ?? table.zoneCode,
      barSeat: table.kind === "BAR_SEAT" ? table.seqNo : null,
      groupId: activeGroupId(table.id),
      claimGroupId: claimGroupId(table.id),
    }))
    // Khách walk-in = visit đang mở mà không reservation nào trỏ tới.
    const bookedVisitIds = new Set(
      [...this.db.reservations.values()].map((row) => row.visitId).filter((id): id is number => id !== null),
    )
    const walkIns = [...this.db.visits.values()]
      .filter((visit) => visit.endedAt === null && !bookedVisitIds.has(visit.id))
      .filter((visit) => visit.businessDate === bd || visit.businessDate < bd)
      .map((visit) => ({
        id: visit.id,
        guestName: visit.contactName ?? "Khách Walk-in",
        partySize: visit.guestCount,
        guestMix: visit.guestMix,
        startedAt: visit.startedAt,
        tableCodes: visitTableIds(this.db, visit.id)
          .map(codeOf)
          .filter((code): code is string => code !== null),
      }))
      .filter((item) => item.tableCodes.length > 0)
    // Feedback 08/12/2026 (a Hưng): số thống kê lấy từ cửa sổ Đếm khách + ba số tự đếm.
    const { live: liveCounts, ...guestCount } = this.readReceptionGuestCount(bd)
    // Yêu cầu 13/12/2026: text in đủ SĐT cho ai có quyền xem số gốc, như server.
    const includePhone = roleCan(this.session.role, "customer.phone.reveal")
    const phoneOf = (customerId: number | null) => {
      const e164 = includePhone && customerId !== null ? this.db.customers.get(customerId)?.phoneE164 : null
      return e164 ? (e164.startsWith("+84") ? `0${e164.slice(3)}` : e164) : null
    }
    const shiftTotals = this.shiftTotals(bd)
    return formatDailyBookingText({
      floorTables: guestCount.floorTables,
      businessDate: bd,
      layout,
      highlightTables: [...HIGHLIGHT_TABLES],
      walkIns,
      socialGroups: this.socialVisits()
        .filter((visit) => visit.businessDate === bd && visit.endReason !== "ENTRY_ERROR")
        .map((visit) => ({
          guestName: this.socialGuestName(visit),
          partySize: visit.guestCount,
          guestMix: visit.guestMix,
          startedAt: visit.startedAt,
        })),
      bookings: reservations.map((row) => ({
        id: row.id,
        guestName: row.displayName,
        partySize: row.partySize,
        guestMix: row.guestMix,
        expectedAt: row.expectedAt,
        checkedInAt: row.checkedInAt,
        status: row.status,
        sourceCode: row.sourceCode,
        socialPlatform: row.socialPlatform ?? null,
        honorific: row.honorific ?? null,
        phoneNumber: phoneOf(row.customerId),
        referrerLabels: (row.referrers ?? []).map((item) => item.label),
        tableCodes: cat.tables.filter((table) => row.tableIds.includes(table.id)).map((table) => table.code),
        metadata: {
          bossTable: row.iconKeys?.includes("star") ?? false,
          shareholder: row.iconKeys?.includes("shareholder") ?? false,
          eventGuest: row.iconKeys?.includes("event") ?? false,
          designated: row.iconKeys?.includes("pin") ?? false,
          birthday: row.isBirthday,
          // Form text không in số phiên (14/12/2026); giữ để dữ liệu giống máy chủ.
          round: row.sessionNo && row.sessionNo > 1 ? row.sessionNo : null,
          returningCustomer: row.classification === "RETURNING" ? true : row.classification === "NEW" ? false : null,
        },
      })),
      waitlistCount: [...this.db.waitlist.values()].filter(
        (entry) => entry.businessDate === bd && ["WAITING", "CONTACTING", "OFFERED"].includes(entry.status),
      ).length,
      guestCount,
      liveCounts,
      shiftTotals: {
        // Tổng cộng lại từ các ô của cửa sổ; số khách Walk-in không có ô riêng nên luôn tự đếm.
        tables: guestCount.bookedTables + liveCounts.walkInTables,
        guests: guestCount.bookedGuests + shiftTotals.walkInGuests,
        outTables: guestCount.exits?.outTables ?? 0,
        cancelledTables: guestCount.exits?.cancelledTables ?? 0,
      },
      guestMix: shiftTotals.guestMix,
    })
  }

  /**
   * Yêu cầu 17/12/2026: bản mock của `getShiftTotals` phía máy chủ. Tổng bàn/Tổng khách = booking Đã
   * đặt / Đã tới + Walk-in (bỏ lượt nhập sai); Bàn hủy = booking đã huỷ; Bàn out = lượt khách kết thúc
   * bằng Nhả bàn (khách rời, không qua thanh toán bill — Nhả bàn tay bị chặn khi đã thanh toán).
   */
  private shiftTotals(bd: BusinessDate) {
    const bookedVisitIds = new Set(
      [...this.db.reservations.values()].map((row) => row.visitId).filter((id): id is number => id !== null),
    )
    const visits = [...this.db.visits.values()].filter((visit) => visit.businessDate === bd)
    const walkIns = visits.filter((visit) => !bookedVisitIds.has(visit.id) && visit.endReason !== "ENTRY_ERROR")
    // Khách theo tệp cùng tập dòng với Tổng khách (`getShiftGuestMix` phía máy chủ).
    const guestMix = emptyGuestMixTotals()
    const addGuests = (mix: GuestMix | null | undefined, guests: number) =>
      addToGuestTotals(guestMix, mix ?? null, guests)
    for (const row of this.db.reservations.values())
      if (row.businessDate === bd && (row.status === "BOOKED" || row.status === "CHECKED_IN"))
        addGuests(row.guestMix, row.partySize)
    for (const visit of walkIns) addGuests(visit.guestMix, visit.guestCount)
    return {
      guestMix,
      walkInGuests: walkIns.reduce((sum, visit) => sum + visit.guestCount, 0),
      cancelledTables: [...this.db.reservations.values()].filter(
        (row) => row.businessDate === bd && row.status === "CANCELLED",
      ).length,
      outTables: visits.filter(
        (visit) =>
          visit.endedAt !== null &&
          visit.endReason === "GUEST_LEFT" &&
          !visit.paidMarkedAt &&
          !this.isSocialVisit(visit),
      ).length,
    }
  }

  async listVisits(bd: BusinessDate) {
    await this.latency("q")
    return [...this.db.visits.values()]
      .filter((v) => v.businessDate === bd || (v.endedAt === null && v.businessDate < bd))
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
      .map((v) => visitView(this.db, v))
  }

  async listWaitlist(bd: BusinessDate) {
    await this.latency("q")
    return [...this.db.waitlist.values()]
      .filter((e) => e.businessDate === bd)
      .sort((a, b) => a.queuedAt.getTime() - b.queuedAt.getTime() || a.id - b.id)
      .map((e) => waitlistView(this.db, e, this.now))
  }

  async searchCustomers(query: string, guestGroup?: CustomerGuestGroup | null): Promise<CustomerSummary[]> {
    await this.latency("q")
    this.require("customer.view_masked")
    const q = query.trim()
    let list = [...this.db.customers.values()].filter((c) => c.status === "ACTIVE")
    if (q) {
      const m = searchMatches(this.db, q)
      list = list.filter(m.customer)
    }
    if (guestGroup) {
      const inGroup = new Set(
        [...this.db.visits.values()].filter((v) => (v.guestMix?.[guestGroup] ?? 0) > 0).map((v) => v.customerId),
      )
      list = list.filter((c) => inGroup.has(c.id))
    }
    return list
      .map((c) => customerSummary(this.db, c))
      .sort((a, b) => (b.lastVisitAt?.getTime() ?? 0) - (a.lastVisitAt?.getTime() ?? 0))
      .slice(0, 60)
  }

  async getCustomer(id: number) {
    await this.latency("q")
    this.require("customer.view_masked")
    const c = this.db.customers.get(id)
    if (!c) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy khách.")
    return customerProfile(this.db, c, this.now)
  }

  /**
   * NA-52: tra cứu khách của Lễ tân, mọi ngày, kèm SĐT đầy đủ.
   *
   * `query` bắt buộc và phải giống luật của backend, nếu không bản demo sẽ
   * nhận một bộ dữ liệu mà bản thật từ chối: 3 số cuối, đủ 10 số bắt đầu bằng
   * 0, hoặc tên từ 2 ký tự. Trang cố định 20 dòng.
   */
  async lookupCustomers(
    query: string,
    page = 1,
    date: BusinessDate | null = null,
    phone = "",
  ): Promise<LookupCustomersResult> {
    await this.latency("q")
    this.require("customer.directory.lookup")
    const q = query.trim()
    // 21/12/2026: ô số điện thoại riêng, khách phải khớp cả tên lẫn số.
    const phoneDigits = phone.replace(/[\s().-]/g, "")
    if (phoneDigits && !isPhoneLookupReady(phoneDigits)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Số điện thoại phải là 3 số cuối hoặc đủ 10 số bắt đầu bằng 0.")
    }
    if (!q && !date && !phoneDigits)
      throw new ApiError(422, "VALIDATION_FAILED", "Cần nhập tên hoặc số điện thoại để tra cứu.")
    const digits = q.replace(/[\s().-]/g, "")
    const byLast3 = /^\d{3}$/.test(digits)
    const byFullPhone = /^0\d{9}$/.test(digits)
    if (/^\d+$/.test(digits) && !byLast3 && !byFullPhone) {
      throw new ApiError(422, "VALIDATION_FAILED", "Số điện thoại phải là 3 số cuối hoặc đủ 10 số bắt đầu bằng 0.")
    }
    const folded = foldVietnamese(q)
    if (q && !byLast3 && !byFullPhone && folded.length < 2) {
      throw new ApiError(422, "VALIDATION_FAILED", "Từ khoá tra cứu theo tên cần ít nhất 2 ký tự.")
    }
    const e164 = byFullPhone ? `+84${digits.slice(1)}` : null
    const matched = [...this.db.customers.values()]
      .filter((c) => c.status === "ACTIVE")
      .filter((c) =>
        !q
          ? true
          : byLast3
            ? c.phoneLast3 === digits
            : byFullPhone
              ? c.phoneE164 === e164
              : !!c.nameSearch?.includes(folded),
      )
      .filter(
        (c) =>
          !phoneDigits ||
          (phoneDigits.length === 3 ? c.phoneLast3 === phoneDigits : c.phoneE164 === `+84${phoneDigits.slice(1)}`),
      )
      .filter((c) => !date || lookupHistory(this.db, c.id).some((entry) => entry.businessDate === date))
      .map((c) => lookupCustomer(this.db, c))
      .sort((a, b) => (b.lastVisitAt?.getTime() ?? 0) - (a.lastVisitAt?.getTime() ?? 0) || b.id - a.id)
    const pageSize = 20
    const offset = (page - 1) * pageSize
    const items = matched.slice(offset, offset + pageSize)
    return { page, pageSize, total: matched.length, hasMore: offset + items.length < matched.length, items }
  }

  /** Đầu việc 108: cùng luật từ khoá với `lookupCustomers`, chỉ trả 3 số cuối. */
  async suggestCustomers(query: string): Promise<CustomerSuggestion[]> {
    const { items } = await this.lookupCustomers(query)
    return items.slice(0, 6).map((c) => ({
      id: c.id,
      name: this.db.customers.get(c.id)?.displayName ?? null,
      phoneLast3: this.db.customers.get(c.id)?.phoneLast3 ?? null,
      visitCount: c.visitCount,
      lastVisitAt: c.lastVisitAt,
      isShareholder: c.isShareholder,
    }))
  }

  async getCustomerForBooking(id: number): Promise<CustomerForBooking> {
    await this.latency("q")
    this.require("customer.directory.lookup")
    this.require("customer.phone.reveal")
    const c = this.db.customers.get(id)
    if (!c || c.status !== "ACTIVE") throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách.")
    return { id: c.id, name: c.displayName, phoneNumber: c.phoneE164 }
  }

  /** 12/12/2026: cùng luật với `updateCustomerProfile` của backend. */
  async updateCustomerProfile(id: number, input: CustomerProfileUpdateInput): Promise<LookupCustomer> {
    return this.runSerializedMutation("m", () => {
      this.require("customer.profile.update")
      const c = this.db.customers.get(id)
      if (!c || c.status !== "ACTIVE") throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách.")
      if (c.version !== input.version) {
        throw new ApiError(
          409,
          "CUSTOMER_VERSION_CONFLICT",
          "Hồ sơ khách vừa được sửa trên máy khác. Vui lòng tải lại.",
        )
      }
      const name = input.name?.trim() ? input.name.trim().slice(0, 120) : null
      let phoneE164 = c.phoneE164
      if (input.phoneNumber !== undefined) {
        if (input.phoneNumber === null || input.phoneNumber.trim() === "") phoneE164 = null
        else {
          const digits = input.phoneNumber.replace(/[\s().-]/g, "")
          if (!/^0\d{9}$/.test(digits)) {
            throw new ApiError(422, "INVALID_PHONE_NUMBER", "Số điện thoại phải gồm 10 số và bắt đầu bằng 0.")
          }
          phoneE164 = `+84${digits.slice(1)}`
        }
      }
      if (!name && !phoneE164) {
        throw new ApiError(400, "CUSTOMER_CONTACT_REQUIRED", "Hồ sơ khách cần ít nhất tên hoặc số điện thoại.")
      }
      if (phoneE164 && [...this.db.customers.values()].some((o) => o.id !== id && o.phoneE164 === phoneE164)) {
        throw new ApiError(409, "CUSTOMER_PHONE_TAKEN", "Số điện thoại này đã thuộc hồ sơ khách khác.")
      }
      const unchanged =
        (c.displayName ?? null) === name &&
        c.phoneE164 === phoneE164 &&
        (c.isShareholder ?? false) === input.isShareholder
      // Như backend: không đổi gì thì không tăng version, không ghi nhật ký.
      if (unchanged) return lookupCustomer(this.db, c)
      if ((c.isShareholder ?? false) !== input.isShareholder) this.require("booking.shareholder.manage")
      this.commit({ action: "CUSTOMER_PROFILE_UPDATED", entityType: "customer", undoable: false }, (tx) => {
        const row = tx.edit("customers", c.id)
        row.displayName = name
        row.nameSearch = name ? foldVietnamese(name) : null
        row.phoneE164 = phoneE164
        row.phoneLast3 = phoneE164 ? phoneE164.slice(-3) : null
        row.isShareholder = input.isShareholder
        return { entityId: c.id, summary: `Sửa hồ sơ khách #${c.id}` }
      })
      if (input.isShareholder) this.listCustomerAsShareholder(c.id)
      else {
        this.referrers = this.referrers.map((item) =>
          item.isActive && this.shareholderCustomers.get(item.id) === c.id
            ? { ...item, isActive: false, version: item.version + 1 }
            : item,
        )
      }
      return lookupCustomer(this.db, c)
    })
  }

  /** 20/12/2026: danh mục tag phụ, cùng luật với `GET /referrers`. */
  async listReferrers(options?: { includeInactive?: boolean }): Promise<ReferrerView[]> {
    await this.latency("q")
    this.require("customer.view_masked")
    return this.referrers.filter((item) => options?.includeInactive || item.isActive).map((item) => ({ ...item }))
  }

  private assertReferrerFree(
    kind: ReferrerView["kind"],
    displayName: string,
    staffRole: StaffRole | null,
    exceptId = 0,
  ) {
    const taken = this.referrers.some(
      (item) =>
        item.id !== exceptId && item.kind === kind && item.displayName === displayName && item.staffRole === staffRole,
    )
    if (!taken) return
    throw new ApiError(
      409,
      "REFERRER_DUPLICATE",
      kind === "STAFF" ? "Quán đã có nhân viên trùng tên và vai này." : "Quán đã có cổ đông trùng tên này.",
    )
  }

  async createReferrer(input: ReferrerInput): Promise<ReferrerView> {
    return this.runSerializedMutation("m", () => {
      this.require(input.kind === "SHAREHOLDER" ? "booking.shareholder.manage" : "booking.referrer.manage")
      const displayName = mockReferrerName(input.displayName)
      const staffRole = input.kind === "STAFF" ? input.staffRole : null
      if (staffRole !== null && !STAFF_ROLES.some((role) => role.value === staffRole)) {
        throw new ApiError(400, "INVALID_STAFF_ROLE", "Vai nhân viên không hợp lệ.")
      }
      this.assertReferrerFree(input.kind, displayName, staffRole)
      const created: ReferrerView = {
        id: Math.max(0, ...this.referrers.map((item) => item.id)) + 1,
        kind: input.kind,
        displayName,
        staffRole,
        label: referrerLabel(input.kind, displayName, staffRole),
        isActive: true,
        version: 1,
      }
      // Cổ đông đứng trước nhân viên, như thứ tự máy chủ trả.
      const all = [...this.referrers, created]
      this.referrers = [
        ...all.filter((item) => item.kind === "SHAREHOLDER"),
        ...all.filter((item) => item.kind === "STAFF"),
      ]
      return { ...created }
    })
  }

  async updateReferrer(input: ReferrerUpdate): Promise<ReferrerView> {
    return this.runSerializedMutation("m", () => {
      this.require("booking.referrer.manage")
      const current = this.referrers.find((item) => item.id === input.id)
      if (!current) throw new ApiError(404, "REFERRER_NOT_FOUND", "Không tìm thấy người này trong danh sách.")
      // Theo dòng đang lưu, không theo dữ liệu gửi lên (như máy chủ).
      if (current.kind === "SHAREHOLDER") this.require("booking.shareholder.manage")
      if (current.kind === "SHAREHOLDER" && input.staffRole !== undefined) {
        throw new ApiError(400, "INVALID_STAFF_ROLE", "Cổ đông không có vai nhân viên.")
      }
      if (current.version !== input.version) {
        throw new ApiError(409, "VERSION_CONFLICT", "Người này vừa được máy khác sửa. Vui lòng tải lại.")
      }
      const displayName = input.displayName === undefined ? current.displayName : mockReferrerName(input.displayName)
      const staffRole = input.staffRole ?? current.staffRole
      this.assertReferrerFree(current.kind, displayName, staffRole, current.id)
      const next: ReferrerView = {
        ...current,
        displayName,
        staffRole,
        label: referrerLabel(current.kind, displayName, staffRole),
        isActive: input.isActive ?? current.isActive,
        version: current.version + 1,
      }
      this.referrers = this.referrers.map((item) => (item.id === next.id ? next : item))
      const customerId = this.shareholderCustomers.get(next.id)
      if (customerId !== undefined && next.isActive !== current.isActive) this.setDiamond(customerId, next.isActive)
      return { ...next }
    })
  }

  /** Cùng luật với `resolveBookingReferrers` của máy chủ. */
  private resolveReferrers(
    sourceCode: BookingSourceCode,
    ids: number[] | undefined,
    stored: BookingReferrer[] = [],
  ): BookingReferrer[] {
    const kind = referrerKindOf(sourceCode)
    if (!kind) {
      if (ids?.length) throw new ApiError(400, "REFERRERS_NOT_ALLOWED", "Chỉ nguồn Cổ đông và Nhân sự mới có tag phụ.")
      return []
    }
    let wanted = ids
    if (wanted === undefined) {
      wanted = stored.length && stored.every((item) => item.kind === kind) ? stored.map((item) => item.id) : []
    }
    if (kind === "SHAREHOLDER" && !wanted.length) {
      throw new ApiError(400, "SHAREHOLDER_REQUIRED", "Nguồn Cổ đông phải chọn ít nhất một cổ đông.")
    }
    if (kind === "STAFF" && wanted.length > 1)
      throw new ApiError(400, "STAFF_REFERRER_SINGLE", "Nguồn Nhân sự chỉ chọn một nhân viên.")
    return wanted.map((id) => {
      const row = this.referrers.find((item) => item.id === id)
      if (!row || row.kind !== kind) {
        throw new ApiError(
          400,
          "REFERRER_NOT_FOUND",
          kind === "SHAREHOLDER" ? "Cổ đông không hợp lệ." : "Nhân viên không hợp lệ.",
        )
      }
      const kept = stored.find((item) => item.id === id)
      if (!row.isActive && !kept)
        throw new ApiError(
          400,
          "REFERRER_INACTIVE",
          `${kind === "SHAREHOLDER" ? "Cổ đông" : "Nhân viên"} này đã ẩn khỏi danh sách.`,
        )
      return { id, kind, label: kept?.label ?? row.label }
    })
  }

  private setDiamond(customerId: number, on: boolean) {
    const c = this.db.customers.get(customerId)
    if (!c || (c.isShareholder ?? false) === on) return
    this.commit({ action: "CUSTOMER_PROFILE_UPDATED", entityType: "customer", undoable: false }, (tx) => {
      tx.edit("customers", customerId).isShareholder = on
      return { entityId: customerId, summary: `${on ? "Thêm" : "Bỏ"} cổ đông #${customerId}` }
    })
  }

  private insertShareholder(name: string): ReferrerView {
    const created: ReferrerView = {
      id: Math.max(0, ...this.referrers.map((item) => item.id)) + 1,
      kind: "SHAREHOLDER",
      displayName: name,
      staffRole: null,
      label: name,
      isActive: true,
      version: 1,
    }
    this.referrers = [
      ...this.referrers.filter((item) => item.kind === "SHAREHOLDER"),
      created,
      ...this.referrers.filter((item) => item.kind === "STAFF"),
    ]
    return created
  }

  private showShareholder(id: number) {
    this.referrers = this.referrers.map((item) =>
      item.id === id && !item.isActive ? { ...item, isActive: true, version: item.version + 1 } : item,
    )
  }

  /** Như `ensureShareholderListed` của backend: đưa hồ sơ khách vào danh sách, trùng tên thì coi là cùng người. */
  private listCustomerAsShareholder(customerId: number, preferredName?: string): number {
    const c = this.db.customers.get(customerId)!
    const linked = this.referrers.find((item) => this.shareholderCustomers.get(item.id) === customerId)
    if (linked) {
      this.showShareholder(linked.id)
      return linked.id
    }
    const base = (preferredName ?? c.displayName ?? "").trim().slice(0, MAX_REFERRER_NAME_LENGTH)
    let name = base || `Khách ·${c.phoneLast3 ?? customerId}`
    const byName = () => this.referrers.find((item) => item.kind === "SHAREHOLDER" && item.displayName === name)
    const phoneOf = (item: ReferrerView | undefined) => {
      const id = item && this.shareholderCustomers.get(item.id)
      return id === undefined ? null : (this.db.customers.get(id)?.phoneE164 ?? null)
    }
    let same = byName()
    if (c.phoneE164 && phoneOf(same)) {
      name = `${name.slice(0, MAX_REFERRER_NAME_LENGTH - 5).trim()} ·${c.phoneLast3}`
      same = byName()
    }
    const id = (same ?? this.insertShareholder(name)).id
    this.showShareholder(id)
    if (!this.shareholderCustomers.has(id) || c.phoneE164) this.shareholderCustomers.set(id, customerId)
    return id
  }

  private shareholderView(item: ReferrerView): ShareholderView {
    const customerId = this.shareholderCustomers.get(item.id) ?? null
    const c = customerId === null ? undefined : this.db.customers.get(customerId)
    const base = c ? lookupCustomer(this.db, c) : null
    return {
      id: item.id,
      customerId,
      name: item.displayName,
      phoneNumber: base?.phoneNumber ?? null,
      visitCount: base?.visitCount ?? 0,
      lastReservationAt: base?.lastReservationAt ?? null,
      lastVisitAt: base?.lastVisitAt ?? null,
      isShareholder: item.isActive,
      version: item.version,
    }
  }

  /** Màn Cổ đông: cùng danh sách với form đặt bàn (22/12/2026), cùng luật với backend. */
  async listShareholders(): Promise<ShareholderView[]> {
    await this.latency("q")
    this.require("customer.directory.lookup")
    return this.referrers
      .filter((item) => item.kind === "SHAREHOLDER" && item.isActive)
      .map((item) => this.shareholderView(item))
  }

  async addShareholder(input: ShareholderCreateInput): Promise<ShareholderView> {
    return this.runSerializedMutation("m", () => {
      this.require("customer.profile.update")
      this.require("booking.shareholder.manage")
      const name = mockReferrerName(input.name)
      const digits = input.phoneNumber?.replace(/[\s().-]/g, "") ?? ""
      if (digits && !/^0\d{9}$/.test(digits)) {
        throw new ApiError(422, "INVALID_PHONE_NUMBER", "Số điện thoại phải gồm 10 số và bắt đầu bằng 0.")
      }
      const view = (id: number) => this.shareholderView(this.referrers.find((item) => item.id === id)!)
      if (!digits) {
        const same = this.referrers.find((item) => item.kind === "SHAREHOLDER" && item.displayName === name)
        if (same?.isActive) this.assertReferrerFree("SHAREHOLDER", name, null)
        const id = (same ?? this.insertShareholder(name)).id
        this.showShareholder(id)
        const customerId = this.shareholderCustomers.get(id)
        if (customerId !== undefined) this.setDiamond(customerId, true)
        return view(id)
      }
      const e164 = `+84${digits.slice(1)}`
      let customerId = [...this.db.customers.values()].find((c) => c.status === "ACTIVE" && c.phoneE164 === e164)?.id
      if (customerId === undefined) {
        this.commit({ action: "CUSTOMER_PROFILE_UPDATED", entityType: "customer", undoable: false }, (tx) => {
          const created = tx.insert("customers", {
            organizationId: ORG_ID,
            displayName: name,
            nameSearch: foldVietnamese(name),
            phoneLast3: e164.slice(-3),
            status: "ACTIVE",
            mergedIntoCustomerId: null,
            anonymizedAt: null,
            createdAt: this.now,
            phoneE164: e164,
            notes: null,
            isShareholder: true,
          })
          customerId = created.id
          return { entityId: created.id, summary: `Thêm cổ đông #${created.id}` }
        })
      }
      this.setDiamond(customerId!, true)
      return view(this.listCustomerAsShareholder(customerId!, name))
    })
  }

  async removeShareholder(id: number, version: number): Promise<ShareholderView> {
    this.require("customer.profile.update")
    if (!this.referrers.some((item) => item.id === id && item.kind === "SHAREHOLDER")) {
      throw new ApiError(404, "REFERRER_NOT_FOUND", "Không tìm thấy cổ đông này trong danh sách.")
    }
    await this.updateReferrer({ id, version, isActive: false })
    return this.shareholderView(this.referrers.find((item) => item.id === id)!)
  }

  /**
   * 12/12/2026, như `markCustomerShareholder` của backend: booking chọn 💎 Cổ đông thì hồ sơ khách
   * của booking đó cũng là cổ đông. Chỉ BẬT; tắt cờ hồ sơ là việc của màn sửa hồ sơ khách.
   */
  private markShareholder(tx: Tx, customerId: number | null | undefined, iconKeys: readonly string[] | undefined) {
    if (!customerId || !iconKeys?.includes("shareholder")) return
    const c = this.db.customers.get(customerId)
    if (!c || c.status !== "ACTIVE") return
    if (!c.isShareholder) tx.edit("customers", customerId).isShareholder = true
    this.listCustomerAsShareholder(customerId)
  }

  async getCustomerLookupHistory(id: number): Promise<LookupHistoryResult> {
    await this.latency("q")
    this.require("customer.directory.lookup")
    const c = this.db.customers.get(id)
    if (!c || c.status !== "ACTIVE") throw new ApiError(404, "CUSTOMER_NOT_FOUND", "Không tìm thấy khách.")
    return { customer: lookupCustomer(this.db, c), history: lookupHistory(this.db, id) }
  }

  async listOperations(limit: number) {
    await this.latency("q")
    return this.db.ops
      .filter((op) => op.action !== "ENTRY_PURGED")
      .slice(-limit)
      .reverse()
      .map((op) => operationView(this.db, op, this.session.id))
  }

  async getUndoState() {
    return { undo: null, redo: null }
  }

  async listAllocations(bd: BusinessDate, tableId?: number) {
    await this.latency("q")
    return allocationViews(this.db, bd, this.now, tableId)
  }

  /**
   * Báo cáo kinh doanh và Đối soát đọc `bills` / `bill_payments` thật. Máy chủ
   * giả này không giữ tiền (tiền nằm ở `services/payment/mock-payment.ts`, và
   * dựng lại một bản tổng hợp thứ hai ở đây là tạo ra một nguồn số liệu thứ
   * hai để sai lệch). Hai màn Admin tự hiện trạng thái giải thích khi gặp lỗi
   * này thay vì vẽ số liệu bịa.
   */
  async getBusinessReport(): Promise<never> {
    throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Chế độ mô phỏng không có dữ liệu hóa đơn để tổng hợp.")
  }

  async getItemsSold(): Promise<never> {
    throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Chế độ mô phỏng không có dữ liệu hóa đơn để tổng hợp.")
  }

  async getDailyReconciliation(): Promise<never> {
    throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Chế độ mô phỏng không có dữ liệu thanh toán để đối soát.")
  }

  async getReport(q: ReportQuery) {
    await this.latency("q")
    this.require("report.read")
    return report(this.db, q)
  }

  /* ================= reservations ================= */

  async createReservation(input: CreateReservationInput) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.create")
      input = {
        ...input,
        tableIds: this.expandLayoutTables(input.tableIds ?? [], businessDateOf(input.expectedAt)),
      }
      const name = input.contactName?.trim() || undefined
      const phone = input.phone?.trim() || undefined
      if (guestMixEnabled && !name) throw new ApiError(400, "GUEST_NAME_REQUIRED", "Cần nhập tên khách.")
      if (!name && !phone && input.customerId === undefined) this.fail("Đặt trước cần ít nhất tên hoặc số điện thoại.")
      if (!Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 500)
        this.fail("Số khách phải từ 1 đến 500.")
      this.assertGuestMix(input.guestMix, input.partySize)
      this.requireGuestMix(input.guestMix)
      if (input.note && noteHasPhoneNumber(input.note)) this.fail(NOTE_PHONE_ERROR)
      if (input.expectedAt.getTime() < this.now.getTime() - 5 * MS.MIN) this.fail("Giờ đến đã qua.")
      if (!isWithinBookingReceptionWindow(fmtTime(input.expectedAt))) {
        throw new ApiError(400, "EXPECTED_AT_OUTSIDE_BOOKING_WINDOW", BOOKING_WINDOW_MESSAGE)
      }
      this.assertBookingSlot(input.expectedAt)
      const referrers = this.resolveReferrers(input.sourceCode, input.referrerIds)
      // Hưng chốt 20/12/2026: nguồn Cổ đông luôn là ⭐ Bàn sếp.
      const iconKeys = [...(input.iconKeys ?? [])]
      if (input.sourceCode === "SHAREHOLDER" && !iconKeys.includes("star")) iconKeys.unshift("star")
      const bd = businessDateOf(input.expectedAt)
      const tableIds = input.tableIds ?? []
      if (tableIds.length) this.maybeTriggerConflict(tableIds[0], bd, input.expectedAt)
      return this.commit<{ reservationId: number }>(
        { action: "RESERVATION_CREATED", entityType: "reservation", undoable: true },
        (tx) => {
          const customerId = this.upsertCustomer(tx, name, phone, input.customerId)
          const classification =
            input.classification ??
            (customerId === null || input.guestType !== undefined ? "UNCLASSIFIED" : this.classificationOf(customerId))
          const source = [...this.db.sources.values()].find((s) => s.code === input.sourceCode)
          if (!source) this.fail("Nguồn đặt không hợp lệ.")
          const contactName = name ?? this.db.customers.get(customerId ?? 0)?.displayName ?? null
          const r = tx.insert("reservations", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            customerId,
            contactName,
            contactNameSearch: contactName ? foldVietnamese(contactName) : null,
            sourceId: source.id,
            // Mock-only booking form metadata.
            socialPlatform: input.sourceCode === "SOCIAL" ? (input.socialPlatform ?? null) : null,
            iconKeys,
            referrers,
            honorific: input.honorific ?? null,
            partySize: input.partySize,
            guestMix: input.guestMix ?? null,
            expectedAt: input.expectedAt,
            businessDate: bd,
            sessionNo: input.sessionNo ?? 1,
            customerClassification: classification,
            guestType:
              input.guestType ?? (classification === "RETURNING" ? "REGULAR" : classification === "NEW" ? "NEW" : null),
            isBirthday: input.isBirthday ?? false,
            status: "BOOKED",
            note: input.note?.trim() || null,
            visitId: null,
            checkedInAt: null,
            checkedInByUserId: null,
            closedAt: null,
            closedByUserId: null,
            closeReasonCode: null,
            closeReasonNote: null,
            lateWarnedAt: null,
            lateConfirmedAt: null,
            lateConfirmedByUserId: null,
            noShowWarnedAt: null,
            createdByUserId: this.session.id,
            createdAt: this.now,
            updatedByUserId: null,
            updatedAt: this.now,
          })
          this.markShareholder(tx, customerId, iconKeys)
          let summary = `Booking ${fmtTime(input.expectedAt)} · ${input.partySize} khách`
          if (tableIds.length) {
            this.assertBookingTables(tableIds, input.partySize, true, true, bd)
            this.assertClaimable(tableIds, {
              bd,
              at: input.expectedAt,
              partySize: input.partySize,
              sessionNo: input.sessionNo ?? 1,
              overrideReason: input.overrideReason,
            })
            this.assertSessionTimeFree(tableIds, bd, input.expectedAt)
            this.createHoldForReservation(tx, r, tableIds)
            summary += ` · giữ ${this.codes(tableIds)}`
          } else {
            summary += " · chờ phân bàn"
          }
          return { entityId: r.id, summary, extra: { reservationId: r.id } }
        },
      )
    })
  }

  async updateReservation(input: UpdateReservationInput) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.update")
      const r = this.res(input.id)
      this.checkVersion("reservations", r, input.version, "Booking")
      if (r.status !== "BOOKED") this.fail("Chỉ sửa được booking đang ở trạng thái Đã đặt.", "INVALID_STATE")
      if (input.note && noteHasPhoneNumber(input.note)) this.fail(NOTE_PHONE_ERROR)
      if (
        input.partySize !== undefined &&
        (!Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 500)
      )
        this.fail("Số khách phải từ 1 đến 500.")
      this.assertGuestMix(input.guestMix, input.partySize ?? r.partySize)
      if (input.guestMix !== undefined || (input.partySize !== undefined && input.partySize !== r.partySize))
        this.requireGuestMix(input.guestMix, r.guestMix ?? null)
      if (input.contactName !== undefined && !input.contactName.trim() && !r.customerId && !input.phone)
        this.fail("Cần ít nhất tên hoặc số điện thoại.")
      return this.commit({ action: "RESERVATION_UPDATED", entityType: "reservation", undoable: true }, (tx) => {
        const row = tx.edit("reservations", r.id)
        const notes: string[] = []
        if (input.contactName !== undefined) {
          row.contactName = input.contactName.trim() || null
          row.contactNameSearch = row.contactName ? foldVietnamese(row.contactName) : null
        }
        if (input.phone) {
          const customerId = this.upsertCustomer(tx, row.contactName ?? undefined, input.phone)
          if (customerId !== row.customerId) notes.push("đổi SĐT")
          row.customerId = customerId
        }
        if (input.partySize !== undefined && input.partySize !== row.partySize) {
          notes.push(`${row.partySize} → ${input.partySize} khách`)
          row.partySize = input.partySize
          row.guestMix = null
        }
        // Vắng mặt = giữ tệp đang lưu, trừ khi số khách vừa đổi ở trên.
        if (input.guestMix !== undefined) row.guestMix = input.guestMix
        if (input.sourceCode)
          row.sourceId = [...this.db.sources.values()].find((s) => s.code === input.sourceCode)?.id ?? row.sourceId
        // Mock-only booking form metadata follows the effective source.
        if (this.db.sources.get(row.sourceId)?.code !== "SOCIAL") row.socialPlatform = null
        else if (input.socialPlatform !== undefined) row.socialPlatform = input.socialPlatform
        const wasShareholder = (row.iconKeys ?? []).includes("shareholder")
        if (input.iconKeys !== undefined) row.iconKeys = [...input.iconKeys]
        const effectiveSource = (this.db.sources.get(row.sourceId)?.code ?? "OTHER") as BookingSourceCode
        row.referrers = this.resolveReferrers(effectiveSource, input.referrerIds, r.referrers ?? [])
        if (effectiveSource === "SHAREHOLDER" && !(row.iconKeys ?? []).includes("star")) {
          row.iconKeys = ["star", ...(row.iconKeys ?? [])]
        }
        // Chỉ khi vừa chọn 💎: sửa booking cũ không đưa người đã bỏ trở lại danh sách.
        if (!wasShareholder) this.markShareholder(tx, row.customerId, row.iconKeys)
        if (input.honorific !== undefined) row.honorific = input.honorific
        if (input.note !== undefined) row.note = input.note?.trim() || null
        if (input.classification !== undefined) row.customerClassification = input.classification
        if (input.guestType !== undefined) row.guestType = input.guestType
        else if (input.classification !== undefined)
          row.guestType =
            input.classification === "RETURNING" ? "REGULAR" : input.classification === "NEW" ? "NEW" : null
        if (input.isBirthday !== undefined) row.isBirthday = input.isBirthday
        if (input.expectedAt && input.expectedAt.getTime() !== row.expectedAt.getTime()) {
          this.assertBookingSlot(input.expectedAt)
          if (!isWithinBookingReceptionWindow(fmtTime(input.expectedAt))) {
            throw new ApiError(400, "EXPECTED_AT_OUTSIDE_BOOKING_WINDOW", BOOKING_WINDOW_MESSAGE)
          }
          const newBd = businessDateOf(input.expectedAt)
          notes.push(`giờ ${fmtTime(row.expectedAt)} → ${fmtTime(input.expectedAt)}`)
          const hold = activeReservationHold(this.db, r.id)
          if (hold && newBd !== row.businessDate) {
            this.releaseHoldInternal(tx, hold, "STAFF_REASSIGNED", "MOVED", "Đổi ngày")
            notes.push("đã nhả bàn cũ (khác ngày)")
          } else if (hold) {
            const h = tx.edit("holds", hold.id)
            h.startsAt = input.expectedAt
          }
          row.expectedAt = input.expectedAt
          row.businessDate = newBd
        }
        row.updatedByUserId = this.session.id
        row.updatedAt = this.now
        return {
          entityId: r.id,
          summary: `Sửa booking ${row.contactName ?? ""}${notes.length ? ` · ${notes.join(", ")}` : ""}`,
        }
      })
    })
  }

  /** Lượt khách và booking liên kết của một bàn, đã kiểm phiên bản. */
  private linkedEntry({ kind, id, version }: EntryRef) {
    let visit: VisitRow | null = null
    let reservation: MockReservation | null = null
    if (kind === "visit") {
      visit = this.visit(id)
      this.checkVersion("visits", visit, version, "Lượt khách")
      reservation = [...this.db.reservations.values()].find((r) => r.visitId === id) ?? null
    } else {
      reservation = this.res(id)
      this.checkVersion("reservations", reservation, version, "Booking")
      if (reservation.visitId !== null) visit = this.visit(reservation.visitId)
    }
    if (!visit && reservation!.status !== "BOOKED")
      throw new ApiError(409, "BOOKING_NOT_EDITABLE", "Booking không còn ở trạng thái Đã đặt. Vui lòng tải lại.")
    return { visit, reservation }
  }

  async updateGuests(input: UpdateGuestsInput) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.update")
      if (!Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 500)
        this.fail("Số khách phải từ 1 đến 500.")
      this.assertGuestMix(input.guestMix, input.partySize)
      const { visit, reservation } = this.linkedEntry(input)
      if (visit?.endedAt)
        throw new ApiError(409, "VISIT_ALREADY_CLOSED", "Bàn này đã trả nên không sửa số khách được nữa.")
      this.requireGuestMix(input.guestMix, (visit ?? reservation)!.guestMix ?? null)
      const before = visit?.guestCount ?? reservation!.partySize
      return this.commit(
        {
          action: input.kind === "visit" ? "VISIT_GUESTS_UPDATED" : "RESERVATION_GUESTS_UPDATED",
          entityType: input.kind,
          undoable: false,
        },
        (tx) => {
          if (visit) {
            const row = tx.edit("visits", visit.id)
            row.guestCount = input.partySize
            row.guestMix = input.guestMix ?? null
          }
          if (reservation) {
            const row = tx.edit("reservations", reservation.id)
            row.partySize = input.partySize
            row.guestMix = input.guestMix ?? null
          }
          return { entityId: input.id, summary: `Sửa số khách · ${before} → ${input.partySize} khách` }
        },
      )
    })
  }

  async linkCustomer(input: LinkCustomerInput) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.update")
      this.require("customer.directory.lookup")
      const { visit, reservation } = this.linkedEntry(input)
      if (visit?.endReason === "ENTRY_ERROR")
        throw new ApiError(409, "ENTRY_NOT_LINKABLE", "Lượt này đã khai là nhập nhầm nên không gắn khách.")
      const currentId = visit ? visit.customerId : reservation!.customerId
      const current = currentId === null ? null : (this.db.customers.get(currentId) ?? null)
      const typedName = visit?.contactName ?? reservation?.contactName ?? undefined
      return this.commit<{ customer: LinkedCustomerView | null; version: number }>(
        {
          action: input.kind === "visit" ? "VISIT_CUSTOMER_LINKED" : "RESERVATION_CUSTOMER_LINKED",
          entityType: input.kind,
          undoable: false,
        },
        (tx) => {
          let customerId: number | null = null
          if (input.phone !== undefined) {
            const digits = normalizePhone(input.phone)
            const e164 = digits.startsWith("0") ? `+84${digits.slice(1)}` : digits
            const owned = [...this.db.customers.values()].some((c) => c.phoneE164 === e164 && c.status === "ACTIVE")
            // Đang gắn hồ sơ chỉ có tên mà số chưa của ai: đây là số của chính khách đó.
            const ownNumber = current?.status === "ACTIVE" && !current.phoneE164 && !owned && !input.confirmTransfer
            customerId = this.upsertCustomer(
              tx,
              input.name?.trim() || typedName,
              input.phone,
              ownNumber ? current.id : undefined,
            )
          } else if (input.customerId !== null) customerId = this.activeCustomer(input.customerId).id
          if (currentId !== null && customerId !== null && customerId !== currentId && !input.confirmTransfer)
            throw new ApiError(
              409,
              "CUSTOMER_TRANSFER_CONFIRM_REQUIRED",
              "Lượt này đang gắn với một khách khác. Hãy xác nhận trước khi chuyển.",
              { customerId },
            )
          const keepName = (name: string | null) =>
            name ?? (customerId === null ? (current?.displayName ?? null) : null)
          if (visit) {
            const row = tx.edit("visits", visit.id)
            row.customerId = customerId
            row.contactName = keepName(row.contactName)
          }
          for (const entry of this.db.waitlist.values()) {
            const linked =
              (reservation !== null && entry.reservationId === reservation.id) ||
              (visit !== null && entry.visitId === visit.id)
            if (linked && entry.kind === "WALK_IN") tx.edit("waitlist", entry.id).customerId = customerId
          }
          if (reservation) {
            const row = tx.edit("reservations", reservation.id)
            row.customerId = customerId
            row.contactName = keepName(row.contactName)
            row.contactNameSearch = row.contactName ? foldVietnamese(row.contactName) : null
            if (customerId !== null && row.customerClassification === "UNCLASSIFIED") {
              row.customerClassification = this.classificationOf(customerId, visit?.id ?? null)
              row.guestType = row.customerClassification === "RETURNING" ? "REGULAR" : "NEW"
            }
            this.markShareholder(tx, customerId, row.iconKeys)
          }
          const linked = customerId === null ? null : this.db.customers.get(customerId)!
          return {
            entityId: input.id,
            summary: linked ? "Đã gắn khách" : "Đã bỏ gắn khách",
            extra: {
              version: input.version + 1,
              customer: linked && { id: linked.id, name: linked.displayName, phoneLast3: linked.phoneLast3 },
            },
          }
        },
      )
    })
  }

  async listUnlinkedEntries({ date, name }: { date?: BusinessDate | null; name?: string }): Promise<UnlinkedEntry[]> {
    await this.latency("q")
    this.require("customer.directory.lookup")
    const q = foldVietnamese(name?.trim() ?? "")
    if (!date && q.length < 2) throw new ApiError(422, "VALIDATION_FAILED", "Cần chọn ngày hoặc nhập tên từ 2 ký tự.")
    const matches = (row: { customerId: number | null; businessDate: BusinessDate; contactName: string | null }) =>
      row.customerId === null &&
      (!date || row.businessDate === date) &&
      (!q || foldVietnamese(row.contactName ?? "").includes(q))
    const codes = (ids: number[]) => ids.map((id) => this.db.tables.get(id)?.code ?? `#${id}`)
    const entries: UnlinkedEntry[] = [
      ...[...this.db.visits.values()]
        .filter((v) => matches(v) && v.endReason !== "ENTRY_ERROR")
        .map((v) => ({
          kind: "visit" as const,
          id: v.id,
          version: v.version,
          guestName: v.contactName,
          partySize: v.guestCount,
          guestMix: v.guestMix ?? null,
          businessDate: v.businessDate,
          at: v.startedAt,
          status: v.endedAt ? ("CLOSED" as const) : ("SEATED" as const),
          tableCodes: this.isSocialVisit(v) ? ["Social"] : codes(visitTableIds(this.db, v.id)),
        })),
      ...[...this.db.reservations.values()]
        .filter((r) => matches(r) && r.status === "BOOKED")
        .map((r) => {
          const hold = activeReservationHold(this.db, r.id)
          return {
            kind: "reservation" as const,
            id: r.id,
            version: r.version,
            guestName: r.contactName,
            partySize: r.partySize,
            guestMix: r.guestMix ?? null,
            businessDate: r.businessDate,
            at: r.expectedAt,
            status: "BOOKED" as const,
            tableCodes: hold ? codes(holdTableIds(this.db, hold.id)) : [],
          }
        }),
    ]
    return entries.sort(
      (a, b) => Number(b.guestName !== null) - Number(a.guestName !== null) || b.at.getTime() - a.at.getTime(),
    )
  }

  async assignTables(reservationId: number, version: number, tableIds: number[], overrideReason?: string) {
    return this.runSerializedMutation("m", () => {
      this.require("table.assign")
      const r = this.res(reservationId)
      tableIds = this.expandLayoutTables(tableIds, r.businessDate)
      this.checkVersion("reservations", r, version, "Booking")
      if (r.status !== "BOOKED") this.fail("Chỉ phân bàn cho booking Đã đặt.", "INVALID_STATE")
      if (tableIds.length) this.maybeTriggerConflict(tableIds[0], r.businessDate, r.expectedAt)
      return this.commit({ action: "TABLE_ASSIGNED", entityType: "reservation", undoable: true }, (tx) => {
        const hold = activeReservationHold(this.db, r.id)
        this.assertBookingTables(tableIds, r.partySize, false, true, r.businessDate)
        this.assertClaimable(tableIds, {
          bd: r.businessDate,
          at: r.expectedAt,
          partySize: r.partySize,
          ignore: (a) => !!hold && a.holdId === hold.id,
          overrideReason,
          sessionNo: r.sessionNo ?? 1,
        })
        this.assertSessionTimeFree(tableIds, r.businessDate, r.expectedAt, r.id)
        if (hold) {
          const old = activeAllocations(this.db).filter((a) => a.holdId === hold.id)
          old.forEach((a) => this.release(tx, a, "MOVED"))
          this.dissolveOrphanGroups(
            tx,
            old.map((a) => a.groupId),
          )
          const groupId =
            tableIds.length > 1
              ? (this.layoutGroupFor(tableIds, r.businessDate) ?? this.newGroup(tx, r.businessDate))
              : null
          tableIds.forEach((tableId) =>
            this.newAllocation(tx, {
              tableId,
              kind: "HOLD",
              holdId: hold.id,
              groupId,
              startsAt: this.now,
              bd: r.businessDate,
              holdStart: r.expectedAt,
              sessionNo: r.sessionNo ?? 1,
            }),
          )
        } else {
          this.createHoldForReservation(tx, r, tableIds)
        }
        const entry = activeEntryForReservation(this.db, r.id)
        if (entry && entry.status !== "HOLD_ACTIVE") {
          const e = tx.edit("waitlist", entry.id)
          e.status = "CANCELLED"
          e.closedAt = this.now
          e.closedByUserId = this.session.id
          e.closeReasonCode = "OTHER"
          e.closeReasonNote = "Đã phân bàn trực tiếp"
          e.claimedByUserId = null
          e.claimedAt = null
          e.claimExpiresAt = null
        }
        const row = tx.edit("reservations", r.id)
        row.updatedByUserId = this.session.id
        row.updatedAt = this.now
        return { entityId: r.id, summary: `Phân bàn ${this.codes(tableIds)} cho booking ${fmtTime(r.expectedAt)}` }
      })
    })
  }

  /** Rule 11/12/2026: hai booking đã đặt đổi bàn cho nhau (giống POST /bookings/swap-tables). */
  async swapReservationTables(first: { id: number; version: number }, second: { id: number; version: number }) {
    return this.runSerializedMutation("m", () => {
      this.require("table.assign")
      if (first.id === second.id) this.fail("Chọn hai booking khác nhau để đổi bàn.", "VALIDATION_FAILED")
      const a = this.res(first.id)
      const b = this.res(second.id)
      this.checkVersion("reservations", a, first.version, "Booking")
      this.checkVersion("reservations", b, second.version, "Booking")
      if (a.status !== "BOOKED" || b.status !== "BOOKED")
        this.fail("Chỉ đặt bàn đang chờ mới được đổi bàn.", "INVALID_STATE")
      if (a.businessDate !== b.businessDate) this.fail("Chỉ đổi bàn giữa hai đặt bàn cùng ngày.", "VALIDATION_FAILED")
      const holdA = activeReservationHold(this.db, a.id)
      const holdB = activeReservationHold(this.db, b.id)
      const oldA = holdA ? activeAllocations(this.db).filter((x) => x.holdId === holdA.id) : []
      const oldB = holdB ? activeAllocations(this.db).filter((x) => x.holdId === holdB.id) : []
      if (!holdA || !holdB || !oldA.length || !oldB.length)
        this.fail("Cả hai đặt bàn phải đang giữ bàn mới đổi được.", "INVALID_STATE")
      const idsA = oldA.map((x) => x.tableId).sort((l, r) => l - r)
      const idsB = oldB.map((x) => x.tableId).sort((l, r) => l - r)
      return this.commit({ action: "TABLES_SWAPPED", entityType: "reservation", undoable: false }, (tx) => {
        ;[...oldA, ...oldB].forEach((x) => this.release(tx, x, "MOVED"))
        this.dissolveOrphanGroups(
          tx,
          [...oldA, ...oldB].map((x) => x.groupId),
        )
        const place = (r: typeof a, holdId: number, tableIds: number[]) => {
          const groupId =
            tableIds.length > 1
              ? (this.layoutGroupFor(tableIds, r.businessDate) ?? this.newGroup(tx, r.businessDate))
              : null
          tableIds.forEach((tableId) =>
            this.newAllocation(tx, {
              tableId,
              kind: "HOLD",
              holdId,
              groupId,
              startsAt: this.now,
              bd: r.businessDate,
              holdStart: r.expectedAt,
              sessionNo: r.sessionNo ?? 1,
            }),
          )
          const row = tx.edit("reservations", r.id)
          row.updatedByUserId = this.session.id
          row.updatedAt = this.now
        }
        place(a, holdA!.id, idsB)
        place(b, holdB!.id, idsA)
        return { entityId: a.id, summary: `Đổi chỗ ${this.codes(idsA)} ↔ ${this.codes(idsB)}` }
      })
    })
  }

  /**
   * 13/12/2026: khách đang ngồi đổi chỗ với booking hoặc khách khác (giống POST /bookings/swap-seated).
   * Bản mô phỏng không tính cảnh báo chỉ định / sát giờ: máy chủ thật mới hỏi xác nhận.
   */
  async swapSeatedTables(first: SeatedSwapSide, second: SeatedSwapSide) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.move")
      if (first.kind === "RESERVATION" || second.kind === "RESERVATION") this.require("table.assign")
      if (first.kind === second.kind && first.id === second.id)
        this.fail("Chọn hai bàn khác nhau để đổi chỗ.", "VALIDATION_FAILED")
      if (first.kind === "RESERVATION" && second.kind === "RESERVATION")
        this.fail("Hai booking đổi chỗ qua swapReservationTables.", "VALIDATION_FAILED")
      const side = (s: SeatedSwapSide) => {
        const claim = s.kind === "VISIT" ? { visitId: s.id } : { reservationId: s.id }
        const { allocs, entity, at } = this.claimAllocations(claim)
        const current = (this.db[entity.col] as Map<number, { id: number; version: number; status?: string }>).get(
          entity.id,
        )!
        this.checkVersion(entity.col, current, s.version, s.kind === "VISIT" ? "Lượt khách" : "Booking")
        if (s.kind === "RESERVATION" && current.status !== "BOOKED")
          this.fail("Chỉ đặt bàn đang chờ mới được đổi bàn.", "INVALID_STATE")
        if (!allocs.length) this.fail("Cả hai bên phải đang có bàn mới đổi chỗ được.", "INVALID_STATE")
        return { s, entity, allocs, at, ids: allocs.map((x) => x.tableId).sort((l, r) => l - r) }
      }
      const a = side(first)
      const b = side(second)
      if (a.allocs[0].businessDate !== b.allocs[0].businessDate)
        this.fail("Chỉ đổi chỗ giữa hai bên cùng ngày.", "VALIDATION_FAILED")
      return this.commit({ action: "TABLES_SWAPPED", entityType: "visit", undoable: false }, (tx) => {
        ;[...a.allocs, ...b.allocs].forEach((x) => this.release(tx, x, "MOVED"))
        // Cụm đi theo bàn: bên này nhận nguyên mã cụm của bên kia.
        const place = (from: typeof a, to: typeof a) => {
          const template = from.allocs[0]
          to.allocs.forEach((target) =>
            this.newAllocation(tx, {
              tableId: target.tableId,
              kind: template.kind,
              holdId: template.holdId,
              visitId: template.visitId,
              groupId: target.groupId ?? null,
              startsAt: this.now,
              bd: template.businessDate,
              holdStart: from.at,
              sessionNo: template.sessionNo ?? 1,
            }),
          )
          tx.edit(from.entity.col, from.entity.id)
        }
        place(a, b)
        place(b, a)
        return { entityId: first.id, summary: `Đổi chỗ ${this.codes(a.ids)} ↔ ${this.codes(b.ids)}` }
      })
    })
  }

  async cancelReservation(id: number, version: number, reason: ReservationCloseReason, note?: string) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.cancel")
      const r = this.res(id)
      this.checkVersion("reservations", r, version, "Booking")
      if (r.status !== "BOOKED") this.fail("Booking không còn ở trạng thái Đã đặt.", "INVALID_STATE")
      if (reason === "NO_SHOW_CONFIRMED") this.fail("Dùng thao tác Xác nhận không tới.")
      if (reason === "OTHER" && !note?.trim()) this.fail("Ghi rõ lý do khác.")
      if (note && noteHasPhoneNumber(note)) this.fail(NOTE_PHONE_ERROR)
      return this.commit(
        {
          action: "RESERVATION_CANCELLED",
          entityType: "reservation",
          undoable: true,
          reasonCode: reason,
          reasonNote: note,
        },
        (tx) => {
          const tables = this.closeReservationClaims(tx, r, "RESERVATION_CANCELLED", "RESERVATION_CANCELLED")
          const row = tx.edit("reservations", r.id)
          row.status = "CANCELLED"
          row.closedAt = this.now
          row.closedByUserId = this.session.id
          row.closeReasonCode = reason
          row.closeReasonNote = note?.trim() || null
          return {
            entityId: r.id,
            summary: `Hủy booking ${fmtTime(r.expectedAt)}${tables.length ? ` · nhả ${this.codes(tables)}` : ""}`,
          }
        },
      )
    })
  }

  private closeReservationClaims(
    tx: Tx,
    r: ReservationRow,
    holdReason: HoldReleaseReason,
    allocReason: AllocationReleaseReason,
  ): number[] {
    const tables: number[] = []
    const hold = activeReservationHold(this.db, r.id)
    if (hold) {
      tables.push(...holdTableIds(this.db, hold.id))
      this.releaseHoldInternal(tx, hold, holdReason, allocReason)
    }
    const entry = activeEntryForReservation(this.db, r.id)
    if (entry) {
      const offer = activeHoldForEntry(this.db, entry.id)
      if (offer) {
        tables.push(...holdTableIds(this.db, offer.id))
        this.releaseHoldInternal(tx, offer, "RESERVATION_CANCELLED", allocReason)
      }
      const e = tx.edit("waitlist", entry.id)
      e.status = "CANCELLED"
      e.closedAt = this.now
      e.closedByUserId = this.session.id
      e.closeReasonCode = "RESERVATION_CANCELLED"
      e.claimedByUserId = null
      e.claimedAt = null
      e.claimExpiresAt = null
    }
    return tables
  }

  async markNoShow(id: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.mark_no_show")
      const r = this.res(id)
      this.checkVersion("reservations", r, version, "Booking")
      if (r.status !== "BOOKED") this.fail("Booking không còn ở trạng thái Đã đặt.", "INVALID_STATE")
      const { minutesLate } = reservationWarning(this.venue, r, this.now)
      if (minutesLate < this.venue.noShowWarningMinutes) {
        this.fail(
          `Chỉ xác nhận không tới sau ${this.venue.noShowWarningMinutes} phút (hiện trễ ${minutesLate}'). Trước mốc này, nếu khách báo hủy hãy dùng Hủy booking.`,
          "INVALID_STATE",
        )
      }
      return this.commit(
        { action: "RESERVATION_NO_SHOW", entityType: "reservation", undoable: true, reasonCode: "NO_SHOW_CONFIRMED" },
        (tx) => {
          const tables = this.closeReservationClaims(tx, r, "CUSTOMER_NO_SHOW", "NO_SHOW")
          const row = tx.edit("reservations", r.id)
          row.status = "NO_SHOW"
          row.closedAt = this.now
          row.closedByUserId = this.session.id
          row.closeReasonCode = "NO_SHOW_CONFIRMED"
          return {
            entityId: r.id,
            summary: `Xác nhận không tới · booking ${fmtTime(r.expectedAt)}${tables.length ? ` · nhả ${this.codes(tables)}` : ""}`,
          }
        },
      )
    })
  }

  async confirmLate(id: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("reservation.update")
      const r = this.res(id)
      if (r.status !== "BOOKED" || r.visitId) this.fail("Booking không còn ở trạng thái chờ khách.", "INVALID_STATE")
      if (r.businessDate !== businessDateOf(this.now)) this.fail("Booking không thuộc ca hiện tại.", "INVALID_STATE")
      if (!activeReservationHold(this.db, r.id)) this.fail("Booking không còn giữ bàn hợp lệ.", "INVALID_STATE")
      if (r.lateConfirmedAt) {
        if (version !== r.version - 1) this.checkVersion("reservations", r, version, "Booking")
        return { operationId: null, changeSeq: null, undoable: false, summary: "Khách đã được ghi nhận tới muộn." }
      }
      this.checkVersion("reservations", r, version, "Booking")
      const elapsed = this.now.getTime() - r.expectedAt.getTime()
      if (elapsed < 0) this.fail("Chỉ xác nhận tới muộn sau giờ hẹn.", "INVALID_STATE")
      if (elapsed >= this.venue.noShowWarningMinutes * 60_000)
        this.fail("Cách xử lý sau ngưỡng không tới đang chờ phê duyệt.", "INVALID_STATE")
      return this.commit(
        {
          action: "RESERVATION_LATE_CONFIRMED",
          entityType: "reservation",
          undoable: false,
          reasonCode: "CUSTOMER_CONFIRMED_LATE",
        },
        (tx) => {
          const row = tx.edit("reservations", r.id)
          row.lateConfirmedAt = this.now
          row.lateConfirmedByUserId = this.session.id
          row.updatedByUserId = this.session.id
          row.updatedAt = this.now
          return { entityId: r.id, summary: `Đã ghi nhận ${r.contactName ?? "khách"} sẽ tới muộn` }
        },
      )
    })
  }

  /**
   * Số điện thoại của người đang được gọi.
   *
   * Khách chờ và lượt ghé đều chỉ giữ customerId, y như server; một đơn chờ
   * gắn booking hoặc một lượt ghé check-in từ booking thì lấy số của booking
   * trước, giống thứ tự COALESCE bên contact-call.repository.ts.
   */
  private callPhone(target: CallTarget): string | null {
    const ofCustomer = (customerId: number | null | undefined) =>
      customerId ? (this.db.customers.get(customerId)?.phoneE164 ?? null) : null
    if (target.kind === "booking") return ofCustomer(this.res(target.id).customerId)
    if (target.kind === "waitlist") {
      const entry = this.entry(target.id)
      const viaBooking = entry.reservationId ? ofCustomer(this.res(entry.reservationId).customerId) : null
      return viaBooking ?? ofCustomer(entry.customerId)
    }
    const visit = this.visit(target.id)
    const booking = [...this.db.reservations.values()].find((r) => r.visitId === visit.id)
    return (booking ? ofCustomer(booking.customerId) : null) ?? ofCustomer(visit.customerId)
  }

  async startCall(target: CallTarget) {
    return this.runSerializedMutation("q", () => {
      this.require("booking.phone.call")
      const phone = this.callPhone(target)
      if (!phone) this.fail("Khách này chưa có số điện thoại hợp lệ.", "VALIDATION_FAILED")
      const callId = Date.now()
      const initiatedAt = new Date(this.now)
      // Mock keeps the log in memory so the history panel has something real to
      // show; the server writes it to booking_call_logs.
      this.callLog.push({
        callId,
        targetKey: callTargetKey(target),
        initiatedAt,
        initiatedBy: this.session.displayName,
        outcome: null,
        outcomeAt: null,
        outcomeBy: null,
      })
      return { callId, initiatedAt, telUri: `tel:${phone}` }
    })
  }

  async listCalls(target: CallTarget) {
    await this.latency("q")
    this.require("booking.phone.call")
    const key = callTargetKey(target)
    return this.callLog
      .filter((c) => c.targetKey === key)
      .slice()
      .sort((a, b) => b.initiatedAt.getTime() - a.initiatedAt.getTime())
      .map((c) => ({
        callId: c.callId,
        initiatedAt: c.initiatedAt,
        initiatedBy: c.initiatedBy,
        outcome: c.outcome,
        outcomeAt: c.outcomeAt,
        outcomeBy: c.outcomeBy,
      }))
  }

  async recordCallOutcome(target: CallTarget, _callId: number, outcome: CallOutcome, bookingVersion?: number) {
    if (outcome === "LATE_CONFIRMED") {
      if (target.kind !== "booking") this.fail("Kết quả cuộc gọi không hợp lệ.", "VALIDATION_FAILED")
      if (this.syncTransport) this.pullSharedState(false)
      const reservation = this.res(target.id)
      if (reservation.lateConfirmedAt && bookingVersion === reservation.version) {
        return { operationId: null, changeSeq: null, undoable: false, summary: "Khách đã được ghi nhận tới muộn." }
      }
      return this.confirmLate(target.id, bookingVersion ?? 0)
    }
    return this.runSerializedMutation("q", () => {
      this.require("booking.phone.call")
      const key = callTargetKey(target)
      const entry = this.callLog.find((c) => c.callId === _callId && c.targetKey === key)
      if (entry && entry.outcome === null) {
        entry.outcome = outcome
        entry.outcomeAt = new Date(this.now)
        entry.outcomeBy = this.session.displayName
      }
      return { operationId: null, changeSeq: null, undoable: false, summary: "Đã ghi kết quả cuộc gọi." }
    })
  }

  async checkIn(input: CheckInInput) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.checkin")
      const r = this.res(input.reservationId)
      this.checkVersion("reservations", r, input.version, "Booking")
      if (r.status !== "BOOKED") this.fail("Booking không còn ở trạng thái Đã đặt.", "INVALID_STATE")
      if (!Number.isInteger(input.guestCount) || input.guestCount < 1 || input.guestCount > 500)
        this.fail("Số khách phải từ 1 đến 500.")
      this.assertGuestMix(input.guestMix, input.guestCount)
      const bd = businessDateOf(this.now)
      if (r.businessDate !== bd)
        this.fail(`Booking thuộc ngày ${r.businessDate}, không phải ca hiện tại.`, "INVALID_STATE")
      const entry = activeEntryForReservation(this.db, r.id)
      const hold = activeReservationHold(this.db, r.id) ?? (entry ? activeHoldForEntry(this.db, entry.id) : null)
      const holdTables = hold ? holdTableIds(this.db, hold.id) : []
      const target = this.expandLayoutTables(input.tableIds?.length ? input.tableIds : holdTables)
      if (!target.length) this.fail("Booking chưa có bàn. Chọn bàn để check-in.")
      const sameTables = target.length === holdTables.length && target.every((t) => holdTables.includes(t))
      if (!sameTables)
        this.maybeTriggerConflict(
          target.find((t) => !holdTables.includes(t))!,
          bd,
          this.now,
        )
      return this.commit({ action: "CHECKED_IN", entityType: "reservation", undoable: true }, (tx) => {
        this.assertClaimable(target, {
          bd,
          at: this.now,
          ignore: (a) => !!hold && a.holdId === hold.id,
          overrideReason: input.overrideReason,
          // Check-in phiên này không bị chỗ giữ của phiên khác trên cùng bàn chặn.
          sessionNo: r.sessionNo ?? 1,
        })
        // Số vừa sửa ở hộp xác nhận ghi vào booking trong cùng lệnh, lượt khách chép lại từ booking.
        const row = tx.edit("reservations", r.id)
        if (input.guestCount !== row.partySize) row.guestMix = null
        row.partySize = input.guestCount
        if (input.guestMix !== undefined) row.guestMix = input.guestMix
        const v = tx.insert("visits", {
          organizationId: ORG_ID,
          venueId: VENUE_ID,
          origin: entry ? "WAITLIST" : "RESERVATION",
          customerId: r.customerId,
          contactName: r.contactName,
          guestCount: row.partySize,
          guestMix: row.guestMix ?? null,
          startedAt: this.now,
          businessDate: bd,
          endedAt: null,
          endedByUserId: null,
          endReason: null,
          mergedIntoVisitId: null,
          paidMarkedAt: null,
          paidMarkedByUserId: null,
          note: r.note,
          createdByUserId: this.session.id,
          createdAt: this.now,
        })
        this.convertHold(tx, hold, v.id, target, sameTables, bd, r.sessionNo ?? 1)
        row.status = "CHECKED_IN"
        row.visitId = v.id
        row.checkedInAt = this.now
        row.checkedInByUserId = this.session.id
        if (entry) this.closeEntrySeated(tx, entry.id, v.id)
        return { entityId: r.id, summary: `Check-in ${this.codes(target)} · ${input.guestCount} khách` }
      })
    })
  }

  /** HOLD -> USAGE on check-in / seating (T-06). Keeps the group when tables are unchanged. */
  private convertHold(
    tx: Tx,
    hold: TableHoldRow | null,
    visitId: number,
    target: number[],
    sameTables: boolean,
    bd: BusinessDate,
    /** Phiên của khách đang ngồi xuống; khách vãng lai luôn phiên 1. */
    sessionNo: SessionNo = 1,
  ) {
    let groupId: number | null = null
    if (hold) {
      const allocs = activeAllocations(this.db).filter((a) => a.holdId === hold.id)
      if (sameTables) groupId = allocs.find((a) => a.groupId)?.groupId ?? null
      allocs.forEach((a) => this.release(tx, a, "CONVERTED_TO_USAGE"))
      if (!sameTables)
        this.dissolveOrphanGroups(
          tx,
          allocs.map((a) => a.groupId),
        )
      const h = tx.edit("holds", hold.id)
      h.status = "CONVERTED"
      h.convertedAt = this.now
      h.convertedVisitId = visitId
    }
    if (!groupId && target.length > 1) groupId = this.layoutGroupFor(target, bd) ?? this.newGroup(tx, bd)
    target.forEach((tableId) =>
      this.newAllocation(tx, { tableId, kind: "USAGE", visitId, groupId, startsAt: this.now, bd, sessionNo }),
    )
  }

  private closeEntrySeated(tx: Tx, entryId: number, visitId: number) {
    const e = tx.edit("waitlist", entryId)
    e.status = "SEATED"
    e.visitId = visitId
    e.closedAt = this.now
    e.closedByUserId = this.session.id
    e.claimedByUserId = null
    e.claimedAt = null
    e.claimExpiresAt = null
  }

  /* ================= floor ================= */

  async seatWalkIn(input: WalkInInput) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.walkin")
      input = { ...input, tableIds: this.expandLayoutTables(input.tableIds) }
      if (!Number.isInteger(input.guestCount) || input.guestCount < 1 || input.guestCount > 500)
        this.fail("Số khách phải từ 1 đến 500.")
      this.assertGuestMix(input.guestMix, input.guestCount)
      this.requireGuestMix(input.guestMix)
      if (input.contactName && noteHasPhoneNumber(input.contactName)) this.fail("Không nhập số điện thoại vào ô tên.")
      const bd = businessDateOf(this.now)
      if (input.tableIds.length) this.maybeTriggerConflict(input.tableIds[0], bd, this.now)
      return this.commit<{ visitId: number }>(
        { action: "WALKIN_SEATED", entityType: "visit", undoable: true },
        (tx) => {
          const walkInSession = this.pickWalkInSession(input.tableIds, bd)
          if (walkInSession === null) {
            // Để assertClaimable nói rõ bàn nào vướng gì; chỉ khi nó không chặn mới là "hết phiên".
            this.assertClaimable(input.tableIds, {
              bd,
              at: this.now,
              partySize: input.guestCount,
              overrideReason: input.overrideReason,
            })
            throw new ApiError(
              409,
              "TABLE_CONFLICT",
              `Bàn đã có khách đặt cả ${MAX_SESSION_NO} phiên của ngày làm việc này.`,
            )
          }
          this.assertClaimable(input.tableIds, {
            bd,
            at: this.now,
            partySize: input.guestCount,
            overrideReason: input.overrideReason,
            sessionNo: walkInSession,
          })
          const customerId = this.upsertCustomer(tx, input.contactName, input.phone, input.customerId)
          const v = tx.insert("visits", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            origin: "WALK_IN",
            customerId,
            contactName: customerId === null ? input.contactName?.trim() || null : null,
            guestCount: input.guestCount,
            guestMix: input.guestMix ?? null,
            startedAt: this.now,
            businessDate: bd,
            endedAt: null,
            endedByUserId: null,
            endReason: null,
            mergedIntoVisitId: null,
            paidMarkedAt: null,
            paidMarkedByUserId: null,
            note: null,
            createdByUserId: this.session.id,
            createdAt: this.now,
          })
          const groupId =
            input.tableIds.length > 1 ? (this.layoutGroupFor(input.tableIds, bd) ?? this.newGroup(tx, bd)) : null
          input.tableIds.forEach((tableId) =>
            this.newAllocation(tx, {
              tableId,
              kind: "USAGE",
              visitId: v.id,
              groupId,
              startsAt: this.now,
              bd,
              sessionNo: walkInSession,
            }),
          )
          const sym = groupId ? symbolByNo(this.db.groups.get(groupId)?.symbolNo)?.name : null
          return {
            entityId: v.id,
            summary: `Walk-in ${this.codes(input.tableIds)} · ${input.guestCount} khách${sym ? ` · ký hiệu ${sym}` : ""}`,
            extra: { visitId: v.id },
          }
        },
      )
    })
  }

  private claimAllocations(claim: MoveInput["claim"]): {
    allocs: MockAllocation[]
    entity: { col: CollectionName; id: number }
    at: Date
    party: number
  } {
    if (claim.visitId) {
      const v = this.visit(claim.visitId)
      if (v.endedAt) this.fail("Lượt ghé đã kết thúc.", "INVALID_STATE")
      return {
        allocs: activeAllocations(this.db).filter((a) => a.visitId === v.id && a.kind === "USAGE"),
        entity: { col: "visits", id: v.id },
        at: this.now,
        party: v.guestCount,
      }
    }
    if (claim.reservationId) {
      const r = this.res(claim.reservationId)
      const hold = activeReservationHold(this.db, r.id)
      if (!hold) this.fail("Booking chưa có bàn.", "INVALID_STATE")
      return {
        allocs: activeAllocations(this.db).filter((a) => a.holdId === hold.id),
        entity: { col: "reservations", id: r.id },
        at: r.expectedAt,
        party: r.partySize,
      }
    }
    if (claim.waitlistEntryId) {
      const e = this.entry(claim.waitlistEntryId)
      const hold = activeHoldForEntry(this.db, e.id)
      if (!hold) this.fail("Mục chờ không giữ bàn.", "INVALID_STATE")
      return {
        allocs: activeAllocations(this.db).filter((a) => a.holdId === hold.id),
        entity: { col: "holds", id: hold.id },
        at: this.now,
        party: e.partySize ?? 1,
      }
    }
    return this.fail("Thiếu đối tượng cần đổi bàn.")
  }

  /**
   * Module Phục vụ 1 — đổi / ghép bàn từ màn `/phucvu`.
   *
   * Chuyển về đúng hai hàm đã có, nên luật nghiệp vụ của mock chỉ tồn tại ở
   * một chỗ. `tableIds` là bộ bàn cuối cùng (giống hợp đồng HTTP), nên chế độ
   * MERGE tự suy ra phần thêm vào thay vì để màn hình gửi hai nghĩa khác nhau.
   */
  async updateWaiterVisitTables(input: WaiterVisitTablesInput) {
    return this.runSerializedMutation("m", () => {
      const claim = { visitId: input.visitId, version: input.version }
      const confirmations =
        input.capacityOverrideConfirmed === undefined
          ? {}
          : { capacityOverrideConfirmed: input.capacityOverrideConfirmed }
      if (input.mode === "MOVE") {
        return this.moveClaimSynced({ claim, tableIds: [...input.tableIds], ...confirmations })
      }
      const current = new Set(
        [...this.db.allocations.values()]
          .filter((allocation) => allocation.visitId === input.visitId && !allocation.releasedAt)
          .map((allocation) => allocation.tableId),
      )
      const addTableIds = input.tableIds.filter((id) => !current.has(id))
      if (!addTableIds.length) this.fail("Cần chọn ít nhất một bàn để ghép.", "INVALID_STATE")
      return this.combineTablesSynced({ claim, addTableIds, ...confirmations })
    })
  }

  async moveClaim(input: MoveInput) {
    return this.runSerializedMutation("m", () => this.moveClaimSynced(input))
  }

  private moveClaimSynced(input: MoveInput) {
    this.require(input.claim.visitId ? "visit.move" : "table.assign")
    const { allocs, entity, at, party } = this.claimAllocations(input.claim)
    if (input.claim.version !== undefined) {
      const current = (this.db[entity.col] as Map<number, { id: number; version: number }>).get(entity.id)!
      this.checkVersion(entity.col, current, input.claim.version, "Bàn")
    }
    if (!allocs.length) this.fail("Không có bàn để đổi.", "INVALID_STATE")
    if (!input.tableIds) {
      if (!allocs.some((a) => a.tableId === input.fromTableId)) this.fail("Bàn nguồn không thuộc nhóm khách này.")
      if (allocs.some((a) => a.tableId === input.toTableId)) this.fail("Bàn đích đã thuộc nhóm khách này.")
    }
    const targetIds = this.expandLayoutTables(
      [
        ...new Set(
          input.tableIds ?? allocs.map((a) => (a.tableId === input.fromTableId ? input.toTableId : a.tableId)),
        ),
      ],
      allocs[0]?.businessDate,
    )
    const first = allocs[0]
    if (targetIds.length) this.maybeTriggerConflict(targetIds[0], first.businessDate, at)
    return this.commit(
      {
        action: "TABLE_MOVED",
        entityType: entity.col === "visits" ? "visit" : entity.col === "holds" ? "table_hold" : "reservation",
        undoable: true,
      },
      (tx) => {
        if (input.claim.visitId || input.claim.reservationId)
          this.assertBookingTables(targetIds, party, false, true, first.businessDate)
        this.assertClaimable(targetIds, {
          bd: first.businessDate,
          at,
          partySize: party,
          ignore: (allocation) => allocs.some((a) => a.id === allocation.id),
          overrideReason: input.overrideReason,
        })
        // Mock-only pending Tu (K1 Section 5): allow table+bar combinations in moveClaim
        // if (new Set(targetIds.map((id) => this.db.tables.get(id)!.kind)).size > 1)
        //   throw new ApiError(409, "TABLE_KIND_MISMATCH", "Không thể ghép bàn thường với ghế Bar.")
        const previousGroup = this.db.groups.get(allocs.find((a) => a.groupId)?.groupId ?? 0)
        const groupId =
          targetIds.length > 1
            ? (this.layoutGroupFor(targetIds, first.businessDate) ??
              (previousGroup?.layoutTableIds ? null : previousGroup?.id) ??
              this.newGroup(tx, first.businessDate))
            : null
        allocs.forEach((allocation) => this.release(tx, allocation, "MOVED"))
        for (const tableId of targetIds) {
          this.newAllocation(tx, {
            tableId,
            kind: first.kind,
            holdId: first.holdId,
            visitId: first.visitId,
            groupId,
            startsAt: this.now,
            bd: first.businessDate,
            holdStart: at,
          })
        }
        this.dissolveOrphanGroups(
          tx,
          allocs.map((a) => a.groupId),
        )
        tx.edit(entity.col, entity.id)
        return {
          entityId: entity.id,
          summary: `Đổi bàn ${this.codes(allocs.map((a) => a.tableId))} -> ${this.codes(targetIds)}`,
        }
      },
    )
  }

  private requireGroupManage() {
    if (this.session.role !== "OWNER" && this.session.role !== "ADMIN" && this.session.role !== "RECEPTIONIST")
      throw new ApiError(403, "PERMISSION_DENIED", "Bạn không có quyền quản lý nhóm bàn.", {
        permission: "table.group.manage",
      })
  }

  /**
   * Như bốn route cụm của máy chủ: nhận `table.group.manage` hoặc quyền hẹp `table.group.service`.
   * Trả true khi người gọi chỉ có quyền hẹp: chỉ cụm trống, chỉ sơ đồ hôm nay.
   */
  private requireGroupLayout(businessDate: BusinessDate | undefined): boolean {
    if (!roleCan(this.session.role, "table.group.service") || roleCan(this.session.role, "table.group.manage")) {
      this.requireGroupManage()
      return false
    }
    if (businessDate && businessDate !== businessDateOf(this.now))
      throw new ApiError(403, "PERMISSION_DENIED", "Tài khoản chỉ được ghép, tách cụm bàn trống của hôm nay.")
    return true
  }

  /** Như API `assertNotReservedToday`: người chỉ có quyền hẹp không động vào bàn đang giữ cho lịch hôm nay. */
  private assertNotReservedToday(tableIds: number[]) {
    const reserved = tableIds.filter((id) =>
      this.layoutBlockingClaims().some((a) => a.kind === "HOLD" && a.tableId === id),
    )
    if (!reserved.length) return
    const codes = reserved.map((id) => this.db.tables.get(id)!.code).join(", ")
    throw new ApiError(409, "TABLE_RESERVED_FOR_BOOKING", `Bàn ${codes} có lịch đặt. Nhờ Lễ tân đổi.`, {
      conflictingTableIds: reserved,
    })
  }

  private assertServiceTablesEmpty(claims: MockAllocation[]) {
    if (claims.length)
      throw new ApiError(409, "TABLE_GROUP_IN_USE", "Bàn đang có khách. Chỉ ghép, tách được cụm bàn trống.")
  }

  private groupVersion(groupId: number, version: number) {
    const group = this.db.groups.get(groupId)
    if (!group || group.dissolvedAt)
      throw new ApiError(400, "INVALID_GROUP_ID", apiErrorMessage("INVALID_GROUP_ID", ""))
    if (group.version !== version)
      throw new ApiError(409, "TABLE_GROUP_VERSION_CONFLICT", apiErrorMessage("TABLE_GROUP_VERSION_CONFLICT", ""), {
        currentVersion: group.version,
        changeSeq: String(this.seq),
      })
    return group
  }

  /**
   * 13/12/2026, như máy chủ: khi dựng/sửa/tách cụm, chỉ khách đang ngồi và lượt giữ của ngày kinh doanh
   * hôm nay mới làm bàn bận. Booking ngày khác không hiện trên sơ đồ hôm nay nên không chặn.
   */
  /**
   * Khách / booking làm cụm "bận" trên sơ đồ ngày `day`. Hôm nay: khách đang ngồi và booking hôm nay.
   * Ngày khác: chỉ của chính ngày đó (13/12/2026, như API `claimsOnDay`).
   */
  private layoutBlockingClaims(day: BusinessDate = businessDateOf(this.now)) {
    const today = businessDateOf(this.now)
    return activeAllocations(this.db).filter((a) =>
      day === today ? a.kind === "USAGE" || a.businessDate === today : a.businessDate === day,
    )
  }

  /** 13/12/2026, như API `layoutDay`: ngày của sơ đồ đang sửa, mặc định hôm nay; không sửa ngày đã qua. */
  private layoutDayOf(businessDate: BusinessDate | undefined): BusinessDate {
    const today = businessDateOf(this.now)
    if (!businessDate) return today
    if (businessDate < today) throw new ApiError(409, "LAYOUT_DAY_PASSED", "Không sửa được sơ đồ cụm của ngày đã qua.")
    return businessDate
  }

  /**
   * Như API `ensureDayPlan`: lần đầu sửa cụm trên ngày `day`, chép mọi cụm mặc định thành cụm riêng của ngày
   * đó (cùng ký hiệu, tên, phiên bản) và chuyển lượt giữ / khách của chính ngày đó sang bản chép.
   */
  private ensureLayoutDay(tx: Tx, day: BusinessDate) {
    if (hasLayoutDayPlan(this.db, day)) return
    for (const source of layoutGroupsOn(this.db, day)) {
      if (source.layoutTableIds!.length < 2) continue
      const copy = tx.insert("groups", {
        organizationId: ORG_ID,
        venueId: VENUE_ID,
        businessDate: day,
        symbolNo: source.symbolNo,
        formedAt: this.now,
        formedByUserId: this.session.id,
        dissolvedAt: null,
        dissolvedByUserId: null,
      })
      copy.version = source.version
      copy.layoutTableIds = [...source.layoutTableIds!]
      copy.name = source.name
      copy.layoutDay = day
      copy.layoutSourceId = source.id
      activeAllocations(this.db)
        .filter((a) => a.groupId === source.id && a.businessDate === day)
        .forEach((a) => {
          tx.edit("allocations", a.id).groupId = copy.id
        })
    }
  }

  /** Như API `groupForDay`: id cụm của sơ đồ ngày `day` ứng với cụm máy khách đang thấy. */
  private dayGroupId(groupId: number, day: BusinessDate): number {
    const group = this.db.groups.get(groupId)
    if (!group || !group.layoutTableIds || group.layoutDay === day) return groupId
    if (group.layoutDay !== undefined)
      throw new ApiError(409, "TABLE_GROUP_OTHER_DAY", "Cụm bàn thuộc sơ đồ của ngày khác. Hãy tải lại sơ đồ.")
    const copy = [...this.db.groups.values()].find((g) => g.layoutDay === day && g.layoutSourceId === groupId)
    if (!copy) throw new ApiError(409, "TABLE_GROUP_ALREADY_DISSOLVED", "Cụm bàn không còn trên sơ đồ ngày này.")
    return copy.id
  }

  /**
   * Cụm máy khách đang nói tới trên sơ đồ ngày `day`: ngày đã có sơ đồ riêng mà máy khách còn giữ id cụm
   * mặc định (vd. bước thứ hai của Sửa cụm) thì là bản chép của ngày đó, để kiểm tra đúng phiên bản.
   */
  private viewedGroupId(groupId: number, day: BusinessDate): number {
    const group = this.db.groups.get(groupId)
    if (!group?.layoutTableIds || group.layoutDay !== undefined || !hasLayoutDayPlan(this.db, day)) return groupId
    return this.dayGroupId(groupId, day)
  }

  private dayLabel(day: BusinessDate) {
    return day === businessDateOf(this.now) ? "" : ` cho ngày ${day.slice(8, 10)}/${day.slice(5, 7)}`
  }

  private assertGroupTables(
    ids: number[],
    ownGroupId?: number,
    spareOverrideConfirmed?: boolean,
    absorbedGroupIds: number[] = [],
    day: BusinessDate = businessDateOf(this.now),
  ) {
    const reject = (code: string, conflictingTableIds?: number[]): never => {
      const details = conflictingTableIds ? { conflictingTableIds } : {}
      throw new ApiError(
        code === "MERGE_REQUIRES_MULTIPLE_TABLES" || code === "TABLE_NOT_FOUND" ? 400 : 409,
        code,
        apiErrorMessage(code, "Không thể ghép bàn.", details),
        details,
      )
    }
    if (ids.length < 2) reject("MERGE_REQUIRES_MULTIPLE_TABLES")
    if (new Set(ids).size !== ids.length) this.fail("Danh sách bàn bị trùng.")
    const tables = ids.map((id) => this.db.tables.get(id))
    if (tables.some((t) => !t || t.status !== "ACTIVE")) reject("TABLE_NOT_FOUND")
    // A spare table may join a cluster, but only once someone confirms the warning.
    const spare = tables.filter((t) => t!.isSpare)
    if (spare.length && !spareOverrideConfirmed) {
      const details = { spareTableIds: spare.map((t) => t!.id), spareTableCodes: spare.map((t) => t!.code) }
      throw new ApiError(
        409,
        "SPARE_TABLE_OVERRIDE_REQUIRED",
        apiErrorMessage(
          "SPARE_TABLE_OVERRIDE_REQUIRED",
          `Bàn ${spare.map((t) => t!.code).join(", ")} là bàn sơ cua.`,
          details,
        ),
        details,
      )
    }
    // Mock-only pending Tu (K1 Section 5): allow cross-zone and table+bar combinations in table groups
    // if (new Set(tables.map((t) => t!.kind)).size > 1) reject("TABLE_KIND_MISMATCH")
    // if (new Set(tables.map((t) => t!.zoneId)).size > 1) reject("TABLE_ZONE_MISMATCH")
    // Như máy chủ: "đã thuộc cụm khác" chỉ tính cụm mặt bằng lễ tân dựng, không tính nhóm bàn của booking.
    const live = this.layoutBlockingClaims(day)
    // 13/12/2026: chỉ xét cụm trên sơ đồ của ngày đang sửa.
    const grouped = layoutGroupsOn(this.db, day).some(
      (g) =>
        g.id !== ownGroupId && !absorbedGroupIds.includes(g.id) && g.layoutTableIds!.some((id) => ids.includes(id)),
    )
    if (grouped) reject("TABLE_ALREADY_GROUPED")
    const claims = live.filter((a) => ids.includes(a.tableId))
    if (new Set(claims.map((a) => (a.visitId ? `v${a.visitId}` : `h${a.holdId}`))).size > 1)
      reject("TABLE_GROUP_MULTIPLE_CLAIMS", [...new Set(claims.map((a) => a.tableId))])
    if (claims.length && ids.some((id) => !claims.some((a) => a.tableId === id))) reject("TABLE_GROUP_MIXED_STATE", ids)
    return claims
  }

  async createTableGroup(input: CreateTableGroupInput) {
    return this.runSerializedMutation("m", () => this.createTableGroupSynced(input))
  }

  private createTableGroupSynced(input: CreateTableGroupInput) {
    const serviceOnly = this.requireGroupLayout(input.businessDate)
    const day = this.layoutDayOf(input.businessDate)
    if (serviceOnly) this.assertNotReservedToday(input.tableIds)
    const claims = this.assertGroupTables(input.tableIds, undefined, input.spareOverrideConfirmed, [], day)
    if (serviceOnly) this.assertServiceTablesEmpty(claims)
    return this.commit({ action: "TABLES_COMBINED", entityType: "table_group", undoable: true }, (tx) => {
      // 13/12/2026: ghép trên sơ đồ ngày `day` chỉ áp dụng cho ngày đó.
      this.ensureLayoutDay(tx, day)
      const gid = this.newGroup(tx, day)
      const row = tx.edit("groups", gid)
      row.layoutTableIds = [...input.tableIds]
      row.layoutDay = day
      row.name = input.name?.trim() || undefined
      claims.forEach((a) => {
        tx.edit("allocations", a.id).groupId = gid
      })
      return {
        entityId: gid,
        summary: `Ghép mặt bằng ${this.codes(input.tableIds)}${this.dayLabel(day)}`,
        extra: { group: { groupId: gid, version: row.version, tableIds: [...row.layoutTableIds] } },
      }
    })
  }

  async addTableGroupMembers(input: AddTableGroupMembersInput) {
    return this.runSerializedMutation("m", () => this.addTableGroupMembersSynced(input))
  }

  private addTableGroupMembersSynced(input: AddTableGroupMembersInput) {
    const serviceOnly = this.requireGroupLayout(input.businessDate)
    const day = this.layoutDayOf(input.businessDate)
    const group = this.groupVersion(this.viewedGroupId(input.groupId, day), input.version)
    if (!input.tableIds.length) this.fail("Chọn bàn cần thêm vào nhóm.")
    const members =
      group.layoutTableIds ??
      activeAllocations(this.db)
        .filter((a) => a.groupId === group.id)
        .map((a) => a.tableId)
    const ids = [...members, ...input.tableIds]
    const removals = [...new Set(input.removeTableIds ?? [])]
    if (removals.some((id) => !members.includes(id)))
      throw new ApiError(409, "TABLE_NOT_IN_GROUP", "Bàn đã chọn không thuộc cụm này.")
    const remaining = ids.filter((id) => !removals.includes(id))
    if (removals.length && remaining.length < 2) this.fail("Cần chọn ít nhất hai bàn để ghép cụm.")
    if (serviceOnly) this.assertNotReservedToday(ids)
    // 13/12/2026 — như máy chủ: gộp cụm chỉ khi lấy TRỌN cụm kia; lấy một phần vẫn "đã thuộc cụm khác".
    const absorbed = input.absorbGroups
      ? layoutGroupsOn(this.db, day).filter(
          (g) => g.id !== group.id && g.layoutTableIds!.every((id) => input.tableIds.includes(id)),
        )
      : []
    const claims = this.assertGroupTables(
      ids,
      group.id,
      input.spareOverrideConfirmed,
      absorbed.map((g) => g.id),
      day,
    )
    if (serviceOnly) this.assertServiceTablesEmpty(claims)
    if (removals.length) this.assertLayoutFree(ids, day, "Dùng Tách bàn để chọn bàn giữ lại.")
    return this.commit({ action: "TABLES_COMBINED", entityType: "table_group", undoable: true }, (tx) => {
      // 13/12/2026: thêm bàn trên sơ đồ ngày `day` chỉ sửa cụm của ngày đó.
      this.ensureLayoutDay(tx, day)
      const groupId = group.layoutTableIds ? this.dayGroupId(group.id, day) : group.id
      absorbed.forEach((g) => {
        tx.edit("groups", g.layoutTableIds ? this.dayGroupId(g.id, day) : g.id).dissolvedAt = this.now
      })
      const row = tx.edit("groups", groupId)
      row.layoutTableIds = remaining
      // Tx.edit bumps existing rows once; a day copy was inserted in this transaction.
      if (groupId !== group.id) row.version += 1
      // The API commits add and remove together, each with its own version bump.
      if (removals.length) row.version += 1
      claims.forEach((a) => {
        const current = this.db.allocations.get(a.id)!
        if (current.groupId !== groupId) tx.edit("allocations", a.id).groupId = groupId
      })
      return {
        entityId: groupId,
        summary: `Thêm ${this.codes(input.tableIds)} vào nhóm bàn${this.dayLabel(day)}`,
        extra: { group: { groupId, version: row.version, tableIds: [...remaining] } },
      }
    })
  }

  async combineTables(input: CombineInput) {
    return this.runSerializedMutation("m", () => this.combineTablesSynced(input))
  }

  private combineTablesSynced(input: CombineInput) {
    if (!input.claim.visitId && !input.claim.reservationId) {
      const group = layoutGroupsOn(this.db, businessDateOf(this.now)).find((g) =>
        g.layoutTableIds!.some((id) => input.addTableIds.includes(id)),
      )
      return group
        ? this.addTableGroupMembersSynced({
            groupId: group.id,
            version: group.version,
            tableIds: input.addTableIds.filter((id) => !group.layoutTableIds!.includes(id)),
          })
        : this.createTableGroupSynced({ tableIds: input.addTableIds })
    }
    this.require("visit.combine")
    const { allocs, entity, at } = this.claimAllocations(input.claim)
    if (input.claim.version !== undefined) {
      const current = (this.db[entity.col] as Map<number, { id: number; version: number }>).get(entity.id)!
      this.checkVersion(entity.col, current, input.claim.version, "Bàn")
    }
    if (!allocs.length) this.fail("Không có bàn để ghép.")
    if (!input.addTableIds.length) this.fail("Chọn bàn cần ghép thêm.")
    const bd = allocs[0].businessDate
    // 13/12/2026: như POST /visits/:id/merge và /bookings/:id/merge của máy chủ thật, ghép thêm bàn
    // cho khách không bắt tập bàn gộp phải trùng khít một cụm mặt bằng: khách ở G07 ghép thêm cả cụm
    // trống G01 là hợp lệ. Bàn thêm vẫn phải là trọn cụm của chúng (assertClaimable kiểm tra).
    this.assertBookingTables([...allocs.map((a) => a.tableId), ...input.addTableIds], 1, true, false)
    this.maybeTriggerConflict(input.addTableIds[0], bd, at)
    return this.commit(
      { action: "TABLES_COMBINED", entityType: entity.col === "visits" ? "visit" : "reservation", undoable: true },
      (tx) => {
        this.assertClaimable(input.addTableIds, {
          bd,
          at,
          overrideReason: input.overrideReason,
          sessionNo: allocs[0].sessionNo ?? 1,
        })
        let groupId = allocs.find((a) => a.groupId)?.groupId ?? null
        const layout = groupId ? this.db.groups.get(groupId)?.layoutTableIds : undefined
        if (!groupId || (layout && input.addTableIds.some((id) => !layout.includes(id)))) {
          groupId = this.newGroup(tx, bd)
          allocs.forEach((a) => {
            this.release(tx, a, "REGROUPED")
            this.newAllocation(tx, {
              tableId: a.tableId,
              kind: a.kind,
              holdId: a.holdId,
              visitId: a.visitId,
              groupId,
              startsAt: this.now,
              bd,
              holdStart: at,
              sessionNo: a.sessionNo ?? 1,
            })
          })
        }
        input.addTableIds.forEach((tableId) =>
          this.newAllocation(tx, {
            tableId,
            kind: allocs[0].kind,
            holdId: allocs[0].holdId,
            visitId: allocs[0].visitId,
            groupId,
            startsAt: this.now,
            bd,
            holdStart: at,
            sessionNo: allocs[0].sessionNo ?? 1,
          }),
        )
        // KHÔNG cập nhật `layoutTableIds`: máy chủ thật cũng không chèn vào
        // `table_group_members` ở đường này. Ghép thêm bàn cho khách là thao
        // tác thuộc vòng đời USAGE, không được âm thầm sửa cụm LAYOUT mà lễ
        // tân đã dựng. Bản mock từng tự đồng bộ nên lỗi hai khung viền lồng
        // nhau không bao giờ lộ ra ở chế độ demo.
        tx.edit(entity.col, entity.id)
        const sym = symbolByNo(this.db.groups.get(groupId)?.symbolNo)
        const all = [...allocs.map((a) => a.tableId), ...input.addTableIds]
        return { entityId: entity.id, summary: `Ghép ${this.codes(all)} · ký hiệu ${sym?.name ?? "?"}` }
      },
    )
  }

  /** 13/12/2026: bỏ riêng bàn khỏi cụm trống, như POST /tables/groups/:id/members/remove. */
  async removeTableGroupMembers(input: RemoveTableGroupMembersInput) {
    return this.runSerializedMutation("m", () => {
      const serviceOnly = this.requireGroupLayout(input.businessDate)
      const day = this.layoutDayOf(input.businessDate)
      const group = this.groupVersion(this.viewedGroupId(input.groupId, day), input.version)
      if (!input.tableIds.length)
        throw new ApiError(400, "INVALID_TABLE_CODES", "Cần chọn ít nhất một bàn để tách khỏi cụm.")
      const members = group.layoutTableIds ?? []
      if (input.tableIds.some((id) => !members.includes(id)))
        throw new ApiError(409, "TABLE_NOT_IN_GROUP", "Bàn đã chọn không thuộc cụm này.")
      const remaining = members.filter((id) => !input.tableIds.includes(id))
      if (serviceOnly) this.assertNotReservedToday(members)
      this.assertLayoutFree(members, day, "Dùng Tách bàn để chọn bàn giữ lại.")
      return this.commit({ action: "TABLES_SPLIT", entityType: "table_group", undoable: false }, (tx) => {
        // Chỉ sửa sơ đồ của ngày `day`; các ngày khác vẫn giữ cụm.
        this.ensureLayoutDay(tx, day)
        const groupId = this.dayGroupId(group.id, day)
        const row = tx.edit("groups", groupId)
        if (remaining.length < 2) {
          row.dissolvedAt = this.now
          row.dissolvedByUserId = this.session.id
          return { entityId: groupId, summary: `Đã tách cụm${this.dayLabel(day)}, trả lại ${this.codes(members)}` }
        }
        row.layoutTableIds = remaining
        return { entityId: groupId, summary: `Đã tách ${this.codes(input.tableIds)} khỏi cụm${this.dayLabel(day)}` }
      })
    })
  }

  /** Tách bàn: the same operation as splitGroup with mode ALL_TO_SINGLE, plus the narrow service permission. */
  async dissolveTableGroup(input: DissolveTableGroupInput) {
    return this.runSerializedMutation("m", () =>
      this.dissolveTableGroupSynced(input, this.requireGroupLayout(input.businessDate)),
    )
  }

  private dissolveTableGroupSynced(input: DissolveTableGroupInput, serviceOnly: boolean) {
    const day = this.layoutDayOf(input.businessDate)
    const group = this.groupVersion(this.viewedGroupId(input.groupId, day), input.version)
    const members = group.layoutTableIds ?? []
    if (serviceOnly) this.assertNotReservedToday(members)
    const claims = this.layoutBlockingClaims(day).filter((a) => a.groupId === group.id || members.includes(a.tableId))
    if (claims.length && day === businessDateOf(this.now))
      throw new ApiError(409, "TABLE_GROUP_MIXED_STATE", "Nhóm đang có khách. Dùng Tách bàn và chọn bàn giữ lại.", {
        conflictingTableIds: claims.map((a) => a.tableId),
      })
    this.assertLayoutFree(members, day, "Nhả bàn hoặc đổi bàn trước khi tách.")
    return this.commit({ action: "TABLES_SPLIT", entityType: "table_group", undoable: true }, (tx) => {
      // 13/12/2026: tách trên sơ đồ ngày `day` chỉ áp dụng cho ngày đó.
      if (group.layoutTableIds) this.ensureLayoutDay(tx, day)
      const groupId = group.layoutTableIds ? this.dayGroupId(group.id, day) : group.id
      const row = tx.edit("groups", groupId)
      row.dissolvedAt = this.now
      row.dissolvedByUserId = this.session.id
      return { entityId: groupId, summary: `Đã tách nhóm trống thành bàn đơn${this.dayLabel(day)}` }
    })
  }

  /** Cụm có khách / booking trên sơ đồ ngày `day` thì không tách được (như API). */
  private assertLayoutFree(tableIds: number[], day: BusinessDate, hint: string) {
    if (!this.layoutBlockingClaims(day).some((a) => tableIds.includes(a.tableId))) return
    throw new ApiError(
      409,
      "TABLE_GROUP_IN_USE",
      day === businessDateOf(this.now)
        ? `Cụm bàn đang có khách hoặc đang được giữ cho một booking. ${hint}`
        : `Ngày ${day.slice(8, 10)}/${day.slice(5, 7)} cụm bàn đang được giữ cho một booking. Đổi bàn cho booking đó trước khi tách.`,
    )
  }

  async splitGroup(input: SplitInput) {
    return this.runSerializedMutation("m", () => {
      if (input.mode === "ALL_TO_SINGLE") {
        this.requireGroupManage()
        return this.dissolveTableGroupSynced(input, false)
      }
      if (!roleCan(this.session.role, "table.group.manage")) this.require("visit.split")
      if (!Array.isArray(input.keepTableIds))
        throw new ApiError(400, "INVALID_SPLIT_MODE", apiErrorMessage("INVALID_SPLIT_MODE", ""))
      const g = this.db.groups.get(input.groupId)
      if (!g || g.dissolvedAt) throw new ApiError(404, "NOT_FOUND", "Nhóm ghép không còn tồn tại.")
      const allAllocations = activeAllocations(this.db).filter((a) => a.groupId === g.id)
      const ownerKey = (a: (typeof allAllocations)[number]) => (a.visitId ? `VISIT:${a.visitId}` : `HOLD:${a.holdId}`)
      const owners = new Set(allAllocations.map(ownerKey))
      if (!input.owner && owners.size > 1)
        throw new ApiError(409, "GROUP_STATE_INCONSISTENT", "Nhóm ghép đang thuộc nhiều chủ sở hữu.")
      const allocs = input.owner
        ? allAllocations.filter((a) => ownerKey(a) === `${input.owner!.kind}:${input.owner!.id}`)
        : allAllocations
      if (!allocs.length) throw new ApiError(404, "GROUP_NOT_FOUND", "Nhóm ghép không còn tồn tại.")
      if (!roleCan(this.session.role, "table.group.manage") && !allocs[0].visitId)
        throw new ApiError(403, "SPLIT_REQUIRES_SEATED_VISIT", "Chỉ tách được cụm bàn đang có khách.")
      const shared =
        g.layoutTableIds && g.layoutDay === undefined
          ? allAllocations.some((a) => a.businessDate === allocs[0].businessDate && ownerKey(a) !== ownerKey(allocs[0]))
          : owners.size > 1
      const tables = allocs.map((a) => a.tableId)
      if (input.expectedTableIds) {
        const expected = new Set(input.expectedTableIds)
        if (expected.size !== tables.length || tables.some((id) => !expected.has(id)))
          throw new ApiError(409, "GROUP_STATE_CHANGED", "Nhóm ghép vừa được thay đổi, hãy tải lại sơ đồ.")
      }
      if (!input.keepTableIds.length) throw new ApiError(400, "TABLES_REQUIRED", apiErrorMessage("TABLES_REQUIRED", ""))
      if (input.keepTableIds.some((t) => !tables.includes(t))) this.fail("Bàn giữ lại không thuộc nhóm.")
      // SPL-02 (PO 07/11/2026): a Split must release at least one table.
      if (input.keepTableIds.length === tables.length)
        this.fail("Tách bàn phải nhả ít nhất một bàn. Nhóm ghép giữ nguyên.")
      return this.commit({ action: "TABLES_SPLIT", entityType: "table_group", undoable: true }, (tx) => {
        // 13/12/2026, như API: tách cụm mặc định đang có khách chỉ sửa sơ đồ ngày của lượt khách đó.
        let gid = g.id
        if (!shared && g.layoutTableIds && g.layoutDay === undefined && allocs.length) {
          this.ensureLayoutDay(tx, allocs[0].businessDate)
          gid = this.db.allocations.get(allocs[0].id)!.groupId ?? g.id
        }
        const layoutDay = this.db.groups.get(gid)!.layoutDay
        allocs.forEach((a) => this.release(tx, a, "SPLIT"))
        const preserveGroup = shared || (g.layoutTableIds && layoutDay === undefined)
        if (!preserveGroup) {
          const gr = tx.edit("groups", gid)
          gr.dissolvedAt = this.now
          gr.dissolvedByUserId = this.session.id
        }
        const keep = allocs.filter((a) => input.keepTableIds.includes(a.tableId))
        const newGroupId = keep.length > 1 ? this.newGroup(tx, allocs[0].businessDate) : null
        if (newGroupId && g.layoutTableIds && !preserveGroup) {
          const kept = tx.edit("groups", newGroupId)
          kept.layoutTableIds = [...input.keepTableIds]
          kept.layoutDay = layoutDay
        }
        keep.forEach((a) =>
          this.newAllocation(tx, {
            tableId: a.tableId,
            kind: a.kind,
            holdId: a.holdId,
            visitId: a.visitId,
            groupId: newGroupId,
            startsAt: this.now,
            bd: a.businessDate,
            sessionNo: a.sessionNo ?? 1,
          }),
        )
        const owner = allocs[0]
        if (owner.visitId) tx.edit("visits", owner.visitId)
        else if (owner.holdId) tx.edit("holds", owner.holdId)
        const detached = tables.filter((t) => !input.keepTableIds.includes(t))
        return {
          entityId: g.id,
          summary: `Tách nhóm ${this.codes(tables)} · giữ ${this.codes(input.keepTableIds)}${detached.length ? ` · nhả ${this.codes(detached)}` : ""}`,
        }
      })
    })
  }

  /** 14/12/2026: hủy check-in nhầm (cùng điều kiện với máy chủ; bản mô phỏng chưa có order/bill nên dựa vào "đã thanh toán"). */
  async undoCheckIn(visitId: number, version: number): Promise<UndoCheckInResult> {
    return this.runSerializedMutation("m", () => {
      this.require("visit.checkin")
      const v = this.visit(visitId)
      const reject = (code: string, message: string): never => {
        throw new ApiError(409, code, message)
      }
      // Cùng thứ tự và mã lỗi với API (undoBookingCheckIn).
      if (v.endedAt) reject("VISIT_ALREADY_CLOSED", "Lượt khách đã kết thúc trước đó.")
      this.checkVersion("visits", v, version, "Lượt ghé")
      const r = [...this.db.reservations.values()].find((row) => row.visitId === v.id && row.status === "CHECKED_IN")
      if (v.origin !== "RESERVATION" || !r)
        return reject("CHECKIN_UNDO_NOT_BOOKING", "Lượt khách này không đến từ đặt bàn.")
      if (v.paidMarkedAt) return reject("CHECKIN_UNDO_HAS_BILL", "Bàn đã có hoá đơn, không hủy check-in được.")
      if (!r.checkedInAt || this.now.getTime() - r.checkedInAt.getTime() > 15 * MS.MIN)
        return reject("CHECKIN_UNDO_EXPIRED", "Đã check-in quá 15 phút, không hủy được.")
      if (r.businessDate !== businessDateOf(this.now))
        reject("BOOKING_BUSINESS_DATE_NOT_CURRENT", "Chỉ được check-in booking thuộc ngày nghiệp vụ hiện tại.")
      const hold = [...this.db.holds.values()].find((h) => h.reservationId === r.id && h.convertedVisitId === v.id)
      if (!hold) return reject("CHECKIN_UNDO_NO_HOLD", "Không tìm thấy chỗ giữ cũ của đặt bàn.")
      const previous = [...this.db.allocations.values()].find(
        (a) => a.holdId === hold.id && a.releaseReason === "CONVERTED_TO_USAGE",
      )
      const out = this.commit<
        Pick<UndoCheckInResult, "reservationId" | "reservationVersion" | "partySize" | "guestMix">
      >({ action: "RESERVATION_CHECKIN_REVERTED", entityType: "reservation", undoable: false }, (tx) => {
        const usage = activeAllocations(this.db).filter((a) => a.visitId === v.id && a.kind === "USAGE")
        usage.forEach((a) => this.release(tx, a, "ENTRY_ERROR"))
        const visitRow = tx.edit("visits", v.id)
        visitRow.endedAt = this.now
        visitRow.endedByUserId = this.session.id
        visitRow.endReason = "ENTRY_ERROR"
        const h = tx.edit("holds", hold.id)
        h.status = "ACTIVE"
        h.convertedAt = null
        h.convertedVisitId = null
        usage.forEach((a) =>
          this.newAllocation(tx, {
            tableId: a.tableId,
            kind: "HOLD",
            holdId: hold.id,
            groupId: a.groupId,
            startsAt: previous?.startsAt ?? this.now,
            bd: r.businessDate,
            holdStart: hold.startsAt,
            sessionNo: a.sessionNo,
          }),
        )
        const row = tx.edit("reservations", r.id)
        row.status = "BOOKED"
        row.visitId = null
        row.checkedInAt = null
        row.checkedInByUserId = null
        return {
          entityId: r.id,
          summary: "Hủy check-in",
          extra: {
            reservationId: r.id,
            reservationVersion: row.version,
            partySize: r.partySize,
            guestMix: r.guestMix ?? null,
          },
        }
      })
      return { ...out, reservationVersion: this.res(r.id).version }
    })
  }

  /* ----- 22/12/2026: khu Social. Nhóm là một lượt khách có `socialNo` và chưa từng ngồi bàn nào. ----- */

  private isSocialVisit(visit: VisitRow): boolean {
    return visit.socialNo != null && ![...this.db.allocations.values()].some((a) => a.visitId === visit.id)
  }

  private socialVisits(): VisitRow[] {
    return [...this.db.visits.values()]
      .filter((visit) => this.isSocialVisit(visit))
      .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.socialNo! - b.socialNo!)
  }

  private openSocialVisits(): VisitRow[] {
    return this.socialVisits().filter((visit) => visit.endedAt === null)
  }

  private socialGuestName(visit: VisitRow): string | null {
    return visit.contactName ?? this.db.customers.get(visit.customerId ?? 0)?.displayName ?? null
  }

  private socialGroupLabel(visit: VisitRow): string {
    return socialLabel(this.socialGuestName(visit), visit.socialNo!)
  }

  private socialPayment(visit: VisitRow): SocialPayment {
    const meta = this.paymentMeta.get(visit.id)
    if (!meta) return "NONE"
    if (this.hasActiveUnbilledLines(meta) || meta.bills.some((bill) => bill.billStatus === "UNPAID")) return "OPEN"
    return meta.bills.some((bill) => bill.billStatus === "PAID") ? "PAID" : "NONE"
  }

  private floorWithSocial(at: Date, businessDate?: BusinessDate): FloorState {
    const today = businessDateOf(this.now)
    const floor = floorState(this.db, at, businessDate, today)
    if (!this.socialEnabled) return { ...floor, social: null }
    const groups = this.openSocialVisits()
      .filter(
        (visit) =>
          visit.businessDate === floor.businessDate ||
          (floor.businessDate <= today && visit.businessDate < floor.businessDate),
      )
      .map((visit) => ({
        visitId: visit.id,
        version: visit.version,
        socialNo: visit.socialNo!,
        label: this.socialGroupLabel(visit),
        guestName: this.socialGuestName(visit),
        partySize: visit.guestCount,
        guestMix: visit.guestMix ?? null,
        startedAt: visit.startedAt,
        phoneLast3: this.db.customers.get(visit.customerId ?? 0)?.phoneLast3 ?? null,
        customerId: visit.customerId,
        payment: this.socialPayment(visit),
      }))
    return {
      ...floor,
      social: {
        tableId: 0,
        groupCount: groups.length,
        guestCount: groups.reduce((sum, group) => sum + group.partySize, 0),
        groups,
      },
    }
  }

  private assertSocialInput(input: { guestName?: string | null; partySize: number; guestMix: GuestMix | null }) {
    if (!Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 500)
      throw new ApiError(400, "INVALID_PARTY_SIZE", "Số khách phải từ 1 đến 500.")
    this.assertGuestMix(input.guestMix, input.partySize)
    if (input.guestName && noteHasPhoneNumber(input.guestName))
      throw new ApiError(400, "INVALID_GUEST_NAME", "Không nhập số điện thoại vào ô tên.")
  }

  private openSocialVisit(id: number, version: number): VisitRow {
    const visit = this.db.visits.get(id)
    if (!visit || !this.isSocialVisit(visit))
      throw new ApiError(404, "SOCIAL_GROUP_NOT_FOUND", "Không tìm thấy nhóm Social này.")
    if (visit.endedAt) throw new ApiError(409, "VISIT_ALREADY_CLOSED", "Nhóm này đã đóng.")
    this.checkVersion("visits", visit, version, "Nhóm Social")
    return visit
  }

  async createSocialGroup(input: CreateSocialGroupInput) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.walkin")
      this.assertSocialInput(input)
      this.requireGuestMix(input.guestMix)
      if (!this.socialEnabled) throw new ApiError(409, "SOCIAL_DISABLED", "Khu Social đang tắt.")
      const bd = businessDateOf(this.now)
      const socialNo =
        [...this.db.visits.values()].reduce(
          (max, visit) =>
            // Nhóm hôm trước còn mở giữ số của nó, như máy chủ.
            visit.businessDate === bd || (visit.endedAt === null && this.isSocialVisit(visit))
              ? Math.max(max, visit.socialNo ?? 0)
              : max,
          0,
        ) + 1
      const name = input.guestName?.trim() || null
      return this.commit<{ visitId: number }>(
        { action: "SOCIAL_GROUP_CREATED", entityType: "visit", undoable: false },
        (tx) => {
          const visit = tx.insert("visits", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            origin: "WALK_IN",
            customerId: this.upsertCustomer(tx, name ?? undefined, input.phone, input.customerId),
            contactName: name,
            guestCount: input.partySize,
            guestMix: input.guestMix,
            socialNo,
            startedAt: this.now,
            businessDate: bd,
            endedAt: null,
            endedByUserId: null,
            endReason: null,
            mergedIntoVisitId: null,
            paidMarkedAt: null,
            paidMarkedByUserId: null,
            note: null,
            createdByUserId: this.session.id,
            createdAt: this.now,
          })
          return {
            entityId: visit.id,
            summary: `Social · ${this.socialGroupLabel(visit)} · ${input.partySize} khách`,
            extra: { visitId: visit.id },
          }
        },
      )
    })
  }

  async updateSocialGroup(input: UpdateSocialGroupInput) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.walkin")
      this.assertSocialInput(input)
      const visit = this.openSocialVisit(input.visitId, input.version)
      const name = input.guestName === undefined ? visit.contactName : input.guestName?.trim() || null
      if (name === null && input.guestName !== undefined && visit.customerId !== null)
        throw new ApiError(
          400,
          "INVALID_GUEST_NAME",
          "Khách này đã lưu số điện thoại nên không bỏ trống tên được. Hãy nhập tên khác.",
        )
      return this.commit({ action: "SOCIAL_GROUP_UPDATED", entityType: "visit", undoable: false }, (tx) => {
        const row = tx.edit("visits", visit.id)
        row.contactName = name
        row.guestCount = input.partySize
        row.guestMix = input.guestMix
        return {
          entityId: visit.id,
          summary: `Sửa Social · ${this.socialGroupLabel(visit)} · ${input.partySize} khách`,
        }
      })
    })
  }

  async seatSocialGroup(input: SeatSocialGroupInput) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.move")
      const visit = this.openSocialVisit(input.visitId, input.version)
      const label = this.socialGroupLabel(visit)
      const bd = visit.businessDate
      const tableIds = this.expandLayoutTables([...new Set(input.tableIds)], bd)
      if (!tableIds.length) this.fail("Chọn bàn cho nhóm này.")
      return this.commit({ action: "TABLE_MOVED", entityType: "visit", undoable: false }, (tx) => {
        this.assertBookingTables(tableIds, visit.guestCount, false, true, bd)
        const sessionNo = this.pickWalkInSession(tableIds, bd) ?? 1
        this.assertClaimable(tableIds, { bd, at: this.now, partySize: visit.guestCount, sessionNo })
        const groupId = tableIds.length > 1 ? (this.layoutGroupFor(tableIds, bd) ?? this.newGroup(tx, bd)) : null
        for (const tableId of tableIds)
          this.newAllocation(tx, {
            tableId,
            kind: "USAGE",
            visitId: visit.id,
            groupId,
            startsAt: this.now,
            bd,
            sessionNo,
          })
        tx.edit("visits", visit.id)
        return { entityId: visit.id, summary: `Social · ${label} vào bàn ${this.codes(tableIds)}` }
      })
    })
  }

  async endVisit(visitId: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.end")
      const v = this.visit(visitId)
      this.checkVersion("visits", v, version, "Lượt ghé")
      if (v.endedAt) this.fail("Lượt ghé đã kết thúc.", "INVALID_STATE")
      const social = this.isSocialVisit(v)
      if (social && this.socialPayment(v) === "OPEN")
        throw new ApiError(
          409,
          "SOCIAL_GROUP_UNPAID",
          "Nhóm Social còn món hoặc hóa đơn chưa thanh toán nên chưa đóng được.",
        )
      return this.commit({ action: "VISIT_ENDED", entityType: "visit", undoable: true }, (tx) => {
        const allocs = activeAllocations(this.db).filter((a) => a.visitId === v.id)
        allocs.forEach((a) => this.release(tx, a, "GUEST_LEFT"))
        this.dissolveOrphanGroups(
          tx,
          allocs.map((a) => a.groupId),
        )
        const row = tx.edit("visits", v.id)
        row.endedAt = this.now
        row.endedByUserId = this.session.id
        row.endReason = "GUEST_LEFT"
        return {
          entityId: v.id,
          summary: `${social ? `Social · ${this.socialGroupLabel(v)}` : `Nhả bàn ${this.codes(allocs.map((a) => a.tableId))}`} · ${v.guestCount} khách rời`,
        }
      })
    })
  }

  /** 22/12/2026: xóa hẳn booking nhập nhầm; cùng điều kiện, thứ tự và mã lỗi với máy chủ (`entry-purge.repository.ts`). */
  async purgeBooking({ id, version }: PurgeEntryInput) {
    return this.runSerializedMutation("m", () => {
      this.require("booking.purge")
      const r = this.res(id)
      this.checkVersion("reservations", r, version, "Booking")
      if (r.status !== "BOOKED" && r.status !== "CHECKED_IN")
        this.refusePurge("Booking này đã hủy hoặc đã đóng nên không xóa hẳn được.")
      return this.purgeEntry(r, r.visitId === null ? null : this.visit(r.visitId))
    })
  }

  /** Xóa hẳn lượt khách còn ngồi; lượt đến từ booking thì xóa cả booking. */
  async purgeVisit({ id, version }: PurgeEntryInput) {
    return this.runSerializedMutation("m", () => {
      this.require("booking.purge")
      const v = this.visit(id)
      this.checkVersion("visits", v, version, "Lượt ghé")
      return this.purgeEntry([...this.db.reservations.values()].find((r) => r.visitId === v.id) ?? null, v)
    })
  }

  private refusePurge(message: string, code = "ENTRY_NOT_PURGEABLE"): never {
    throw new ApiError(409, code, message)
  }

  private purgeEntry(r: ReservationRow | null, seated: VisitRow | null): MutationResult {
    const db = this.db
    const instead = seated ? "Hãy dùng Trả bàn." : "Hãy dùng Hủy booking."
    if (seated?.endedAt) this.refusePurge("Khách này đã trả bàn nên không xóa hẳn được.")
    const today = businessDateOf(this.now)
    if (
      (seated && seated.businessDate !== today) ||
      (r && (seated ? r.businessDate !== today : r.businessDate < today))
    )
      this.refusePurge(`Không xóa hẳn được lượt của ngày đã qua. ${instead}`)
    // Lượt khách cũ của booking đã hủy check-in vẫn giữ tên; chỉ nhật ký còn nối về booking.
    const reverted = db.ops
      .filter((op) => r && op.action === "RESERVATION_CHECKIN_REVERTED" && op.entityId === r.id)
      .flatMap((op) => op.undo.filter((entry) => entry.col === "visits").map((entry) => entry.id))
    const visitIds = new Set([...reverted, ...(seated ? [seated.id] : [])])
    const hasSales = [...visitIds].some((id) => {
      const meta = this.paymentMeta.get(id)
      return db.visits.get(id)?.paidMarkedAt || meta?.bills.length || meta?.unbilledLines.length
    })
    if (hasSales)
      this.refusePurge("Khách đã gọi món hoặc có hóa đơn nên không xóa hẳn được. Hãy dùng Trả bàn.", "ENTRY_HAS_SALES")
    if ([...db.visits.values()].some((v) => v.mergedIntoVisitId !== null && visitIds.has(v.mergedIntoVisitId)))
      this.refusePurge(`Lượt này còn gắn với lượt khác nên không xóa hẳn được. ${instead}`)

    const ofVisit = (id: number | null) => id !== null && visitIds.has(id)
    const idsOf = <T extends { id: number }>(rows: Map<number, T>, mine: (row: T) => boolean) =>
      new Set([...rows.values()].filter(mine).map((row) => row.id))
    const reservationIds = new Set(r ? [r.id] : [])
    const waitlistIds = idsOf(db.waitlist, (e) => (r !== null && e.reservationId === r.id) || ofVisit(e.visitId))
    const holdIds = idsOf(
      db.holds,
      (h) =>
        (r !== null && h.reservationId === r.id) ||
        ofVisit(h.convertedVisitId) ||
        (h.waitlistEntryId !== null && waitlistIds.has(h.waitlistEntryId)),
    )
    const allocations = [...db.allocations.values()].filter(
      (a) => ofVisit(a.visitId) || (a.holdId !== null && holdIds.has(a.holdId)),
    )
    const removed: [CollectionName, Set<number>][] = [
      ["allocations", new Set(allocations.map((a) => a.id))],
      ["holds", holdIds],
      ["attempts", idsOf(db.attempts, (row) => waitlistIds.has(row.entryId))],
      ["prefs", idsOf(db.prefs, (row) => waitlistIds.has(row.entryId))],
      ["waitlist", waitlistIds],
      ["reservations", reservationIds],
      ["visits", visitIds],
    ]
    const roots = removed.slice(-3)
    // Hồ sơ khách sinh ra trong chính thao tác nhập lượt này, hoặc khi gán khách cho lượt không tên.
    const createdCustomers = db.ops
      .filter((op) => op.undo.some((e) => !e.before && roots.some(([col, ids]) => e.col === col && ids.has(e.id))))
      .flatMap((op) => op.undo.filter((e) => e.col === "customers" && !e.before).map((e) => e.id))
    for (const op of db.ops) {
      if (op.action !== "VISIT_CUSTOMER_ASSIGNED" || !visitIds.has(op.entityId)) continue
      const [change] = op.changes as { after: { customerId: number; customerCreated: boolean } }[]
      if (change.after.customerCreated) createdCustomers.push(change.after.customerId)
    }

    const { operationId, ...result } = this.commit(
      { action: "ENTRY_PURGED", entityType: r ? "reservation" : "visit", undoable: false },
      (tx) => {
        for (const [col, ids] of removed) for (const id of ids) tx.remove(col, id)
        this.dissolveOrphanGroups(
          tx,
          allocations.map((a) => a.groupId),
        )
        // Chưa ai sửa và không còn chỗ nào trỏ tới thì xóa; còn nghi ngờ thì giữ.
        for (const id of new Set(createdCustomers)) {
          const used =
            [db.reservations, db.visits, db.waitlist].some((rows) =>
              [...rows.values()].some((row) => row.customerId === id),
            ) || [...this.shareholderCustomers.values()].includes(id)
          if (db.customers.get(id)?.version === 1 && !used) {
            tx.remove("customers", id)
            removed.push(["customers", new Set([id])])
          }
        }
        const tables = allocations.filter((a) => a.releasedAt === null).map((a) => a.tableId)
        return {
          entityId: (r ?? seated)!.id,
          summary: `Xóa hẳn lượt nhập nhầm${tables.length ? ` · ${this.codes(tables)}` : ""}`,
        }
      },
    )
    // Nhật ký của chính lượt này mất theo; dòng của việc khác (đổi chỗ, ghép bàn, mở SĐT) ở lại nhưng bỏ ảnh chụp dòng đã
    // xóa và khoá hoàn tác.
    const gone = (col: CollectionName, id: number) => removed.some(([name, ids]) => name === col && ids.has(id))
    const collectionOf: Record<string, CollectionName> = {
      reservation: "reservations",
      visit: "visits",
      waitlist_entry: "waitlist",
      table_hold: "holds",
    }
    db.ops = db.ops.filter((op) => {
      if (op.id === operationId || op.action.startsWith("CUSTOMER_PHONE_")) return true
      const col = collectionOf[op.entityType]
      return !col || !gone(col, op.entityId)
    })
    for (const op of db.ops) {
      if (!op.undo.some((entry) => gone(entry.col, entry.id))) continue
      op.isUndoable = false
      op.undo = op.undo.filter((entry) => !gone(entry.col, entry.id))
    }
    for (const id of visitIds) this.paymentMeta.delete(id)
    const callKeys = new Set([
      ...[...reservationIds].map((id) => callTargetKey({ kind: "booking", id })),
      ...[...visitIds].map((id) => callTargetKey({ kind: "visit", id })),
      ...[...waitlistIds].map((id) => callTargetKey({ kind: "waitlist", id })),
    ])
    this.callLog = this.callLog.filter((call) => !callKeys.has(call.targetKey))
    return { ...result, operationId: null, summary: PURGE_ENTRY_TEXT.done }
  }

  async markPaid(visitId: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("visit.mark_paid")
      const v = this.visit(visitId)
      this.checkVersion("visits", v, version, "Lượt ghé")
      if (v.endedAt) this.fail("Lượt ghé đã kết thúc.", "INVALID_STATE")
      if (v.paidMarkedAt) this.fail("Đã đánh dấu thanh toán trước đó.", "INVALID_STATE")
      return this.commit({ action: "VISIT_MARKED_PAID", entityType: "visit", undoable: true }, (tx) => {
        const row = tx.edit("visits", v.id)
        row.paidMarkedAt = this.now
        row.paidMarkedByUserId = this.session.id
        return {
          entityId: v.id,
          summary: `Đã thanh toán ${this.codes(visitTableIds(this.db, v.id))} · bàn vẫn đang sử dụng`,
        }
      })
    })
  }

  async setTableStatus(
    tableId: number,
    version: number,
    patch: { status?: "ACTIVE" | "OUT_OF_SERVICE"; isSpare?: boolean },
  ) {
    return this.runSerializedMutation("m", () => {
      // Chốt 05/12/2026: Lễ tân đổi trạng thái phục vụ của bàn được (migration 0053).
      if (patch.status) this.require("table.service_status")
      if (patch.isSpare !== undefined) this.require("table.spare.configure")
      const t = this.db.tables.get(tableId)
      if (!t) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy bàn.")
      this.checkVersion("tables", t, version, `Bàn ${t.code}`)
      if (patch.status === "OUT_OF_SERVICE" && activeAllocations(this.db).some((a) => a.tableId === tableId)) {
        throw new ApiError(409, "TABLE_CONFLICT", `${t.code} đang có khách hoặc đang giữ chỗ, không thể ngưng phục vụ.`)
      }
      return this.commit({ action: "TABLE_CONFIG_UPDATED", entityType: "dining_table", undoable: true }, (tx) => {
        const row = tx.edit("tables", t.id)
        if (patch.status) row.status = patch.status
        if (patch.isSpare !== undefined) row.isSpare = patch.isSpare
        const parts = [
          patch.status ? (patch.status === "ACTIVE" ? "mở lại" : "ngưng phục vụ") : null,
          patch.isSpare !== undefined ? (patch.isSpare ? "đặt làm sơ cua" : "bỏ sơ cua") : null,
        ].filter(Boolean)
        return { entityId: t.id, summary: `${t.code}: ${parts.join(", ")}` }
      })
    })
  }

  /* ================= waitlist ================= */

  async addWaitlist(input: AddWaitlistInput) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.create")
      if (input.note && noteHasPhoneNumber(input.note)) this.fail(NOTE_PHONE_ERROR)
      if (input.preferences.length > 20) this.fail("Tối đa 20 lựa chọn ưu tiên.")
      if (input.preferenceMode !== "ANY" && input.preferences.length === 0)
        this.fail("Chọn ít nhất một khu/bàn mong muốn.")
      let bd = input.businessDate ?? businessDateOf(this.now)
      let label = ""
      if (input.kind === "ADVANCE_RESERVATION") {
        const r = this.res(input.reservationId ?? 0)
        if (r.status !== "BOOKED") this.fail("Booking không còn ở trạng thái Đã đặt.", "INVALID_STATE")
        if (activeReservationHold(this.db, r.id))
          this.fail("Booking đã có bàn, không cần vào danh sách chờ.", "INVALID_STATE")
        if (activeEntryForReservation(this.db, r.id)) this.fail("Booking đã có trong danh sách chờ.", "INVALID_STATE")
        bd = r.businessDate
        label = `Đặt trước ${fmtTime(r.expectedAt)} · ${r.partySize} khách`
      } else {
        if (!input.partySize || input.partySize < 1) this.fail("Nhập số khách.")
        this.assertGuestMix(input.guestMix, input.partySize)
        this.requireGuestMix(input.guestMix)
        if (input.contactName && noteHasPhoneNumber(input.contactName)) this.fail("Không nhập số điện thoại vào ô tên.")
        label = `Walk-in · ${input.partySize} khách`
      }
      return this.commit<{ entryId: number }>(
        { action: "WAITLIST_ADDED", entityType: "waitlist_entry", undoable: true },
        (tx) => {
          const e = tx.insert("waitlist", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            kind: input.kind,
            priorityClass: input.kind === "ADVANCE_RESERVATION" ? 1 : 2,
            reservationId: input.kind === "ADVANCE_RESERVATION" ? input.reservationId! : null,
            customerId:
              input.kind === "WALK_IN"
                ? this.upsertCustomer(tx, input.contactName?.trim() || undefined, input.phone, input.customerId)
                : null,
            contactName: input.kind === "WALK_IN" ? input.contactName?.trim() || null : null,
            partySize: input.kind === "WALK_IN" ? input.partySize! : null,
            guestMix: input.kind === "WALK_IN" ? (input.guestMix ?? null) : null,
            preferenceMode: input.preferenceMode,
            contactChannel: input.channel,
            businessDate: bd,
            queuedAt: this.now,
            status: "WAITING",
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            offeredAt: null,
            visitId: null,
            closedAt: null,
            closedByUserId: null,
            closeReasonCode: null,
            closeReasonNote: null,
            note: input.note?.trim() || null,
            createdByUserId: this.session.id,
            createdAt: this.now,
          })
          input.preferences.forEach((p, i) => {
            const zone = p.zoneCode ? [...this.db.zones.values()].find((z) => z.code === p.zoneCode) : undefined
            tx.insert("prefs", {
              organizationId: ORG_ID,
              venueId: VENUE_ID,
              entryId: e.id,
              prefRank: i + 1,
              tableId: p.tableId ?? null,
              combinationId: p.combinationId ?? null,
              zoneId: zone?.id ?? null,
            })
          })
          return { entityId: e.id, summary: `Thêm danh sách chờ · ${label}`, extra: { entryId: e.id } }
        },
      )
    })
  }

  async claimWaitlist(entryId: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.claim")
      const e = this.entry(entryId)
      const now = this.now
      if (
        e.status === "CONTACTING" &&
        e.claimExpiresAt &&
        e.claimExpiresAt > now &&
        e.claimedByUserId !== this.session.id
      ) {
        const who = this.db.users.get(e.claimedByUserId ?? 0)
        const left = Math.ceil((e.claimExpiresAt.getTime() - now.getTime()) / 1000)
        throw new ApiError(
          409,
          "ENTRY_ALREADY_CLAIMED",
          `${who?.displayName ?? "Người khác"} (${who?.deviceLabel ?? ""}) đang liên hệ khách này, còn ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}.`,
        )
      }
      this.checkVersion("waitlist", e, version, "Mục chờ")
      if (!["WAITING", "OFFERED", "CONTACTING"].includes(e.status))
        this.fail("Mục chờ không ở trạng thái cần liên hệ.", "INVALID_STATE")
      return this.commit({ action: "WAITLIST_CLAIMED", entityType: "waitlist_entry", undoable: false }, (tx) => {
        const row = tx.edit("waitlist", e.id)
        row.status = "CONTACTING"
        row.claimedByUserId = this.session.id
        row.claimedAt = now
        row.claimExpiresAt = new Date(now.getTime() + this.venue.waitlistClaimLeaseSeconds * 1000)
        return { entityId: e.id, summary: `Nhận liên hệ mục chờ #${e.id}` }
      })
    })
  }

  async releaseClaim(entryId: number, version: number) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.claim")
      const e = this.entry(entryId)
      this.checkVersion("waitlist", e, version, "Mục chờ")
      if (e.status !== "CONTACTING") this.fail("Mục chờ không ở trạng thái đang liên hệ.", "INVALID_STATE")
      return this.commit({ action: "WAITLIST_CLAIM_RELEASED", entityType: "waitlist_entry", undoable: false }, (tx) => {
        const row = tx.edit("waitlist", e.id)
        row.status = row.offeredAt ? "OFFERED" : "WAITING"
        row.claimedByUserId = null
        row.claimedAt = null
        row.claimExpiresAt = null
        return { entityId: e.id, summary: `Thả liên hệ mục chờ #${e.id}` }
      })
    })
  }

  async recordContact(input: RecordContactInput) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.record_contact")
      const e = this.entry(input.entryId)
      this.checkVersion("waitlist", e, input.version, "Mục chờ")
      const now = this.now
      if (
        e.status !== "CONTACTING" ||
        e.claimedByUserId !== this.session.id ||
        !e.claimExpiresAt ||
        e.claimExpiresAt < now
      ) {
        this.fail("Nhận liên hệ (claim) trước khi ghi kết quả. Phiên liên hệ có thể đã hết hạn.", "INVALID_STATE")
      }
      if (input.channel === "PHONE_BY_AUTHORIZED" && !roleCan(this.session.role, "customer.phone.reveal")) {
        throw new ApiError(
          403,
          "PERMISSION_DENIED",
          'Lễ tân không gọi trực tiếp số của khách. Dùng "Chuyển Chủ quán gọi" hoặc kênh Zalo/Fanpage.',
          { permission: "customer.phone.reveal" },
        )
      }
      if (input.note && noteHasPhoneNumber(input.note)) this.fail(NOTE_PHONE_ERROR)
      const accepted = input.outcome === "ACCEPTED"
      if (accepted) this.require("waitlist.accept_offer")
      const offered = input.offeredTableIds ?? []
      if ((accepted || input.outcome === "OFFER_PENDING") && offered.length === 0)
        this.fail("Chọn bàn đề nghị cho khách.")
      const res = e.reservationId ? this.db.reservations.get(e.reservationId) : undefined
      const party = res?.partySize ?? e.partySize ?? 1
      if (accepted) this.maybeTriggerConflict(offered[0], e.businessDate, now)
      return this.commit(
        {
          action: accepted ? "HOLD_ACCEPTED" : "WAITLIST_CONTACT_RECORDED",
          entityType: "waitlist_entry",
          undoable: false,
        },
        (tx) => {
          const attemptNo = [...this.db.attempts.values()].filter((a) => a.entryId === e.id).length + 1
          tx.insert("attempts", {
            organizationId: ORG_ID,
            venueId: VENUE_ID,
            entryId: e.id,
            attemptNo,
            attemptedByUserId: this.session.id,
            channel: input.channel,
            startedAt: e.claimedAt ?? now,
            endedAt: now,
            outcome: input.outcome,
            offeredTableIds: offered.length ? offered : null,
            note: input.note?.trim() || null,
          })
          const row = tx.edit("waitlist", e.id)
          row.claimedByUserId = null
          row.claimedAt = null
          row.claimExpiresAt = null
          let summary = `Liên hệ lần ${attemptNo}`
          if (accepted) {
            this.assertClaimable(offered, {
              bd: e.businessDate,
              at: now,
              partySize: party,
              overrideReason: input.overrideReason,
            })
            const minutes = this.venue.waitlistHoldDefaultMinutes
            const hold = tx.insert("holds", {
              organizationId: ORG_ID,
              venueId: VENUE_ID,
              holdKind: "WAITLIST_OFFER",
              reservationId: null,
              waitlistEntryId: e.id,
              status: "ACTIVE",
              startsAt: now,
              customerConfirmedAt: now,
              deadlineAt: new Date(now.getTime() + minutes * MS.MIN),
              deadlineBasis: "DEFAULT",
              defaultMinutesSnapshot: minutes,
              deadlineSetByUserId: null,
              deadlineReason: null,
              deadlineWarnedAt: null,
              convertedAt: null,
              convertedVisitId: null,
              releasedAt: null,
              releasedByUserId: null,
              releaseReasonCode: null,
              releaseReasonNote: null,
              createdByUserId: this.session.id,
              createdAt: now,
            })
            const groupId = offered.length > 1 ? this.newGroup(tx, e.businessDate) : null
            offered.forEach((tableId) =>
              this.newAllocation(tx, {
                tableId,
                kind: "HOLD",
                holdId: hold.id,
                groupId,
                startsAt: now,
                bd: e.businessDate,
                holdStart: now,
              }),
            )
            row.status = "HOLD_ACTIVE"
            row.offeredAt = row.offeredAt ?? now
            summary = `Khách chờ nhận bàn ${this.codes(offered)} · giữ ${minutes}'`
          } else if (input.outcome === "OFFER_PENDING") {
            row.status = "OFFERED"
            row.offeredAt = now
            summary = `Đề nghị ${this.codes(offered)}, chờ khách trả lời`
          } else if (input.outcome === "WITHDREW") {
            row.status = "DECLINED"
            row.closedAt = now
            row.closedByUserId = this.session.id
            row.closeReasonCode = "CUSTOMER_WITHDREW"
            summary = "Khách rút khỏi danh sách chờ"
          } else {
            row.status = "WAITING"
          }
          return { entityId: e.id, summary }
        },
      )
    })
  }

  async seatWaitlist(input: SeatWaitlistInput) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.accept_offer")
      this.require("reservation.create")
      this.require("table.assign")
      const entry = this.entry(input.entryId)
      this.checkVersion("waitlist", entry, input.version, "Mục chờ")
      const offer = activeHoldForEntry(this.db, entry.id)
      const allowed =
        entry.kind === "WALK_IN" ? ["WAITING", "HOLD_ACTIVE"] : ["WAITING", "CONTACTING", "OFFERED", "HOLD_ACTIVE"]
      if (!allowed.includes(entry.status) || (entry.status === "HOLD_ACTIVE" && !offer))
        throw new ApiError(409, "WAITLIST_NOT_SEATABLE", "Khách chờ không thể được gán bàn trực tiếp.")
      const linked = entry.reservationId ? this.res(entry.reservationId) : null
      if (linked && (linked.status !== "BOOKED" || linked.businessDate !== entry.businessDate))
        throw new ApiError(409, "BUSINESS_DATE_MISMATCH", "Booking đã đổi. Vui lòng tải lại danh sách chờ.")
      if (linked && activeReservationHold(this.db, linked.id))
        throw new ApiError(409, "BOOKING_ALREADY_ASSIGNED", "Booking đã có bàn.")
      const target = [...new Set(input.tableIds ?? (offer ? holdTableIds(this.db, offer.id) : []))]
      const partySize = linked?.partySize ?? entry.partySize ?? 0
      if (!partySize) throw new ApiError(409, "WAITLIST_DATA_INCOMPLETE", "Thiếu số khách trong mục chờ.")
      return this.commit<{ reservationId: number; groupId: number | null }>(
        { action: "WAITLIST_ASSIGNED_TO_RESERVATION", entityType: "waitlist_entry", undoable: false },
        (tx) => {
          this.assertClaimable(target, {
            bd: entry.businessDate,
            at: linked?.expectedAt ?? this.now,
            partySize,
            ignore: (a) => !!offer && a.holdId === offer.id,
          })
          const source = [...this.db.sources.values()].find((row) => row.code === "OTHER")
          if (!source) throw new ApiError(409, "WAITLIST_BOOKING_SOURCE_MISSING", "Cần cấu hình nguồn booking OTHER.")
          const reservation =
            linked ??
            tx.insert("reservations", {
              organizationId: ORG_ID,
              venueId: VENUE_ID,
              customerId: entry.customerId,
              contactName: entry.contactName,
              contactNameSearch: entry.contactName ? foldVietnamese(entry.contactName) : null,
              sourceId: source.id,
              partySize,
              guestMix: entry.guestMix ?? null,
              expectedAt: this.now,
              businessDate: entry.businessDate,
              customerClassification: "UNCLASSIFIED",
              status: "BOOKED",
              note: entry.note,
              visitId: null,
              checkedInAt: null,
              checkedInByUserId: null,
              closedAt: null,
              closedByUserId: null,
              closeReasonCode: null,
              closeReasonNote: null,
              lateWarnedAt: null,
              lateConfirmedAt: null,
              lateConfirmedByUserId: null,
              noShowWarnedAt: null,
              createdByUserId: this.session.id,
              createdAt: this.now,
              updatedByUserId: null,
              updatedAt: this.now,
            })
          const offerGroupId = offer
            ? (activeAllocations(this.db).find((a) => a.holdId === offer.id && a.groupId)?.groupId ?? null)
            : null
          // Create the replacement first so releasing the offer keeps its group alive.
          const hold = this.createHoldForReservation(tx, reservation, target, offerGroupId)
          if (offer) this.releaseHoldInternal(tx, offer, "STAFF_REASSIGNED", "HOLD_RELEASED")
          const groupId = activeAllocations(this.db).find((row) => row.holdId === hold.id)?.groupId ?? null
          const row = tx.edit("waitlist", entry.id)
          row.kind = "ADVANCE_RESERVATION"
          row.reservationId = reservation.id
          row.customerId = null
          row.contactName = null
          row.partySize = null
          row.guestMix = null
          row.status = "HOLD_ACTIVE"
          row.claimedByUserId = null
          row.claimedAt = null
          row.claimExpiresAt = null
          return {
            entityId: entry.id,
            summary: `Đã gán bàn ${this.codes(target)} cho khách chờ`,
            extra: { reservationId: reservation.id, groupId },
          }
        },
      )
    })
  }

  async cancelWaitlist(entryId: number, version: number, reason: WaitlistCloseReason, note?: string) {
    return this.runSerializedMutation("m", () => {
      this.require("waitlist.cancel")
      const e = this.entry(entryId)
      this.checkVersion("waitlist", e, version, "Mục chờ")
      if (!(ACTIVE_ENTRY as readonly string[]).includes(e.status)) this.fail("Mục chờ đã đóng.", "INVALID_STATE")
      if (note && noteHasPhoneNumber(note)) this.fail(NOTE_PHONE_ERROR)
      return this.commit(
        { action: "WAITLIST_CANCELLED", entityType: "waitlist_entry", undoable: true, reasonCode: reason },
        (tx) => {
          const hold = activeHoldForEntry(this.db, e.id)
          if (hold) this.releaseHoldInternal(tx, hold, "CUSTOMER_CANCELLED", "HOLD_RELEASED")
          const row = tx.edit("waitlist", e.id)
          row.status = "CANCELLED"
          row.closedAt = this.now
          row.closedByUserId = this.session.id
          row.closeReasonCode = reason
          row.closeReasonNote = note?.trim() || null
          row.claimedByUserId = null
          row.claimedAt = null
          row.claimExpiresAt = null
          return { entityId: e.id, summary: `Hủy mục chờ #${e.id}` }
        },
      )
    })
  }

  async setHoldDeadline(holdId: number, version: number, deadlineAt: Date, reason: string) {
    return this.runSerializedMutation("m", () => {
      this.require("hold.set_deadline")
      const h = this.hold(holdId)
      this.checkVersion("holds", h, version, "Giữ bàn")
      if (h.status !== "ACTIVE" || h.holdKind !== "WAITLIST_OFFER")
        this.fail("Chỉ gia hạn giữ bàn cho khách chờ đang hiệu lực.", "INVALID_STATE")
      if (!reason.trim()) this.fail("Ghi lý do gia hạn.")
      if (deadlineAt <= (h.customerConfirmedAt ?? h.startsAt)) this.fail("Hạn mới phải sau thời điểm khách xác nhận.")
      return this.commit(
        { action: "HOLD_DEADLINE_SET", entityType: "table_hold", undoable: true, reasonNote: reason },
        (tx) => {
          const row = tx.edit("holds", h.id)
          row.deadlineAt = deadlineAt
          row.deadlineBasis = "NEGOTIATED"
          row.deadlineSetByUserId = this.session.id
          row.deadlineReason = reason.trim()
          row.deadlineWarnedAt = null
          return {
            entityId: h.id,
            summary: `Gia hạn giữ ${this.codes(holdTableIds(this.db, h.id))} đến ${fmtTime(deadlineAt)}`,
          }
        },
      )
    })
  }

  async releaseHold(holdId: number, version: number, reason: HoldReleaseReason, note?: string) {
    return this.runSerializedMutation("m", () => {
      this.require("hold.release")
      const h = this.hold(holdId)
      this.checkVersion("holds", h, version, "Giữ bàn")
      if (h.status !== "ACTIVE") this.fail("Giữ bàn không còn hiệu lực.", "INVALID_STATE")
      if (reason === "OTHER" && !note?.trim()) this.fail("Ghi rõ lý do.")
      const tables = holdTableIds(this.db, h.id)
      return this.commit(
        { action: "HOLD_RELEASED", entityType: "table_hold", undoable: true, reasonCode: reason, reasonNote: note },
        (tx) => {
          this.releaseHoldInternal(tx, h, reason, "HOLD_RELEASED", note)
          if (h.waitlistEntryId) {
            const e = tx.edit("waitlist", h.waitlistEntryId)
            if (reason === "CUSTOMER_NO_SHOW") {
              e.status = "CANCELLED"
              e.closedAt = this.now
              e.closedByUserId = this.session.id
              e.closeReasonCode = "NO_SHOW_AFTER_ACCEPT"
            } else {
              e.status = "WAITING"
            }
          }
          if (h.reservationId) tx.edit("reservations", h.reservationId)
          return { entityId: h.id, summary: `Nhả giữ ${this.codes(tables)}` }
        },
      )
    })
  }

  /* ================= customers ================= */

  async revealPhone(
    customerId: number,
    reasonCode: string,
    context: { reservationId?: number; entryId?: number },
  ): Promise<PhoneReveal> {
    return this.runSerializedMutation("m", () => {
      this.require("customer.phone.reveal")
      if (!reasonCode.trim()) this.fail("Chọn lý do xem số.")
      const hourAgo = Date.now() - MS.HOUR
      this.db.revealLog = this.db.revealLog.filter((r) => r.at > hourAgo)
      if (this.db.revealLog.filter((r) => r.userId === this.session.id).length >= 30) {
        throw new ApiError(429 as number, "VALIDATION_FAILED", "Đã xem quá 30 số trong 1 giờ. Thử lại sau.")
      }
      const c = this.db.customers.get(customerId)
      if (!c || !c.phoneE164) throw new ApiError(404, "NOT_FOUND", "Khách không có số điện thoại.")
      this.db.revealLog.push({ userId: this.session.id, at: Date.now() })
      const ctx = context.reservationId
        ? ` · booking #${context.reservationId}`
        : context.entryId
          ? ` · mục chờ #${context.entryId}`
          : ""
      this.commit({ action: "CUSTOMER_PHONE_REVEALED", entityType: "customer", undoable: false, reasonCode }, () => ({
        entityId: c.id,
        summary: `Xem SĐT khách #${c.id}${ctx} · lý do: ${reasonCode}`,
      }))
      return { customerId: c.id, phoneE164: c.phoneE164, revealedAt: this.now }
    })
  }

  async revealCustomerPhone(customerId: number, reasonCode: string): Promise<PhoneReveal> {
    return this.revealPhone(customerId, reasonCode, {})
  }

  async updateCustomerNotes(customerId: number, version: number, notes: string) {
    return this.runSerializedMutation("m", () => {
      if (this.session.role === "CASHIER") this.require("reservation.update")
      const c = this.db.customers.get(customerId)
      if (!c) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy khách.")
      this.checkVersion("customers", c, version, "Hồ sơ khách")
      if (noteHasPhoneNumber(notes)) this.fail(NOTE_PHONE_ERROR)
      if (notes.length > 500) this.fail("Ghi chú tối đa 500 ký tự.")
      return this.commit({ action: "CUSTOMER_NOTES_UPDATED", entityType: "customer", undoable: true }, (tx) => {
        const row = tx.edit("customers", c.id)
        row.notes = notes.trim() || null
        return { entityId: c.id, summary: `Sửa ghi chú khách #${c.id}` }
      })
    })
  }

  /* ================= undo / redo ================= */

  private applyCompensation(opId: number, kind: "UNDO_APPLIED" | "REDO_APPLIED") {
    const op = this.db.ops.find((o) => o.id === opId)
    if (!op) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy thao tác.")
    if (!op.isUndoable)
      throw new ApiError(
        422,
        "NOT_UNDOABLE",
        "Thao tác này không hoàn tác được (liên hệ khách, xem SĐT, cảnh báo hệ thống).",
      )
    if (op.compensatedBy) throw new ApiError(422, "NOT_UNDOABLE", "Thao tác đã được hoàn tác trước đó.")
    if (this.session.role !== "OWNER" && this.session.role !== "ADMIN" && op.actorUserId !== this.session.id) {
      throw new ApiError(403, "PERMISSION_DENIED", "Lễ tân chỉ hoàn tác thao tác của chính mình.")
    }
    if (op.businessDate !== businessDateOf(this.now))
      throw new ApiError(422, "NOT_UNDOABLE", "Chỉ hoàn tác trong cùng ngày kinh doanh.")
    for (const entry of op.undo) {
      const current = (this.db[entry.col] as unknown as Map<number, { version: number }>).get(entry.id)
      const curVersion = current?.version ?? 0
      if (curVersion !== entry.afterVersion) {
        const later = this.lastTouch(entry.col, entry.id, op.id)
        throw new ApiError(
          409,
          "UNDO_CONFLICT_MODIFIED",
          `Không thể ${kind === "UNDO_APPLIED" ? "hoàn tác" : "làm lại"} "${op.summary}": dữ liệu đã được ${this.actorText(later)} thay đổi sau đó.`,
          {
            by: this.actorText(later),
            laterSummary: later?.summary ?? null,
          },
        )
      }
    }
    const result = this.commit(
      { action: kind, entityType: op.entityType, undoable: true, compensates: op.id },
      (tx) => {
        for (const entry of [...op.undo].reverse()) tx.restore(entry.col, entry.id, entry.before)
        this.assertNoDoubleBooking(op)
        return { entityId: op.entityId, summary: `${kind === "UNDO_APPLIED" ? "Hoàn tác" : "Làm lại"}: ${op.summary}` }
      },
    )
    op.compensatedBy = result.operationId
    // Hoàn tác nhiều bước: dữ liệu vừa trở về đúng bản trước `op` nhưng số phiên bản tăng thêm, nên thao tác
    // để lại bản đó phải được ghi nhận phiên bản mới — nếu không bước kế tiếp bị coi là "đã thay đổi sau đó".
    for (const { col, id, before } of op.undo) {
      const restoredFrom = (before as { version: number } | undefined)?.version
      const current = (this.db[col] as unknown as Map<number, { version: number }>).get(id)
      if (restoredFrom === undefined || !current) continue
      for (const other of this.db.ops) {
        if (other.id === result.operationId || other.compensatedBy) continue
        for (const entry of other.undo)
          if (entry.col === col && entry.id === id && entry.afterVersion === restoredFrom)
            entry.afterVersion = current.version
      }
    }
    return result
  }

  private assertNoDoubleBooking(op: MockOperation) {
    const touchedTables = new Set<number>()
    for (const e of op.undo) {
      if (e.col === "allocations") {
        const a = this.db.allocations.get(e.id) ?? (e.before as MockAllocation | undefined)
        if (a) touchedTables.add(a.tableId)
      }
    }
    const active = activeAllocations(this.db)
    for (const tableId of touchedTables) {
      const claims = active.filter((a) => a.tableId === tableId)
      const byDate = new Map<string, Set<string>>()
      for (const a of claims) {
        const key = a.visitId ? `v${a.visitId}` : `h${a.holdId}`
        if (!byDate.has(a.businessDate)) byDate.set(a.businessDate, new Set())
        byDate.get(a.businessDate)!.add(key)
      }
      for (const owners of byDate.values()) {
        if (owners.size > 1) {
          throw new ApiError(
            409,
            "TABLE_CONFLICT",
            `Không thể hoàn tác: ${this.codes([tableId])} hiện đã có khách hoặc giữ chỗ khác. Hoàn tác sẽ gây trùng bàn.`,
          )
        }
      }
    }
  }

  async undo(operationId: number) {
    return this.runSerializedMutation("m", () => {
      this.require("operation.undo")
      return this.applyCompensation(operationId, "UNDO_APPLIED")
    })
  }

  async redo(undoOperationId: number) {
    return this.runSerializedMutation("m", () => {
      this.require("operation.undo")
      return this.applyCompensation(undoOperationId, "REDO_APPLIED")
    })
  }

  /* ================= configuration ================= */

  async updateVenueConfig(patch: VenueConfigPatch) {
    return this.runSerializedMutation("m", () => {
      this.require("venue.configure")
      const v = this.venue
      this.checkVersion("venue", v, patch.version, "Cấu hình quán")
      const next = { ...v, ...Object.fromEntries(Object.entries(patch).filter(([, val]) => val !== undefined)) }
      if (next.upcomingWarningMinutes < 1 || next.upcomingWarningMinutes > 240)
        this.fail("Mốc sắp đến phải từ 1 đến 240 phút.")
      if (next.lateWarningMinutes < 1) this.fail("Mốc đến muộn phải từ 1 phút.")
      if (next.noShowWarningMinutes <= next.lateWarningMinutes) this.fail("Mốc không tới phải lớn hơn mốc đến muộn.")
      if (next.waitlistHoldDefaultMinutes < 1 || next.waitlistHoldDefaultMinutes > 240)
        this.fail("Thời gian giữ bàn từ 1 đến 240 phút.")
      if (next.waitlistClaimLeaseSeconds < 30 || next.waitlistClaimLeaseSeconds > 3600)
        this.fail("Phiên liên hệ từ 30 đến 3600 giây.")
      if (
        next.reservationHoldPolicy === "WINDOWED" &&
        !(next.reservationWindowMinutes && next.reservationWindowMinutes >= 15 && next.reservationWindowMinutes <= 720)
      ) {
        this.fail("Chính sách WINDOWED cần khung giữ bàn 15 đến 720 phút.")
      }
      const maxUsed = Math.max(0, ...[...this.db.groups.values()].filter((g) => !g.dissolvedAt).map((g) => g.symbolNo))
      if (next.groupSymbolCount < 1 || next.groupSymbolCount > GROUP_SYMBOL_COUNT_MAX)
        this.fail(`Số ký hiệu ghép từ 1 đến ${GROUP_SYMBOL_COUNT_MAX}.`)
      if (next.groupSymbolCount < maxUsed) this.fail(`Đang dùng ký hiệu số ${maxUsed}, không giảm thấp hơn.`)
      const result = this.commit({ action: "VENUE_CONFIG_UPDATED", entityType: "venue", undoable: true }, (tx) => {
        const row = tx.edit("venue", v.id)
        row.upcomingWarningMinutes = next.upcomingWarningMinutes
        row.lateWarningMinutes = next.lateWarningMinutes
        row.noShowWarningMinutes = next.noShowWarningMinutes
        row.waitlistHoldDefaultMinutes = next.waitlistHoldDefaultMinutes
        row.waitlistClaimLeaseSeconds = next.waitlistClaimLeaseSeconds
        row.reservationHoldPolicy = next.reservationHoldPolicy
        row.reservationWindowMinutes =
          next.reservationHoldPolicy === "SEQUENTIAL" ? null : next.reservationWindowMinutes
        row.groupSymbolCount = next.groupSymbolCount
        return { entityId: v.id, summary: "Cập nhật cấu hình quán" }
      })
      return { ...result, venue: venueConfig(this.db) }
    })
  }

  async updateVenueSettings(input: VenueSettingsUpdate) {
    return this.runSerializedMutation("m", () => {
      this.require("venue.configure")
      if (
        input.quickTimes.length < 1 ||
        input.quickTimes.length > 24 ||
        new Set(input.quickTimes).size !== input.quickTimes.length ||
        input.quickTimes.some(
          (time) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !isWithinBookingReceptionWindow(time),
        )
      )
        this.fail("Cần 1–24 giờ nhanh HH:mm không trùng trong cửa sổ 19:00–01:00.")
      if (input.upcomingMinutes < 1 || input.upcomingMinutes > 240) this.fail("Mốc sắp đến phải từ 1 đến 240 phút.")
      if (input.noShowMinutes <= this.venue.lateWarningMinutes) this.fail("Mốc không tới phải lớn hơn mốc đến muộn.")

      // TU-38: the operating shift, validated exactly as the API does so the mock cannot accept
      // a shift the server would refuse.
      const hasStart = input.businessDayStartLocal !== undefined
      const hasCutoff = input.businessDayCutoffLocal !== undefined
      if (hasStart !== hasCutoff) this.fail("Phải gửi cả giờ mở ca và mốc cắt ca.")
      const startLocal = hasStart
        ? normalizeShiftBoundary(input.businessDayStartLocal!)
        : this.venue.businessDayStartLocal
      const cutoffLocal = hasCutoff
        ? normalizeShiftBoundary(input.businessDayCutoffLocal!)
        : this.venue.businessDayCutoffLocal
      const shiftChanged =
        startLocal !== this.venue.businessDayStartLocal || cutoffLocal !== this.venue.businessDayCutoffLocal
      if (
        hasStart &&
        (!isShiftBoundary(input.businessDayStartLocal!) || !isShiftBoundary(input.businessDayCutoffLocal!))
      )
        this.fail("Giờ mở ca và mốc cắt ca phải có dạng HH:mm hoặc HH:mm:ss.")
      if (shiftChanged) {
        if (!shiftServesBookingWindow(startLocal, cutoffLocal))
          this.fail(`Ca vận hành phải bao trọn cửa sổ nhận booking ${BOOKING_FIRST_SLOT}–${BOOKING_LAST_SLOT}.`)
        const open = [...this.db.visits.values()].filter(
          (visit) => visit.venueId === this.venue.id && visit.endedAt === null,
        ).length
        if (open > 0) this.fail(`Còn ${open} lượt khách đang ngồi. Chỉ đổi ca vận hành khi quán không còn lượt nào mở.`)
      }

      this.quickTimes = [...input.quickTimes]
      this.commit({ action: "VENUE_SETTINGS_UPDATED", entityType: "venue", undoable: false }, (tx) => {
        const row = tx.edit("venue", this.venue.id)
        row.upcomingWarningMinutes = input.upcomingMinutes
        row.noShowWarningMinutes = input.noShowMinutes
        row.businessDayStartLocal = startLocal
        row.businessDayCutoffLocal = cutoffLocal
        return { entityId: row.id, summary: "Cập nhật cấu hình quán" }
      })
      return this.readVenueSettings()
    })
  }

  async updateAutoCounts(input: Partial<AutoCounts>) {
    return this.runSerializedMutation("m", () => {
      this.require("guest_count.auto.configure")
      this.autoCounts = { ...this.autoCounts, ...input }
      return this.readVenueSettings()
    })
  }

  async setSocialEnabled(enabled: boolean) {
    return this.runSerializedMutation("m", () => {
      this.require("venue.social.configure")
      if (!enabled && this.openSocialVisits().length)
        throw new ApiError(
          409,
          "SOCIAL_HAS_OPEN_GROUPS",
          "Khu Social còn nhóm đang mở. Đóng hoặc chuyển hết nhóm rồi mới tắt được.",
        )
      this.socialEnabled = enabled
      this.commit({ action: "VENUE_SETTINGS_UPDATED", entityType: "venue", undoable: false }, () => ({
        entityId: this.venue.id,
        summary: enabled ? "Bật khu Social" : "Tắt khu Social",
      }))
      return this.readVenueSettings()
    })
  }

  private optionalTables() {
    const labelOrder = ["C3", "A7", "G4", "V8", "N5", "N6"]
    const codes = TABLES.flatMap((t) => (t.optional ? [t.code] : []))
    return [...this.db.tables.values()]
      .filter((t) => codes.includes(t.code))
      .sort((a, b) => labelOrder.indexOf(a.code) - labelOrder.indexOf(b.code))
  }

  private readOptionalTables(): OptionalTablesView {
    const tables = this.optionalTables()
    return {
      available: tables.length > 0,
      visible: tables.some((t) => t.status !== "RETIRED"),
      codes: tables.map((t) => t.code),
    }
  }

  private optionalTableBlockers(): OptionalTableBlocker[] {
    const today = businessDateOf(this.now)
    return this.optionalTables().flatMap((t): OptionalTableBlocker[] => {
      const rows = activeAllocations(this.db).filter((a) => a.tableId === t.id)
      if (rows.some((a) => a.kind === "USAGE")) return [{ code: t.code, reason: "OCCUPIED" }]
      const dates = [...this.db.reservations.values()]
        .filter((r) => r.status === "BOOKED" && r.businessDate >= today)
        .filter((r) => {
          const hold = activeReservationHold(this.db, r.id)
          return hold !== null && holdTableIds(this.db, hold.id).includes(t.id)
        })
        .map((r) => r.businessDate)
        .sort()
      if (dates[0]) return [{ code: t.code, reason: "BOOKED", date: dates[0] }]
      return rows.length || layoutGroupsOn(this.db, today).some((g) => g.layoutTableIds!.includes(t.id))
        ? [{ code: t.code, reason: "GROUPED" }]
        : []
    })
  }

  async getOptionalTables() {
    await this.latency("q")
    return this.readOptionalTables()
  }

  async setOptionalTablesVisible(visible: boolean) {
    return this.runSerializedMutation("m", () => {
      this.require("table.spare.configure")
      const tables = this.optionalTables()
      if (!tables.length) throw new ApiError(404, "OPTIONAL_TABLES_UNAVAILABLE", "Quán này không có bàn tuỳ chọn.")
      const blockers = visible ? [] : this.optionalTableBlockers()
      if (blockers.length)
        throw new ApiError(409, "OPTIONAL_TABLE_IN_USE", "Bàn đang dùng nên chưa ẩn được.", { tables: blockers })
      if (this.readOptionalTables().visible !== visible)
        this.commit({ action: "VENUE_SETTINGS_UPDATED", entityType: "venue", undoable: false }, (tx) => {
          for (const t of tables) tx.edit("tables", t.id).status = visible ? "ACTIVE" : "RETIRED"
          return {
            entityId: this.venue.id,
            summary: `${visible ? "Hiện" : "Ẩn"} bàn ${tables.map((t) => t.code).join(", ")}`,
          }
        })
      return this.readOptionalTables()
    })
  }

  async getPaymentAccount() {
    await this.latency("q")
    this.require("venue.settings.manage")
    return structuredClone(this.paymentAccount)
  }

  /** Bản mô phỏng không có menu (xem `waiter-menu-api.ts`), nên không có nhóm nào để chọn. */
  async listOrderingCategories(): Promise<OrderingCategory[]> {
    this.require("venue.settings.manage")
    return []
  }

  async updateVenueSection<K extends keyof VenueSectionUpdates>(section: K, input: VenueSectionUpdates[K]) {
    return this.runSerializedMutation("m", () => {
      this.require("venue.settings.manage")
      if (section === "payment-account") {
        const { accountNumber, ...account } = input as VenueSectionUpdates["payment-account"]
        const accountNumberMasked = accountNumber
          ? `•••${accountNumber.slice(-4)}`
          : this.paymentAccount.accountNumberMasked
        this.paymentAccount = { ...this.paymentAccount, ...account, accountNumberMasked }
        return this.readVenueSettings()
      }
      if (section === "leader-orders")
        throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Leader duyệt đơn cần máy chủ thật.")
      const key = section === "order-cancellation" ? "orderCancellation" : section
      const change = (section === "vat" ? input : { [key]: input }) as Partial<VenueSettingsView>
      this.venueSections = { ...this.venueSections, ...structuredClone(change) }
      this.commit({ action: "VENUE_SETTINGS_UPDATED", entityType: "venue", undoable: false }, () => ({
        entityId: this.venue.id,
        summary: "Cập nhật cấu hình quán",
      }))
      return this.readVenueSettings()
    })
  }

  async setZoneFlags(zoneId: number, version: number, flags: { isBookable: boolean; isWaitingArea: boolean }) {
    return this.runSerializedMutation("m", () => {
      this.require("venue.configure")
      const z = this.db.zones.get(zoneId)
      if (!z) throw new ApiError(404, "NOT_FOUND", "Không tìm thấy khu.")
      this.checkVersion("zones", z, version, z.name)
      if (flags.isBookable && flags.isWaitingArea) this.fail("Khu chờ không thể đồng thời nhận đặt bàn.")
      return this.commit({ action: "ZONE_CONFIG_UPDATED", entityType: "zone", undoable: true }, (tx) => {
        const row = tx.edit("zones", z.id)
        row.isBookable = flags.isBookable
        row.isWaitingArea = flags.isWaitingArea
        return {
          entityId: z.id,
          summary: `${z.name}: ${flags.isBookable ? "nhận khách" : flags.isWaitingArea ? "khu chờ" : "tạm đóng"}`,
        }
      })
    })
  }

  /* ================= system job (simulated 30s backend worker) ================= */

  private tick() {
    if (this.syncTransport?.tryWithLock) {
      this.syncTransport.tryWithLock(() => {
        this.pullSharedState(false)
        this.runTick()
      })
      return
    }
    this.runTick()
  }

  private runTick() {
    const now = this.now
    const bd = businessDateOf(now)
    const venue = this.venue
    for (const visit of this.businessDayWorkerEnabled ? this.db.visits.values() : []) {
      const cutoff = fromVenueLocal(addDays(visit.businessDate, 1), venue.businessDayCutoffLocal)
      cutoff.setUTCSeconds(Number(venue.businessDayCutoffLocal.split(":")[2] ?? 0))
      if (visit.endedAt || cutoff > now) continue
      this.commit(
        {
          action: "VISIT_AUTO_CLOSED_BUSINESS_DAY",
          entityType: "visit",
          undoable: false,
          actorUserId: 0,
          reasonCode: "BUSINESS_DAY_END",
        },
        (tx) => {
          const allocations = activeAllocations(this.db).filter((a) => a.kind === "USAGE" && a.visitId === visit.id)
          for (const allocation of allocations) {
            const row = tx.edit("allocations", allocation.id)
            row.releasedAt = now
            row.releasedByUserId = null
            row.releaseReason = "BUSINESS_DAY_END"
          }
          for (const groupId of new Set(allocations.map((a) => a.groupId))) {
            if (!groupId || activeAllocations(this.db).some((a) => a.groupId === groupId)) continue
            const group = this.db.groups.get(groupId)
            if (group && !group.dissolvedAt && !group.layoutTableIds) {
              const row = tx.edit("groups", groupId)
              row.dissolvedAt = now
              row.dissolvedByUserId = null
            }
          }
          const row = tx.edit("visits", visit.id)
          row.endedAt = now
          row.endedByUserId = null
          row.endReason = "BUSINESS_DAY_END"
          return { entityId: visit.id, summary: `Tự đóng lượt #${visit.id} cuối ngày kinh doanh` }
        },
      )
    }
    for (const r of this.db.reservations.values()) {
      if (r.status !== "BOOKED" || r.businessDate !== bd) continue
      const w = reservationWarning(venue, r, now)
      const hold = activeReservationHold(this.db, r.id)
      const where = hold ? this.codes(holdTableIds(this.db, hold.id)) : "Chưa có bàn"
      if (w.warning && !r.lateWarnedAt) {
        r.lateWarnedAt = now
        this.systemLog(
          "RESERVATION_LATE_WARNING",
          "reservation",
          r.id,
          `${where} · booking ${fmtTime(r.expectedAt)} đến muộn ${venue.lateWarningMinutes}'`,
        )
      }
      if (w.warning === "noshow" && !r.noShowWarnedAt) {
        r.noShowWarnedAt = now
        this.systemLog(
          "RESERVATION_NO_SHOW_WARNING",
          "reservation",
          r.id,
          `${where} · booking ${fmtTime(r.expectedAt)} chưa đến sau ${venue.noShowWarningMinutes}'`,
        )
      }
    }
    for (const h of this.db.holds.values()) {
      if (
        h.status === "ACTIVE" &&
        h.holdKind === "WAITLIST_OFFER" &&
        h.deadlineAt &&
        h.deadlineAt < now &&
        !h.deadlineWarnedAt
      ) {
        h.deadlineWarnedAt = now
        this.systemLog(
          "HOLD_DEADLINE_WARNING",
          "table_hold",
          h.id,
          `${this.codes(holdTableIds(this.db, h.id))} · quá hạn giữ cho khách chờ`,
        )
      }
    }
    for (const e of this.db.waitlist.values()) {
      if (e.status === "CONTACTING" && e.claimExpiresAt && e.claimExpiresAt < now) {
        e.status = e.offeredAt ? "OFFERED" : "WAITING"
        e.claimedByUserId = null
        e.claimedAt = null
        e.claimExpiresAt = null
        e.version += 1
        this.systemLog("WAITLIST_CLAIM_RELEASED", "waitlist_entry", e.id, `Hết phiên liên hệ mục chờ #${e.id}`)
      }
    }
  }

  /* ================= demo controls ================= */

  get conflictArmed() {
    return this.armed
  }

  armConflictOnce() {
    this.armed = true
  }

  reset(): Promise<void> {
    return this.runSerializedMutation("none", () => {
      this.db = seedDb(clock.now())
      this.history = this.createCustomerHistory()
      this.guestCounts.clear()
      this.quickTimes = ["21:00", "21:30", "22:00", "22:30"]
      this.autoCounts = allAutoCounts()
      this.socialEnabled = false
      this.referrers = defaultMockReferrers()
      this.shareholderCustomers.clear()
      this.initPaymentBills()
      this.paymentPaidLog = []
      this.paymentEventLog = []
      this.paymentIdempotency.clear()
      this.paymentIssueIdempotency.clear()
      this.cancelRequests = []
      this.cancelRequestSeq = 1
      this.paymentAuditLog = []
      this.paymentAuditSeq = 1
      this.paymentAttemptKeys = []
      this.paymentFault = {}
      this.seq = venueOf(this.db).changeSeq
      this.emit({
        latestSeq: this.seq,
        action: "RESET",
        entityType: "venue",
        actorKind: "SYSTEM",
        actorUserId: null,
        summary: "Đã nạp lại dữ liệu mẫu",
      })
    })
  }

  /* ================= temporary payment mock (NA-45/46, swap for TU-45/46) ================= */

  private toPayLines(input: SeededPaymentBillInput["lines"]): PayLine[] {
    return input.map((l) => ({
      orderRound: l.orderRound,
      roundTime: l.roundTime,
      roundBy: l.roundBy,
      name: l.name,
      unit: l.unit,
      qty: l.qty,
      unitPriceVnd: l.unitPriceVnd,
      lineTotalVnd: l.qty * l.unitPriceVnd,
      state: l.state,
      ...(l.note ? { note: l.note } : {}),
    }))
  }

  private initPaymentBills() {
    this.paymentMeta.clear()
    const bySignature = new Map(seedPaymentBills().map((b) => [b.tableSignature, b]))
    for (const visit of this.db.visits.values()) {
      if (visit.endedAt || visit.paidMarkedAt) continue
      const tableCodes = visitTableIds(this.db, visit.id).map((id) => this.db.tables.get(id)?.code ?? `#${id}`)
      if (tableCodes.length === 0) continue
      const seed = bySignature.get(paymentTableSignature(tableCodes))
      if (!seed) continue
      const baseCode = `B${String(visit.id).padStart(4, "0")}`
      if (seed.status === "AWAITING_PAYMENT") {
        const issuedAt = seed.pendingAt ?? "21:31"
        const issuedAtDate = atBusinessTime(visit.businessDate, issuedAt)
        this.paymentMeta.set(visit.id, {
          unbilledLines: [],
          bills: [
            {
              billCode: baseCode,
              billStatus: "UNPAID",
              lines: this.toPayLines(seed.lines),
              issuedAt,
              issuedAtDate,
              issuedBy: seed.waiterName,
              issuedByRole: "WAITER",
              ...(seed.pendingAt ? { pendingAt: seed.pendingAt, pendingAtDate: issuedAtDate } : {}),
            },
          ],
          nextBillSeq: 2,
          ...(seed.requestedAt
            ? { requestedAt: seed.requestedAt, requestedAtDate: atBusinessTime(visit.businessDate, seed.requestedAt) }
            : {}),
          waiterName: seed.waiterName,
          versionOffset: 0,
        })
      } else {
        this.paymentMeta.set(visit.id, {
          unbilledLines: this.toPayLines(seed.lines),
          bills: [],
          nextBillSeq: 1,
          ...(seed.pendingAt
            ? { pendingAt: seed.pendingAt, pendingAtDate: atBusinessTime(visit.businessDate, seed.pendingAt) }
            : {}),
          ...(seed.requestedAt
            ? { requestedAt: seed.requestedAt, requestedAtDate: atBusinessTime(visit.businessDate, seed.requestedAt) }
            : {}),
          ...(seed.billRequest
            ? {
                billRequest: {
                  requestedAt: atBusinessTime(visit.businessDate, seed.billRequest.at).toISOString(),
                  byName: seed.billRequest.byName,
                },
              }
            : {}),
          waiterName: seed.waiterName,
          versionOffset: 0,
        })
      }
    }
  }

  private ensurePaymentMeta(visit: VisitRow): PaymentVisitMeta {
    const existing = this.paymentMeta.get(visit.id)
    if (existing) return existing
    const created: PaymentVisitMeta = {
      unbilledLines: [],
      bills: [],
      nextBillSeq: 1,
      waiterName: "Phục vụ",
      versionOffset: 0,
    }
    this.paymentMeta.set(visit.id, created)
    return created
  }

  private paymentVersion(visit: VisitRow, meta: PaymentVisitMeta): number {
    return visit.version + meta.versionOffset
  }

  private hasActiveUnbilledLines(meta: PaymentVisitMeta): boolean {
    return meta.unbilledLines.some((l) => l.state !== "CANCELLED" && l.qty > 0)
  }

  private countActiveUnbilledLines(meta: PaymentVisitMeta): number {
    return meta.unbilledLines.filter((l) => l.state !== "CANCELLED" && l.qty > 0).length
  }

  private deriveSessionStatus(visit: VisitRow, meta: PaymentVisitMeta): VisitPayStatus {
    const hasBills = meta.bills.length > 0
    const hasUnpaidBill = meta.bills.some((b) => b.billStatus === "UNPAID")
    const hasActiveUnbilled = this.hasActiveUnbilledLines(meta)
    if (
      (hasBills && !hasUnpaidBill && !hasActiveUnbilled) ||
      (visit.paidMarkedAt && !hasUnpaidBill && !hasActiveUnbilled)
    ) {
      return "PAID"
    }
    // Derive CLOSED_UNPAID from live visit.endedAt; never cache it on meta.
    if (visit.endedAt) return "CLOSED_UNPAID"
    if (hasActiveUnbilled) return "SERVING"
    if (hasUnpaidBill) return "AWAITING_PAYMENT"
    return "SERVING"
  }

  private isBarAreaVisit(visit: VisitRow, meta: PaymentVisitMeta): boolean {
    const liveIds = visitTableIds(this.db, visit.id)
    const tableIds = liveIds.length > 0 ? liveIds : visitView(this.db, visit).tableIds
    if (tableIds.length > 0) {
      return tableIds.every((id) => {
        const table = this.db.tables.get(id)
        if (!table) return false
        const zone = this.db.zones.get(table.zoneId)
        return zone?.code === "BAR" || /^BAR/i.test(table.code.trim())
      })
    }
    return Boolean(meta.closedTables?.length) && meta.closedTables!.every((code) => /^BAR/i.test(code.trim()))
  }

  private assertBarScope(visit: VisitRow, meta: PaymentVisitMeta) {
    if (this.session.role === "BAR" && !this.isBarAreaVisit(visit, meta)) {
      throw new ApiError(
        403,
        "PERMISSION_DENIED",
        "Bartender chỉ được xem và xuất hóa đơn cho phiên thuộc khu vực quầy Bar.",
      )
    }
  }

  private toCancelRequest(req: CancelRequestInternal): CancelRequest {
    const { requestedByUserId: _omit, ...rest } = req
    return structuredClone(rest)
  }

  private resolveVisitTableInfo(visit: VisitRow, meta: PaymentVisitMeta): PaymentPlace {
    if (this.isSocialVisit(visit)) return { code: `Social · ${this.socialGroupLabel(visit)}`, tables: [], social: true }
    const activeTableIds = visitTableIds(this.db, visit.id)
    const liveTableCodes = activeTableIds.map((id) => this.db.tables.get(id)?.code ?? `#${id}`)
    const viewTableCodes =
      liveTableCodes.length > 0
        ? liveTableCodes
        : meta.closedTables && meta.closedTables.length > 0
          ? meta.closedTables
          : visitView(this.db, visit).tableIds.map((id) => this.db.tables.get(id)?.code ?? `#${id}`)
    const tables = viewTableCodes.length > 0 ? viewTableCodes : [`#${visit.id}`]
    const alloc = activeAllocations(this.db).find((a) => a.visitId === visit.id && a.kind === "USAGE")
    const liveGroupCode = alloc?.groupId
      ? (groupCodeFromSymbol(groupSymbolNo(this.db, alloc.groupId)) ?? undefined)
      : undefined
    const clusterCode = tables.length > 1 ? (liveGroupCode ?? meta.closedClusterCode) : undefined
    return { code: clusterCode ?? tables[0], tables, ...(clusterCode ? { clusterCode } : {}) }
  }

  private billHeading() {
    return {
      venueName: venueConfig(this.db).name,
      venueAddress: this.venueSections.invoice?.address,
      vatLabel: vatLabelOf(MOCK_VAT_RATE_BASIS_POINTS),
    }
  }

  private buildIssuedPayBill(
    visit: VisitRow,
    meta: PaymentVisitMeta,
    record: IssuedBillRecord,
    tableInfo = this.resolveVisitTableInfo(visit, meta),
  ): PayBill {
    const totals = calcBillTotals(record.lines)
    const roundCount = new Set(record.lines.map((l) => l.orderRound)).size
    const status: VisitPayStatus =
      record.billStatus === "PAID" ? "PAID" : visit.endedAt ? "CLOSED_UNPAID" : "AWAITING_PAYMENT"

    return {
      ...this.billHeading(),
      billCode: record.billCode,
      visitId: String(visit.id),
      sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
      code: tableInfo.code,
      tables: [...tableInfo.tables],
      ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
      ...(tableInfo.social ? { social: true as const } : {}),
      status,
      billStatus: record.billStatus,
      lines: structuredClone(record.lines),
      subtotalVnd: totals.subtotalVnd,
      vatVnd: totals.vatVnd,
      preRoundVnd: totals.preRoundVnd,
      roundingVnd: totals.roundingVnd,
      dueVnd: totals.dueVnd,
      version: this.paymentVersion(visit, meta),
      openedAt: fmtTime(visit.startedAt),
      ...(record.pendingAt ? { pendingAt: record.pendingAt } : {}),
      ...(meta.requestedAt ? { requestedAt: meta.requestedAt } : {}),
      issuedAt: record.issuedAt,
      issuedBy: record.issuedBy,
      issuedByRole: record.issuedByRole,
      waiterName: meta.waiterName,
      guests: visit.guestCount,
      roundCount,
      ...(record.paidAt ? { paidAt: record.paidAt } : {}),
      ...(record.paidBy ? { paidBy: record.paidBy } : {}),
      ...(record.manualConfirm !== undefined ? { manualConfirm: record.manualConfirm } : {}),
      ...(record.cancelPending !== undefined ? { cancelPending: record.cancelPending } : {}),
      ...(record.cancelHistory?.length ? { cancelHistory: structuredClone(record.cancelHistory) } : {}),
    }
  }

  private buildUnbilledPayBill(
    visit: VisitRow,
    meta: PaymentVisitMeta,
    tableInfo = this.resolveVisitTableInfo(visit, meta),
  ): PayBill {
    const totals = calcBillTotals(meta.unbilledLines)
    const roundCount = new Set(meta.unbilledLines.map((l) => l.orderRound)).size
    const status = this.deriveSessionStatus(visit, meta)
    return {
      ...this.billHeading(),
      billCode: `B${String(visit.id).padStart(4, "0")}`,
      visitId: String(visit.id),
      sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
      code: tableInfo.code,
      tables: [...tableInfo.tables],
      ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
      ...(tableInfo.social ? { social: true as const } : {}),
      status,
      lines: structuredClone(meta.unbilledLines),
      subtotalVnd: totals.subtotalVnd,
      vatVnd: totals.vatVnd,
      preRoundVnd: totals.preRoundVnd,
      roundingVnd: totals.roundingVnd,
      dueVnd: totals.dueVnd,
      version: this.paymentVersion(visit, meta),
      openedAt: fmtTime(visit.startedAt),
      ...(meta.requestedAt ? { requestedAt: meta.requestedAt } : {}),
      waiterName: meta.waiterName,
      guests: visit.guestCount,
      roundCount,
    }
  }

  private buildPayBill(visit: VisitRow): PayBill {
    const meta = this.ensurePaymentMeta(visit)
    const tableInfo = this.resolveVisitTableInfo(visit, meta)
    const oldestUnpaid = meta.bills.find((b) => b.billStatus === "UNPAID")
    if (oldestUnpaid) return this.buildIssuedPayBill(visit, meta, oldestUnpaid, tableInfo)
    if (meta.bills.length > 0 && !this.hasActiveUnbilledLines(meta)) {
      const latestPaid = meta.bills[meta.bills.length - 1]
      return this.buildIssuedPayBill(visit, meta, latestPaid, tableInfo)
    }
    return this.buildUnbilledPayBill(visit, meta, tableInfo)
  }

  private nextBillCode(visitId: number, meta: PaymentVisitMeta): string {
    const seq = meta.nextBillSeq
    meta.nextBillSeq += 1
    const base = `B${String(visitId).padStart(4, "0")}`
    return seq <= 1 ? base : `${base}-${seq}`
  }

  private lockUnbilledIntoBill(
    visit: VisitRow,
    meta: PaymentVisitMeta,
    issuedBy: string,
    issuedByRole: InvoiceIssuerRole,
  ): IssuedBillRecord {
    const nowTime = fmtTime(this.now)
    const nowDate = new Date(this.now.getTime())
    const record: IssuedBillRecord = {
      billCode: this.nextBillCode(visit.id, meta),
      billStatus: "UNPAID",
      lines: structuredClone(meta.unbilledLines),
      issuedAt: nowTime,
      issuedAtDate: nowDate,
      issuedBy,
      issuedByRole,
      pendingAt: nowTime,
      pendingAtDate: nowDate,
    }
    meta.bills.push(record)
    meta.unbilledLines = []
    meta.versionOffset += 1
    return record
  }

  private recordPaymentAudit(
    action: PaymentAuditAction,
    billCode: string,
    visitId: number,
    opts?: { actor?: string; approver?: string; reason?: string; decisionNote?: string },
  ) {
    const defaultActor = `${this.session.displayName} · ${ROLE_LABEL[this.session.role]}`
    this.paymentAuditLog.unshift({
      id: `aud-${this.paymentAuditSeq++}`,
      action,
      billCode,
      visitId: String(visitId),
      actor: opts?.actor ?? defaultActor,
      ...(opts?.approver ? { approver: opts.approver } : {}),
      ...(opts?.reason ? { reason: opts.reason } : {}),
      ...(opts?.decisionNote ? { decisionNote: opts.decisionNote } : {}),
      at: this.now.toISOString(),
      device: this.session.deviceLabel,
    })
  }

  private pushPaymentEvent(
    type: PaymentNotificationType,
    title: string,
    text: string,
    visitId: number,
    prefix: string,
    billCode?: string,
  ) {
    this.paymentEventLog.unshift({
      id: `${prefix}-${this.seq + 1}-${this.paymentEventLog.length + 1}`,
      type,
      title,
      text,
      time: fmtTime(this.now),
      occurredAt: this.now.toISOString(),
      visitId: String(visitId),
      ...(billCode ? { billCode } : {}),
    })
  }

  private resolvePaymentVisit(visitId: string): { visit: VisitRow; bill: PayBill } {
    const numericId = Number(visitId)
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      throw new ApiError(404, "NOT_FOUND", "Không tìm thấy phiên thanh toán.")
    }
    const visit = this.db.visits.get(numericId)
    if (!visit) {
      throw new ApiError(404, "NOT_FOUND", "Không tìm thấy phiên thanh toán.")
    }
    return { visit, bill: this.buildPayBill(visit) }
  }

  private locateIssuedBill(billCode: string): { visit: VisitRow; meta: PaymentVisitMeta; record: IssuedBillRecord } {
    for (const [visitIdNum, meta] of this.paymentMeta.entries()) {
      const record = meta.bills.find((b) => b.billCode === billCode)
      if (!record) continue
      const visit = this.db.visits.get(visitIdNum)
      if (visit) return { visit, meta, record }
    }
    throw new ApiError(404, "NOT_FOUND", `Không tìm thấy hóa đơn ${billCode}.`)
  }

  private requirePaymentRead() {
    if (!roleCan(this.session.role, "payment.collect") && !roleCan(this.session.role, "order.read")) {
      throw new ApiError(403, "PERMISSION_DENIED", "Tài khoản không có quyền xem thanh toán.")
    }
  }

  private requireInvoiceIssuer() {
    const allowed: RoleCode[] = ["WAITER", "BAR", "CASHIER", "OWNER", "ADMIN"]
    if (!allowed.includes(this.session.role) || !roleCan(this.session.role, "order.read")) {
      throw new ApiError(403, "PERMISSION_DENIED", "Tài khoản không có quyền xuất hóa đơn.")
    }
  }

  setPaymentTestFault(patch: { nextConfirm?: "net" | "dup" | null; qrFound?: boolean; billDelayMs?: number }) {
    if (patch.nextConfirm === null) delete this.paymentFault.nextConfirm
    else if (patch.nextConfirm !== undefined) this.paymentFault.nextConfirm = patch.nextConfirm
    if (patch.qrFound !== undefined) this.paymentFault.qrFound = patch.qrFound
    if (patch.billDelayMs !== undefined) this.paymentFault.billDelayMs = patch.billDelayMs
  }

  simulatePaymentVersionBump(visitId: string) {
    const { visit } = this.resolvePaymentVisit(visitId)
    const meta = this.ensurePaymentMeta(visit)
    meta.versionOffset += 1
  }

  getPaymentAttemptKeys(): string[] {
    return [...this.paymentAttemptKeys]
  }

  addPaymentOrderRound(
    visitId: string,
    lines: {
      name: string
      unit: string
      qty: number
      unitPriceVnd: number
      state?: PayLine["state"]
      note?: string
      roundTime?: string
      roundBy?: string
    }[],
  ): SessionBills {
    if (this.syncTransport) this.pullSharedState(false)
    const { visit } = this.resolvePaymentVisit(visitId)
    if (visit.endedAt) {
      throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc, không thể gọi thêm món.")
    }
    const meta = this.ensurePaymentMeta(visit)
    const allExistingRounds = [
      ...meta.bills.flatMap((b) => b.lines.map((l) => l.orderRound)),
      ...meta.unbilledLines.map((l) => l.orderRound),
    ]
    const nextRound = (allExistingRounds.length > 0 ? Math.max(...allExistingRounds) : 0) + 1
    const roundTime = fmtTime(this.now)
    const roundBy = this.session.displayName
    for (const l of lines) {
      meta.unbilledLines.push({
        orderRound: nextRound,
        roundTime: l.roundTime ?? roundTime,
        roundBy: l.roundBy ?? roundBy,
        name: l.name,
        unit: l.unit,
        qty: l.qty,
        unitPriceVnd: l.unitPriceVnd,
        lineTotalVnd: l.qty * l.unitPriceVnd,
        state: l.state ?? "SERVED",
        ...(l.note ? { note: l.note } : {}),
      })
    }
    // Như máy chủ: gọi thêm món thì báo tính tiền tự bỏ.
    delete meta.billRequest
    meta.versionOffset += 1
    const tableInfo = this.resolveVisitTableInfo(visit, meta)
    this.seq += 1
    this.emit({
      latestSeq: this.seq,
      action: "PAYMENT_ORDER_ADDED",
      entityType: "visit",
      actorKind: "USER",
      actorUserId: this.session.id,
      summary: `${tableInfo.code} · gọi thêm món`,
    })
    return {
      visitId: String(visit.id),
      sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
      code: tableInfo.code,
      tables: [...tableInfo.tables],
      ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
      ...(tableInfo.social ? { social: true as const } : {}),
      status: this.deriveSessionStatus(visit, meta),
      unbilledLineCount: this.countActiveUnbilledLines(meta),
      bills: meta.bills.map((r) => this.buildIssuedPayBill(visit, meta, r, tableInfo)),
      version: this.paymentVersion(visit, meta),
    }
  }

  /** Báo tính tiền của một lượt khách, cho sơ đồ Phục vụ của bản mô phỏng. */
  private billRequestOf(visitId: number | null | undefined) {
    const request = visitId ? this.paymentMeta.get(visitId)?.billRequest : undefined
    return request ? { requestedAt: new Date(request.requestedAt), byName: request.byName } : null
  }

  async listPaymentOpen(): Promise<PayBillSummary[]> {
    await this.latency("q")
    this.requirePaymentRead()
    const open: PayBillSummary[] = []
    for (const visit of this.db.visits.values()) {
      if (visit.endedAt) continue
      const meta = this.ensurePaymentMeta(visit)
      if (this.session.role === "BAR" && !this.isBarAreaVisit(visit, meta)) continue
      const sessionStatus = this.deriveSessionStatus(visit, meta)
      if (sessionStatus === "PAID" || sessionStatus === "CLOSED_UNPAID") continue
      const tableInfo = this.resolveVisitTableInfo(visit, meta)
      const unpaidBills = meta.bills.filter((b) => b.billStatus === "UNPAID")
      const primaryUnpaid = unpaidBills[0]
      const dueVnd =
        unpaidBills.length > 0
          ? unpaidBills.reduce((sum, b) => sum + calcBillTotals(b.lines).dueVnd, 0) +
            calcBillTotals(meta.unbilledLines).dueVnd
          : calcBillTotals(meta.unbilledLines).dueVnd
      const hasOrderLines = unpaidBills.some((b) => b.lines.length > 0) || meta.unbilledLines.length > 0
      open.push({
        visitId: String(visit.id),
        billCode: primaryUnpaid?.billCode ?? `B${String(visit.id).padStart(4, "0")}`,
        sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
        code: tableInfo.code,
        tables: [...tableInfo.tables],
        ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
        ...(tableInfo.social ? { social: true as const } : {}),
        status: sessionStatus,
        openedAt: fmtTime(visit.startedAt),
        ...(primaryUnpaid?.pendingAt ? { pendingAt: primaryUnpaid.pendingAt } : {}),
        ...(meta.requestedAt ? { requestedAt: meta.requestedAt } : {}),
        ...(primaryUnpaid?.issuedAt ? { issuedAt: primaryUnpaid.issuedAt } : {}),
        ...(primaryUnpaid?.issuedBy ? { issuedBy: primaryUnpaid.issuedBy } : {}),
        unpaidBillCount: unpaidBills.length,
        waiterName: meta.waiterName,
        guests: visit.guestCount,
        dueVnd,
        hasOrderLines,
        version: this.paymentVersion(visit, meta),
        ...(meta.billRequest ? { billRequest: meta.billRequest } : {}),
      })
    }
    return sortOpenBills(open)
  }

  async getPaymentBill(visitId: string): Promise<PayBill> {
    if (this.paymentFault.billDelayMs && this.paymentFault.billDelayMs > 0) {
      await sleep(this.paymentFault.billDelayMs)
    } else {
      await this.latency("q")
    }
    this.requirePaymentRead()
    const { visit, bill } = this.resolvePaymentVisit(visitId)
    this.assertBarScope(visit, this.ensurePaymentMeta(visit))
    return bill
  }

  async previewPaymentBill(visitId: string): Promise<PreviewBill> {
    await this.latency("q")
    this.requirePaymentRead()
    const { visit } = this.resolvePaymentVisit(visitId)
    const meta = this.ensurePaymentMeta(visit)
    this.assertBarScope(visit, meta)
    const tableInfo = this.resolveVisitTableInfo(visit, meta)
    const totals = calcBillTotals(meta.unbilledLines)
    return {
      ...this.billHeading(),
      visitId: String(visit.id),
      sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
      code: tableInfo.code,
      tables: [...tableInfo.tables],
      ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
      ...(tableInfo.social ? { social: true as const } : {}),
      lines: structuredClone(meta.unbilledLines),
      subtotalVnd: totals.subtotalVnd,
      vatVnd: totals.vatVnd,
      preRoundVnd: totals.preRoundVnd,
      roundingVnd: totals.roundingVnd,
      dueVnd: totals.dueVnd,
      version: this.paymentVersion(visit, meta),
    }
  }

  async issuePaymentInvoice(visitId: string, version: number, idempotencyKey: string): Promise<PayBill> {
    return this.runSerializedMutation("m", () => {
      this.requireInvoiceIssuer()
      const { visit } = this.resolvePaymentVisit(visitId)
      const meta = this.ensurePaymentMeta(visit)
      this.assertBarScope(visit, meta)
      const fingerprint = `${visitId}:${version}:ISSUE`
      const existing = this.paymentIssueIdempotency.get(idempotencyKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Khóa idempotency đã được sử dụng cho lần xuất hóa đơn khác.")
        }
        return structuredClone(existing.bill)
      }

      const sessionStatus = this.deriveSessionStatus(visit, meta)
      if (sessionStatus === "CLOSED_UNPAID" || visit.endedAt) {
        throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc, không thể xuất hóa đơn.")
      }
      if (this.paymentVersion(visit, meta) !== version) {
        throw new ApiError(409, "VERSION_CONFLICT", "Phiên vừa được cập nhật trên thiết bị khác.")
      }
      if (!this.hasActiveUnbilledLines(meta)) {
        throw new ApiError(409, "INVALID_STATE", "Không có món mới chưa chốt bill để xuất hóa đơn.")
      }

      const issuerRole = this.session.role as InvoiceIssuerRole
      const record = this.lockUnbilledIntoBill(visit, meta, this.session.displayName, issuerRole)
      const tableInfo = this.resolveVisitTableInfo(visit, meta)
      const issuedBill = this.buildIssuedPayBill(visit, meta, record, tableInfo)
      this.paymentIssueIdempotency.set(idempotencyKey, { fingerprint, bill: issuedBill })

      this.seq += 1
      this.pushPaymentEvent(
        "INVOICE_ISSUED",
        "Đã đưa hóa đơn",
        `${issuedBill.code} · Đã đưa hóa đơn · ${record.issuedBy} · ${record.issuedAt}`,
        visit.id,
        "inv",
        record.billCode,
      )
      this.recordPaymentAudit("INVOICE_ISSUED", record.billCode, visit.id)
      this.emit({
        latestSeq: this.seq,
        action: "PAYMENT_INVOICE_ISSUED",
        entityType: "visit",
        actorKind: "USER",
        actorUserId: this.session.id,
        summary: `${issuedBill.code} · đã đưa hóa đơn (${record.billCode})`,
      })
      return structuredClone(issuedBill)
    })
  }

  async getPaymentSessionBills(visitId: string): Promise<SessionBills> {
    await this.latency("q")
    this.requirePaymentRead()
    const { visit } = this.resolvePaymentVisit(visitId)
    const meta = this.ensurePaymentMeta(visit)
    this.assertBarScope(visit, meta)
    const tableInfo = this.resolveVisitTableInfo(visit, meta)
    return {
      visitId: String(visit.id),
      sessionCode: `S-${String(visit.id).padStart(4, "0")}`,
      code: tableInfo.code,
      tables: [...tableInfo.tables],
      ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
      ...(tableInfo.social ? { social: true as const } : {}),
      status: this.deriveSessionStatus(visit, meta),
      unbilledLineCount: this.countActiveUnbilledLines(meta),
      bills: meta.bills.map((r) => this.buildIssuedPayBill(visit, meta, r, tableInfo)),
      version: this.paymentVersion(visit, meta),
      ...(meta.billRequest ? { billRequest: meta.billRequest } : {}),
    }
  }

  async createPaymentPrebill(visitId: string, version: number): Promise<PayBill> {
    return this.runSerializedMutation("m", () => {
      this.requirePaymentRead()
      const { visit, bill } = this.resolvePaymentVisit(visitId)
      const meta = this.ensurePaymentMeta(visit)
      const sessionStatus = this.deriveSessionStatus(visit, meta)
      if (sessionStatus === "PAID") {
        throw new ApiError(409, "INVALID_STATE", "Bill này đã được thanh toán.")
      }
      if (sessionStatus === "CLOSED_UNPAID") {
        throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc (đã trả bàn) nhưng chưa ghi nhận thu tiền.")
      }
      if (this.paymentVersion(visit, meta) !== version) {
        throw new ApiError(409, "VERSION_CONFLICT", "Bill vừa được cập nhật trên thiết bị khác.")
      }
      if (sessionStatus === "SERVING") {
        const issuerRole: InvoiceIssuerRole = roleCan(this.session.role, "order.read")
          ? (this.session.role as InvoiceIssuerRole)
          : "CASHIER"
        const record = this.lockUnbilledIntoBill(visit, meta, this.session.displayName, issuerRole)
        this.seq += 1
        this.emit({
          latestSeq: this.seq,
          action: "PAYMENT_PREBILL_CREATED",
          entityType: "visit",
          actorKind: "USER",
          actorUserId: this.session.id,
          summary: `${bill.code} · tạo tạm tính`,
        })
        return this.buildIssuedPayBill(visit, meta, record)
      }
      return this.buildPayBill(visit)
    })
  }

  async requestPayment(visitId: string): Promise<void> {
    return this.runSerializedMutation("m", () => {
      this.require("order.read")
      const { visit, bill } = this.resolvePaymentVisit(visitId)
      const meta = this.ensurePaymentMeta(visit)
      const sessionStatus = this.deriveSessionStatus(visit, meta)
      if (sessionStatus === "PAID") {
        throw new ApiError(409, "INVALID_STATE", "Bill này đã được thanh toán.")
      }
      if (sessionStatus === "CLOSED_UNPAID") {
        throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc (đã trả bàn) nhưng chưa ghi nhận thu tiền.")
      }
      const nowTime = fmtTime(this.now)
      const nowDate = new Date(this.now.getTime())
      if (!meta.requestedAt) {
        meta.requestedAt = nowTime
        meta.requestedAtDate = nowDate
      }
      if (sessionStatus === "SERVING" && meta.bills.length === 0) {
        const issuerRole = this.session.role as InvoiceIssuerRole
        this.lockUnbilledIntoBill(visit, meta, this.session.displayName, issuerRole)
      } else {
        meta.versionOffset += 1
      }
      this.seq += 1
      this.emit({
        latestSeq: this.seq,
        action: "PAYMENT_REQUESTED",
        entityType: "visit",
        actorKind: "USER",
        actorUserId: this.session.id,
        summary: `${bill.code} · gửi yêu cầu thanh toán`,
      })
    })
  }

  private finalizePaidBill(
    visit: VisitRow,
    meta: PaymentVisitMeta,
    record: IssuedBillRecord,
    billView: PayBill,
    method: "CASH" | "TRANSFER",
    manual: boolean,
    staff: string,
    confirmedAt: string,
  ) {
    record.billStatus = "PAID"
    record.paidAt = confirmedAt
    record.paidAtDate = new Date(this.now.getTime())
    record.paidMethod = method
    record.paidBy = staff
    record.manualConfirm = manual
    record.cancelPending = false
    if (record.cancelHistory?.length) {
      const recollectedAt = this.now.toISOString()
      for (const entry of record.cancelHistory) {
        if (!entry.recollectedAt) entry.recollectedAt = recollectedAt
      }
    }

    const allBillsPaid = meta.bills.length > 0 && meta.bills.every((b) => b.billStatus === "PAID")
    const shouldCloseVisit = allBillsPaid && !this.hasActiveUnbilledLines(meta)

    if (shouldCloseVisit && !visit.endedAt) {
      meta.closedTables = [...billView.tables]
      meta.closedClusterCode = billView.clusterCode
      this.commit({ action: "VISIT_ENDED", entityType: "visit", undoable: false, silent: true }, (tx) => {
        const allocs = activeAllocations(this.db).filter((a) => a.visitId === visit.id)
        meta.lastClosedAllocIds = allocs.map((a) => a.id)
        allocs.forEach((a) => this.release(tx, a, "GUEST_LEFT"))
        this.dissolveOrphanGroups(
          tx,
          allocs.map((a) => a.groupId),
        )
        const row = tx.edit("visits", visit.id)
        if (!row.paidMarkedAt) {
          row.paidMarkedAt = this.now
          row.paidMarkedByUserId = this.session.id
        }
        row.endedAt = this.now
        row.endedByUserId = this.session.id
        row.endReason = "GUEST_LEFT"
        return { entityId: visit.id, summary: `Thanh toán ${billView.code} · bàn về Trống` }
      })
    } else {
      meta.versionOffset += 1
    }

    this.paymentPaidLog.unshift({
      id: `paid-${record.billCode}-${this.seq + 1}-${this.paymentPaidLog.length + 1}`,
      type: "PAID",
      title: "Đã thanh toán",
      text: `${billView.code} · ${formatVnd(billView.dueVnd)} · ${method === "CASH" ? "Tiền mặt" : "Chuyển khoản QR"}`,
      time: confirmedAt,
      occurredAt: this.now.toISOString(),
      visitId: billView.visitId,
      billCode: record.billCode,
    })
  }

  private commitPayment(
    visitId: string,
    method: "CASH" | "TRANSFER",
    manual: boolean,
    givenVnd: number,
    version: number,
    idempotencyKey: string,
    billCode?: string,
  ): Receipt {
    this.require("payment.collect")
    this.paymentAttemptKeys.push(idempotencyKey)
    const fingerprint = `${visitId}:${billCode ?? ""}:${method}:${manual ? 1 : 0}:${method === "CASH" ? givenVnd : 0}:${version}`
    const existing = this.paymentIdempotency.get(idempotencyKey)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Khóa idempotency đã được sử dụng cho một thao tác khác.")
      }
      return structuredClone(existing.receipt)
    }

    if (this.paymentFault.nextConfirm === "net") {
      this.paymentFault.nextConfirm = undefined
      throw new ApiError(0, "NETWORK_ERROR", "Không gửi được tới máy chủ")
    }

    const { visit } = this.resolvePaymentVisit(visitId)
    const meta = this.ensurePaymentMeta(visit)
    const sessionStatus = this.deriveSessionStatus(visit, meta)

    let targetRecord: IssuedBillRecord | undefined
    if (billCode !== undefined) {
      targetRecord = meta.bills.find((b) => b.billCode === billCode)
      if (!targetRecord) {
        throw new ApiError(404, "NOT_FOUND", `Không tìm thấy hóa đơn ${billCode} trong phiên.`)
      }
    } else {
      targetRecord = meta.bills.find((b) => b.billStatus === "UNPAID")
      if (!targetRecord) {
        if (sessionStatus === "PAID") {
          if (this.paymentFault.nextConfirm === "dup") this.paymentFault.nextConfirm = undefined
          const lastPaid = meta.bills[meta.bills.length - 1]
          throw new ApiError(409, "DUPLICATE_PAYMENT", "Bill này đã được thanh toán trên thiết bị khác", {
            confirmedBy: lastPaid?.paidBy ?? "Thu ngân khác",
            confirmedAt: lastPaid?.paidAt ?? fmtTime(this.now),
          })
        }
        if (sessionStatus === "CLOSED_UNPAID" || visit.endedAt) {
          throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc (đã trả bàn) nhưng chưa ghi nhận thu tiền.")
        }
        throw new ApiError(
          409,
          "INVALID_STATE",
          "Phiên chưa tạo tạm tính (Chờ thanh toán), chưa thể xác nhận thu tiền.",
        )
      }
    }

    if (targetRecord.billStatus === "PAID") {
      if (this.paymentFault.nextConfirm === "dup") this.paymentFault.nextConfirm = undefined
      throw new ApiError(409, "DUPLICATE_PAYMENT", "Bill này đã được thanh toán trên thiết bị khác", {
        confirmedBy: targetRecord.paidBy ?? "Thu ngân khác",
        confirmedAt: targetRecord.paidAt ?? fmtTime(this.now),
      })
    }
    if (visit.endedAt) {
      throw new ApiError(409, "INVALID_STATE", "Phiên đã kết thúc (đã trả bàn) nhưng chưa ghi nhận thu tiền.")
    }
    if (this.paymentVersion(visit, meta) !== version) {
      throw new ApiError(409, "VERSION_CONFLICT", "Bill vừa được cập nhật, vui lòng tải lại.")
    }

    const billView = this.buildIssuedPayBill(visit, meta, targetRecord)
    if (billView.lines.length === 0) {
      throw new ApiError(409, "INVALID_STATE", "Phiên chưa có dữ liệu món trong bản mô phỏng.")
    }
    if (method === "CASH" && (!Number.isSafeInteger(givenVnd) || givenVnd < billView.dueVnd)) {
      throw new ApiError(400, "VALIDATION_FAILED", "Số tiền khách đưa chưa đủ.")
    }

    if (this.paymentFault.nextConfirm === "dup") {
      this.paymentFault.nextConfirm = undefined
      const dupAt = fmtTime(this.now)
      this.finalizePaidBill(visit, meta, targetRecord, billView, method, manual, "Hà · Thu ngân", dupAt)
      throw new ApiError(409, "DUPLICATE_PAYMENT", "Bill này đã được thanh toán trên thiết bị khác", {
        confirmedBy: "Thu ngân Hà",
        confirmedAt: dupAt,
      })
    }

    const confirmedAt = fmtTime(this.now)
    const staff = `${this.session.displayName} · ${ROLE_LABEL[this.session.role]}`
    const receipt: Receipt = {
      venueName: billView.venueName,
      billCode: billView.billCode,
      visitId: billView.visitId,
      sessionCode: billView.sessionCode,
      code: billView.code,
      tables: [...billView.tables],
      ...(billView.clusterCode ? { clusterCode: billView.clusterCode } : {}),
      method,
      manual,
      givenVnd: method === "CASH" ? givenVnd : billView.dueVnd,
      changeVnd: method === "CASH" ? givenVnd - billView.dueVnd : 0,
      preRoundVnd: billView.preRoundVnd,
      dueVnd: billView.dueVnd,
      confirmedAt,
      confirmedBy: staff,
    }

    this.finalizePaidBill(visit, meta, targetRecord, billView, method, manual, staff, confirmedAt)
    this.paymentIdempotency.set(idempotencyKey, { fingerprint, receipt })
    this.recordPaymentAudit("PAID", billView.billCode, visit.id)

    this.seq += 1
    this.emit({
      latestSeq: this.seq,
      action: "PAYMENT_CONFIRMED",
      entityType: "visit",
      actorKind: "USER",
      actorUserId: this.session.id,
      summary: `Đã ghi nhận thanh toán ${billView.code}`,
    })
    return structuredClone(receipt)
  }

  async confirmPaymentCash(
    visitId: string,
    givenVnd: number,
    version: number,
    idempotencyKey: string,
    billCode?: string,
  ): Promise<Receipt> {
    return this.runSerializedMutation("m", () =>
      this.commitPayment(visitId, "CASH", false, givenVnd, version, idempotencyKey, billCode),
    )
  }

  async confirmPaymentTransfer(
    visitId: string,
    manual: boolean,
    version: number,
    idempotencyKey: string,
    billCode?: string,
  ): Promise<Receipt> {
    return this.runSerializedMutation("m", () =>
      this.commitPayment(visitId, "TRANSFER", manual, 0, version, idempotencyKey, billCode),
    )
  }

  private hasReopenConflict(tableId: number, visitBd: BusinessDate): boolean {
    const currentBd = businessDateOf(this.now)
    if (blockingAllocations(this.db, tableId, visitBd).length > 0) return true
    if (currentBd !== visitBd && blockingAllocations(this.db, tableId, currentBd).length > 0) return true
    return activeAllocations(this.db).some((a) => a.tableId === tableId && a.kind === "USAGE")
  }

  private revertPaidBillToUnpaid(visit: VisitRow, meta: PaymentVisitMeta, record: IssuedBillRecord): CancelEffect {
    const wasVisitEnded = visit.endedAt !== null
    const wasCountedClosedTurn = wasVisitEnded && visit.endReason === "GUEST_LEFT"
    let tableRestored = false
    if (wasVisitEnded) {
      const tracked = meta.lastClosedAllocIds?.length
        ? meta.lastClosedAllocIds
            .map((id) => this.db.allocations.get(id))
            .filter((a): a is NonNullable<typeof a> =>
              Boolean(a && a.releasedAt !== null && a.releaseReason === "GUEST_LEFT"),
            )
        : []
      const releasedAllocs =
        tracked.length > 0
          ? tracked
          : [...this.db.allocations.values()].filter(
              (a) =>
                a.visitId === visit.id &&
                a.kind === "USAGE" &&
                a.releasedAt !== null &&
                a.releaseReason === "GUEST_LEFT",
            )
      if (releasedAllocs.some((a) => this.hasReopenConflict(a.tableId, visit.businessDate))) {
        throw new ApiError(409, "CONFLICT", "Bàn đang có khách khác sử dụng, không thể mở lại phiên.")
      }
      this.commit({ action: "PAYMENT_CANCELLED", entityType: "visit", undoable: false, silent: true }, (tx) => {
        for (const alloc of releasedAllocs) {
          const aRow = tx.edit("allocations", alloc.id)
          aRow.releasedAt = null
          aRow.releasedByUserId = null
          aRow.releaseReason = null
          tableRestored = true
          if (alloc.groupId !== null) {
            const grp = this.db.groups.get(alloc.groupId)
            if (grp && grp.dissolvedAt && !grp.layoutTableIds) {
              const gRow = tx.edit("groups", grp.id)
              gRow.dissolvedAt = null
              gRow.dissolvedByUserId = null
            }
          }
        }
        const vRow = tx.edit("visits", visit.id)
        vRow.endedAt = null
        vRow.endedByUserId = null
        vRow.endReason = null
        vRow.paidMarkedAt = null
        vRow.paidMarkedByUserId = null
        return { entityId: visit.id, summary: `Mở lại phiên sau khi hủy ${record.billCode}` }
      })
      meta.lastClosedAllocIds = undefined
    } else {
      this.seq += 1
    }

    record.billStatus = "UNPAID"
    record.paidAt = undefined
    record.paidAtDate = undefined
    record.paidMethod = undefined
    record.paidBy = undefined
    record.manualConfirm = undefined
    record.cancelPending = false
    meta.versionOffset += 1
    return {
      sessionReopened: wasVisitEnded,
      closedTurnsDelta: wasCountedClosedTurn ? -1 : 0,
      tableRestored,
    }
  }

  async requestPaymentCancel(billCode: string, reason: string): Promise<CancelRequest> {
    return this.runSerializedMutation("m", () => {
      if (this.session.role !== "CASHIER") {
        throw new ApiError(403, "PERMISSION_DENIED", "Chỉ Thu ngân mới được gửi yêu cầu hủy thanh toán.")
      }
      const trimmed = reason.trim()
      if (!trimmed) {
        throw new ApiError(400, "VALIDATION_FAILED", "Vui lòng nhập lý do yêu cầu hủy thanh toán.")
      }
      const { visit, meta, record } = this.locateIssuedBill(billCode)
      if (record.billStatus !== "PAID") {
        throw new ApiError(409, "INVALID_STATE", "Chỉ có thể yêu cầu hủy bill đã thanh toán.")
      }
      if (record.cancelPending || this.cancelRequests.some((r) => r.billCode === billCode && r.status === "PENDING")) {
        throw new ApiError(409, "INVALID_STATE", "Bill này đang có yêu cầu hủy chờ duyệt.")
      }
      const billView = this.buildIssuedPayBill(visit, meta, record)
      const req: CancelRequestInternal = {
        id: `cr-${this.cancelRequestSeq++}`,
        billCode,
        visitId: String(visit.id),
        code: billView.code,
        dueVnd: billView.dueVnd,
        reason: trimmed,
        requestedBy: `${this.session.displayName} · ${ROLE_LABEL[this.session.role]}`,
        requestedByUserId: this.session.id,
        requestedAt: this.now.toISOString(),
        status: "PENDING",
      }
      this.cancelRequests.unshift(req)
      record.cancelPending = true
      meta.versionOffset += 1
      this.seq += 1
      this.pushPaymentEvent(
        "CANCEL_REQUESTED",
        "Yêu cầu hủy bill",
        `${billView.code} (${billCode}) · ${trimmed}`,
        visit.id,
        "creq",
        billCode,
      )
      this.recordPaymentAudit("CANCEL_REQUESTED", billCode, visit.id, {
        actor: req.requestedBy,
        reason: trimmed,
      })
      this.emit({
        latestSeq: this.seq,
        action: "PAYMENT_CANCEL_REQUESTED",
        entityType: "visit",
        actorKind: "USER",
        actorUserId: this.session.id,
        summary: `${billView.code} (${billCode}) · yêu cầu hủy thanh toán`,
      })
      return this.toCancelRequest(req)
    })
  }

  async listMyPaymentCancelRequests(billCode?: string): Promise<CancelRequest[]> {
    await this.latency("q")
    this.require("payment.collect")
    return this.cancelRequests
      .filter((r) => r.requestedByUserId === this.session.id && (!billCode || r.billCode === billCode))
      .map((r) => this.toCancelRequest(r))
  }

  async listPaymentCancelRequests(): Promise<CancelRequest[]> {
    await this.latency("q")
    this.require("audit.read")
    return this.cancelRequests.map((r) => this.toCancelRequest(r))
  }

  async decidePaymentCancel(requestId: string, approve: boolean, note?: string): Promise<CancelRequest> {
    return this.runSerializedMutation("m", () => {
      this.require("audit.read")
      const req = this.cancelRequests.find((r) => r.id === requestId)
      if (!req) {
        throw new ApiError(404, "NOT_FOUND", "Không tìm thấy yêu cầu hủy thanh toán.")
      }
      if (req.status !== "PENDING") {
        throw new ApiError(409, "INVALID_STATE", "Yêu cầu hủy này đã được xử lý trước đó.")
      }
      const { visit, meta, record } = this.locateIssuedBill(req.billCode)
      const decider = `${this.session.displayName} · ${ROLE_LABEL[this.session.role]}`
      const trimmedNote = note?.trim() || undefined

      if (approve) {
        if (record.billStatus !== "PAID") {
          throw new ApiError(409, "INVALID_STATE", "Bill không còn ở trạng thái Đã thanh toán.")
        }
        const effect = this.revertPaidBillToUnpaid(visit, meta, record)
        const decidedAt = this.now.toISOString()
        req.status = "APPROVED"
        req.decidedBy = decider
        req.decidedAt = decidedAt
        if (trimmedNote) req.decisionNote = trimmedNote
        req.effect = effect
        record.cancelHistory ??= []
        record.cancelHistory.unshift({
          kind: "APPROVED",
          requestId: req.id,
          reason: req.reason,
          actor: req.requestedBy,
          approver: decider,
          ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
          at: decidedAt,
        })
        this.pushPaymentEvent(
          "CANCEL_DECIDED",
          "Đã duyệt hủy thanh toán",
          `${req.code} (${req.billCode}) · quay lại Chờ thanh toán`,
          visit.id,
          "cdec",
          req.billCode,
        )
        this.recordPaymentAudit("CANCEL_APPROVED", req.billCode, visit.id, {
          actor: req.requestedBy,
          approver: decider,
          reason: req.reason,
          ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
        })
        this.emit({
          latestSeq: this.seq,
          action: "PAYMENT_CANCELLED",
          entityType: "visit",
          actorKind: "USER",
          actorUserId: this.session.id,
          summary: `Đã duyệt hủy thanh toán ${req.code} (${req.billCode})`,
        })
      } else {
        req.status = "REJECTED"
        req.decidedBy = decider
        req.decidedAt = this.now.toISOString()
        if (trimmedNote) req.decisionNote = trimmedNote
        record.cancelPending = false
        meta.versionOffset += 1
        this.seq += 1
        this.pushPaymentEvent(
          "CANCEL_DECIDED",
          "Từ chối hủy thanh toán",
          `${req.code} (${req.billCode}) · giữ Đã thanh toán`,
          visit.id,
          "cdec",
          req.billCode,
        )
        this.recordPaymentAudit("CANCEL_REJECTED", req.billCode, visit.id, {
          actor: req.requestedBy,
          approver: decider,
          reason: req.reason,
          ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
        })
        this.emit({
          latestSeq: this.seq,
          action: "PAYMENT_CANCEL_REJECTED",
          entityType: "visit",
          actorKind: "USER",
          actorUserId: this.session.id,
          summary: `Từ chối hủy thanh toán ${req.code} (${req.billCode})`,
        })
      }
      return this.toCancelRequest(req)
    })
  }

  async cancelPaidBill(billCode: string, reason: string): Promise<CancelEffect> {
    return this.runSerializedMutation("m", () => {
      const allowed: RoleCode[] = ["RECEPTIONIST", "ADMIN", "OWNER"]
      if (!allowed.includes(this.session.role)) {
        throw new ApiError(403, "PERMISSION_DENIED", "Chỉ Lễ tân / Quản trị mới được hủy bill đã thanh toán trực tiếp.")
      }
      const trimmed = reason.trim()
      if (!trimmed) {
        throw new ApiError(400, "VALIDATION_FAILED", "Vui lòng nhập lý do hủy thanh toán.")
      }
      const { visit, meta, record } = this.locateIssuedBill(billCode)
      if (record.billStatus !== "PAID") {
        throw new ApiError(409, "INVALID_STATE", "Chỉ có thể hủy bill đã thanh toán.")
      }
      const billView = this.buildIssuedPayBill(visit, meta, record)
      const effect = this.revertPaidBillToUnpaid(visit, meta, record)
      const actor = `${this.session.displayName} · ${ROLE_LABEL[this.session.role]}`
      const decidedAt = this.now.toISOString()
      const pendingReq = this.cancelRequests.find((r) => r.billCode === billCode && r.status === "PENDING")
      record.cancelHistory ??= []
      record.cancelHistory.unshift({
        kind: "DIRECT",
        ...(pendingReq ? { requestId: pendingReq.id } : {}),
        reason: trimmed,
        actor,
        at: decidedAt,
      })
      if (pendingReq) {
        pendingReq.status = "APPROVED"
        pendingReq.decidedBy = actor
        pendingReq.decidedAt = decidedAt
        pendingReq.decisionNote = trimmed
        pendingReq.effect = effect
      }
      this.pushPaymentEvent(
        "CANCEL_DECIDED",
        "Đã hủy thanh toán",
        `${billView.code} (${billCode}) · ${trimmed}`,
        visit.id,
        "cdir",
        billCode,
      )
      this.recordPaymentAudit("CANCELLED_DIRECT", billCode, visit.id, { reason: trimmed })
      this.emit({
        latestSeq: this.seq,
        action: "PAYMENT_CANCELLED",
        entityType: "visit",
        actorKind: "USER",
        actorUserId: this.session.id,
        summary: `Hủy thanh toán ${billView.code} (${billCode})`,
      })
      return effect
    })
  }

  async listPaidPaymentBills(): Promise<PaidBillSummary[]> {
    await this.latency("q")
    const allowed: RoleCode[] = ["RECEPTIONIST", "ADMIN", "OWNER"]
    if (!allowed.includes(this.session.role)) {
      throw new ApiError(403, "PERMISSION_DENIED", "Chỉ Lễ tân / Quản trị mới được xem danh sách bill đã thu.")
    }
    const currentBd = businessDateOf(this.now)
    const paid: { summary: PaidBillSummary; paidAtMs: number }[] = []
    for (const [visitIdNum, meta] of this.paymentMeta.entries()) {
      const visit = this.db.visits.get(visitIdNum)
      if (!visit) continue
      const tableInfo = this.resolveVisitTableInfo(visit, meta)
      for (const record of meta.bills) {
        if (record.billStatus !== "PAID") continue
        const shiftBd = record.paidAtDate ? businessDateOf(record.paidAtDate) : visit.businessDate
        if (shiftBd !== currentBd) continue
        paid.push({
          paidAtMs: record.paidAtDate?.getTime() ?? 0,
          summary: {
            billCode: record.billCode,
            visitId: String(visit.id),
            code: tableInfo.code,
            tables: [...tableInfo.tables],
            ...(tableInfo.clusterCode ? { clusterCode: tableInfo.clusterCode } : {}),
            ...(tableInfo.social ? { social: true as const } : {}),
            dueVnd: calcBillTotals(record.lines).dueVnd,
            method: record.paidMethod ?? "CASH",
            paidAt: record.paidAt ?? "",
            paidBy: record.paidBy ?? "",
          },
        })
      }
    }
    paid.sort((a, b) => b.paidAtMs - a.paidAtMs || b.summary.billCode.localeCompare(a.summary.billCode))
    return paid.map((item) => item.summary)
  }

  async listPaymentAudit(billCode?: string): Promise<PaymentAuditEntry[]> {
    await this.latency("q")
    if (!roleCan(this.session.role, "payment.collect") && this.session.role !== "RECEPTIONIST") {
      throw new ApiError(403, "PERMISSION_DENIED", "Tài khoản không có quyền xem nhật ký thanh toán.")
    }
    const list = billCode ? this.paymentAuditLog.filter((entry) => entry.billCode === billCode) : this.paymentAuditLog
    return structuredClone(list)
  }

  async listPaymentNotifications(): Promise<PaymentNotification[]> {
    await this.latency("q")
    this.requirePaymentRead()
    const items: PaymentNotification[] = []
    for (const [visitIdNum, meta] of this.paymentMeta.entries()) {
      const visit = this.db.visits.get(visitIdNum)
      if (!visit) continue
      const tableInfo = this.resolveVisitTableInfo(visit, meta)
      const displayCode = tableInfo.code
      const sessionStatus = this.deriveSessionStatus(visit, meta)

      const allLines: { scope: string; line: PayLine; index: number }[] = [
        ...meta.unbilledLines.map((line, index) => ({ scope: `u-${visit.id}`, line, index })),
        ...meta.bills.flatMap((b) => b.lines.map((line, index) => ({ scope: b.billCode, line, index }))),
      ]
      for (const { scope, line, index } of allLines) {
        if (line.state === "CANCELLED") {
          const timeStr = line.roundTime ?? fmtTime(visit.startedAt)
          items.push({
            id: `cancel-${scope}-${index}`,
            type: "CANCELLED_ITEM",
            title: "Đã hủy món",
            text: `${displayCode} · ${line.qty}× ${line.name}${line.note ? ` · ${line.note}` : ""}`,
            time: timeStr,
            occurredAt: atBusinessTime(visit.businessDate, timeStr).toISOString(),
            visitId: String(visit.id),
          })
        }
      }

      if (sessionStatus !== "PAID" && sessionStatus !== "CLOSED_UNPAID") {
        if (meta.requestedAt) {
          const reqDate = meta.requestedAtDate ?? atBusinessTime(visit.businessDate, meta.requestedAt)
          items.push({
            id: `req-B${String(visit.id).padStart(4, "0")}`,
            type: "PAYMENT_REQUEST",
            title: "Gọi thanh toán",
            text: `${displayCode} · PV ${meta.waiterName} gửi yêu cầu`,
            time: meta.requestedAt,
            occurredAt: reqDate.toISOString(),
            visitId: String(visit.id),
          })
        }
        for (const record of meta.bills) {
          if (record.billStatus === "UNPAID" && record.pendingAt) {
            const pendDate = record.pendingAtDate ?? atBusinessTime(visit.businessDate, record.pendingAt)
            const totals = calcBillTotals(record.lines)
            items.push({
              id: `pend-${record.billCode}`,
              type: "AWAITING_PAYMENT",
              title: "Chờ thanh toán",
              text: `${displayCode} · đã tạm tính ${formatVnd(totals.dueVnd)}`,
              time: record.pendingAt,
              occurredAt: pendDate.toISOString(),
              visitId: String(visit.id),
              billCode: record.billCode,
            })
          }
        }
      }
    }
    items.push(...this.paymentPaidLog, ...this.paymentEventLog)
    return items.sort((a, b) => (b.occurredAt ?? b.time).localeCompare(a.occurredAt ?? a.time))
  }

  async checkPaymentTransfer(visitId: string): Promise<{ found: boolean }> {
    await this.latency("m")
    this.require("payment.collect")
    this.resolvePaymentVisit(visitId)
    return { found: Boolean(this.paymentFault.qrFound) }
  }

  async simulateRemoteActivity(): Promise<string> {
    return this.runSerializedMutation("m", () => {
      const remote = this.db.users.get(REMOTE_USER_ID)!
      const mine = [...this.db.ops]
        .reverse()
        .find((o) => o.actorUserId === this.session.id && o.isUndoable && !o.compensatedBy)
      const target = mine?.undo.find(
        (e) => (e.col === "reservations" || e.col === "visits") && (this.db[e.col] as Map<number, unknown>).has(e.id),
      )
      if (mine && target) {
        const label = target.col === "reservations" ? "booking" : "lượt ghé"
        this.commit(
          {
            action: target.col === "reservations" ? "RESERVATION_UPDATED" : "VISIT_UPDATED",
            entityType: target.col === "reservations" ? "reservation" : "visit",
            undoable: false,
            actorUserId: remote.id,
          },
          (tx) => {
            const row = tx.edit(target.col as "reservations" | "visits", target.id)
            row.note = `${row.note ? `${row.note} · ` : ""}Đã xác nhận lại với khách (${remote.deviceLabel})`
            return { entityId: target.id, summary: `Cập nhật ghi chú ${label}` }
          },
        )
        return `${remote.displayName} (${remote.deviceLabel}) vừa sửa ${label} liên quan tới "${mine.summary}". Thử Hoàn tác để xem cảnh báo xung đột.`
      }
      const bd = businessDateOf(this.now)
      const free = [...this.db.tables.values()].filter((t) => {
        const zone = this.db.zones.get(t.zoneId)!
        return (
          t.kind === "TABLE" &&
          t.status === "ACTIVE" &&
          !t.isSpare &&
          zone.isBookable &&
          blockingAllocations(this.db, t.id, bd).length === 0
        )
      })
      if (!free.length) return `${remote.displayName}: không còn bàn trống để mô phỏng.`
      const t = free[Math.floor(Math.random() * free.length)]
      this.commit({ action: "WALKIN_SEATED", entityType: "visit", undoable: false, actorUserId: remote.id }, (tx) => {
        const v = tx.insert("visits", {
          organizationId: ORG_ID,
          venueId: VENUE_ID,
          origin: "WALK_IN",
          customerId: null,
          contactName: null,
          guestCount: 2,
          startedAt: this.now,
          businessDate: bd,
          endedAt: null,
          endedByUserId: null,
          endReason: null,
          mergedIntoVisitId: null,
          paidMarkedAt: null,
          paidMarkedByUserId: null,
          note: null,
          createdByUserId: remote.id,
          createdAt: this.now,
        })
        this.newAllocation(tx, { tableId: t.id, kind: "USAGE", visitId: v.id, startsAt: this.now, bd })
        return { entityId: v.id, summary: `Walk-in ${t.code} · 2 khách` }
      })
      return `${remote.displayName} (${remote.deviceLabel}) vừa nhận Walk-in vào ${t.code}.`
    })
  }
}

/** 20/12/2026: sáu cổ đông + hai nhân viên mẫu, như dữ liệu demo của máy chủ. */
function defaultMockReferrers(): ReferrerView[] {
  const names = ["Mr Việt", "Mr Bình", "Mr Luân", "Mr Lee Kung", "Mr Quang", "Mr Nam"]
  const shareholders = names.map((name, index): ReferrerView => ({
    id: index + 1,
    kind: "SHAREHOLDER",
    displayName: name,
    staffRole: null,
    label: name,
    isActive: true,
    version: 1,
  }))
  const staff: ReferrerView[] = [
    { id: 7, kind: "STAFF", displayName: "Bằng", staffRole: "PV", label: "Bằng - PV", isActive: true, version: 1 },
    { id: 8, kind: "STAFF", displayName: "Đức", staffRole: "LT", label: "Đức - LT", isActive: true, version: 1 },
  ]
  return [...shareholders, ...staff]
}

function mockReferrerName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim()
  if (!name || name.length > MAX_REFERRER_NAME_LENGTH) {
    throw new ApiError(400, "INVALID_REFERRER_NAME", `Tên phải có từ 1 đến ${MAX_REFERRER_NAME_LENGTH} ký tự.`)
  }
  return name
}
