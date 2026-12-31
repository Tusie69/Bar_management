/** Canonical GamApi backed exclusively by the frozen /api/v1 contract. */
import type {
  Catalog,
  ClaimView,
  FloorState,
  MutationResult,
  ReceptionGuestCount,
  SessionUser,
  VenueSettingsView,
  PaymentAccountView,
  OrderingCategory,
  TableTurnsParams,
  TableTurnsResult,
  TableTurnSummary,
  AnonymousVisitsResult,
  AnonymousAssignmentResult,
  UndoAnonymousAssignmentResult,
  DuplicateCustomersResult,
  CustomerMergeResult,
  DuplicateDismissalResult,
  CustomerForBooking,
  CustomerSuggestion,
  CustomerSummary,
  CustomerProfile,
  LookupCustomersResult,
  LookupCustomer,
  ShareholderView,
  LookupHistoryResult,
  ReferrerView,
  UnlinkedEntry,
} from "@/domain/models"
import { PURGE_ENTRY_TEXT } from "@/domain/entry-purge"
import { businessDateOf, type BusinessDate } from "@/lib/time"
import { clock } from "../clock"
import {
  ApiError,
  type AuditFiltersView,
  type AuditPageView,
  type PurgedEntryPageView,
  type AuditQuery,
  type IncidentEntryView,
  type IncidentPageView,
  type AccountCredentialResult,
  type AccountPermissionsView,
  type AdminVenuesView,
  type AccountsView,
  type AccountSummary,
  type BusinessReportView,
  type ItemsSoldView,
  type ReconciliationView,
  type GamApi,
  type LayoutMutationResult,
  type OptionalTablesView,
  type EntryRef,
  type LinkedCustomerView,
  type UndoState,
} from "../contracts"
import type { HttpBooking } from "./booking-adapter"
import { HttpBookingApi } from "./booking-api"
import { createAndAssignDirectBooking } from "./direct-booking"
import { openFloorStream } from "./floor-stream"
import {
  deriveAvailability,
  deriveOverview,
  mapReservation,
  mapWaitlist,
  type BackendWaitlistEntry,
} from "./canonical-adapter"
import {
  mapCatalog,
  mapFloorProjection,
  type BackendCatalog,
  type BackendFloorProjection,
  type BackendSource,
} from "./floor-adapter"
import { HttpVisitApi } from "./visit-api"
import type { HttpClient } from "./http-client"
function tableTurnSearch(params: TableTurnsParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value))
  }
  return query.toString()
}

const revive = (key: string, value: unknown) =>
  key.endsWith("At") && typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : value
/** "Sửa số khách" và "Gắn khách" có cùng hai đường dưới booking và dưới lượt khách. */
const ENTRY_PATH: Record<EntryRef["kind"], string> = { reservation: "bookings", visit: "visits" }
const result = (summary: string): MutationResult => ({ operationId: null, changeSeq: null, undoable: false, summary })
const unsupported = (capability: string): never => {
  throw new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", `Máy chủ chưa hỗ trợ ${capability}.`)
}

/** Legacy flag is forwarded only when an older caller still provides it. */
function capacityConfirmation(input: { capacityOverrideConfirmed?: boolean }): { capacityOverrideConfirmed?: boolean } {
  return input.capacityOverrideConfirmed ? { capacityOverrideConfirmed: true } : {}
}

/** Explicit go-ahead to pull a spare table into a cluster. */
function spareConfirmation(input: { spareOverrideConfirmed?: boolean }): { spareOverrideConfirmed?: boolean } {
  return input.spareOverrideConfirmed ? { spareOverrideConfirmed: true } : {}
}
/**
 * Hồ sơ khách như backend trả về: giống `CustomerProfile` nhưng booking còn ở
 * dạng thô, chưa qua `mapReservation`.
 */
type CustomerProfilePayload = Omit<CustomerProfile, "reservations"> & {
  bookings: HttpBooking[]
}

const rejectUnsupported = (capability: string) => async () => unsupported(capability)
const catalogMaxAgeMs = 60_000

/** Chuỗi truy vấn cho các endpoint nhật ký; bỏ qua tham số không đặt. */
function auditQueryString(query: AuditQuery): string {
  const parameters = new URLSearchParams()
  if (query.from) parameters.set("from", query.from)
  if (query.to) parameters.set("to", query.to)
  if (query.types?.length) parameters.set("types", query.types.join(","))
  if (query.limit !== undefined) parameters.set("limit", String(query.limit))
  if (query.before !== undefined) parameters.set("before", String(query.before))
  const text = parameters.toString()
  return text ? `?${text}` : ""
}

export function createHttpApi(client: HttpClient, _venueId: number): GamApi {
  // Venue is scoped by the server session; never sent as a client-selected actor scope.
  void _venueId
  let session: SessionUser | null = null
  // The backend stores and returns all three 0016 fields now (icons as
  // is_boss_table/is_designated, honorific, social_platform), so the HTTP writer
  // is told to send them instead of dropping what the receptionist typed.
  const bookings = new HttpBookingApi(client, {
    iconKeysSupported: true,
    honorificSupported: true,
    socialPlatformSupported: true,
  })
  const visits = new HttpVisitApi(client)
  const get = <T>(path: string) => client.get<T>(path, { reviver: revive })
  const post = <T>(path: string, body: unknown, idempotencyKey?: string) =>
    client.post<T>(path, body, { reviver: revive, idempotencyKey })
  const put = <T>(path: string, body: unknown) => client.put<T>(path, body, { reviver: revive })
  let cachedCatalog: { value: Catalog; expiresAt: number; withSources: boolean } | null = null
  // Khoá theo `withSources`: hai nhánh nạp gọi hai tập endpoint khác nhau, nên
  // một request đang bay của nhánh này không trả lời thay cho nhánh kia được.
  const catalogLoads = new Map<boolean, Promise<Catalog>>()
  let catalogGeneration = 0
  let catalogSessionRevision = client.sessionRevision
  const latestFloorByDate = new Map<BusinessDate, FloorState>()
  // Ngày mà màn Phục vụ đã nạp. Tách khỏi `latestFloorByDate` vì hai luồng
  // gọi hai endpoint khác nhau, và chỉ luồng đã dùng mới được làm mới.
  const waiterFloorDates = new Set<BusinessDate>()
  const invalidateCatalog = () => {
    catalogGeneration += 1
    cachedCatalog = null
    catalogLoads.clear()
    latestFloorByDate.clear()
    waiterFloorDates.clear()
  }
  // Scope reference data to this adapter/session; live allocations are always fetched.
  /**
   * Module Phục vụ 1: `withSources: false` bỏ `GET /bookings/sources`.
   *
   * Endpoint đó đòi `customer.view_masked`, quyền mà tài khoản Phục vụ cố ý
   * KHÔNG có. Gọi kèm nó làm cả `Promise.all` vỡ vì một 403, và màn `/phucvu`
   * chỉ còn "Không tải được sơ đồ bàn" — dù `/tables/catalog` và
   * `/tables/service` đều đã mở cho `order.read`.
   *
   * `sources: []` ở đây là giá trị ĐÚNG, không phải giá trị tạm: nguồn đặt bàn
   * là dữ liệu khách, `toWaiterFloorProjection` đã xoá nó ở máy chủ, và không
   * màn nào dưới `/phucvu` đọc `catalog.sources`. Nới quyền cho endpoint kia
   * sẽ phá đúng cái chốt mà backend dựng lên.
   */
  const loadCatalog = async (withSources = true) => {
    // AuthApi updates the CSRF token on login, restore, logout and expiry.
    if (catalogSessionRevision !== client.sessionRevision) {
      invalidateCatalog()
      catalogSessionRevision = client.sessionRevision
    }
    // Bản cache thiếu sources không phục vụ được người gọi đang cần sources.
    if (cachedCatalog && Date.now() < cachedCatalog.expiresAt && (cachedCatalog.withSources || !withSources))
      return structuredClone(cachedCatalog.value)
    let pending = catalogLoads.get(withSources)
    if (!pending) {
      const generation = catalogGeneration
      const sessionRevision = client.sessionRevision
      pending = Promise.all([
        get<BackendCatalog>("/tables/catalog"),
        withSources
          ? get<{ sources: BackendSource[] }>("/bookings/sources")
          : Promise.resolve({ sources: [] as BackendSource[] }),
      ]).then(([catalog, sources]) => {
        const value = mapCatalog(catalog, sources.sources)
        // An older request must not restore data invalidated by a mutation or login.
        if (generation === catalogGeneration && sessionRevision === client.sessionRevision)
          cachedCatalog = { value, expiresAt: Date.now() + catalogMaxAgeMs, withSources }
        return value
      })
      const started = pending
      catalogLoads.set(withSources, started)
      void started
        .finally(() => {
          if (catalogLoads.get(withSources) === started) catalogLoads.delete(withSources)
        })
        .catch(() => undefined)
    }
    return structuredClone(await pending)
  }
  /**
   * 29/12/2026: máy khác vừa hiện hoặc ẩn C3, A7 thì sơ đồ mới không khớp danh mục đang giữ. Đọc lại danh mục một lần,
   * nếu không bàn mới thành "bàn lạ" và cả sơ đồ báo lỗi tới khi danh mục hết hạn. Danh mục đã mới bằng sơ đồ thì thôi.
   */
  const matchingCatalog = async (catalog: Catalog, projection: BackendFloorProjection, withSources: boolean) => {
    const ids = new Set(catalog.tables.map((table) => table.id))
    const same = projection.tables.length === ids.size && projection.tables.every((table) => ids.has(table.tableId))
    if (same || Number(projection.changeSeq) <= catalog.venue.changeSeq) return catalog
    catalogGeneration += 1
    cachedCatalog = null
    catalogLoads.clear()
    return loadCatalog(withSources)
  }
  const floor = async (date: BusinessDate) => {
    const [held, projection] = await Promise.all([loadCatalog(), get<BackendFloorProjection>(`/tables?date=${date}`)])
    const catalog = await matchingCatalog(held, projection, true)
    if (projection.businessDate !== date) {
      throw new ApiError(502, "BUSINESS_DATE_RESPONSE_MISMATCH", "Unexpected business date in floor response.")
    }
    const mapped = mapFloorProjection(projection, catalog)
    const latest = latestFloorByDate.get(date)
    if (
      latest &&
      (mapped.changeSeq < latest.changeSeq ||
        (mapped.changeSeq === latest.changeSeq && mapped.at.getTime() < latest.at.getTime()))
    ) {
      return structuredClone(latest)
    }
    latestFloorByDate.set(date, structuredClone(mapped))
    return mapped
  }
  /**
   * Module Phục vụ 1 — sơ đồ của vai WAITER.
   *
   * Endpoint riêng (`/tables/service`), không phải `/tables`: tài khoản Phục
   * vụ không có `customer.view_masked` nên gọi `/tables` sẽ nhận 403. Payload
   * dùng CHUNG hợp đồng projection với Lễ tân, chỉ thiếu các trường dữ liệu
   * khách, nên nó đi qua đúng `mapFloorProjection` đã được kiểm kỹ thay vì một
   * adapter thứ hai có thể lệch luật trạng thái bàn.
   */
  const waiterFloor = async (date: BusinessDate) => {
    const [held, projection] = await Promise.all([
      loadCatalog(false),
      get<BackendFloorProjection>(`/tables/service?date=${date}`),
    ])
    const catalog = await matchingCatalog(held, projection, false)
    if (projection.businessDate !== date) {
      throw new ApiError(502, "BUSINESS_DATE_RESPONSE_MISMATCH", "Unexpected business date in floor response.")
    }
    waiterFloorDates.add(date)
    return { catalog, floor: mapFloorProjection(projection, catalog) }
  }
  const snapshot = async (at: Date, date: BusinessDate = businessDateOf(at)) => {
    const [catalog, floorState, rows] = await Promise.all([loadCatalog(), floor(date), bookings.list(date)])
    return {
      catalog,
      bookings: rows,
      floor: floorState,
    }
  }
  /**
   * Làm mới sơ đồ sau xung đột phiên bản cụm bàn, THEO ĐÚNG luồng đã nạp.
   *
   * Bản cũ luôn gọi `floor()` — đường của Lễ tân, `GET /tables` với
   * `customer.view_masked`. Tài khoản Phục vụ nhận 403, `allSettled` nuốt
   * mất, và sơ đồ của họ đứng yên đúng lúc cần mới nhất: ngay sau khi một máy
   * khác vừa đổi cụm bàn.
   *
   * Chưa luồng nào nạp thì không có gì để làm mới. Bản cũ đoán "hôm nay" và
   * gọi đường Lễ tân, tức là đoán luôn cả vai người dùng.
   */
  client.setGroupConflictHandler(async () => {
    const tasks = [
      ...[...latestFloorByDate.keys()].map((date) => floor(date)),
      ...[...waiterFloorDates].map((date) => waiterFloor(date)),
    ]
    if (tasks.length === 0) return
    await Promise.allSettled(tasks)
  })
  const listWaitlist = async (date: BusinessDate) => {
    const response = await get<{ businessDate: string; entries: BackendWaitlistEntry[] }>(`/waitlist?date=${date}`)
    if (response.businessDate !== date || response.entries.some((entry) => entry.businessDate !== date)) {
      throw new ApiError(502, "BUSINESS_DATE_RESPONSE_MISMATCH", "Backend trả về khách chờ khác ngày đã yêu cầu.")
    }
    return response.entries.map(mapWaitlist)
  }
  const visitClaim = async (id: number): Promise<ClaimView> => {
    const { floor } = await snapshot(clock.now())
    const claim = floor.tables.find((table) => table.claim?.visitId === id)?.claim
    if (!claim) throw new ApiError(404, "VISIT_NOT_FOUND", "Không tìm thấy lượt khách đang mở. Hãy tải lại sơ đồ.")
    return claim
  }
  const idsForCodes = async (codes: string[]) => {
    const catalog = await loadCatalog()
    const ids = codes.map((code) => catalog.tables.find((table) => table.code === code)?.id)
    if (ids.some((id) => id === undefined))
      throw new ApiError(502, "UNKNOWN_TABLE", "Máy chủ trả về bàn không có trong danh mục.")
    return ids as number[]
  }
  return {
    mode: "http",
    setSession(user) {
      invalidateCatalog()
      session = user
    },
    listDemoUsers: () => (session ? [session] : []),
    // §10: one SSE stream per device. The listener only learns that the floor
    // moved, then useRealtimeSync refetches, so the server stays authoritative.
    subscribe: (listener, onSessionEnded) => {
      const stream = openFloorStream(client.root, listener, onSessionEnded)
      return () => stream.close()
    },
    getCatalog: loadCatalog,
    getVenueSettings: () => get<VenueSettingsView>("/settings"),
    getFloorState: async (at, date = businessDateOf(at)) => floor(date),
    getWaiterFloor: (date) => waiterFloor(date),
    getWaiterCatalog: () => loadCatalog(false),
    updateWaiterVisitTables: async (input) => {
      const confirmations =
        input.capacityOverrideConfirmed === undefined
          ? {}
          : { capacityOverrideConfirmed: input.capacityOverrideConfirmed }
      if (input.mode === "MOVE") {
        await visits.move(input.visitId, input.version, input.tableIds, confirmations)
        return result("Đã đổi bàn.")
      }
      await visits.merge(input.visitId, input.version, input.tableIds, confirmations)
      return result("Đã ghép bàn.")
    },
    getReceptionGuestCount: async (date) =>
      (await get<{ guestCount: ReceptionGuestCount }>(`/reception/guest-counts?date=${date}`)).guestCount,
    updateReceptionGuestCount: async (input) =>
      (await put<{ guestCount: ReceptionGuestCount }>("/reception/guest-counts", input)).guestCount,
    getAvailability: async (at, party, sessionNo) => {
      const data = await snapshot(at)
      return deriveAvailability(at, party, data.floor, data.bookings, data.catalog, sessionNo ?? 1)
    },
    getShiftOverview: async () => {
      const now = clock.now()
      const [data, entries] = await Promise.all([snapshot(now), listWaitlist(businessDateOf(now))])
      return deriveOverview(now, data.floor, data.bookings, entries, data.catalog)
    },
    listReservations: async (query) => {
      const [rows, catalog] = await Promise.all([bookings.list(query.businessDate, query.search), loadCatalog()])
      return rows.map((booking) => mapReservation(booking, catalog))
    },
    searchReception: (businessDate, query) => bookings.searchReception(businessDate, query),
    listWaitlist,
    exportDailyBookingText: (date, preload) => bookings.exportDailyText(date, preload),
    createReservation: async (input) => {
      if (input.overrideReason) unsupported("phân bàn vượt quy tắc")
      const fields = {
        guestName: input.contactName ?? "",
        partySize: input.partySize,
        ...(input.guestMix === undefined ? {} : { guestMix: input.guestMix }),
        expectedAt: input.expectedAt,
        businessDate: businessDateOf(input.expectedAt),
        sourceCode: input.sourceCode,
        ...(input.sourceCode === "SOCIAL" && input.socialPlatform ? { socialPlatform: input.socialPlatform } : {}),
        classification: input.classification,
        guestType: input.guestType,
        isBirthday: input.isBirthday,
        ...(input.iconKeys?.length ? { iconKeys: input.iconKeys } : {}),
        ...(input.honorific ? { honorific: input.honorific } : {}),
        note: input.note,
        ...(input.phone === undefined ? {} : { phoneNumber: input.phone }),
        ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
        ...(input.sessionNo === undefined ? {} : { sessionNo: input.sessionNo }),
        ...(input.referrerIds === undefined ? {} : { referrerIds: input.referrerIds }),
      }
      const capacity = capacityConfirmation(input)
      const created = input.tableIds?.length
        ? await createAndAssignDirectBooking(bookings, fields, input.tableIds, input.idempotencyKey, capacity)
        : await bookings.create(fields, input.idempotencyKey)
      return { ...result("Đã tạo booking."), reservationId: created.id }
    },
    updateReservation: async (input) => {
      const current = await bookings.detail(input.id)
      await bookings.update(
        { ...current, version: input.version },
        {
          ...(input.contactName === undefined ? {} : { guestName: input.contactName }),
          ...(input.phone === undefined ? {} : { phoneNumber: input.phone }),
          ...(input.partySize === undefined ? {} : { partySize: input.partySize }),
          ...(input.guestMix === undefined ? {} : { guestMix: input.guestMix }),
          ...(input.expectedAt === undefined
            ? {}
            : { expectedAt: input.expectedAt, businessDate: businessDateOf(input.expectedAt) }),
          ...(input.sourceCode === undefined ? {} : { sourceCode: input.sourceCode }),
          ...(input.sourceCode === "SOCIAL"
            ? { socialPlatform: input.socialPlatform ?? null }
            : input.sourceCode !== undefined
              ? { socialPlatform: null }
              : input.socialPlatform !== undefined
                ? { socialPlatform: input.socialPlatform }
                : {}),
          ...(input.classification === undefined ? {} : { classification: input.classification }),
          ...(input.guestType === undefined ? {} : { guestType: input.guestType }),
          ...(input.isBirthday === undefined ? {} : { isBirthday: input.isBirthday }),
          ...(input.iconKeys !== undefined ? { iconKeys: input.iconKeys } : {}),
          ...(input.honorific !== undefined ? { honorific: input.honorific } : {}),
          ...(input.note === undefined ? {} : { note: input.note }),
          ...(input.referrerIds === undefined ? {} : { referrerIds: input.referrerIds }),
        },
      )
      return result("Đã cập nhật booking.")
    },
    updateGuests: async ({ kind, id, ...input }) => {
      await client.patch(`/${ENTRY_PATH[kind]}/${id}/guests`, input, { reviver: revive })
      return result("Đã sửa số khách.")
    },
    linkCustomer: async ({ kind, id, idempotencyKey, phone, ...input }) => {
      const { customer, version } = await post<{ version: number; customer: LinkedCustomerView | null }>(
        `/${ENTRY_PATH[kind]}/${id}/customer`,
        { ...input, ...(phone === undefined ? {} : { phoneNumber: phone }) },
        idempotencyKey,
      )
      return { ...result(customer ? "Đã gắn khách." : "Đã bỏ gắn khách."), version, customer }
    },
    listUnlinkedEntries: async ({ date, name }) => {
      const query = new URLSearchParams({
        ...(date ? { ngay: date } : {}),
        ...(name?.trim() ? { q: name.trim() } : {}),
      })
      const { items } = await client.get<{ items: (Omit<UnlinkedEntry, "at"> & { at: string })[] }>(
        `/le-tan/chua-gan-khach?${query}`,
      )
      return items.map((item) => ({ ...item, at: new Date(item.at) }))
    },
    assignTables: async (id, version, tableIds, overrideReason) => {
      if (overrideReason) unsupported("phân bàn vượt quy tắc")
      await bookings.assignVersion(id, version, tableIds)
      return result("Đã phân bàn.")
    },
    swapReservationTables: async (first, second) => {
      const swapped = await bookings.swapTables(first, second)
      return result(`Đã đổi chỗ ${swapped.first.tableCodes.join(" + ")} ↔ ${swapped.second.tableCodes.join(" + ")}.`)
    },
    swapSeatedTables: async (first, second, confirmations) => {
      const swapped = await bookings.swapSeated(first, second, confirmations?.swapWarningsConfirmed === true)
      return result(`Đã đổi chỗ ${swapped.first.tableCodes.join(" + ")} ↔ ${swapped.second.tableCodes.join(" + ")}.`)
    },
    cancelReservation: async (id, version, reason, note) => {
      await bookings.cancelVersion(id, version, note || reason)
      return result("Đã hủy booking.")
    },
    purgeBooking: async (input) => {
      await bookings.purge(input)
      return result(PURGE_ENTRY_TEXT.done)
    },
    purgeVisit: async (input) => {
      await visits.purge(input)
      return result(PURGE_ENTRY_TEXT.done)
    },
    createSocialGroup: async (input) => {
      const { visitId } = await visits.createSocialGroup(input)
      return { ...result("Đã thêm nhóm Social."), visitId }
    },
    updateSocialGroup: async (input) => {
      await visits.updateSocialGroup(input)
      return result("Đã sửa nhóm Social.")
    },
    seatSocialGroup: async ({ visitId, version, tableIds, ...confirmations }) => {
      await visits.move(visitId, version, tableIds, capacityConfirmation(confirmations))
      return result("Đã xếp nhóm Social vào bàn.")
    },
    markNoShow: async (id, version) => {
      await bookings.markNoShow(id, version)
      return result("Đã xác nhận khách không tới.")
    },
    confirmLate: async (id, version) => {
      await bookings.confirmLate(id, version)
      return result("Đã ghi nhận khách sẽ tới muộn.")
    },
    startCall: (target) => bookings.startCall(target),
    listCalls: (target) => bookings.listCalls(target),
    recordCallOutcome: async (target, callId, outcome, bookingVersion) => {
      await bookings.recordCallOutcome(target, callId, outcome, bookingVersion)
      return result(outcome === "LATE_CONFIRMED" ? "Đã ghi nhận khách sẽ tới muộn." : "Đã ghi kết quả cuộc gọi.")
    },
    checkIn: async (input) => {
      if (input.overrideReason) unsupported("check-in vượt quy tắc")
      let version = input.version
      if (input.tableIds) {
        const current = await bookings.detail(input.reservationId)
        const currentIds = await idsForCodes(current.tableCodes)
        if (
          currentIds.length !== new Set(input.tableIds).size ||
          input.tableIds.some((id) => !currentIds.includes(id))
        ) {
          const assigned = await bookings.assignVersion(
            input.reservationId,
            version,
            input.tableIds,
            capacityConfirmation(input),
          )
          version = assigned.version
        }
      }
      await bookings.checkIn(input.reservationId, version, {
        partySize: input.guestCount,
        ...(input.guestMix === undefined ? {} : { guestMix: input.guestMix }),
      })
      return result("Đã check-in.")
    },
    seatWalkIn: async (input) => {
      if (input.overrideReason) unsupported("nhận khách vượt quy tắc")
      const response = await post<{ visitId: number }>(
        "/bookings/walk-ins",
        {
          partySize: input.guestCount,
          ...(input.guestMix === undefined ? {} : { guestMix: input.guestMix }),
          businessDate: businessDateOf(clock.now()),
          tableIds: input.tableIds,
          ...(input.contactName ? { guestName: input.contactName } : {}),
          ...(input.phone ? { phoneNumber: input.phone } : {}),
          ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
          ...capacityConfirmation(input),
        },
        input.idempotencyKey,
      )
      return { ...result("Đã nhận khách walk-in."), visitId: response.visitId }
    },
    moveClaim: async (input) => {
      if (input.overrideReason) unsupported("đổi bàn vượt quy tắc")
      if (input.claim.visitId) {
        const claim = await visitClaim(input.claim.visitId)
        if (!input.tableIds && !claim.tableIds.includes(input.fromTableId))
          throw new ApiError(409, "TABLE_CONFLICT", "Lượt khách đã đổi bàn. Hãy tải lại sơ đồ.")
        await visits.move(
          input.claim.visitId,
          input.claim.version ?? claim.version,
          [...new Set(input.tableIds ?? claim.tableIds.map((id) => (id === input.fromTableId ? input.toTableId : id)))],
          capacityConfirmation(input),
        )
      } else if (input.claim.reservationId) {
        const booking = await bookings.detail(input.claim.reservationId)
        const ids = await idsForCodes(booking.tableCodes)
        if (!input.tableIds && !ids.includes(input.fromTableId))
          throw new ApiError(409, "TABLE_CONFLICT", "Booking đã đổi bàn. Hãy tải lại sơ đồ.")
        await bookings.assignVersion(
          booking.id,
          input.claim.version ?? booking.version,
          [...new Set(input.tableIds ?? ids.map((id) => (id === input.fromTableId ? input.toTableId : id)))],
          capacityConfirmation(input),
        )
      } else unsupported("đổi bàn đang giữ từ danh sách chờ")
      return result("Đã đổi bàn.")
    },
    combineTables: async (input) => {
      if (input.overrideReason) unsupported("ghép bàn vượt quy tắc")
      if (input.claim.visitId) {
        const claim = await visitClaim(input.claim.visitId)
        await visits.merge(
          input.claim.visitId,
          input.claim.version ?? claim.version,
          [...new Set([...claim.tableIds, ...input.addTableIds])],
          capacityConfirmation(input),
        )
      } else if (input.claim.reservationId) {
        const booking = await bookings.detail(input.claim.reservationId)
        const ids = await idsForCodes(booking.tableCodes)
        await bookings.merge(
          booking.id,
          input.claim.version ?? booking.version,
          [...new Set([...ids, ...input.addTableIds])],
          capacityConfirmation(input),
        )
      } else {
        const current = await floor(businessDateOf(clock.now()))
        const group = current.groups.find(
          (g) => g.version !== undefined && g.tableIds.some((id) => input.addTableIds.includes(id)),
        )
        if (group) {
          if (group.version === undefined) unsupported("phiên bản nhóm mặt bằng")
          await post(`/tables/groups/${group.id}/members`, {
            version: group.version,
            tableIds: input.addTableIds.filter((id) => !group.tableIds.includes(id)),
            ...spareConfirmation(input),
          })
        } else await post("/tables/groups", { tableIds: input.addTableIds, ...spareConfirmation(input) })
      }
      return result("Đã ghép bàn.")
    },
    createTableGroup: async (input) => {
      const response = await post<LayoutMutationResult>(
        "/tables/groups",
        {
          tableIds: input.tableIds,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...spareConfirmation(input),
          ...(input.businessDate ? { businessDate: input.businessDate } : {}),
        },
        input.idempotencyKey,
      )
      return { ...result("Đã ghép nhóm bàn."), ...(response?.group ? { group: response.group } : {}) }
    },
    addTableGroupMembers: async (input) => {
      const response = await post<LayoutMutationResult>(
        `/tables/groups/${input.groupId}/members`,
        {
          version: input.version,
          tableIds: input.tableIds,
          ...spareConfirmation(input),
          ...(input.absorbGroups ? { absorbGroups: true } : {}),
          ...(input.removeTableIds?.length ? { removeTableIds: input.removeTableIds } : {}),
          ...(input.businessDate ? { businessDate: input.businessDate } : {}),
        },
        input.idempotencyKey,
      )
      return {
        ...result(input.absorbGroups ? "Đã gộp hai cụm bàn." : "Đã thêm bàn vào nhóm."),
        ...(response?.group ? { group: response.group } : {}),
      }
    },
    removeTableGroupMembers: (input) =>
      post<MutationResult>(
        `/tables/groups/${input.groupId}/members/remove`,
        {
          version: input.version,
          tableIds: input.tableIds,
          ...(input.businessDate ? { businessDate: input.businessDate } : {}),
        },
        input.idempotencyKey,
      ),
    // Tách bàn: the only thing that ends a layout cluster.
    dissolveTableGroup: (input) =>
      post<MutationResult>(
        `/tables/groups/${input.groupId}/dissolve`,
        { version: input.version, ...(input.businessDate ? { businessDate: input.businessDate } : {}) },
        input.idempotencyKey,
      ),
    endVisit: async (id, version) => {
      const closed = await visits.close(id, version)
      return { ...result("Trả bàn"), operationId: closed.operationId, undoable: closed.undoable }
    },
    undoCheckIn: async (id, version) => {
      const booking = await visits.undoCheckIn(id, version)
      return {
        ...result("Hủy check-in"),
        undoable: false,
        reservationId: booking.id,
        reservationVersion: booking.version,
        partySize: booking.partySize,
        guestMix: booking.guestMix,
      }
    },
    setTableStatus: async (id, version, patch) => {
      if (!patch.status && patch.isSpare === undefined)
        throw new ApiError(400, "INVALID_TABLE_PATCH", "Chưa chọn thay đổi cho bàn.")
      if (patch.status && !patch.reason?.trim())
        throw new ApiError(400, "REASON_REQUIRED", "Cần nhập lý do thay đổi trạng thái phục vụ.")
      try {
        await client.patch(`/tables/${id}/configuration`, {
          version,
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.isSpare === undefined ? {} : { isSpare: patch.isSpare }),
          reason: patch.reason?.trim() || "Nhân viên cập nhật cờ bàn sơ cua.",
        })
      } finally {
        // A failed/timeout response can still follow a committed server-side change.
        invalidateCatalog()
      }
      return result("Đã cập nhật bàn.")
    },
    addWaitlist: async (input) => {
      if (input.preferenceMode !== "ANY" || input.preferences.length) unsupported("lưu lựa chọn bàn ưu tiên")
      let body: Record<string, unknown>
      if (input.kind === "ADVANCE_RESERVATION") {
        if (!Number.isSafeInteger(input.reservationId) || (input.reservationId ?? 0) <= 0)
          throw new ApiError(400, "INVALID_RESERVATION_ID", "Cần chọn booking cho khách đặt trước.")
        const reservation = await bookings.detail(input.reservationId as number)
        body = {
          kind: "ADVANCE_RESERVATION",
          reservationId: input.reservationId,
          businessDate: reservation.businessDate,
        }
      } else {
        if (input.reservationId !== undefined)
          throw new ApiError(400, "INVALID_WAITLIST_SHAPE", "Khách vãng lai không liên kết booking.")
        body = {
          ...(input.contactName ? { guestName: input.contactName } : {}),
          partySize: input.partySize,
          ...(input.guestMix === undefined ? {} : { guestMix: input.guestMix }),
          businessDate: input.businessDate ?? businessDateOf(clock.now()),
          ...(input.phone === undefined ? {} : { phoneNumber: input.phone }),
          ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
        }
      }
      const response = await post<{ entry: BackendWaitlistEntry }>(
        "/waitlist",
        {
          ...body,
          contactChannel: input.channel,
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        input.idempotencyKey,
      )
      return { ...result("Đã thêm khách vào danh sách chờ."), entryId: response.entry.id }
    },
    seatWaitlist: async (input) => {
      if (input.overrideReason) unsupported("nhận khách chờ vượt quy tắc")
      const response = await post<{ reservationId: number | null; groupId: number | null }>(
        `/waitlist/${input.entryId}/seat`,
        {
          version: input.version,
          tableIds: input.tableIds ?? [],
          ...(input.arrived ? { arrived: true } : {}),
        },
      )
      return {
        ...result(input.arrived ? "Đã mở bàn cho khách chờ." : "Đã gán bàn cho khách chờ."),
        reservationId: response.reservationId,
        groupId: response.groupId,
      }
    },
    cancelWaitlist: async (id, version, reasonCode, note) => {
      await post(`/waitlist/${id}/cancel`, { version, reasonCode, ...(note === undefined ? {} : { note }) })
      return result("Đã hủy mục chờ.")
    },
    recordContact: async (input) => {
      if (input.offeredTableIds?.length || input.overrideReason) unsupported("tạo đề nghị hoặc giữ bàn khi ghi liên hệ")
      await post(`/waitlist/${input.entryId}/contact-attempts`, {
        version: input.version,
        channel: input.channel,
        outcome: input.outcome,
        ...(input.note === undefined ? {} : { note: input.note }),
      })
      return result("Đã ghi kết quả liên hệ. Trạng thái và giữ bàn không tự thay đổi.")
    },
    revealPhone: async (bookingId, _reason, context) => {
      if (context.entryId && !context.reservationId) unsupported("mở số điện thoại mục chờ không có booking")
      return {
        customerId: null,
        phoneE164: await bookings.revealPhone(context.reservationId ?? bookingId),
        revealedAt: new Date(),
      }
    },
    revealCustomerPhone: async (customerId, reason) => {
      const { phoneNumber } = await post<{ phoneNumber: string }>(`/customers/${customerId}/phone:reveal`, { reason })
      return { customerId, phoneE164: phoneNumber, revealedAt: new Date() }
    },
    listVisits: rejectUnsupported("danh sách lượt khách"),
    getAnonymousVisits: (params) => client.get<AnonymousVisitsResult>(`/visits/anonymous?${tableTurnSearch(params)}`),
    assignAnonymousVisit: ({ visitId, idempotencyKey, ...input }) =>
      client.post<AnonymousAssignmentResult>(`/visits/${visitId}/customer-assignment`, input, { idempotencyKey }),
    undoAnonymousAssignment: ({ visitId, operationId, version }) =>
      client.post<UndoAnonymousAssignmentResult>(`/visits/${visitId}/customer-assignment/undo`, {
        operationId,
        version,
      }),
    getDuplicateCustomers: (params = {}) =>
      client.get<DuplicateCustomersResult>(
        `/customers/duplicates?${new URLSearchParams(
          Object.entries(params)
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => [key, String(value)]),
        )}`,
      ),
    mergeDuplicateCustomers: ({ idempotencyKey, ...input }) =>
      client.post<CustomerMergeResult>("/customers/duplicates/merge", input, { idempotencyKey }),
    dismissDuplicateCustomers: ({ idempotencyKey, ...input }) =>
      client.post<DuplicateDismissalResult>("/customers/duplicates/dismiss", input, { idempotencyKey }),
    getBusinessReport: ({ from, to, all }) =>
      get<BusinessReportView>(
        `/reports/business?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${all ? "&scope=all" : ""}`,
      ),
    getItemsSold: ({ from, to, all }) =>
      get<ItemsSoldView>(
        `/reports/items?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${all ? "&scope=all" : ""}`,
      ),
    getDailyReconciliation: (businessDate) =>
      get<ReconciliationView>(`/reports/reconciliation?date=${encodeURIComponent(businessDate)}`),
    getTableTurns: (params) => client.get<TableTurnsResult>(`/visits/turns?${tableTurnSearch(params)}`),
    getTableTurnSummary: (params) => client.get<TableTurnSummary>(`/visits/turns/summary?${tableTurnSearch(params)}`),
    searchCustomers: (query, guestGroup) =>
      get<CustomerSummary[]>(
        `/customers?q=${encodeURIComponent(query.trim())}${guestGroup ? `&guestGroup=${guestGroup}` : ""}`,
      ),
    // Backend trả booking ở dạng thô (`tableCodes`) như mọi endpoint booking
    // khác; danh mục bàn mới biết mã nào là bàn nào, nên map ở đây.
    getCustomer: async (id) => {
      const [payload, catalog] = await Promise.all([get<CustomerProfilePayload>(`/customers/${id}`), loadCatalog()])
      const { bookings, ...profile } = payload
      return {
        ...profile,
        reservations: bookings.map((booking) => mapReservation(booking, catalog)),
      }
    },
    /**
     * NA-52: tra cứu khách của Lễ tân.
     *
     * `q` đi thẳng tới server, không chuẩn hoá ở đây: server mới biết đâu là 3
     * số cuối, đâu là số đầy đủ (phải băm HMAC), đâu là tên. Đoán ở client sẽ
     * cho ra một bộ luật thứ hai để lệch với bộ luật thật.
     *
     * Mỗi lần gọi mà kết quả có số thật thì server ghi nhật ký. Vì vậy màn này
     * KHÔNG được gọi lại chỉ để làm mới giao diện: đừng đặt `refetchInterval`
     * hay `refetchOnWindowFocus` cho hai hook đọc hai hàm này.
     */
    lookupCustomers: (query, page = 1, date = null, phone = "") =>
      client.get<LookupCustomersResult>(
        `/le-tan/khach-hang?q=${encodeURIComponent(query.trim())}${phone.trim() ? `&sdt=${encodeURIComponent(phone.trim())}` : ""}${date ? `&ngay=${encodeURIComponent(date)}` : ""}&page=${page}`,
        { reviver: revive },
      ),
    suggestCustomers: async (query) =>
      (
        await client.get<{ items: CustomerSuggestion[] }>(
          `/le-tan/khach-hang/goi-y?q=${encodeURIComponent(query.trim())}`,
          { reviver: revive },
        )
      ).items,
    getCustomerForBooking: async (id) =>
      (await post<{ customer: CustomerForBooking }>(`/le-tan/khach-hang/${id}/dien-form`, {})).customer,
    getCustomerLookupHistory: (id) =>
      client.get<LookupHistoryResult>(`/le-tan/khach-hang/${id}/lich-su`, { reviver: revive }),
    updateCustomerProfile: async (id, input) =>
      (await client.patch<{ customer: LookupCustomer }>(`/le-tan/khach-hang/${id}`, input, { reviver: revive }))
        .customer,
    listReferrers: async (options) =>
      (await client.get<{ referrers: ReferrerView[] }>(options?.includeInactive ? "/referrers?all=1" : "/referrers"))
        .referrers,
    createReferrer: async (input) => (await client.post<{ referrer: ReferrerView }>("/referrers", input)).referrer,
    updateReferrer: async ({ id, ...input }) =>
      (await client.patch<{ referrer: ReferrerView }>(`/referrers/${id}`, input)).referrer,
    listShareholders: async () =>
      (await client.get<{ items: ShareholderView[] }>("/le-tan/co-dong", { reviver: revive })).items,
    addShareholder: async (input) =>
      (await client.post<{ customer: ShareholderView }>("/le-tan/co-dong", input, { reviver: revive })).customer,
    removeShareholder: async (id, version) =>
      (
        await client.delete<{ customer: ShareholderView }>(`/le-tan/co-dong/${id}?version=${version}`, undefined, {
          reviver: revive,
        })
      ).customer,
    listOperations: rejectUnsupported("nhật ký thao tác"),
    listAllocations: rejectUnsupported("lịch sử sử dụng bàn"),
    getReport: rejectUnsupported("báo cáo"),
    splitGroup: (input) =>
      post<MutationResult>(
        `/tables/groups/${input.groupId}/split`,
        input.mode === "ALL_TO_SINGLE"
          ? {
              version: input.version,
              mode: input.mode,
              ...(input.businessDate ? { businessDate: input.businessDate } : {}),
            }
          : {
              keepTableIds: input.keepTableIds,
              ...(input.expectedTableIds ? { expectedTableIds: input.expectedTableIds } : {}),
              ...(input.owner ? { owner: input.owner } : {}),
            },
        input.idempotencyKey,
      ),
    markPaid: rejectUnsupported("xác minh thanh toán"),
    claimWaitlist: rejectUnsupported("nhận quyền liên hệ"),
    releaseClaim: rejectUnsupported("nhả quyền liên hệ"),
    setHoldDeadline: rejectUnsupported("gia hạn giữ bàn"),
    releaseHold: rejectUnsupported("nhả giữ bàn"),
    updateCustomerNotes: rejectUnsupported("ghi chú hồ sơ khách"),
    listAccounts: () => get<AccountsView>("/accounts"),
    createAccount: (input) => post<AccountCredentialResult>("/accounts", input),
    removeAccount: (userId, version) => post<void>(`/accounts/${userId}/remove`, { version }),
    setAccountStatus: async (userId, version, status) =>
      (await post<{ account: AccountSummary }>(`/accounts/${userId}/status`, { version, status })).account,
    setAdminAccessLevel: async (userId, version, accessLevel) =>
      (await post<{ account: AccountSummary }>(`/accounts/${userId}/access-level`, { version, accessLevel })).account,
    resetAccountPassword: (userId, version, newPassword) =>
      post<AccountCredentialResult>(`/accounts/${userId}/password-reset`, {
        version,
        ...(newPassword === undefined ? {} : { newPassword }),
      }),
    getAuditFilters: () => get<AuditFiltersView>("/operations/audit/filters"),
    listAuditEntries: (query) => get<AuditPageView>(`/operations/audit${auditQueryString(query)}`),
    listPurgedEntries: ({ from, to, before }) => {
      const parameters = new URLSearchParams()
      if (from) parameters.set("from", from)
      if (to) parameters.set("to", to)
      if (before) parameters.set("before", String(before))
      return get<PurgedEntryPageView>(`/operations/purged-entries?${parameters.toString()}`)
    },
    revealPurgedPhone: async (id, reason) =>
      (await post<{ phoneNumber: string }>(`/operations/purged-entries/${id}/phone:reveal`, { reason })).phoneNumber,
    // CSV về dạng text; HttpClient trả nguyên chuỗi khi content-type không phải JSON.
    listIncidents: (query) => {
      const parameters = new URLSearchParams({ limit: String(query.limit) })
      if (query.errorsOnly) parameters.set("errors", "1")
      if (query.userId !== undefined) parameters.set("userId", String(query.userId))
      if (query.from) parameters.set("from", query.from)
      if (query.to) parameters.set("to", query.to)
      if (query.before) parameters.set("before", query.before)
      return get<IncidentPageView>(`/operations/incidents?${parameters.toString()}`)
    },
    listIncidentStaff: () => get<{ staff: { id: number; name: string }[] }>("/operations/incidents/staff"),
    getIncidentContext: (id) => get<{ entries: IncidentEntryView[] }>(`/operations/incidents/${id}/context`),
    exportAuditCsv: (query) => get<string>(`/operations/audit/export${auditQueryString(query)}`),
    getAccountPermissions: (userId) => get<AccountPermissionsView>(`/accounts/${userId}/permissions`),
    getAdminVenues: (userId) => get<AdminVenuesView>(`/accounts/${userId}/venues`),
    setAdminVenues: (userId, version, venueIds) =>
      post<AdminVenuesView>(`/accounts/${userId}/venues`, { version, venueIds }),
    purgeAccount: (userId, version, confirmUsername) =>
      post<{ revokedSessions: number }>(`/accounts/${userId}/purge`, { version, confirmUsername }),
    updateAccountPermissions: (userId, version, permissions) =>
      post<AccountPermissionsView>(`/accounts/${userId}/permissions`, { version, permissions }),
    changeOwnPassword: async (currentPassword, newPassword) => {
      await post<{ revokedSessions: number }>("/accounts/me/password", { currentPassword, newPassword })
    },
    getUndoState: () => get<UndoState>("/operations/undo-state"),
    undo: (operationId) => post<MutationResult>("/operations/undo", { operationId }, crypto.randomUUID()),
    redo: (operationId) => post<MutationResult>("/operations/redo", { operationId }, crypto.randomUUID()),
    updateVenueConfig: rejectUnsupported("cấu hình quán mở rộng"),
    updateVenueSettings: async (input) => {
      const settings = await put<VenueSettingsView>("/settings", input)
      invalidateCatalog()
      return settings
    },
    updateAutoCounts: (input) => put<VenueSettingsView>("/settings/auto-counts", input),
    setSocialEnabled: (enabled) => put<VenueSettingsView>("/settings/social", { enabled }),
    getOptionalTables: () => get<OptionalTablesView>("/settings/optional-tables"),
    setOptionalTablesVisible: async (visible) => {
      try {
        return await put<OptionalTablesView>("/settings/optional-tables", { visible })
      } finally {
        // Phản hồi hỏng vẫn có thể là máy chủ đã lưu xong.
        invalidateCatalog()
      }
    },
    getPaymentAccount: () => get<PaymentAccountView>("/settings/payment-account"),
    listOrderingCategories: () => get<OrderingCategory[]>("/settings/ordering-categories"),
    updateVenueSection: (section, input) => put<VenueSettingsView>(`/settings/${section}`, input),
    setZoneFlags: rejectUnsupported("cấu hình khu"),
  }
}
