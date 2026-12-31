/**
 * API contract between the 21GAM frontend and the Express/MySQL backend.
 *
 * The UI talks to `GamApi`, selected as HTTP or development mock at runtime.
 * The frozen integration contract defines the implemented backend capabilities.
 *
 * Transport: /api/v1, HttpOnly session cookie, memory-only CSRF token.
 * Existing-entity writes carry a version and are never automatically retried.
 * Create endpoints (booking, direct booking, walk-in, waitlist) accept an optional Idempotency-Key
 * (FX-04): a repeated create with the same key replays the first successful result. Unsupported
 * capabilities reject 501.
 */
import type { AutoCounts } from "@/domain/auto-counts"
import type { PurgeEntryInput } from "@/domain/entry-purge"
import type { GuestMix, GuestMixTotals } from "@/domain/guest-mix"
import type { UnlinkedEntry } from "@/domain/models"
import type { BusinessDate } from "@/lib/time"
import type { PaymentMethod } from "@/services/payment/bills-http-client"
import type { CashShift } from "@/services/payment/cashier-http"
import type {
  BookingSourceCode,
  BookingClassification,
  ContactAttemptChannel,
  ContactOutcome,
  HoldReleaseReason,
  ReservationCloseReason,
  RoleCode,
  WaitlistChannel,
  WaitlistCloseReason,
  WaitlistKind,
  WaitlistPreferenceMode,
} from "@/domain/enums"
import type {
  AvailabilityResult,
  Catalog,
  ChangeEvent,
  CustomerGuestGroup,
  CustomerProfile,
  CustomerForBooking,
  CustomerSuggestion,
  CustomerSummary,
  CustomerProfileUpdateInput,
  ShareholderCreateInput,
  LookupCustomer,
  ShareholderView,
  LookupCustomersResult,
  LookupHistoryResult,
  FloorState,
  MutationResult,
  ReceptionGuestCount,
  ReceptionGuestCountManualValues,
  AllocationView,
  OperationView,
  PhoneReveal,
  ReportQuery,
  ReportResult,
  ReceptionSearchResult,
  ReservationView,
  ReferrerView,
  SessionNo,
  SessionUser,
  StaffRole,
  ShiftOverview,
  BookingCallHistoryEntry,
  CallOutcome,
  CallTarget,
  VenueConfig,
  VenueSettingsView,
  PaymentAccountView,
  OrderingCategory,
  VenueOrdering,
  VisitView,
  TableTurnQuery,
  TableTurnsParams,
  TableTurnsResult,
  TableTurnSummary,
  WaitlistEntryView,
} from "@/domain/models"
import type { VenueFeatures } from "@/domain/venue-features"
import type { ZoneCode } from "@/domain/venue-layout"
import type { SessionEndCode } from "@/domain/session-end"
import type {
  AnonymousVisitQuery,
  AnonymousVisitsResult,
  AssignAnonymousVisitInput,
  AnonymousAssignmentResult,
  AssignmentUndo,
  UndoAnonymousAssignmentResult,
  DuplicateCustomersResult,
  DuplicateDecisionInput,
  CustomerMergeResult,
  DuplicateDismissalResult,
} from "@/domain/models"

export type KnownApiErrorCode =
  | "VALIDATION_FAILED"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "TABLE_CONFLICT"
  | "ENTRY_ALREADY_CLAIMED"
  | "NO_SYMBOL_AVAILABLE"
  | "UNDO_CONFLICT_MODIFIED"
  | "NOT_UNDOABLE"
  | "IDEMPOTENCY_KEY_REUSED"
  | "INVALID_STATE"
  | "OVERRIDE_REQUIRED"
  | "CAPACITY_OVERRIDE_REQUIRED"
  | "SPARE_TABLE_OVERRIDE_REQUIRED"
  | "TABLE_GROUP_IN_USE"
  | "NOT_SUPPORTED_BY_BACKEND"

export type ApiErrorCode = KnownApiErrorCode | (string & {})

export class ApiError extends Error {
  readonly status: number
  readonly code: ApiErrorCode
  readonly details: Record<string, unknown>

  constructor(status: number, code: ApiErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError
export const isNotSupported = (error: unknown): error is ApiError =>
  isApiError(error) && error.status === 501 && error.code === "NOT_SUPPORTED_BY_BACKEND"

/** 29/12/2026: bàn Lễ tân hiện hoặc ẩn khi cần (21GAM: C3, A7; MID9: G4, V8; Blank: N5, N6). `codes` theo thứ tự ghi trên nút. */
export interface OptionalTablesView {
  available: boolean
  visible: boolean
  codes: string[]
}

/** Lý do một bàn chưa ẩn được, trong `details.tables` của lỗi `OPTIONAL_TABLE_IN_USE`. */
export interface OptionalTableBlocker {
  code: string
  reason: "OCCUPIED" | "GROUPED" | "BOOKED"
  /** Ngày kinh doanh của booking gần nhất; chỉ có khi `reason` là BOOKED. */
  date?: string
}

/* ---------------- Inputs ---------------- */

export interface CreateReservationInput {
  contactName?: string
  /** Sent once on create; the API stores ciphertext + last3 and never echoes it. */
  phone?: string
  /** Khách cũ vừa chạm chọn: máy chủ gắn thẳng vào hồ sơ này. */
  customerId?: number
  partySize: number
  /** Khách theo tệp, tổng phải bằng số khách. Vắng = màn hình không phân loại. */
  guestMix?: GuestMix
  expectedAt: Date
  sourceCode: BookingSourceCode
  socialPlatform?: string | null
  note?: string
  /** Selected tables are created with the booking atomically. Empty/omitted creates an unassigned booking. */
  tableIds?: number[]
  overrideReason?: string
  /** §3.1: explicit go-ahead to seat more guests than the tables''' capacity. */
  capacityOverrideConfirmed?: boolean
  classification?: BookingClassification
  guestType?: "REGULAR" | "NEW" | null
  isBirthday?: boolean
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  /** FX-04: mã chống trùng của lần mở form; gửi lại cùng mã thì máy chủ trả lại kết quả cũ. */
  idempotencyKey?: string
  /**
   * Feedback 04/12/2026: phiên 1/2/3 của bàn. Thiếu thì là phiên 1.
   *
   * Chỉ chọn được khi TẠO booking: đổi phiên của booking đã có phải dời cả chỗ giữ bàn nên nó
   * là thao tác riêng, máy chủ từ chối `sessionNo` trong lệnh sửa.
   */
  sessionNo?: SessionNo
  /** 20/12/2026: tag phụ — cổ đông (bắt buộc ≥ 1 khi nguồn Cổ đông) hoặc một nhân viên (nguồn Nhân sự). */
  referrerIds?: number[]
}

export interface UpdateReservationInput {
  id: number
  version: number
  contactName?: string
  /** SĐT mới của booking. Vắng = giữ số đang lưu. */
  phone?: string
  partySize?: number
  /**
   * Khách theo tệp. Vắng = giữ tệp đang có nếu số khách không đổi, ngược lại về chưa phân loại;
   * null = xóa phân loại.
   */
  guestMix?: GuestMix | null
  expectedAt?: Date
  sourceCode?: BookingSourceCode
  socialPlatform?: string | null
  note?: string | null
  classification?: BookingClassification
  guestType?: "REGULAR" | "NEW" | null
  isBirthday?: boolean
  iconKeys?: string[]
  honorific?: "MR" | "MS" | null
  /** 20/12/2026: vắng = giữ tag đang có nếu nguồn không đổi. */
  referrerIds?: number[]
}

/** Cổ đông chỉ có tên; nhân viên có thêm vai. */
export type ReferrerInput =
  { kind: "STAFF"; displayName: string; staffRole: StaffRole } | { kind: "SHAREHOLDER"; displayName: string }

export interface ReferrerUpdate {
  id: number
  version: number
  displayName?: string
  staffRole?: StaffRole
  isActive?: boolean
}

export interface CreateSocialGroupInput {
  guestName?: string
  phone?: string
  /** Khách cũ vừa chạm chọn. */
  customerId?: number
  partySize: number
  guestMix: GuestMix
  /** Mã chống trùng của lần mở form; gửi lại cùng mã thì máy chủ trả lại kết quả cũ. */
  idempotencyKey: string
}

export interface UpdateSocialGroupInput {
  visitId: number
  version: number
  /** Vắng = giữ tên cũ, `null` = bỏ tên. */
  guestName?: string | null
  partySize: number
  /** Luôn gửi: máy chủ hiểu vắng mặt là bỏ phân loại. `null` khi nhóm chưa phân loại. */
  guestMix: GuestMix | null
}

/** Booking hoặc lượt khách mà "Sửa số khách" và "Gắn khách" nhắm tới. */
export interface EntryRef {
  kind: "reservation" | "visit"
  id: number
  version: number
}

export interface UpdateGuestsInput extends EntryRef {
  partySize: number
  guestMix: GuestMix | null
}

export type LinkCustomerInput = EntryRef & {
  confirmTransfer?: boolean
  idempotencyKey: string
} & ({ customerId: number | null; phone?: never; name?: never } | { phone: string; name?: string; customerId?: never })

export interface LinkedCustomerView {
  id: number
  name: string | null
  phoneLast3: string | null
}

export interface SeatSocialGroupInput {
  visitId: number
  version: number
  tableIds: number[]
  capacityOverrideConfirmed?: boolean
}

export interface WalkInInput {
  tableIds: number[]
  guestCount: number
  /** Khách theo tệp, tổng phải bằng số khách. Vắng = màn hình không phân loại. */
  guestMix?: GuestMix
  contactName?: string
  /** Optional customer phone, stored protected and only exposed as last 3 digits. */
  phone?: string
  /** Khách cũ vừa chạm chọn. */
  customerId?: number
  overrideReason?: string
  capacityOverrideConfirmed?: boolean
  /** FX-04: mã chống trùng của lần mở form; gửi lại cùng mã thì máy chủ trả lại kết quả cũ. */
  idempotencyKey?: string
}

export interface UndoCheckInResult extends MutationResult {
  reservationId: number
  reservationVersion: number
  partySize: number
  guestMix: GuestMix | null
}

export interface CheckInInput {
  reservationId: number
  version: number
  /** Ghi vào booking và lượt khách trong cùng lệnh check-in. */
  guestCount: number
  /** Khách theo tệp vừa sửa. Vắng = giữ tệp nếu số khách như cũ, đổi số thì về chưa phân loại; null = bỏ phân loại. */
  guestMix?: GuestMix | null
  tableIds?: number[]
  overrideReason?: string
  capacityOverrideConfirmed?: boolean
}

/** Một bên của thao tác đổi chỗ: lượt khách đang ngồi hoặc booking đang giữ bàn. */
export interface SeatedSwapSide {
  kind: "VISIT" | "RESERVATION"
  id: number
  version: number
}

export type MoveInput = {
  /** Visit or reservation whose claim moves. */
  claim: { visitId?: number; reservationId?: number; waitlistEntryId?: number; version?: number }
  overrideReason?: string
  capacityOverrideConfirmed?: boolean
} & (
  | { fromTableId: number; toTableId: number; tableIds?: never }
  /** Replace the complete destination set, including single-table to grouped moves. */
  | { tableIds: number[]; fromTableId?: never; toTableId?: never }
)

export interface CombineInput {
  claim: { visitId?: number; reservationId?: number; version?: number }
  addTableIds: number[]
  overrideReason?: string
  capacityOverrideConfirmed?: boolean
  /** Explicit go-ahead to pull a spare table into the cluster. */
  spareOverrideConfirmed?: boolean
}

/** BA-022: an account as the admin account screen shows it. Never any credential. */
export interface AccountSummary {
  id: number
  username: string
  displayName: string
  status: "ACTIVE" | "DISABLED"
  membershipStatus: string
  roles: string[]
  accessLevel: "WRITE" | "READ_ONLY" | null
  lastLoginAt: string | null
  version: number
  /** 19/12/2026: chủ hệ thống (anh Luân), người duy nhất quản lý được SuperAdmin khác. */
  systemOwner?: boolean
}

/** 19/12/2026: các quán đang được tích cho một tài khoản Admin Edit / Read-Only. */
export interface AdminVenuesView {
  account: AccountSummary
  venueIds: number[]
}

/** TU-35: một dòng nhật ký thao tác. Không bao giờ chứa số điện thoại. */
export interface AuditEntryView {
  id: number
  occurredAt: string
  actor: string
  actorUsername: string | null
  action: string
  actionLabel: string
  actionType: string | null
  target: string
  device: string
  detail: string
}

/* ---------------- Admin · Báo cáo kinh doanh và Đối soát ---------------- */

/**
 * Hai màn `/admin/reports` và `/admin/reconciliation` đọc từ `bills` và
 * `bill_payments` thật, nên chúng chỉ có dữ liệu ở chế độ HTTP. Tiền luôn là
 * SỐ NGUYÊN ĐỒNG; mọi tỷ lệ là `null` khi mẫu số bằng 0, không bao giờ là 0
 * hay NaN — "chưa có dữ liệu" và "bằng không" là hai câu trả lời khác nhau.
 */
export interface BusinessReportTotals {
  revenueVnd: number
  subtotalVnd: number
  vatVnd: number
  paidBills: number
  averageBillVnd: number | null
  visits: number
  guests: number
  guestMix: GuestMixTotals
  tableTurns: number
  revenuePerGuestVnd: number | null
  /** Hai vế của chi tiêu mỗi khách: đêm lấy số iPOS chỉ tính khi có cả doanh thu lẫn khách. Vắng ở máy chủ cũ. */
  spendBasis?: { revenueVnd: number; guests: number }
  /** Phần iPOS nằm trong doanh thu, số đêm chưa có file, và bill app không được tính. Vắng ở máy chủ cũ. */
  ipos?: {
    bills: number
    revenueVnd: number
    missingNights: number
    /** Đêm đang chạy hoặc vừa xong, chưa tới giờ nhập được file. */
    pendingNights?: number
    ignoredAppBills: number
  }
  outstandingVnd: number
  outstandingBills: number
}

export interface BusinessReportDay {
  businessDate: string
  revenueVnd: number
  paidBills: number
  visits: number
  guests: number
  guestMix: GuestMixTotals
  /** Doanh thu của đêm lấy ở đâu. Vắng ở máy chủ cũ, khi đó là app. */
  source?: "APP" | "IPOS" | "IPOS_MISSING"
  /** Đêm đã qua mà chưa có file iPOS: doanh thu 0 nghĩa là chưa biết. */
  gap?: boolean
}

export interface BusinessReportSource {
  code: string
  name: string
  booked: number
  checkedIn: number
  noShow: number
  cancelled: number
  /** Đã tới / (booking - đã hủy). `null` khi không còn booking nào để tính. */
  arrivalRate: number | null
}

export interface BusinessReportView {
  byVenue?: { venueId: number; totals: BusinessReportTotals }[]
  range: { from: string; to: string }
  totals: BusinessReportTotals
  byDate: BusinessReportDay[]
  bySource: BusinessReportSource[]
}

export interface ItemSoldView {
  name: string
  groupName: string | null
  quantity: number
  /** Đã trừ giảm giá riêng của món; chưa trừ giảm giá cả bill, chưa gồm phí dịch vụ và VAT. */
  amountVnd: number
  sources: ("APP" | "IPOS")[]
}
export interface ItemsSoldView {
  range: { from: string; to: string }
  items: ItemSoldView[]
  /** Đêm lấy số iPOS có bill mà chưa tải file món. */
  missingItemNights: number
}

export type ReconciliationMethod = PaymentMethod

export interface ReconciliationMethodRow {
  method: ReconciliationMethod
  capturedCount: number
  capturedVnd: number
  tenderedVnd: number
  changeVnd: number
}

export interface ReconciliationCashierRow {
  userId: number
  displayName: string
  method: ReconciliationMethod
  capturedCount: number
  capturedVnd: number
}

export interface ReconciliationOpenBill {
  billId: number
  billCode: string
  visitId: number
  totalVnd: number
  closedAt: Date
  tableCodes: string[]
  /** Tên nhóm khu Social; `null` với bàn thường. */
  socialLabel: string | null
  visitClosed: boolean
}

export type ReconciliationMismatchReason = "MISSING_PAYMENT" | "BILL_NOT_PAID" | "DATE_MISMATCH" | "AMOUNT_MISMATCH"

export interface ReconciliationMismatch {
  billId: number
  billCode: string
  visitId: number
  billBusinessDate: string
  billStatus: string
  reason: ReconciliationMismatchReason
  expectedVnd: number
  collectedVnd: number
  /** Cộng mọi dòng ra đúng `differenceVnd` của ngày. */
  differenceVnd: number
}

export interface ReconciliationUnbilledVisit {
  visitId: number
  tableCodes: string[]
  socialLabel: string | null
  itemCount: number
  subtotalVnd: number
  /** Ước tính theo VAT hiện tại. */
  estimatedTotalVnd: number
  visitClosed: boolean
}

export interface ReconciliationEarlierOpen {
  businessDate: string
  billCount: number
  billVnd: number
  unbilledVisitCount: number
  unbilledVnd: number
}

export interface ReconciliationCrossShift {
  count: number
  amountVnd: number
  cashVnd: number
}

export interface ReconciliationView {
  businessDate: string
  expectedVnd: number
  paidBills: number
  collectedVnd: number
  /** `collected - expected`. Khác 0 là có việc phải tìm trước khi đóng ca. */
  differenceVnd: number
  byMethod: ReconciliationMethodRow[]
  byCashier: ReconciliationCashierRow[]
  pendingCount: number
  pendingVnd: number
  failedCount: number
  cancelledCount: number
  voidedBills: number
  voidedVnd: number
  openBills: ReconciliationOpenBill[]
  /** Số bill chưa thu thật; `openBills` chỉ liệt kê tối đa 50. */
  openBillCount: number
  outstandingVnd: number
  mismatches: ReconciliationMismatch[]
  mismatchCount: number
  unbilledVisits: ReconciliationUnbilledVisit[]
  unbilledVnd: number
  /** Đã thu + bill chưa thu + món chưa lên bill (ước tính). */
  receivableVnd: number
  /** Khoản chưa thu của các ca trước, không cộng vào ca này. */
  earlierOpen: ReconciliationEarlierOpen[]
  lateCaptured: ReconciliationCrossShift
  collectedForEarlierShifts: ReconciliationCrossShift
  /** Đợt 3: bill đã thu rồi huỷ. Vắng ở máy chủ cũ. */
  voids?: {
    items: {
      billId: number
      billCode: string
      billBusinessDate: string
      refundBusinessDate: string
      tableLabel: string
      paymentMethod: string
      refundMethod: string
      amountVnd: number
      reason: string
      voidedBy: string
      voidedAt: Date
    }[]
    /** Tiền mặt của ca lệch bao nhiêu so với dòng tiền mặt "đã thu" vì huỷ bill. */
    cashEffectVnd: number
  }
  /** Đợt 4: hoàn tiền từng món. Mọi số "đã thu" đã trừ, ở ngày của bill. Vắng ở máy chủ cũ. */
  refunds?: {
    items: {
      refundId: number
      billId: number
      billCode: string
      billBusinessDate: string
      refundBusinessDate: string
      tableLabel: string
      paymentMethod: string
      refundMethod: string
      amountVnd: number
      reason: string
      refundedBy: string
      items: { itemName: string; variantDisplayName: string; quantity: number }[]
    }[]
    cashEffectVnd: number
  }
  /** Đợt 3: khách trả nợ cũ trong ca này; không phải doanh thu của ca. */
  debtRepayments?: { method: PaymentMethod; count: number; amountVnd: number }[]
  /** Đợt 3: các lần mở két của ca này. Vắng ở máy chủ cũ, rỗng khi quán không dùng két. */
  cashShifts?: CashShift[]
  /** Đợt 4: đơn leader tự lên và gửi thẳng trong ngày. Vắng khi quán không dùng leader duyệt đơn. */
  selfApproved?: {
    orderId: number
    visitId: number
    approvedBy: string
    submittedAt: string
    tableCodes: string[]
    socialLabel: string | null
    /** Tiền món còn trong bill, chưa gồm VAT. */
    amountVnd: number
    /** `quantity` là số đã gọi, gồm cả phần đã trả. */
    lines: { itemName: string; variantDisplayName: string; quantity: number; cancelledQuantity: number }[]
  }[]
}

/** Q42: một booking hoặc lượt khách đã xóa hẳn, chỉ trang Nhật ký đọc được. */
export interface PurgedEntryView {
  id: number
  kind: "BOOKING" | "WALK_IN" | "SOCIAL"
  reservationId: number | null
  visitId: number | null
  purgedAt: string
  purgedBy: string
  businessDate: string
  tableCodes: string[]
  guestName: string | null
  phoneLast3: string | null
  partySize: number | null
  expectedAt: string | null
  sessionNo: number | null
  status: string | null
  source: string | null
  note: string | null
  createdAt: string | null
  createdBy: string | null
  arrivedAt: string | null
  phoneAccess: { at: string; actor: string; actionLabel: string; afterPurge: boolean }[]
}

export interface PurgedEntryPageView {
  entries: PurgedEntryView[]
  nextCursor: number | null
}

export interface AuditPageView {
  entries: AuditEntryView[]
  hasMore: boolean
  nextCursor: number | null
  /** Số ngày lưu nhật ký, đọc từ cấu hình quán. */
  retentionDays: number
  windowStart: string
}

/** Một dòng nhật ký sự cố. Không chứa tên hay số điện thoại khách; tự xoá sau 48 giờ. */
export interface IncidentEntryView {
  id: number
  occurredAt: string
  kind: "SCREEN" | "TAP" | "REQUEST" | "NOTICE" | "CRASH" | "FREEZE" | "NETWORK"
  isError: boolean
  actor: string | null
  actorUsername: string | null
  device: string | null
  screen: string
  label: string
  method: string | null
  path: string | null
  status: number | null
  code: string | null
  message: string | null
  durationMs: number | null
}

export interface IncidentPageView {
  entries: IncidentEntryView[]
  nextCursor: string | null
  retentionHours: number
}

export interface IncidentQuery {
  errorsOnly: boolean
  userId?: number
  /** ISO 8601. */
  from?: string
  to?: string
  before?: string
  limit: number
}

export interface AuditFilterView {
  type: string
  label: string
  /** false = nhóm chưa có thao tác nào trong hệ thống. */
  supported: boolean
  note?: string
}

export interface AuditFiltersView {
  filters: AuditFilterView[]
  retentionDays: number
  /** Quyền xuất file, đọc từ cấu hình chứ không suy từ vai trò ở web. */
  canExport: boolean
}

export interface AuditQuery {
  from?: string
  to?: string
  types?: string[]
  limit?: number
  before?: number
}

export interface AccountsView {
  accounts: AccountSummary[]
  /** Role codes an account may be created with: only those the backend seeds. */
  roles: { code: string; name: string }[]
}

export interface CreateAccountInput {
  username: string
  displayName: string
  /** TU-34: bỏ trống để máy chủ sinh mật khẩu tạm. */
  password?: string
  roleCode: string
  accessLevel?: "WRITE" | "READ_ONLY"
}

/**
 * TU-34: mật khẩu tạm chỉ về đúng một lần, trong response tạo hoặc reset.
 * Không có endpoint nào đọc lại được nó, kể cả OWNER.
 */
export interface AccountCredentialResult {
  account: AccountSummary
  temporaryPassword: string | null
}

/** Một quyền trong bảng checkbox của màn Tài khoản & phân quyền. */
export interface AccountPermissionView {
  code: string
  /** Vai trò của tài khoản có cho phép quyền này không (trần cứng). */
  grantedByRole: boolean
  /** Quyền hiệu dụng: trong trần vai trò và chưa bị tắt riêng. */
  enabled: boolean
  /** Có bản ghi override riêng cho tài khoản này. */
  overridden: boolean
  /** Checkbox có sửa được không (trong trần và không thuộc nhóm bảo vệ). */
  editable: boolean
  /** Quyền có nằm trong trần của tài khoản không — cấp thêm được hay không. */
  grantable: boolean
}

export interface AccountPermissionsView {
  account: AccountSummary
  permissions: AccountPermissionView[]
}

export interface DissolveTableGroupInput {
  groupId: number
  version: number
  /** Ngày đang xem trên sơ đồ khi khác hôm nay: chỉ tách từ ngày đó (13/12/2026). */
  businessDate?: BusinessDate
  idempotencyKey?: string
}

export type SplitInput = {
  groupId: number
  /** SPL-03: same key + same payload on a retry replays the committed split. */
  idempotencyKey?: string
} & (
  | {
      keepTableIds: number[]
      expectedTableIds?: number[]
      mode?: never
      version?: never
      owner?: { kind: "VISIT" | "HOLD"; id: number }
    }
  | {
      version: number
      mode: "ALL_TO_SINGLE"
      keepTableIds?: never
      /** 13/12/2026: ngày của sơ đồ cụm đang xem; tách chỉ áp dụng cho ngày đó. Thiếu là hôm nay. */
      businessDate?: BusinessDate
    }
)

export interface CreateTableGroupInput {
  tableIds: number[]
  name?: string
  /** Explicit go-ahead to pull a spare table into the cluster. */
  spareOverrideConfirmed?: boolean
  /** 13/12/2026: ngày của sơ đồ cụm đang xem; thay đổi chỉ áp dụng cho ngày đó. Thiếu là hôm nay. */
  businessDate?: BusinessDate
  idempotencyKey?: string
}

export interface AddTableGroupMembersInput {
  groupId: number
  version: number
  tableIds: number[]
  spareOverrideConfirmed?: boolean
  /** 13/12/2026: bàn thêm vào là TRỌN một cụm trống khác: cụm đó giải tán, bàn của nó vào cụm này. */
  absorbGroups?: boolean
  /** Remove members in the same transaction as the additions. */
  removeTableIds?: number[]
  /** 13/12/2026: ngày của sơ đồ cụm đang xem; thay đổi chỉ áp dụng cho ngày đó. Thiếu là hôm nay. */
  businessDate?: BusinessDate
  idempotencyKey?: string
}

export interface LayoutMutationResult extends MutationResult {
  group?: { groupId: number; version: number; tableIds: number[] }
}

/** 13/12/2026: bỏ riêng bàn khỏi cụm trống; còn dưới hai bàn thì cụm giải tán. */
export interface RemoveTableGroupMembersInput {
  groupId: number
  version: number
  tableIds: number[]
  /** Ngày đang xem trên sơ đồ khi khác hôm nay: chỉ bỏ bàn từ ngày đó (13/12/2026). */
  businessDate?: BusinessDate
  idempotencyKey?: string
}

export interface AddWaitlistInput {
  kind: WaitlistKind
  businessDate?: BusinessDate
  phone?: string
  /** Khách cũ vừa chạm chọn (chỉ với WALK_IN). */
  customerId?: number
  reservationId?: number
  contactName?: string
  partySize?: number
  /** Khách theo tệp, tổng phải bằng số khách. Vắng = màn hình không phân loại. */
  guestMix?: GuestMix
  channel: WaitlistChannel
  preferenceMode: WaitlistPreferenceMode
  preferences: { tableId?: number; combinationId?: number; zoneCode?: ZoneCode }[]
  note?: string
  /** FX-04: mã chống trùng của lần mở form; gửi lại cùng mã thì máy chủ trả lại kết quả cũ. */
  idempotencyKey?: string
}

export interface RecordContactInput {
  entryId: number
  version: number
  channel: ContactAttemptChannel
  outcome: ContactOutcome
  offeredTableIds?: number[]
  note?: string
  overrideReason?: string
}

export interface SeatWaitlistInput {
  arrived?: boolean
  entryId: number
  version: number
  guestCount: number
  tableIds?: number[]
  overrideReason?: string
}

export interface VenueConfigPatch {
  version: number
  upcomingWarningMinutes?: number
  lateWarningMinutes?: number
  noShowWarningMinutes?: number
  waitlistHoldDefaultMinutes?: number
  waitlistClaimLeaseSeconds?: number
  reservationHoldPolicy?: "SEQUENTIAL" | "WINDOWED"
  reservationWindowMinutes?: number | null
  groupSymbolCount?: number
}

export interface VenueSettingsUpdate {
  quickTimes: string[]
  upcomingMinutes: number
  noShowMinutes: number
  /**
   * TU-38 — the operating shift. Optional, and sent as a pair: half a shift is rejected,
   * because validating one half against the stored other half invites a combination neither
   * request asked for.
   */
  businessDayStartLocal?: string
  businessDayCutoffLocal?: string
}

/** Đợt 2: các mục cấu hình theo quán, mỗi mục lưu riêng qua `PUT /settings/<mục>` (quyền `venue.settings.manage`). */
export interface VenueSectionUpdates {
  vat: { vatRateBasisPoints: number }
  features: VenueFeatures
  invoice: { address: string }
  ordering: VenueOrdering
  "order-cancellation": { readyNeedsApproval: boolean }
  "leader-orders": { enabled: boolean }
  /** Vắng `accountNumber` = giữ số đang lưu; máy chủ bắt nhập lại khi đổi ngân hàng. */
  "payment-account": {
    bankBin: string
    accountNumber?: string
    accountName: string
    venueShortName: string
    isDemo: boolean
  }
}

export interface ReservationQuery {
  businessDate: BusinessDate
  search?: string
}

export interface UndoStateItem {
  operationId: number
  action: string
  summary: string
}

export interface UndoState {
  undo: UndoStateItem | null
  redo: UndoStateItem | null
}

/**
 * Module Phục vụ 1 — một lần đọc sơ đồ cho màn `/phucvu`.
 *
 * Trả về cả danh mục bàn và trạng thái sơ đồ trong một lần, vì màn Phục vụ
 * không vẽ được gì nếu thiếu một trong hai, và vì nó dùng một endpoint riêng
 * (`GET /tables/service`) chứ không phải endpoint của Lễ tân.
 *
 * `floor.tables[].claim` ở đây KHÔNG mang tên, số điện thoại, nguồn đặt hay cờ
 * nhận dạng khách: máy chủ đã lược chúng trước khi trả về.
 */
export interface WaiterFloorSnapshot {
  catalog: Catalog
  floor: FloorState
}

/**
 * Module Phục vụ 1 — đổi hoặc ghép bàn cho một Phiên ĐANG MỞ.
 *
 * Phục vụ không gọi `moveClaim`/`combineTables` được: hai hàm đó đọc lại sơ đồ
 * đầy đủ của Lễ tân để tìm claim, và tài khoản Phục vụ nhận 403 ở endpoint đó.
 * Phép chiếu của Phục vụ đã mang `visitId` và `version`, nên ở đây gửi thẳng
 * hai giá trị ấy và không cần đọc gì thêm.
 *
 * `tableIds` là BỘ BÀN CUỐI CÙNG của Phiên sau thao tác, giống hệt hợp đồng
 * của `POST /visits/:id/move` và `POST /visits/:id/merge`. Không phải "các bàn
 * thêm vào": một tham số mang hai nghĩa tuỳ chế độ là cách sinh ra lỗi mất bàn.
 */
export interface WaiterVisitTablesInput {
  visitId: number
  version: number
  mode: "MOVE" | "MERGE"
  tableIds: number[]
  capacityOverrideConfirmed?: boolean
}

/* ---------------- Interface ---------------- */

export interface GamApi {
  readonly mode: "mock" | "http"
  getAnonymousVisits(query: AnonymousVisitQuery): Promise<AnonymousVisitsResult>
  assignAnonymousVisit(input: AssignAnonymousVisitInput): Promise<AnonymousAssignmentResult>
  undoAnonymousAssignment(input: AssignmentUndo): Promise<UndoAnonymousAssignmentResult>
  getDuplicateCustomers(query?: { page?: number; pageSize?: number }): Promise<DuplicateCustomersResult>
  mergeDuplicateCustomers(input: DuplicateDecisionInput): Promise<CustomerMergeResult>
  dismissDuplicateCustomers(input: DuplicateDecisionInput): Promise<DuplicateDismissalResult>

  setSession(user: SessionUser): void
  listDemoUsers(): SessionUser[]
  subscribe(listener: (event: ChangeEvent) => void, onSessionEnded?: (code: SessionEndCode) => void): () => void

  // Queries
  getCatalog(): Promise<Catalog>
  getVenueSettings(): Promise<VenueSettingsView>
  getFloorState(at: Date, businessDate?: BusinessDate): Promise<FloorState>
  /** Module Phục vụ 1: sơ đồ ca hiện tại, không kèm dữ liệu nhận dạng khách. */
  getWaiterFloor(businessDate: BusinessDate): Promise<WaiterFloorSnapshot>
  /**
   * Module Phục vụ 1: catalog cho vai WAITER — cùng dữ liệu `getCatalog`
   * nhưng KHÔNG kèm nguồn đặt bàn.
   *
   * `getCatalog` nạp thêm `GET /bookings/sources`, vốn đòi
   * `customer.view_masked`. Tài khoản Phục vụ không có quyền đó, nên mọi màn
   * `/phucvu` gọi `getCatalog` đều nhận 403 — và vì ca vận hành đọc từ
   * `catalog.venue`, hỏng ở đây làm ngày nghiệp vụ rơi về hằng số mặc định
   * mà không báo gì.
   */
  getWaiterCatalog(): Promise<Catalog>
  /** Module Phục vụ 1: đổi hoặc ghép bàn của một Phiên đang mở. */
  updateWaiterVisitTables(input: WaiterVisitTablesInput): Promise<MutationResult>
  getReceptionGuestCount(businessDate: BusinessDate): Promise<ReceptionGuestCount>
  updateReceptionGuestCount(
    input: ReceptionGuestCountManualValues & { businessDate: BusinessDate; version: number },
  ): Promise<ReceptionGuestCount>
  /** `sessionNo` (feedback 04/12/2026): tính chỗ trống CHO PHIÊN đó, nên bàn đã có phiên khác vẫn chọn được. */
  getAvailability(at: Date, partySize: number, sessionNo?: SessionNo): Promise<AvailabilityResult>
  getShiftOverview(): Promise<ShiftOverview>
  listReservations(q: ReservationQuery): Promise<ReservationView[]>
  searchReception(businessDate: BusinessDate, query: { last3?: string; name?: string }): Promise<ReceptionSearchResult>
  /**
   * TU-50: bỏ trống `businessDate` nghĩa là "ca đang chạy" — server tự quyết ngày kinh doanh,
   * nên tiêu đề và danh sách booking trong text không bao giờ lệch nhau.
   */
  /** `preload`: bản tải sẵn, không kèm SĐT và không ghi nhật ký xuất số. */
  exportDailyBookingText(businessDate?: BusinessDate, preload?: boolean): Promise<string>
  listVisits(businessDate: BusinessDate): Promise<VisitView[]>
  getTableTurns(params: TableTurnsParams): Promise<TableTurnsResult>
  getTableTurnSummary(params: TableTurnQuery): Promise<TableTurnSummary>
  listWaitlist(businessDate: BusinessDate): Promise<WaitlistEntryView[]>
  /** `guestGroup`: chỉ khách có ít nhất một lượt ghé có người của nhóm đó. */
  searchCustomers(query: string, guestGroup?: CustomerGuestGroup | null): Promise<CustomerSummary[]>
  getCustomer(id: number): Promise<CustomerProfile>
  /**
   * NA-52: tra cứu khách cho Lễ tân — tên, SĐT ĐẦY ĐỦ, lịch sử đặt/đến ở MỌI
   * ngày. Khác `searchCustomers` ở ba điểm: có số thật, không giới hạn ngày, và
   * server ghi một dòng nhật ký cho mỗi khách có số thật trong kết quả.
   *
   * `query` là bắt buộc — 3 số cuối, đủ 10 số bắt đầu bằng 0, hoặc tên từ 2 ký
   * tự. Gửi rỗng nhận 422: không có đường xuất toàn bộ danh bạ.
   *
   * Chỉ dùng được ở cổng Lễ tân và cổng Quản trị, với quyền
   * `customer.directory.lookup`. Các vai khác nhận 403 từ backend.
   */
  /** `phone` (21/12/2026): ô số điện thoại riêng, 3 số cuối hoặc đủ 10 số; khách phải khớp cả tên lẫn số. */
  lookupCustomers(
    query: string,
    page?: number,
    date?: BusinessDate | null,
    phone?: string,
  ): Promise<LookupCustomersResult>
  /** Đầu việc 108: gợi ý khách cũ của quán theo tên (từ 2 ký tự), 3 số cuối hoặc đủ 10 số. Không có số đầy đủ. */
  suggestCustomers(query: string): Promise<CustomerSuggestion[]>
  /** Tên và số đầy đủ của khách vừa chạm. Cần thêm quyền `customer.phone.reveal`; mỗi lần gọi là một dòng nhật ký. */
  getCustomerForBooking(id: number): Promise<CustomerForBooking>
  /** NA-52: toàn bộ lịch sử đặt bàn và đến quán của một khách, mọi ngày. */
  getCustomerLookupHistory(id: number): Promise<LookupHistoryResult>
  /**
   * 12/12/2026: Lễ tân sửa hồ sơ khách (tên, SĐT, cổ đông). Quyền `customer.profile.update`.
   * 409 `CUSTOMER_VERSION_CONFLICT` khi máy khác vừa sửa, 409 `CUSTOMER_PHONE_TAKEN` khi số đã
   * thuộc hồ sơ khác.
   */
  updateCustomerProfile(id: number, input: CustomerProfileUpdateInput): Promise<LookupCustomer>
  /**
   * 20/12/2026: danh mục tag phụ của nguồn đặt bàn — cổ đông và nhân viên của quán đang xem.
   * `includeInactive` kèm người đã ẩn (màn quản lý).
   */
  listReferrers(options?: { includeInactive?: boolean }): Promise<ReferrerView[]>
  /** Thêm cổ đông hoặc nhân viên (quyền `booking.referrer.manage`). 409 `REFERRER_DUPLICATE` khi trùng. */
  createReferrer(input: ReferrerInput): Promise<ReferrerView>
  /** Sửa tên (nhân viên: cả vai) hoặc ẩn/hiện. Booking cũ giữ nhãn lúc đặt. */
  updateReferrer(input: ReferrerUpdate): Promise<ReferrerView>
  /** Cổ đông của quán, cùng danh sách với form đặt bàn (SĐT đầy đủ; server ghi nhật ký mở số). */
  listShareholders(): Promise<ShareholderView[]>
  /** Thêm cổ đông. Có SĐT thì nối với hồ sơ khách của số đó. 409 `REFERRER_DUPLICATE` khi trùng tên. */
  addShareholder(input: ShareholderCreateInput): Promise<ShareholderView>
  /** Ẩn khỏi danh sách của quán, giữ hồ sơ khách. 409 `VERSION_CONFLICT` khi máy khác vừa sửa. */
  removeShareholder(id: number, version: number): Promise<ShareholderView>
  listOperations(limit: number): Promise<OperationView[]>
  listAccounts(): Promise<AccountsView>
  createAccount(input: CreateAccountInput): Promise<AccountCredentialResult>
  removeAccount(userId: number, version: number): Promise<void>
  setAccountStatus(userId: number, version: number, status: "ACTIVE" | "DISABLED"): Promise<AccountSummary>
  setAdminAccessLevel(userId: number, version: number, accessLevel: "WRITE" | "READ_ONLY"): Promise<AccountSummary>
  resetAccountPassword(userId: number, version: number, newPassword?: string): Promise<AccountCredentialResult>
  /** 19/12/2026: quán được tích cho Admin (một bộ quyền chung), và xoá cứng tài khoản. */
  getAdminVenues(userId: number): Promise<AdminVenuesView>
  setAdminVenues(userId: number, version: number, venueIds: number[]): Promise<AdminVenuesView>
  purgeAccount(userId: number, version: number, confirmUsername: string): Promise<{ revokedSessions: number }>
  /** TU-35: nhật ký thao tác — nhóm lọc, số ngày lưu, quyền xuất file. */
  /** Admin · Báo cáo kinh doanh. Chỉ có ở chế độ HTTP: nguồn là bảng `bills`. */
  getBusinessReport(range: { from: string; to: string; all?: boolean }): Promise<BusinessReportView>
  /** Admin · Món đã bán, cùng khoảng ngày và phạm vi quán với báo cáo kinh doanh. Chỉ có ở chế độ HTTP. */
  getItemsSold(range: { from: string; to: string; all?: boolean }): Promise<ItemsSoldView>
  /** Admin · Đối soát một ngày kinh doanh. Chỉ có ở chế độ HTTP. */
  getDailyReconciliation(businessDate: string): Promise<ReconciliationView>
  getAuditFilters(): Promise<AuditFiltersView>
  listAuditEntries(query: AuditQuery): Promise<AuditPageView>
  listPurgedEntries(query: { from?: string; to?: string; before?: number }): Promise<PurgedEntryPageView>
  revealPurgedPhone(id: number, reason: string): Promise<string>
  /** Trả về nội dung CSV; web tự tạo file tải xuống. */
  exportAuditCsv(query: AuditQuery): Promise<string>
  /** Nhật ký sự cố trên máy nhân viên, giữ 48 giờ. */
  listIncidents(query: IncidentQuery): Promise<IncidentPageView>
  listIncidentStaff(): Promise<{ staff: { id: number; name: string }[] }>
  /** Dòng được chọn và các thao tác ngay trước nó trên cùng máy, cũ nhất trước. */
  getIncidentContext(id: number): Promise<{ entries: IncidentEntryView[] }>
  /** TU-34: quyền riêng của một tài khoản (đọc để hiện checkbox). */
  getAccountPermissions(userId: number): Promise<AccountPermissionsView>
  /** TU-34: lưu checkbox. `permissions` chỉ gửi các mã muốn đặt lại trạng thái. */
  updateAccountPermissions(
    userId: number,
    version: number,
    permissions: Record<string, boolean>,
  ): Promise<AccountPermissionsView>
  changeOwnPassword(currentPassword: string, newPassword: string): Promise<void>
  getUndoState(): Promise<UndoState>
  /** table_allocations of a business date, optionally for one table (history + timeline). */
  listAllocations(businessDate: BusinessDate, tableId?: number): Promise<AllocationView[]>
  getReport(q: ReportQuery): Promise<ReportResult>

  // Reservations
  createReservation(input: CreateReservationInput): Promise<MutationResult & { reservationId: number }>
  updateReservation(input: UpdateReservationInput): Promise<MutationResult>
  /**
   * 27/12/2026: chỉ sửa số khách và quốc tịch của booking Đã đặt hoặc lượt đang ngồi, kể cả đã có bill hay đã thanh toán.
   * Đổi cả booking lẫn lượt khách liên kết. 409 `VERSION_CONFLICT`, `VISIT_ALREADY_CLOSED`, `BOOKING_NOT_EDITABLE`.
   */
  updateGuests(input: UpdateGuestsInput): Promise<MutationResult>
  /**
   * 27/12/2026: gắn, đổi hoặc bỏ khách của một booking hay lượt khách. 409 `CUSTOMER_TRANSFER_CONFIRM_REQUIRED` khi lượt
   * đang gắn người khác (`details.customerId` là hồ sơ sẽ chuyển sang): hỏi Lễ tân rồi gửi lại với `confirmTransfer`.
   */
  linkCustomer(
    input: LinkCustomerInput,
  ): Promise<MutationResult & { version: number; customer: LinkedCustomerView | null }>
  /** Booking và lượt khách chưa gắn hồ sơ, theo ngày kinh doanh, theo tên hoặc cả hai. Lượt có tên lên trước. */
  listUnlinkedEntries(filter: { date?: BusinessDate | null; name?: string }): Promise<UnlinkedEntry[]>
  assignTables(
    reservationId: number,
    version: number,
    tableIds: number[],
    overrideReason?: string,
  ): Promise<MutationResult>
  /**
   * Rule 11/12/2026: hai bàn đang đã đặt đổi vị trí cho nhau — booking `first` nhận đúng các bàn
   * của `second` và ngược lại, trong một thao tác.
   */
  swapReservationTables(
    first: { id: number; version: number },
    second: { id: number; version: number },
  ): Promise<MutationResult>
  /**
   * 13/12/2026: khách đang ngồi đổi chỗ với booking hôm nay hoặc với khách đang ngồi khác. Cụm bàn đứng
   * yên, chỉ người ngồi đổi. Booking chỉ định bàn hoặc sát giờ booking khác: máy chủ trả
   * `SWAP_CONFIRMATION_REQUIRED`, gửi lại với `swapWarningsConfirmed` để vẫn đổi.
   */
  swapSeatedTables(
    first: SeatedSwapSide,
    second: SeatedSwapSide,
    confirmations?: { swapWarningsConfirmed?: boolean },
  ): Promise<MutationResult>
  cancelReservation(id: number, version: number, reason: ReservationCloseReason, note?: string): Promise<MutationResult>
  markNoShow(id: number, version: number): Promise<MutationResult>
  confirmLate(id: number, version: number): Promise<MutationResult>
  startCall(target: CallTarget): Promise<{ callId: number; initiatedAt: Date; telUri: string }>
  /** Calls already placed on this guest, newest first. Carries no phone number. */
  listCalls(target: CallTarget): Promise<BookingCallHistoryEntry[]>
  recordCallOutcome(
    target: CallTarget,
    callId: number,
    outcome: CallOutcome,
    bookingVersion?: number,
  ): Promise<MutationResult>
  checkIn(input: CheckInInput): Promise<MutationResult>

  // Floor
  seatWalkIn(input: WalkInInput): Promise<MutationResult & { visitId: number }>
  moveClaim(input: MoveInput): Promise<MutationResult>
  combineTables(input: CombineInput): Promise<MutationResult>
  createTableGroup(input: CreateTableGroupInput): Promise<LayoutMutationResult>
  addTableGroupMembers(input: AddTableGroupMembersInput): Promise<LayoutMutationResult>
  splitGroup(input: SplitInput): Promise<MutationResult>
  /** Tách bàn: ends a layout cluster and returns every member to a single table. */
  dissolveTableGroup(input: DissolveTableGroupInput): Promise<MutationResult>
  /** Bỏ riêng các bàn này khỏi cụm trống, cụm còn lại giữ ký hiệu (còn dưới 2 bàn thì giải tán). */
  removeTableGroupMembers(input: RemoveTableGroupMembersInput): Promise<MutationResult>
  endVisit(visitId: number, version: number): Promise<MutationResult>
  /**
   * 14/12/2026: hủy check-in nhầm — lượt khách (đến từ booking, chưa gọi món, ≤ 15 phút) bị bỏ, booking về
   * Đã đặt trên đúng các bàn đang ngồi. Trả id/phiên bản/số khách của booking để Hoàn tác check-in lại.
   */
  undoCheckIn(visitId: number, version: number): Promise<UndoCheckInResult>
  /**
   * 22/12/2026: xóa hẳn lượt nhập nhầm trong ngày, chưa gọi món; không hoàn tác được. Booking đã check-in thì xóa cả
   * lượt khách, và ngược lại. Từ chối: 409 `ENTRY_HAS_SALES` hoặc `ENTRY_NOT_PURGEABLE`.
   */
  purgeBooking(input: PurgeEntryInput): Promise<MutationResult>
  purgeVisit(input: PurgeEntryInput): Promise<MutationResult>
  /** 22/12/2026: khu Social. Nhóm mới có bill riêng; 409 `SOCIAL_DISABLED` khi khu đang tắt. */
  createSocialGroup(input: CreateSocialGroupInput): Promise<MutationResult & { visitId: number }>
  updateSocialGroup(input: UpdateSocialGroupInput): Promise<MutationResult>
  /** Xếp nhóm Social vào bàn thật; bill và món đi theo. Không hoàn tác được. */
  seatSocialGroup(input: SeatSocialGroupInput): Promise<MutationResult>
  markPaid(visitId: number, version: number): Promise<MutationResult>
  setTableStatus(
    tableId: number,
    version: number,
    patch: { status?: "ACTIVE" | "OUT_OF_SERVICE"; isSpare?: boolean; reason?: string },
  ): Promise<MutationResult>

  // Waitlist
  addWaitlist(input: AddWaitlistInput): Promise<MutationResult & { entryId: number }>
  claimWaitlist(entryId: number, version: number): Promise<MutationResult>
  releaseClaim(entryId: number, version: number): Promise<MutationResult>
  recordContact(input: RecordContactInput): Promise<MutationResult>
  /** Target backend assigns a reservation hold, with a group for multiple tables. */
  seatWaitlist(
    input: SeatWaitlistInput,
  ): Promise<MutationResult & { reservationId: number | null; groupId: number | null }>
  cancelWaitlist(entryId: number, version: number, reason: WaitlistCloseReason, note?: string): Promise<MutationResult>
  setHoldDeadline(holdId: number, version: number, deadlineAt: Date, reason: string): Promise<MutationResult>
  releaseHold(holdId: number, version: number, reason: HoldReleaseReason, note?: string): Promise<MutationResult>

  // Customers
  revealPhone(
    /** In HTTP mode this is the booking id; mock mode uses the customer id. */
    customerId: number,
    reasonCode: string,
    context: { reservationId?: number; entryId?: number },
  ): Promise<PhoneReveal>
  /** Số đầy đủ theo mã hồ sơ khách (trang Khách hàng), không cần booking. */
  revealCustomerPhone(customerId: number, reasonCode: string): Promise<PhoneReveal>
  updateCustomerNotes(customerId: number, version: number, notes: string): Promise<MutationResult>

  // Undo / config
  undo(operationId: number): Promise<MutationResult>
  redo(undoOperationId: number): Promise<MutationResult>
  updateVenueConfig(patch: VenueConfigPatch): Promise<MutationResult & { venue: VenueConfig }>
  updateVenueSettings(input: VenueSettingsUpdate): Promise<VenueSettingsView>
  /** 21/12/2026: bật/tắt tự đếm từng số (quyền `guest_count.auto.configure`). Số không gửi giữ nguyên. */
  updateAutoCounts(input: Partial<AutoCounts>): Promise<VenueSettingsView>
  /** 22/12/2026: bật/tắt khu Social (quyền `venue.social.configure`). 409 `SOCIAL_HAS_OPEN_GROUPS` khi còn nhóm mở. */
  setSocialEnabled(enabled: boolean): Promise<VenueSettingsView>
  /** 29/12/2026: bàn tuỳ chọn của quán. Quán không có nhận `available: false`. */
  getOptionalTables(): Promise<OptionalTablesView>
  /** Quyền `table.spare.configure`. 409 `OPTIONAL_TABLE_IN_USE` kèm `details.tables` khi bàn còn vướng. */
  setOptionalTablesVisible(visible: boolean): Promise<OptionalTablesView>
  /** 402: quyền `venue.settings.manage`. */
  getPaymentAccount(): Promise<PaymentAccountView>
  /** 207: quyền `venue.settings.manage`. */
  listOrderingCategories(): Promise<OrderingCategory[]>
  updateVenueSection<K extends keyof VenueSectionUpdates>(
    section: K,
    input: VenueSectionUpdates[K],
  ): Promise<VenueSettingsView>
  setZoneFlags(
    zoneId: number,
    version: number,
    flags: { isBookable: boolean; isWaitingArea: boolean },
  ): Promise<MutationResult>
}

/** Implemented backend paths, relative to /api/v1. */
export const REST_ENDPOINTS = {
  anonymousVisits: "GET /visits/anonymous?from=YYYY-MM-DD&to=YYYY-MM-DD",
  assignAnonymousVisit: "POST /visits/:id/customer-assignment",
  undoAnonymousAssignment: "POST /visits/:id/customer-assignment/undo",
  duplicateCustomers: "GET /customers/duplicates",
  mergeDuplicateCustomers: "POST /customers/duplicates/merge",
  dismissDuplicateCustomers: "POST /customers/duplicates/dismiss",
  settings: "GET, PUT /settings; PUT /settings/auto-counts",
  optionalTables: "GET, PUT /settings/optional-tables",
  venueSection:
    "PUT /settings/vat|features|payment-account|invoice|ordering|order-cancellation|leader-orders; GET /settings/ordering-categories; GET /settings/payment-account",
  accounts: "GET /accounts",
  createAccount: "POST /accounts",
  removeAccount: "POST /accounts/:id/remove",
  setAccountStatus: "POST /accounts/:id/status",
  setAdminAccessLevel: "POST /accounts/:id/access-level",
  resetAccountPassword: "POST /accounts/:id/password-reset",
  accountPermissions: "GET /accounts/:id/permissions",
  adminVenues: "GET /accounts/:id/venues",
  setAdminVenues: "POST /accounts/:id/venues",
  purgeAccount: "POST /accounts/:id/purge",
  auditFilters: "GET /operations/audit/filters",
  auditEntries: "GET /operations/audit",
  purgedEntries: "GET /operations/purged-entries",
  purgedPhoneReveal: "POST /operations/purged-entries/:id/phone:reveal",
  auditExport: "GET /operations/audit/export",
  incidents: "GET, POST /operations/incidents",
  incidentStaff: "GET /operations/incidents/staff",
  incidentContext: "GET /operations/incidents/:id/context",
  updateAccountPermissions: "POST /accounts/:id/permissions",
  changeOwnPassword: "POST /accounts/me/password",
  catalog: "GET /tables/catalog",
  sources: "GET /bookings/sources",
  floorState: "GET /tables?date=YYYY-MM-DD",
  waiterFloorState: "GET /tables/service?date=YYYY-MM-DD",
  reservations: "GET /bookings?date=YYYY-MM-DD",
  receptionSearch: "GET /bookings/search?date=YYYY-MM-DD&last3=123",
  exportDailyBookingText: "GET /bookings/export (date tuỳ chọn; thiếu date = ngày kinh doanh của server)",
  createReservation: "POST /bookings",
  createDirectReservation: "POST /bookings/direct",
  updateReservation: "PUT /bookings/:id",
  updateGuests: "PATCH /bookings|visits/:id/guests",
  linkCustomer: "POST /bookings|visits/:id/customer",
  unlinkedEntries: "GET /le-tan/chua-gan-khach?ngay=YYYY-MM-DD&q=<tên>",
  assignTables: "POST /bookings/:id/assign",
  swapReservationTables: "POST /bookings/swap-tables",
  swapSeatedTables: "POST /bookings/swap-seated",
  cancelReservation: "POST /bookings/:id/cancel",
  purgeBooking: "POST /bookings/:id/purge",
  markNoShow: "POST /bookings/:id/no-show",
  startCall: "POST /bookings|waitlist|visits/:id/call",
  listCalls: "GET /bookings|waitlist|visits/:id/calls",
  recordCallOutcome: "POST /bookings|waitlist|visits/:id/calls/:callId/outcome",
  checkIn: "POST /bookings/:id/check-in",
  walkIn: "POST /bookings/walk-ins",
  move: "POST /visits/:id/move",
  combine: "POST /visits/:id/merge",
  tableGroups: "GET, POST /tables/groups",
  tableGroup: "GET /tables/groups/:id",
  tableGroupMembers: "POST /tables/groups/:id/members",
  tableGroupDissolve: "POST /tables/groups/:id/dissolve",
  tableGroupSplit: "POST /tables/groups/:id/split",
  floorStream: "GET /tables/stream (SSE)",
  endVisit: "POST /visits/:id/close",
  purgeVisit: "POST /visits/:id/purge",
  createSocialGroup: "POST /social/groups",
  updateSocialGroup: "PATCH /social/groups/:visitId",
  setSocialEnabled: "PUT /settings/social",
  waitlist: "GET /waitlist?date=YYYY-MM-DD",
  addWaitlist: "POST /waitlist",
  contact: "POST /waitlist/:id/contact-attempts",
  seatWaitlist: "POST /waitlist/:id/seat",
  cancelWaitlist: "POST /waitlist/:id/cancel",
  revealPhone: "POST /bookings/:id/phone:reveal",
  revealCustomerPhone: "POST /customers/:id/phone:reveal",
  letanCustomerLookup: "GET /le-tan/khach-hang?q=<tên hoặc số>&sdt=<3 số cuối hoặc 10 số>&ngay=<YYYY-MM-DD>&page=1",
  letanCustomerSuggest: "GET /le-tan/khach-hang/goi-y?q=<tên hoặc số>",
  letanCustomerFill: "POST /le-tan/khach-hang/:id/dien-form",
  letanCustomerHistory: "GET /le-tan/khach-hang/:id/lich-su",
  referrers: "GET, POST /referrers; PATCH /referrers/:id",
  letanShareholders: "GET /le-tan/co-dong",
  letanAddShareholder: "POST /le-tan/co-dong",
  letanRemoveShareholder: "DELETE /le-tan/co-dong/:id?version=",
  undoState: "GET /operations/undo-state",
  undo: "POST /operations/undo",
  redo: "POST /operations/redo",
} as const

export const DEMO_ROLE_ORDER: RoleCode[] = ["RECEPTIONIST", "OWNER", "ADMIN", "CUSTOMER_CARE", "CASHIER"]
