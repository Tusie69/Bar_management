import { createContext, useContext } from "react"
import type { BookingCancelReason, RoleCode } from "@/domain/enums"
import type { Permission } from "@/domain/access"
import type { EditedGuests, StoredGuests } from "@/domain/guest-mix"
import type { ReservationView, SessionNo, WaitlistEntryView } from "@/domain/models"
import type { BusinessDate } from "@/lib/time"
import type { FloorModel } from "../floor/use-floor-model"
import type { Thresholds } from "./model"

export type Tab = "home" | "list" | "map" | "wait"

export interface Confirm {
  title: string
  body: string
  label: string
  /** Hộp check-in: số khách đang lưu, sửa được theo tệp ngay trong hộp. Vắng = hộp chỉ hỏi có/không. */
  guests?: StoredGuests
  /** `guests` chỉ có khi hộp có phần số khách. */
  run: (guests?: EditedGuests) => Promise<unknown>
  /** Lối phụ "Xóa hẳn (nhập nhầm)"; vắng = không được phép (quyền hoặc ngày, xem `canPurgeOnDate`). */
  purge?: () => void
}

export interface CancelBookingRequest {
  reservation: ReservationView
  run: (reason: BookingCancelReason, note: string) => Promise<unknown>
  /** Như `Confirm.purge`. */
  purge?: () => void
}

/** Choose tables on the map (assign, move, combine, split). */
export interface TablePick {
  title: string
  hint: string
  multi: boolean
  /** Only these tables can be tapped. Default: free tables. */
  only?: number[]
  exclude?: number[]
  preselected?: number[]
  /** Thêm các bàn này vào danh sách chạm được, không chọn sẵn (đổi bàn: bàn cũ vẫn chạm lại được để giữ). */
  allowIds?: number[]
  /** 12/12/2026: bàn đang đổi ĐI — sơ đồ nhấp nháy bàn này và bàn mới đang chọn để dễ thấy đổi từ đâu sang đâu. */
  sourceIds?: number[]
  targetDate?: BusinessDate
  targetTime?: string
  targetExpectedAt?: Date
  targetParty?: number
  confirmLabel: string
  /** R9: asks in words once a table is chosen, e.g. "Chuyển Lan vào A6?". */
  question?: (codes: string) => string
  onConfirm: (ids: number[]) => Promise<boolean>
}

export interface FormRequest {
  mode: "booking" | "walkin"
  tableIds?: number[]
  date?: BusinessDate
  toWaitlist?: boolean
  /** Phiên mở sẵn trong form (05/12/2026: bấm số phiên trên cửa sổ bàn). Thiếu thì phiên 1. */
  sessionNo?: SessionNo
  /** Bàn đang mở cửa sổ lúc bấm; `openForm` tự điền, nơi gọi không cần truyền. */
  returnTableId?: number
}

export interface MobileCtx {
  model: FloorModel
  now: Date
  today: BusinessDate
  businessDate: BusinessDate
  role: RoleCode
  isOwner: boolean
  can: (permission: Permission) => boolean
  th: Thresholds
  reservations: ReservationView[] | undefined
  waitlist: WaitlistEntryView[] | undefined
  waitlistError?: unknown
  unread: number
  go: (tab: Tab) => void
  openAlerts: () => void
  openAccount: () => void
  openCount: () => void
  openCountEdit: () => void
  openDetail: (id: number, bd: BusinessDate) => void
  openBookingEdit: (id: number, bd: BusinessDate) => void
  openEntryDetail: (id: number, bd: BusinessDate) => void
  openStatus: (r: ReservationView) => void
  openForm: (f: FormRequest) => void
  openTable: (id: number) => void
  ask: (c: Confirm) => void
  askCancel: (req: CancelBookingRequest) => void
  startPick: (p: TablePick) => void
  /** Đóng chi tiết đang mở của một lượt vừa bị xóa hẳn. */
  closeEntry: () => void
}

export const MobileContext = createContext<MobileCtx | null>(null)

export function useM(): MobileCtx {
  const ctx = useContext(MobileContext)
  if (!ctx) throw new Error("useM outside MobileApp")
  return ctx
}
