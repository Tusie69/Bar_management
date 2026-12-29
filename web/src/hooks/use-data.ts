/**
 * Server-state hooks (TanStack Query) over GamApi + realtime sync.
 * Swapping the mock for the HTTP implementation does not change this file.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import type {
  CustomerGuestGroup,
  CustomerProfileUpdateInput,
  ShareholderCreateInput,
  ShareholderView,
  LookupCustomersResult,
  LookupHistoryResult,
  ReceptionGuestCountManualValues,
  ReportQuery,
  SessionNo,
  TableTurnQuery,
  TableTurnsParams,
} from "@/domain/models"
import type { AutoCounts } from "@/domain/auto-counts"
import { applyVenueFeatures } from "@/domain/venue-features"
import { isApiError, type ReferrerInput, type ReferrerUpdate, type VenueSectionUpdates } from "@/services/contracts"
import { businessDateOf, FALLBACK_BUSINESS_SHIFT, shiftHour, type BusinessDate, type BusinessShift } from "@/lib/time"
import { TABLES } from "@/domain/venue-layout"
import { api, clock } from "@/services"
import { liveRefresh, refreshAll } from "@/services/live-refresh"
import { useCan, useSession } from "@/state/session"
import { sessionEndMessage } from "@/domain/session-end"

export const qk = {
  catalog: ["catalog"] as const,
  settings: ["settings"] as const,
  optionalTables: ["optional-tables"] as const,
  paymentAccount: ["payment-account"] as const,
  accounts: ["accounts"] as const,
  floor: (at: string) => ["floor", at] as const,
  guestCount: (bd: string) => ["guest-count", bd] as const,
  availability: (at: string, party: number, sessionNo: SessionNo = 1) =>
    ["availability", at, party, sessionNo] as const,
  overview: ["overview"] as const,
  reservations: (bd: string, search: string) => ["reservations", bd, search] as const,
  receptionSearch: (bd: string, last3: string) => ["reception-search", bd, last3] as const,
  bookingExport: (bd: string) => ["booking-export", bd] as const,
  visits: (bd: string) => ["visits", bd] as const,
  tableTurns: (params: TableTurnsParams) => ["table-turns", params] as const,
  tableTurnSummary: (params: TableTurnQuery) => ["table-turn-summary", params] as const,
  waitlist: (bd: string) => ["waitlist", bd] as const,
  customers: (q: string, group: CustomerGuestGroup | null) => ["customers", q, group] as const,
  customer: (id: number) => ["customer", id] as const,
  customerLookup: (q: string, page: number, date: string | null = null, phone = "") =>
    ["customer-lookup", q, page, date, phone] as const,
  customerLookupHistory: (id: number) => ["customer-lookup-history", id] as const,
  shareholders: () => ["shareholders"] as const,
  operations: (limit: number) => ["operations", limit] as const,
  allocations: (bd: string, tableId: number | null) => ["allocations", bd, tableId] as const,
  report: (q: ReportQuery) => ["report", q.from, q.to, q.zone] as const,
}

/* ---------------- time ---------------- */

/** Re-renders every `intervalMs` and whenever the simulated clock jumps. */
export function useNow(intervalMs = 1000): Date {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), intervalMs)
    const off = clock.subscribe(() => setTick((t) => t + 1))
    return () => {
      clearInterval(id)
      off()
    }
  }, [intervalMs])
  return clock.now()
}

/**
 * TU-38 — the operating shift of the venue, read from the catalog rather than assumed.
 * Falls back to the seeded 17:00–05:00 only until the catalog resolves, so a first render
 * still has a business date; once it has loaded, every consumer follows the venue row.
 */
export function useBusinessShift(): BusinessShift {
  const venue = useCatalog().data?.venue
  if (!venue) return FALLBACK_BUSINESS_SHIFT
  return { startLocal: venue.businessDayStartLocal, cutoffLocal: venue.businessDayCutoffLocal }
}

export function useBusinessDate(): BusinessDate {
  const now = useNow(30_000)
  const shift = useBusinessShift()
  return businessDateOf(now, shiftHour(shift.cutoffLocal))
}

/* ---------------- queries ---------------- */

export function useCatalog() {
  return useQuery({
    queryKey: qk.catalog,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getCatalog(),
    staleTime: 60_000,
  })
}

export function useVenueSettings() {
  return useQuery({
    queryKey: qk.settings,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getVenueSettings(),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  })
}

/** 21/12/2026: bật/tắt tự đếm từng số. Cửa sổ Đếm khách và text xuất đổi theo ngay. */
export function useUpdateAutoCounts() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Partial<AutoCounts>) => api.updateAutoCounts(input),
    onSuccess: (settings) => {
      client.setQueryData(qk.settings, settings)
      void client.invalidateQueries({ queryKey: ["guest-count"] })
      void client.invalidateQueries({ queryKey: ["booking-export"] })
    },
  })
}

export function useSetSocialEnabled() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) => api.setSocialEnabled(enabled),
    onSuccess: (settings) => {
      client.setQueryData(qk.settings, settings)
      void client.invalidateQueries({ queryKey: ["floor"] })
      void client.invalidateQueries({ queryKey: ["waiter-floor"] })
    },
  })
}

/** 29/12/2026: bàn C3, A7. Quán không khai bàn tuỳ chọn trong sơ đồ thì không gọi máy chủ. */
export function useOptionalTables(enabled = true) {
  return useQuery({
    queryKey: qk.optionalTables,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getOptionalTables(),
    enabled: enabled && TABLES.some((table) => table.optional),
    staleTime: 60_000,
  })
}

export function useSetOptionalTablesVisible() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (visible: boolean) => api.setOptionalTablesVisible(visible),
    onSuccess: (view) => client.setQueryData(qk.optionalTables, view),
    // Cả khi hỏng: máy khác có thể vừa đổi trước.
    onSettled: () => refreshAll(client),
  })
}

/**
 * 001: đưa tính năng của quán từ máy chủ vào `domain/venue-features`. Gắn một lần sau đăng nhập. Admin đổi cờ thì kênh
 * realtime làm mới truy vấn này; 60 giây là lưới đỡ khi kênh đó bị chặn. Chưa có hoặc mất cấu hình thì về mặc định.
 */
export function useVenueFeatureSync() {
  const features = useQuery({
    queryKey: qk.settings,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getVenueSettings(),
    refetchInterval: 60_000,
  }).data?.features
  useEffect(() => applyVenueFeatures(features), [features])
}

/** Đợt 2: lưu một mục cấu hình của quán (VAT, tính năng, tài khoản nhận tiền, mẫu bill, gọi món). */
export function useUpdateVenueSection<K extends keyof VenueSectionUpdates>(section: K) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: VenueSectionUpdates[K]) => api.updateVenueSection(section, input),
    onSuccess: (settings) => {
      client.setQueryData(qk.settings, settings)
      if (section === "payment-account") return client.invalidateQueries({ queryKey: qk.paymentAccount })
    },
  })
}

/** 207: nhóm món đang bật của quán, cho ô chọn trên trang Cấu hình. */
export function useOrderingCategories(enabled: boolean) {
  return useQuery({
    queryKey: ["ordering-categories"],
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listOrderingCategories(),
    enabled,
  })
}

/** 402: tài khoản nhận tiền; máy chủ chỉ trả cho người có `venue.settings.manage`. */
export function usePaymentAccount(enabled: boolean) {
  return useQuery({
    queryKey: qk.paymentAccount,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getPaymentAccount(),
    enabled,
  })
}

export function useFloorState(businessDate?: BusinessDate) {
  const today = useBusinessDate()
  const selectedDate = businessDate ?? today
  return useQuery({
    queryKey: qk.floor(selectedDate),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getFloorState(clock.now(), selectedDate),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  })
}

export const isAccessError = (error: unknown) => isApiError(error) && (error.status === 401 || error.status === 403)

/** Chỉ theo dõi nhịp tải sơ đồ đang có sẵn (chuông "Cần xử lý" tải), không tự gọi máy chủ thêm lần nào. */
export function useFloorConnectionLost(businessDate?: BusinessDate) {
  const today = useBusinessDate()
  const selectedDate = businessDate ?? today
  const floor = useQuery({
    queryKey: qk.floor(selectedDate),
    queryFn: () => api.getFloorState(clock.now(), selectedDate),
    enabled: false,
  })
  return floor.isPaused || (floor.isError && !isAccessError(floor.error))
}

export function useReceptionGuestCount(bd: BusinessDate) {
  return useQuery({
    queryKey: qk.guestCount(bd),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getReceptionGuestCount(bd),
    enabled: Boolean(bd),
    // Feedback 09/12/2026 (a Hưng): tự tải lại 3 giây/lần để 3 Lễ tân thấy số của nhau gần như
    // ngay cả khi kênh realtime bị chặn (mạng di động). Truy vấn rất nhẹ (một dòng + 3 phép đếm).
    // Màn hình khoá / app chạy nền thì dừng (refetchIntervalInBackground mặc định false).
    refetchInterval: 3_000,
    refetchIntervalInBackground: false,
  })
}

export function useUpdateReceptionGuestCount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: ReceptionGuestCountManualValues & { businessDate: BusinessDate; version: number }) =>
      api.updateReceptionGuestCount(input),
    onSuccess: (value) => {
      qc.setQueryData(qk.guestCount(value.businessDate), value)
      // Feedback 09/12/2026: text xuất đọc số từ bộ đếm — bỏ bản text tải sẵn ngay trên máy này,
      // không chờ tín hiệu realtime vòng về.
      void qc.invalidateQueries({ queryKey: ["booking-export"] })
    },
  })
}

/**
 * `sessionNo` (phiên 1/2/3, feedback 04/12/2026) nằm TRONG query key: hai phiên của
 * cùng một giờ cho hai câu trả lời khác nhau, nên dùng chung cache là Lễ tân nhìn
 * thấy bàn trống của phiên khác.
 */
/** Form mới bắt đầu từ 0 khách nhưng gợi ý bàn vẫn phải chạy: hỏi như bàn một khách. */
export function useAvailability(at: Date | null, guests: number, sessionNo: SessionNo = 1) {
  const party = Math.max(1, guests)
  return useQuery({
    queryKey: qk.availability(at?.toISOString() ?? "none", party, sessionNo),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getAvailability(at!, party, sessionNo),
    enabled: !!at,
    placeholderData: keepPreviousData,
    // No push in HTTP mode: a table taken on another device must still reach an open sheet.
    refetchInterval: 15_000,
  })
}

export function useOverview() {
  return useQuery({
    queryKey: qk.overview,
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getShiftOverview(),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  })
}

export function useReservations(bd: BusinessDate, search = "") {
  return useQuery({
    queryKey: qk.reservations(bd, search.trim()),
    enabled: Boolean(bd),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listReservations({ businessDate: bd, search }),
    refetchInterval: 15_000,
  })
}

/**
 * TU-50: `serverDate` cho ca đang chạy — không gửi `date` lên, để backend tự xác định ngày
 * kinh doanh. Đồng hồ hay ngày đang chọn trên máy không còn quyết định nội dung text.
 */
export function useBookingExport(bd: BusinessDate, enabled: boolean, serverDate = false) {
  return useQuery({
    queryKey: qk.bookingExport(bd),
    queryFn: () => api.exportDailyBookingText(serverDate ? undefined : bd, true),
    enabled: enabled && Boolean(bd),
    retry: false,
    // Feedback 09/12/2026: không tự tải lại định kỳ nữa — bấm Xuất text luôn lấy text mới từ máy
    // chủ (zalo-booking-export.tsx), nên bản tải sẵn chỉ để nút sẵn sàng. Bỏ poll 15 giây của
    // truy vấn nặng nhất màn Lễ tân để bù cho bộ đếm khách tải 3 giây/lần.
    refetchInterval: false,
    // P2-06: form đóng mở làm nút Xuất gắn lại; bản tải sẵn không cần tải lại vì thế.
    staleTime: Infinity,
  })
}

export function useVisits(bd: BusinessDate) {
  return useQuery({
    retry: api.mode === "mock" ? 1 : false,
    queryKey: qk.visits(bd),
    queryFn: () => api.listVisits(bd),
  })
}

export function useWaitlist(bd: BusinessDate) {
  return useQuery({
    queryKey: qk.waitlist(bd),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listWaitlist(bd),
    enabled: bd !== "",
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  })
}

export function useCustomers(q: string, guestGroup: CustomerGuestGroup | null = null) {
  return useQuery({
    queryKey: qk.customers(q.trim(), guestGroup),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.searchCustomers(q, guestGroup),
    placeholderData: keepPreviousData,
  })
}

export function useCustomer(id: number | null) {
  return useQuery({
    retry: api.mode === "mock" ? 1 : false,
    queryKey: qk.customer(id ?? 0),
    queryFn: () => api.getCustomer(id!),
    enabled: id !== null,
  })
}

/**
 * NA-52: tra cứu khách của Lễ tân.
 *
 * Mỗi lần gọi mà kết quả có SĐT đầy đủ thì backend ghi một dòng nhật ký cho
 * mỗi khách. Vì vậy hook này cố ý KHÔNG tự gọi lại: không `refetchInterval`,
 * không `refetchOnWindowFocus`, `staleTime` dài. Mỗi lần nạp lại là một dòng
 * nhật ký nữa cho cùng một khách, và nhật ký đó là bằng chứng ai đã xem số của
 * ai — làm nó nhiễu là làm hỏng chính cơ chế bảo vệ.
 *
 * `enabled` tắt khi chưa có từ khoá: query rỗng bị backend trả 422, nên gọi
 * lúc đó chỉ sinh ra một lỗi đỏ trên màn hình trống.
 */
export function useCustomerLookup(
  query: string,
  page: number,
  date: BusinessDate | null = null,
  phone = "",
  /** Tắt khi ô số điện thoại đang gõ dở: gọi lúc đó máy chủ chỉ trả 422. */
  enabled = true,
) {
  const q = query.trim()
  return useQuery({
    queryKey: qk.customerLookup(q, page, date, phone),
    queryFn: () => api.lookupCustomers(q, page, date, phone),
    enabled: enabled && (q.length > 0 || phone.length > 0 || date !== null),
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
}

/** Booking và lượt khách chưa gắn khách (27/12/2026). Không có SĐT nên tự nạp lại như các danh sách khác. */
export function useUnlinkedEntries(date: BusinessDate | null, name: string) {
  return useQuery({
    queryKey: ["unlinked-entries", date, name],
    queryFn: () => api.listUnlinkedEntries({ date, name }),
    enabled: date !== null || name !== "",
    retry: false,
    placeholderData: keepPreviousData,
  })
}

/** Đầu việc 108: gợi ý khách cũ trong form đặt bàn; `null` = chưa đủ để tra. Lỗi thì form cứ như không có gợi ý. */
export function useCustomerSuggestions(query: string | null) {
  return useQuery({
    queryKey: ["customer-suggestions", query],
    queryFn: () => api.suggestCustomers(query!),
    enabled: query !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  })
}

/**
 * 12/12/2026: Lễ tân sửa hồ sơ khách. Lưu xong thì đặt thẳng hồ sơ mới vào lịch sử đang mở (không
 * gọi lại — mỗi lần gọi là một dòng nhật ký xem số) và đánh dấu danh sách kết quả cũ để lần tra
 * cứu sau lấy tên/SĐT mới.
 */
export function useUpdateCustomerProfile() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: CustomerProfileUpdateInput & { id: number }) => api.updateCustomerProfile(id, input),
    onSuccess: (customer) => {
      client.setQueryData<LookupHistoryResult>(qk.customerLookupHistory(customer.id), (current) =>
        current ? { ...current, customer } : current,
      )
      client.setQueriesData<LookupCustomersResult>({ queryKey: ["customer-lookup"] }, (current) =>
        current
          ? { ...current, items: current.items.map((item) => (item.id === customer.id ? customer : item)) }
          : current,
      )
      // Bật/tắt cổ đông ở màn Tìm khách thì danh sách Cổ đông lấy lại ở lần mở sau.
      void client.invalidateQueries({ queryKey: qk.shareholders(), refetchType: "none" })
      void client.invalidateQueries({ queryKey: ["referrers"] })
    },
  })
}

/**
 * 12/12/2026: danh sách cổ đông. Cùng lý do với tra cứu: có SĐT đầy đủ nên mỗi lần gọi là một dòng
 * nhật ký — không tự gọi lại theo chu kỳ hay khi quay lại cửa sổ.
 */
export function useShareholders() {
  return useQuery({
    queryKey: qk.shareholders(),
    queryFn: () => api.listShareholders(),
    retry: false,
    refetchOnWindowFocus: false,
    // Mở trang là lấy mới: máy khác hoặc form đặt bàn có thể vừa sửa cùng danh sách này.
    staleTime: 0,
  })
}

/** Cổ đông vừa đổi: form đặt bàn và nhãn 💎 ở màn Tra cứu khách lấy lại ở lần dùng tới. */
function shareholderChanged(client: ReturnType<typeof useQueryClient>, changed: ShareholderView) {
  client.setQueryData<ShareholderView[]>(qk.shareholders(), (current) => {
    if (!current) return current
    if (!changed.isShareholder) return current.filter((item) => item.id !== changed.id)
    return current.some((item) => item.id === changed.id)
      ? current.map((item) => (item.id === changed.id ? changed : item))
      : [...current, changed]
  })
  void client.invalidateQueries({ queryKey: ["referrers"] })
  if (changed.customerId === null) return
  // Có SĐT đầy đủ (mỗi lần gọi là một dòng nhật ký): chỉ đánh dấu cũ, không tự gọi lại.
  void client.invalidateQueries({ queryKey: ["customer-lookup"], refetchType: "none" })
  void client.invalidateQueries({ queryKey: qk.customerLookupHistory(changed.customerId), refetchType: "none" })
}

export function useAddShareholder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ShareholderCreateInput) => api.addShareholder(input),
    onSuccess: (changed) => shareholderChanged(client, changed),
  })
}

export function useRemoveShareholder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, version }: { id: number; version: number }) => api.removeShareholder(id, version),
    onSuccess: (changed) => shareholderChanged(client, changed),
  })
}

/**
 * 20/12/2026: danh mục tag phụ của nguồn đặt bàn — cổ đông và nhân viên của quán đang xem. Ít đổi, nên giữ
 * 5 phút; thêm/sửa làm mới ngay.
 */
export function useReferrers(options: { includeInactive?: boolean; enabled?: boolean } = {}) {
  const includeInactive = options.includeInactive ?? false
  return useQuery({
    queryKey: ["referrers", includeInactive ? "all" : "active"],
    queryFn: () => api.listReferrers({ includeInactive }),
    enabled: options.enabled ?? true,
    // Mở form là lấy mới: khách 💎 và trang Cổ đông cũng ghi vào danh sách này.
    staleTime: 0,
  })
}

export type SaveReferrerInput = ({ action: "create" } & ReferrerInput) | ({ action: "update" } & ReferrerUpdate)

export function useSaveReferrer() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: SaveReferrerInput) => {
      if (input.action === "create") {
        const { action: _action, ...created } = input
        return api.createReferrer(created)
      }
      const { action: _action, ...update } = input
      return api.updateReferrer(update)
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["referrers"] })
      void client.invalidateQueries({ queryKey: qk.shareholders(), refetchType: "none" })
    },
  })
}

/** NA-52: lịch sử đặt/đến của một khách. Cùng lý do không tự gọi lại. */
export function useCustomerLookupHistory(id: number | null) {
  return useQuery({
    queryKey: qk.customerLookupHistory(id ?? 0),
    queryFn: () => api.getCustomerLookupHistory(id!),
    enabled: id !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 5 * 60_000,
  })
}

export function useOperations(limit = 40) {
  return useQuery({
    queryKey: qk.operations(limit),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listOperations(limit),
    placeholderData: keepPreviousData,
  })
}

export function useTableHistory(tableId: number | null, bd: BusinessDate) {
  return useQuery({
    queryKey: qk.allocations(bd, tableId),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listAllocations(bd, tableId!),
    enabled: tableId !== null,
  })
}

export function useDayAllocations(bd: BusinessDate) {
  return useQuery({
    queryKey: qk.allocations(bd, null),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.listAllocations(bd),
  })
}

export function useTableTurns(params: TableTurnsParams, enabled = true) {
  return useQuery({
    queryKey: qk.tableTurns(params),
    queryFn: () => api.getTableTurns(params),
    enabled,
    retry: api.mode === "mock" ? 1 : false,
    placeholderData: keepPreviousData,
  })
}
export function useTableTurnSummary(params: TableTurnQuery, enabled = true) {
  return useQuery({
    queryKey: qk.tableTurnSummary(params),
    queryFn: () => api.getTableTurnSummary(params),
    enabled,
    retry: api.mode === "mock" ? 1 : false,
    placeholderData: keepPreviousData,
  })
}
export function useReport(q: ReportQuery, enabled: boolean) {
  return useQuery({
    queryKey: qk.report(q),
    retry: api.mode === "mock" ? 1 : false,
    queryFn: () => api.getReport(q),
    enabled,
    placeholderData: keepPreviousData,
  })
}

/* ---------------- realtime ---------------- */

const WARNING_ACTIONS = new Set(["RESERVATION_LATE_WARNING", "RESERVATION_NO_SHOW_WARNING", "HOLD_DEADLINE_WARNING"])

/**
 * Mirrors db09: every committed change bumps change_seq and notifies clients;
 * clients refetch (no personal data travels in the event). Mounted once.
 */
export function useRealtimeSync() {
  const qc = useQueryClient()
  const userId = useSession((s) => s.user.id)
  const role = useSession((s) => s.user.role)
  const expire = useSession((s) => s.expire)
  // Khớp `GET /tables/stream`. Kế toán và Thủ kho không có quyền nào trong bốn quyền này: mở kênh thì chỉ nhận 403 rồi
  // cứ nối lại mãi.
  const seesFloor = [
    useCan("customer.view_masked"),
    useCan("order.read"),
    useCan("preparation.bar.read"),
    useCan("preparation.kitchen.read"),
  ].includes(true)

  useEffect(() => {
    if (role === "CASHIER") {
      toast.dismiss()
    }
  }, [role])

  useEffect(() => {
    if (!seesFloor) return
    const off = api.subscribe(
      (event) => {
        liveRefresh.onSignal(qc, event.latestSeq)
        if (event.action === "RESET" || useSession.getState().user.role === "CASHIER") return
        if (event.actorKind === "SYSTEM" && WARNING_ACTIONS.has(event.action)) {
          toast.warning(event.summary, { description: "Cảnh báo tự động. Không tự hủy booking hay nhả bàn." })
        } else if (event.actorKind === "USER" && event.actorUserId !== userId) {
          toast.info(`Thiết bị khác: ${event.summary}`, { description: "Đồng bộ mô phỏng giữa các máy" })
        }
      },
      (code) => expire(sessionEndMessage(code), code),
    )
    return () => {
      off()
      liveRefresh.cancel()
    }
  }, [expire, qc, seesFloor, userId])

  useEffect(() => clock.subscribe(() => void refreshAll(qc)), [qc])
}
