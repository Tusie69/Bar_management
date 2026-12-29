/**
 * View models returned by the API layer (what the UI renders).
 * They are derived from the DDL rows, never contain raw phone numbers, and
 * map 1:1 to the REST payloads proposed in src/services/contracts.ts.
 */
import type { VenueFeatures } from "./venue-features"
import type { AutoCounts, ManualCounts } from "./auto-counts"
import type { GuestMix, GuestMixKey } from "./guest-mix"
import type { QuickNotes } from "./quick-notes"
import type { SocialView } from "./social"
import type { BusinessDate } from "@/lib/time"
import type {
  BookingSourceCode,
  BookingClassification,
  ContactAttemptChannel,
  ContactOutcome,
  DeadlineBasis,
  ReservationCloseReason,
  ReservationHoldPolicy,
  ReservationStatus,
  RoleCode,
  TableKind,
  TableStatus,
  VisitEndReason,
  VisitOrigin,
  WaitlistChannel,
  WaitlistKind,
  WaitlistPreferenceMode,
  WaitlistStatus,
} from "./enums"
import type { SeatingStyle, ZoneCode } from "./venue-layout"

export interface SessionUser {
  id: number
  displayName: string
  role: RoleCode
  deviceLabel: string
  /** Mock admin scope; HTTP capabilities are determined by the server session. */
  accessLevel?: "WRITE" | "READ_ONLY"
  adminScope?: "ORGANIZATION" | "VENUE"
}

export interface AnonymousVisitQuery {
  from: string
  to: string
  page?: number
  pageSize?: number
}
export interface AnonymousVisit {
  visitId: number
  displayCode: string
  tableLabel: string
  guestCount: number
  seatedAt: string
  businessDate: string
  version: number
}
export interface AnonymousVisitsResult {
  visits: AnonymousVisit[]
  page: number
  pageSize: number
  hasMore: boolean
}
export interface DuplicateCustomer {
  id: number
  displayName: string | null
  maskedPhone: string | null
  version: number
  visitCount: number
  bookingCount: number
}
export interface DuplicateCustomerPair {
  source: DuplicateCustomer
  target: DuplicateCustomer
}
export interface DuplicateCustomersResult {
  pairs: DuplicateCustomerPair[]
  page: number
  pageSize: number
  total: number
  canMerge: boolean
  canDismiss: boolean
}
export interface AssignAnonymousVisitInput {
  visitId: number
  version: number
  phone: string
  displayName?: string
  idempotencyKey?: string
}
export interface AssignmentUndo {
  operationId: number
  visitId: number
  version: number
  previousCustomerId: null
}
export interface AnonymousAssignmentResult {
  visitId: number
  version: number
  customer: DuplicateCustomer
  customerCreated: boolean
  undo: AssignmentUndo
}
export interface UndoAnonymousAssignmentResult {
  visitId: number
  customerId: null
  version: number
  operationId: number
}
export interface DuplicateDecisionInput {
  sourceCustomerId: number
  targetCustomerId: number
  sourceVersion: number
  targetVersion: number
  idempotencyKey?: string
}
export interface CustomerMergeResult {
  sourceCustomerId: number
  targetCustomerId: number
  sourceVersion: number
  targetVersion: number
  moved: Record<string, number>
  operationId: number
}
export interface DuplicateDismissalResult {
  sourceCustomerId: number
  targetCustomerId: number
  operationId: number
}

export interface VenueConfig {
  id: number
  version: number
  name: string
  timezone: string
  businessDayStartLocal: string
  businessDayCutoffLocal: string
  upcomingWarningMinutes: number
  lateWarningMinutes: number
  noShowWarningMinutes: number
  waitlistHoldDefaultMinutes: number
  waitlistClaimLeaseSeconds: number
  reservationHoldPolicy: ReservationHoldPolicy
  reservationWindowMinutes: number | null
  groupSymbolCount: number
  changeSeq: number
  settings?: { quick_times: string[]; upcoming_minutes: number; no_show_minutes: number }
}

export interface VenueSettingsView {
  quickTimes: string[]
  upcomingMinutes: number
  noShowMinutes: number
  /** TU-38 — the operating shift, "HH:MM:SS", as `venues` stores it. */
  businessDayStartLocal: string
  businessDayCutoffLocal: string
  /** 21/12/2026: từng số của cửa sổ Đếm khách tự đếm hay Lễ tân tự điền. Máy chủ cũ không trả = tự đếm hết. */
  autoCounts?: AutoCounts
  /** 22/12/2026: khu Social đang bật. Máy chủ cũ không trả = chưa có khu Social. */
  socialEnabled?: boolean
  /** Đợt 2 (404): mức VAT áp cho bill xuất từ lúc này, 800 = 8%. Máy chủ cũ không trả. */
  vatRateBasisPoints?: number
  /** Đợt 2 (001): tính năng riêng của quán. Máy chủ cũ không trả = theo mặc định của quán. */
  features?: VenueFeatures
  /** Đợt 2 (403): phần đầu bill. Địa chỉ trống = không in dòng địa chỉ. */
  invoice?: { address: string }
  /** Đợt 2 (207): màn gọi món. `null` ở mục nào thì mục đó theo mặc định. */
  ordering?: VenueOrdering
  /** Q35 (25/12/2026): hủy món đã làm xong phải có người duyệt. Máy chủ cũ không trả = tắt. */
  orderCancellation?: { readyNeedsApproval: boolean }
  /** Đợt 4: đơn của Phục vụ phải chờ leader duyệt. Máy chủ cũ không trả = tắt. */
  leaderOrders?: { enabled: boolean }
}

export interface VenueOrdering {
  defaultCategoryCode: string | null
  quickNotes: QuickNotes | null
}

/** Nhóm món để chọn trên trang Cấu hình. */
export interface OrderingCategory {
  code: string
  name: string
}

/** Đợt 2 (402): tài khoản nhận tiền của quán. Số tài khoản đầy đủ không bao giờ được trả về. */
export interface PaymentAccountView {
  bankBin: string | null
  accountNumberMasked: string | null
  accountName: string | null
  /** `null` = chưa khai, nội dung chuyển khoản dùng `defaultShortName`. */
  venueShortName: string | null
  defaultShortName: string
  isDemo: boolean
}

export interface ZoneView {
  id: number
  version: number
  code: ZoneCode
  name: string
  isBookable: boolean
  isWaitingArea: boolean
}

export interface TableView {
  id: number
  version: number
  code: string
  displayName: string
  zoneId: number
  zoneCode: ZoneCode
  kind: TableKind
  capacity: number
  seqNo: number | null
  isSpare: boolean
  status: TableStatus
  x: number
  y: number
  w: number
  h: number
  seating: SeatingStyle | "bar" | undefined
}

export interface CombinationView {
  id: number
  code: string
  displayName: string
  memberIds: number[]
  capacity: number
  pendingConfirmation: boolean | null
}

export interface BookingSourceView {
  id: number | null
  code: BookingSourceCode
  name: string
}

export interface Catalog {
  venue: VenueConfig
  zones: ZoneView[]
  tables: TableView[]
  combinations: CombinationView[]
  sources: BookingSourceView[]
}

/* ---------------- Floor ---------------- */

export type TableLiveState =
  | "free"
  | "reserved"
  | "upcoming"
  | "late"
  | "late_confirmed"
  | "noshow"
  | "seated"
  | "hold"
  | "hold_overdue"
  | "oos"
  | "spare"

/**
 * Module Phục vụ 1 (v1.1) — sáu trạng thái của một lượt khách.
 *
 * Khác hẳn `TableLiveState`: cái kia nói về chỗ ngồi theo cách Lễ tân nhìn
 * (trống, đã đặt, tới muộn…), cái này nói về đoàn khách đang ngồi theo cách
 * Phục vụ nhìn (đang chờ đồ, đang dùng, đang thanh toán). Hai từ vựng khác
 * nhau, nên hai kiểu khác nhau — gộp lại là mời người sau thêm "đang chờ đồ"
 * vào bảng màu của Lễ tân.
 *
 * Giá trị do MÁY CHỦ tính và gửi xuống; web không tự suy ra từ đồng hồ máy.
 */
export type WaiterVisitPhase =
  | "ARRIVED"
  | "ORDERING"
  | "AWAITING_FOOD"
  | "DINING"
  /** TU-45: đã chốt bill, CHƯA nhận tiền. Khác "PAYMENT" (đã thanh toán). */
  | "AWAITING_PAYMENT"
  | "PAYMENT"
  | "CHECKED_OUT"

export type BookingWarning = "late" | "noshow" | null

/**
 * Feedback 04/12/2026: phiên của một bàn trong ngày. Nhãn, không phải thứ tự.
 * 14/12/2026: tối đa 5 phiên (trước đây 3), cùng giới hạn với máy chủ (migration 0063).
 */
export type SessionNo = 1 | 2 | 3 | 4 | 5
export const SESSION_NUMBERS: readonly SessionNo[] = [1, 2, 3, 4, 5]
export const MAX_SESSION_NO = 5

export function isSessionNo(value: unknown): value is SessionNo {
  return typeof value === "number" && (SESSION_NUMBERS as readonly number[]).includes(value)
}

/**
 * Một phiên của bàn, đủ để cửa sổ đặt bàn tô màu ba icon phiên và để ô bàn biết "phiên khác
 * sắp tới".
 *
 * `state` do MÁY CHỦ tính riêng cho từng phiên, bằng đúng công thức mà ô bàn dùng, nên màu icon
 * phiên không thể lệch với màu ô bàn.
 */
export interface TableSessionView {
  sessionNo: SessionNo
  kind: ClaimView["kind"]
  state: TableLiveState
  displayName: string
  partySize: number
  /** Khách theo tệp; null khi bản ghi chưa phân loại. */
  guestMix?: GuestMix | null
  /** Giờ khách báo sẽ đến, hoặc giờ vào bàn với phiên đang sử dụng. */
  arrivalAt: Date
  reservationId: number | null
  visitId: number | null
  /** Phiên bản của chỗ giữ, để check-in phiên khác ngay tại ô bàn (chốt 05/12/2026). */
  version: number
  /**
   * Chỗ giữ đầy đủ của phiên (feedback 05/12/2026): bấm số phiên thì cửa sổ bàn hiện phiên này
   * với đủ thao tác. Thiếu ở nguồn cũ — khi đó cửa sổ bàn chỉ mở booking của phiên.
   */
  claim?: ClaimView
}

export interface ClaimView {
  kind: "visit" | "reservation" | "waitlist_hold"
  visitId: number | null
  reservationId: number | null
  waitlistEntryId: number | null
  /**
   * 14/12/2026: chỗ giữ từ Bàn chờ là một booking — `version` là phiên bản mục chờ, còn đây là phiên bản
   * booking (dùng khi kéo thả đổi bàn/ghép/đổi chỗ). Booking thường thì không có (dùng `version`).
   */
  reservationVersion?: number | null
  holdId: number | null
  /** Hồ sơ khách đang gắn; null = chưa gắn. Vắng = nguồn không cho biết (sơ đồ Phục vụ, máy chủ cũ). */
  customerId?: number | null
  displayName: string
  phoneLast3: string | null
  partySize: number
  /** Khách theo tệp; null khi bản ghi chưa phân loại. */
  guestMix?: GuestMix | null
  /** Visit start, reservation expected time, or hold confirmation time. */
  startsAt: Date
  deadlineAt: Date | null
  paid: boolean
  origin: VisitOrigin | null
  tableIds: number[]
  groupId: number | null
  symbolNo?: number | null
  groupDisplayCode?: string | null
  turnNo?: number | null
  flags?: Array<"BIRTHDAY" | "NEW" | "RETURNING" | "VIP">
  warning: BookingWarning
  minutesLate: number
  sourceCode: BookingSourceCode | null
  note: string | null
  version: number
  lateConfirmedAt?: Date | null
  canCall?: boolean
  reservedExpectedAt?: Date | null
  iconKeys?: string[]
  contactedAt?: Date | null
  contactStatus?: "CONTACTED" | "NO_ANSWER" | null
  honorific?: "MR" | "MS" | null
  /** Phiên mà chỗ giữ này thuộc về. `undefined` ở các nguồn chưa mang phiên. */
  sessionNo?: SessionNo
  /**
   * 20/12/2026: tag phụ của booking — cổ đông (nguồn Cổ đông, có thể nhiều người) hoặc nhân viên
   * (nguồn Nhân sự). Vắng/rỗng ở walk-in, Phục vụ và dữ liệu cũ.
   */
  referrers?: BookingReferrer[]
}

/* ---------------- Tag phụ của nguồn đặt bàn (20/12/2026) ---------------- */

export type ReferrerKind = "SHAREHOLDER" | "STAFF"
/** Vai nhân viên: Lễ tân, Phục vụ, Bar, Thu ngân, Kho, Quản lý. */
export type StaffRole = "LT" | "PV" | "BAR" | "TN" | "KHO" | "QL" | "GS"

/** Một tag phụ đã gắn vào booking. `label` là nhãn lúc đặt ("Mr Việt", "Bằng - PV"). */
export interface BookingReferrer {
  id: number
  kind: ReferrerKind
  label: string
}

/** Một dòng trong danh mục cổ đông / nhân viên của quán. */
export interface ReferrerView {
  id: number
  kind: ReferrerKind
  displayName: string
  staffRole: StaffRole | null
  label: string
  isActive: boolean
  version: number
}

/** Bàn đã báo Thu ngân là muốn trả tiền: ai báo, lúc nào. Tên ở đây là của nhân viên. */
export interface BillRequestView {
  requestedAt: Date
  byName: string
}

export interface FloorTableState {
  tableId: number
  seatedTurnCount?: number
  claimOwner?: "GROUP" | "TABLE" | null
  state: TableLiveState
  claim: ClaimView | null
  /**
   * Mọi phiên đang sống của bàn, theo số phiên. `claim` là phiên ĐƯỢC HIỂN THỊ và luôn nằm
   * trong danh sách này. Rỗng khi bàn trống; `undefined` ở nguồn không mang phiên (sơ đồ Phục vụ).
   */
  sessions?: TableSessionView[]
  /** Seated but the business day already rolled over: "bàn chưa nhả từ hôm trước". */
  staleFromPreviousDay: boolean
  /**
   * Chỉ có trong phép chiếu của Phục vụ (`GET /tables/service`). `undefined` ở
   * các màn khác nghĩa là "endpoint này không tính trạng thái lượt khách",
   * không phải "bàn chưa có trạng thái".
   */
  waiterPhase?: WaiterVisitPhase | null
  /**
   * Chỉ có trong phép chiếu của Phục vụ: giờ đặt gần nhất của bàn (bàn đã đặt hiện như bàn trống).
   * Chỉ giờ, không tên hay mã booking. Vắng ở màn Lễ tân nên các luật theo giờ đặt không chạy ở đó.
   */
  nextBookingAt?: Date | null
  /** Chỉ có trong phép chiếu của Phục vụ: bàn đã báo tính tiền. Vắng ở máy chủ cũ và ở màn Lễ tân. */
  billRequest?: BillRequestView | null
  /** Đợt 4, chỉ ở phép chiếu của Phục vụ: số đơn chờ leader duyệt của lượt khách và giờ gửi của đơn cũ nhất. */
  pendingOrderCount?: number
  oldestPendingAt?: Date | null
  /** Đợt 4: phục vụ được leader giao bàn này. */
  assignee?: { membershipId: number; name: string } | null
}

/** One row of table_allocations, resolved for display (history + timeline). */
export interface AllocationView {
  allocationId: number
  tableId: number
  kind: "HOLD" | "USAGE"
  holdKind: "RESERVATION" | "WAITLIST_OFFER" | null
  reservationId: number | null
  visitId: number | null
  waitlistEntryId: number | null
  /** Claim start: seating time for usage, expected time for a booking hold, confirmation time for a waitlist hold. */
  startsAt: Date
  /** Deadline of a waitlist hold. */
  deadlineAt: Date | null
  releasedAt: Date | null
  releaseReason: string | null
  name: string
  partySize: number | null
  symbolNo: number | null
  warning: BookingWarning
}

export interface FloorGroup {
  id: number
  /** Layout version; guest commands use claim.version instead. */
  version?: number
  name?: string
  zoneId?: number
  totalSeats?: number
  state?: TableLiveState
  isOutOfService?: boolean
  claim?: ClaimView | null
  seatedTurnCount?: number
  completedTurnCount?: number
  currentTurnNo?: number | null
  businessDate?: BusinessDate
  symbolNo: number
  /** Authoritative, stable label supplied by the floor projection (for example G01). */
  displayCode?: string
  tableIds: number[]
}

export interface FloorState {
  at: Date
  businessDate: BusinessDate
  tables: FloorTableState[]
  groups: FloorGroup[]
  changeSeq: number
  /** 22/12/2026: khu Social; vắng hoặc `null` khi đang tắt. */
  social?: SocialView | null
}

export type AvailabilityStatus =
  "available" | "too_small" | "reserved" | "occupied_unknown_end" | "spare" | "oos" | "not_bookable" | "past"

export interface TableAvailability {
  tableId: number
  status: AvailabilityStatus
  reason: string
  claimStartsAt: Date | null
  /** Informational only; no seating duration is inferred. */
  bookingConflicts?: { reservationId: number; expectedAt: Date }[]
}

export interface CombinationAvailability {
  combinationId: number
  available: boolean
  capacity: number
  reason: string
}

export interface AvailabilityResult {
  at: Date
  businessDate: BusinessDate
  partySize: number
  policy: ReservationHoldPolicy
  tables: TableAvailability[]
  combinations: CombinationAvailability[]
}

/* ---------------- Reservations / visits ---------------- */

export type BookedSubState = "CHO_PHAN_BAN" | "CHO_BAN" | "DANG_GIU_BAN"

export interface ReservationView {
  id: number
  version: number
  customerId: number | null
  displayName: string
  /** WF-01: false when displayName is only a fallback and no name is stored. */
  hasGuestName: boolean
  phoneLast3: string | null
  partySize: number
  /** Khách theo tệp; null khi bản ghi chưa phân loại. */
  guestMix?: GuestMix | null
  expectedAt: Date
  businessDate: BusinessDate
  classification: BookingClassification
  guestType: "REGULAR" | "NEW" | null
  isBirthday: boolean
  /** Phiên 1/2/3 của bàn (feedback 04/12/2026). Vắng mặt ở nguồn cũ, đọc như phiên 1. */
  sessionNo?: SessionNo
  status: ReservationStatus
  sourceCode: BookingSourceCode
  socialPlatform?: string | null
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  note: string | null
  tableIds: number[]
  holdId: number | null
  symbolNo: number | null
  subState: BookedSubState | null
  warning: BookingWarning
  minutesLate: number
  waitlistEntryId: number | null
  visitId: number | null
  checkedInAt: Date | null
  closedAt: Date | null
  closeReasonCode: ReservationCloseReason | null
  closeReasonNote: string | null
  createdAt: Date | null
  createdByName: string
  lateConfirmedAt: Date | null
  canCall?: boolean
  /** 20/12/2026: tag phụ (cổ đông / nhân viên). */
  referrers?: BookingReferrer[]
}

export interface ReceptionSearchResult {
  businessDate: BusinessDate
  query: { last3?: string; name?: string }
  bookings: Array<{ id: number; displayName: string; phoneLast3: string | null; tableIds: number[] }>
  waitlist: Array<{
    id: number
    reservationId: number | null
    displayName: string
    phoneLast3: string | null
    tableIds: number[]
    status: WaitlistStatus
  }>
  summary: { bookingCount: number; waitlistCount: number; totalCount: number }
}

export interface TableTurnQuery {
  from: string
  to: string
  closedByUserId?: number
  checkedInByUserId?: number
  includeUncounted?: boolean
  /** TU-38: also return a zero row for every countable scope that earned no turn in range. */
  includeZeroScopes?: boolean
}
export interface TableTurnsParams extends TableTurnQuery {
  page?: number
  pageSize?: number
}
export interface TableTurnView {
  /** Null for OPEN turns; visitId remains stable after release. */
  turnId: number | null
  status: "OPEN" | "CLOSED"
  turnNo: number
  businessDate: string
  scope: "TABLE" | "GROUP"
  groupCode: string | null
  groupId: number | null
  tableId: number | null
  tableCodes: string[]
  memberTableIds: number[]
  guestName: string
  guestCount: number
  sourceCode: string | null
  origin: string
  seatedAt: string
  releasedAt: string | null
  endReason: string | null
  counted: boolean
  visitId: number
  reservationId: number | null
  checkedInByUserId: number | null
  checkedInByDisplayName: string | null
  /** Người trả bàn, null for system closes. */
  closedByUserId: number | null
  closedByDisplayName: string | null
}
export interface TableTurnsResult {
  from: string
  to: string
  page: number
  pageSize: number
  total: number
  completedTotal: number
  guestTotal: number
  turns: TableTurnView[]
}
export interface TableTurnSummary {
  from: string
  to: string
  completedTotal: number
  openTotal: number
  guestTotal: number
  /**
   * TU-38 — the denominators behind the averages, named rather than implied.
   * `scopeTotal` counts the units that can earn a turn (standalone tables plus fixed
   * clusters); `physicalTableTotal` counts ACTIVE non-spare tables. Both are live venue
   * inventory, not a property of the queried range.
   */
  scopeTotal: number
  physicalTableTotal: number
  averagePerScope: number
  averagePerPhysicalTable: number
  byBusinessDate: { businessDate: string; turns: number; guests: number }[]
  /** Calendar months of the operating days in range, ascending, as `YYYY-MM`. */
  byMonth: { month: string; turns: number; guests: number }[]
  byStaff: { checkedInByUserId: number | null; checkedInByDisplayName: string | null; turns: number; guests: number }[]
  byScope: {
    scope: "TABLE" | "GROUP"
    tableId: number | null
    groupId: number | null
    label: string
    turns: number
    guests: number
  }[]
}

export interface VisitView {
  id: number
  version: number
  origin: VisitOrigin
  customerId: number | null
  displayName: string
  phoneLast3: string | null
  guestCount: number
  /** Khách theo tệp; null khi bản ghi chưa phân loại. */
  guestMix?: GuestMix | null
  startedAt: Date
  endedAt: Date | null
  endReason: VisitEndReason | null
  paidMarkedAt: Date | null
  tableIds: number[]
  groupId: number | null
  symbolNo: number | null
  reservationId: number | null
  businessDate: BusinessDate
  note: string | null
}

/* ---------------- Waitlist ---------------- */

export interface WaitlistPreferenceView {
  rank: number
  tableId: number | null
  combinationId: number | null
  zoneCode: ZoneCode | null
  label: string
}

export interface ContactAttemptView {
  id: number
  attemptNo: number
  byName: string
  channel: ContactAttemptChannel
  startedAt: Date
  outcome: ContactOutcome
  offeredTableIds: number[]
  note: string | null
}

export interface WaitlistHoldView {
  id: number
  version: number
  tableIds: number[]
  confirmedAt: Date
  deadlineAt: Date
  basis: DeadlineBasis
  overdue: boolean
}

export interface WaitlistEntryView {
  id: number
  version: number
  kind: WaitlistKind
  displayName: string
  phoneLast3: string | null
  customerId: number | null
  partySize: number
  /** Khách theo tệp; null khi bản ghi chưa phân loại. */
  guestMix?: GuestMix | null
  preferenceMode: WaitlistPreferenceMode | null
  preferences: WaitlistPreferenceView[]
  channel: WaitlistChannel
  businessDate: BusinessDate
  queuedAt: Date
  status: WaitlistStatus
  claimedBy: { userId: number; name: string } | null
  claimExpiresAt: Date | null
  offeredAt: Date | null
  hold: WaitlistHoldView | null
  reservationId: number | null
  reservationExpectedAt: Date | null
  attempts: ContactAttemptView[] | null
  note: string | null
  callbackRequested: boolean | null
  closedAt: Date | null
}

/**
 * Ai đang được gọi.
 *
 * Lễ tân gọi ba loại người: khách có booking, khách trong danh sách chờ và
 * khách đang ngồi. Chỉ booking mới mang `version`, vì chỉ nó có kết quả
 * "Tới muộn" - kết quả đó chuyển trạng thái đặt bàn nên cần kiểm tra phiên bản.
 */
export type CallTarget =
  | { kind: "booking"; id: number; version?: number | null }
  | { kind: "waitlist"; id: number }
  | { kind: "visit"; id: number }

/** Kết quả một lần gọi. "Tới muộn" chỉ hợp lệ với một booking. */
export type CallOutcome = "CONTACTED" | "NO_ANSWER" | "LATE_CONFIRMED"

/** One row of a guest's call history. Never carries a phone number. */
export interface BookingCallHistoryEntry {
  callId: number
  initiatedAt: Date
  initiatedBy: string
  outcome: "CONTACTED" | "NO_ANSWER" | "LATE_CONFIRMED" | null
  outcomeAt: Date | null
  outcomeBy: string | null
}

/* ---------------- Customers ---------------- */

export interface CustomerSummary {
  id: number
  displayName: string
  phoneLast3: string | null
  /** Server-masked, e.g. "*******789". The raw number is never sent. */
  phoneMasked: string | null
  visitCount: number
  lastVisitAt: Date | null
  /** Tiền đã thu, gồm VAT; `null` khi chưa có bill nào đã thu. Vắng khi người xem không có `report.read`. */
  totalSpentVnd?: number | null
}

/** Nhóm khách lọc được ở trang Khách hàng (chỉ MID9 và Blank). */
export type CustomerGuestGroup = Exclude<GuestMixKey, "foreignUnknown">

/** Lượt ghé trong hồ sơ khách, kèm món đã gọi (đã trừ phần huỷ). Vắng ở bản mô phỏng, vốn không có đơn món. */
export interface CustomerVisit extends VisitView {
  orderedItems?: { name: string; variantName: string; quantity: number }[]
}

/* ---------------- NA-52/NA-53: tra cứu khách của Lễ tân ---------------- */

/**
 * Một khách trong màn tra cứu của Lễ tân.
 *
 * Đây là hợp đồng dữ liệu của NA-52 và nó CỐ Ý hẹp: tên, SĐT đầy đủ, số lượt
 * đến, và mốc đặt/đến gần nhất. Backend không trả phân hạng khách, doanh thu,
 * ghi chú CRM hay bất kỳ số liệu phân tích nào, và màn này không được suy diễn
 * ra chúng. Thêm một trường ở đây là nới phạm vi dữ liệu Lễ tân thấy được.
 */
export interface LookupCustomer {
  id: number
  name: string
  /** SĐT đầy đủ dạng E.164, ví dụ `+84901234678`. `null` khi khách chưa có số. */
  phoneNumber: string | null
  /** Số lượt ĐẾN quán, không tính lượt khai là nhập sai. */
  visitCount: number
  lastReservationAt: Date | null
  lastVisitAt: Date | null
  /** 12/12/2026: khách cổ đông. */
  isShareholder: boolean
  /** 12/12/2026: phiên bản hồ sơ, gửi lại khi sửa hồ sơ để không ghi đè máy khác. */
  version: number
}

/** Đầu việc 108: gợi ý khách cũ của quán trong form đặt bàn. Chỉ 3 số cuối, không bao giờ có số đầy đủ. */
/** Booking hoặc lượt khách chưa gắn hồ sơ khách (27/12/2026). */
export interface UnlinkedEntry {
  kind: "reservation" | "visit"
  id: number
  version: number
  /** Tên đã nhập; null khi lượt không có tên. */
  guestName: string | null
  partySize: number
  guestMix: GuestMix | null
  businessDate: BusinessDate
  /** Giờ hẹn của booking, giờ vào của lượt khách. */
  at: Date
  status: "BOOKED" | "SEATED" | "CLOSED"
  tableCodes: string[]
}

export interface CustomerSuggestion {
  id: number
  /** `null` khi hồ sơ chỉ có số điện thoại. */
  name: string | null
  phoneLast3: string | null
  visitCount: number
  lastVisitAt: Date | null
  isShareholder: boolean
}

/** Khách vừa được chọn từ gợi ý, kèm số đầy đủ (E.164) để điền form; máy chủ đã ghi nhật ký mở số. */
export interface CustomerForBooking {
  id: number
  name: string | null
  phoneNumber: string | null
}

/**
 * 12/12/2026: Lễ tân sửa hồ sơ khách ở màn Tìm khách. `phoneNumber` vắng = giữ số cũ, `null` = xoá
 * số, chuỗi = số mới 10 chữ số bắt đầu bằng 0.
 */
export interface CustomerProfileUpdateInput {
  version: number
  name: string | null
  phoneNumber?: string | null
  isShareholder: boolean
}

/**
 * 22/12/2026: một cổ đông của quán. `id` và `version` là của dòng danh sách — cùng dòng với nút chọn trong form đặt
 * bàn; `customerId` là hồ sơ khách đã nối, `null` khi cổ đông chỉ có tên.
 */
export interface ShareholderView extends LookupCustomer {
  customerId: number | null
}

/** 12/12/2026: thêm cổ đông ở màn Cổ đông. SĐT 10 số bắt đầu bằng 0, hoặc `null`. */
export interface ShareholderCreateInput {
  name: string
  phoneNumber: string | null
}

/** Bàn của một lượt trong lịch sử. Chỉ mã bàn, không trạng thái, không sơ đồ. */
export interface LookupTable {
  id: number
  code: string
}

/**
 * Một dòng lịch sử: lượt ĐẶT hoặc lượt ĐẾN, không bao giờ cả hai.
 *
 * `RESERVATION` là một booking (giờ hẹn); `VISIT` là một lượt khách thực sự
 * tới và ngồi bàn. Một booking chưa check-in KHÔNG sinh dòng `VISIT` — đó là
 * điểm chính của màn này, nên đừng gộp hai loại khi hiển thị.
 */
export interface LookupHistoryEntry {
  kind: "RESERVATION" | "VISIT"
  id: number
  /** Ngày kinh doanh đã lưu ở server, không tính lại từ giờ. */
  businessDate: BusinessDate
  /** Giờ hẹn với lượt đặt, giờ VÀO quán (bắt đầu ngồi) với lượt đến. */
  occurredAt: Date
  /** Giờ RA quán của lượt đến; `null` khi khách còn ngồi, luôn `null` với lượt đặt. */
  leftAt: Date | null
  /** `BUSINESS_DAY_END` = hệ thống tự đóng lúc hết ca, giờ ra không phải giờ khách thật sự về. */
  leftReason: "GUEST_LEFT" | "BUSINESS_DAY_END" | "MERGED" | null
  tables: LookupTable[]
}

export interface LookupCustomersResult {
  page: number
  pageSize: number
  total: number
  hasMore: boolean
  items: LookupCustomer[]
}

export interface LookupHistoryResult {
  customer: LookupCustomer
  history: LookupHistoryEntry[]
}

export interface CustomerProfile extends CustomerSummary {
  version: number
  notes: string | null
  createdAt: Date
  visits30d: number
  visits90d: number
  averageParty: number | null
  /** Số lượt có tiền đã thu, mẫu số của `averageSpentVnd`. Vắng cùng `totalSpentVnd`. */
  paidVisitCount?: number
  averageSpentVnd?: number | null
  visitsByMonth: { month: string; count: number }[]
  visits: CustomerVisit[]
  reservations: ReservationView[]
}

export interface PhoneReveal {
  customerId: number | null
  phoneE164: string
  revealedAt: Date
}

/* ---------------- Operations / realtime ---------------- */

/** Ba số Lễ tân còn gõ tay trong cửa sổ Đếm khách. */
export interface ReceptionGuestCountManualValues {
  arrivedBefore: number
  arrivedAfter: number
  arrivedTotal: number
  /** 21/12/2026: chỉ những số đang tắt tự đếm; số không gửi thì máy chủ giữ số đang lưu. */
  manual?: ManualCounts
}

/**
 * 21/12/2026: Bàn out / Bàn hủy trong cửa sổ Đếm khách và trong text xuất. `auto` = cả hai
 * đều tự đếm; từng số thì xem `ReceptionGuestCount.auto`.
 */
export interface ReceptionOutCancelled {
  auto: boolean
  outTables: number
  cancelledTables: number
}

/**
 * Yêu cầu 10/12/2026 (Đức): bốn ô khách đặt do hệ thống tự đếm, chỉ đọc. Tính từ booking trong
 * ngày đang Đã đặt hoặc Đã tới; một booking nhiều bàn vẫn là 1.
 */
export interface ReceptionGuestCountValues extends ReceptionGuestCountManualValues {
  /** Số booking Đã đặt / Đã tới. */
  bookedTables: number
  /** Cộng số khách của các booking đó. */
  bookedGuests: number
  /** Trong các booking đó, số booking chọn O. */
  returningGuests: number
  /** Trong các booking đó, số booking chọn N. */
  newGuests: number
}

/**
 * 08/12/2026 (a Hưng): ba số hệ thống tự đếm theo tốp khách, chỉ đọc. Cùng nguồn với ba dòng
 * tương ứng khi Xuất text.
 */
export interface ReceptionLiveCounts {
  /** Lượt Walk-in đã mở trong ngày, kể cả đã trả bàn. */
  walkInTables: number
  /** Khách đặt chưa tới đang giữ bàn (gồm sắp tới và trễ). */
  bookedTables: number
  /** Tốp đang ngồi, cả khách đặt lẫn Walk-in. */
  inUseTables: number
}

export interface ReceptionGuestCount extends ReceptionGuestCountValues {
  floorTables?: { current: number; total: number }
  businessDate: BusinessDate
  version: number
  updatedAt: Date | null
  live: ReceptionLiveCounts
  /** Vắng khi máy chủ chưa nâng cấp: màn không vẽ hai số này. */
  exits?: ReceptionOutCancelled
  /** 21/12/2026: số nào tự đếm, số nào Lễ tân điền. Vắng = tự đếm hết. */
  auto?: AutoCounts
}

export interface OperationView {
  id: number
  occurredAt: Date
  actorKind: "USER" | "SYSTEM"
  actorName: string
  deviceLabel: string | null
  action: string
  actionLabel: string
  entityType: string
  entityId: number
  summary: string
  isUndoable: boolean
  compensatesOperationId: number | null
  compensatedBy: number | null
  mine: boolean
  reasonCode: string | null
  businessDate: BusinessDate
}

export interface MutationResult {
  operationId: number | null
  changeSeq: number | null
  summary: string
  undoable: boolean
}

export interface ChangeEvent {
  latestSeq: number
  action: string
  entityType: string
  actorKind: "USER" | "SYSTEM"
  actorUserId: number | null
  /** Table codes only. Events carry no personal data (db09). */
  summary: string
}

/* ---------------- Overview / reports ---------------- */

export interface ShiftOverview {
  businessDate: BusinessDate
  reservationsTotal: number
  reservationsUpcoming60: number
  reservationsUnassigned: number
  checkedInReservations: number
  seatedGuests: number
  seatedVisits: number
  visitsTonight: number | null
  guestsTonight: number | null
  tablesInUse: number
  tablesTotal: number
  barSeatsInUse: number
  barSeatsTotal: number
  attention: number
  waitlistAdvance: number
  waitlistWalkIn: number
  byHour: { hour: string; expected: number; seated: number | null }[]
  byZone: { zone: ZoneCode; name: string; inUse: number; total: number }[]
}

export interface ReportQuery {
  from: BusinessDate
  to: BusinessDate
  zone: ZoneCode | "ALL"
}

export interface ReportResult {
  query: ReportQuery
  visits: number
  guests: number
  tableTurns: number
  combines: number
  moves: number
  splits: number
  releases: number
  byDate: { date: BusinessDate; visits: number; guests: number; turns: number }[]
  byTable: { tableId: number; code: string; zone: ZoneCode; turns: number }[]
}
