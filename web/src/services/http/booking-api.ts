import { ApiError, type SeatedSwapSide } from "../contracts"
import type { BusinessDate } from "@/lib/time"
import type { BookingCallHistoryEntry, CallOutcome, CallTarget, ReceptionSearchResult } from "@/domain/models"
import type { PurgeEntryInput } from "@/domain/entry-purge"
import type { GuestMix } from "@/domain/guest-mix"
import type { HttpClient } from "./http-client"
import type { CapacityConfirmation } from "./visit-api"
import {
  assignmentPayload,
  cancelBookingPayload,
  createBookingPayload,
  directBookingCreatePayload,
  fullUpdateBookingPayload,
  mapBooking,
  type BackendBookingPayload,
  type BookingWriteFields,
  type BookingWriteOptions,
  type HttpBooking,
} from "./booking-adapter"

const dateReviver = (key: string, value: unknown) =>
  key.endsWith("At") && typeof value === "string" ? new Date(value) : value

/** Ba nhóm tuyến gọi khách: cùng hình dạng, khác tiền tố. */
function callBase(target: CallTarget): string {
  if (target.kind === "waitlist") return "/waitlist"
  if (target.kind === "visit") return "/visits"
  return "/bookings"
}

export interface SeatedSwapResultSide extends SeatedSwapSide {
  tableCodes: string[]
}

export class HttpBookingApi {
  private readonly client: HttpClient
  private readonly capabilities: BookingWriteOptions

  constructor(client: HttpClient, capabilities: BookingWriteOptions = {}) {
    this.client = client
    this.capabilities = {
      iconKeysSupported: capabilities.iconKeysSupported ?? false,
      honorificSupported: capabilities.honorificSupported ?? false,
      socialPlatformSupported: capabilities.socialPlatformSupported ?? false,
    }
  }

  async list(businessDate: BusinessDate, search = ""): Promise<HttpBooking[]> {
    const query = search.trim()
    const path = query
      ? `/bookings/search?date=${businessDate}&q=${encodeURIComponent(query)}`
      : `/bookings?date=${businessDate}`
    const response = await this.client.get<{ businessDate: string; bookings: BackendBookingPayload[] }>(path, {
      reviver: dateReviver,
    })
    if (response.businessDate !== businessDate || response.bookings.some((row) => row.businessDate !== businessDate)) {
      throw new ApiError(502, "BUSINESS_DATE_RESPONSE_MISMATCH", "Unexpected business date in bookings response.")
    }
    return response.bookings.map(mapBooking)
  }

  async searchReception(
    businessDate: BusinessDate,
    query: { last3?: string; name?: string },
  ): Promise<ReceptionSearchResult> {
    const params = new URLSearchParams({ date: businessDate })
    if (query.last3) params.set("last3", query.last3)
    if (query.name) params.set("name", query.name)
    const response = await this.client.get<ReceptionSearchResult>(`/bookings/search?${params}`)
    if (response.businessDate !== businessDate) {
      throw new ApiError(502, "BUSINESS_DATE_RESPONSE_MISMATCH", "Unexpected business date in search response.")
    }
    return response
  }

  /** TU-50: không truyền ngày thì server dùng ngày kinh doanh của chính nó. */
  exportDailyText(businessDate?: BusinessDate, preload = false): Promise<string> {
    const query = new URLSearchParams({ ...(businessDate && { date: businessDate }), ...(preload && { preload: "1" }) })
    return this.client.get<string>(`/bookings/export${query.size ? `?${query}` : ""}`)
  }

  async detail(id: number): Promise<HttpBooking> {
    const response = await this.client.get<{ booking: BackendBookingPayload }>(`/bookings/${id}`, {
      reviver: dateReviver,
    })
    return mapBooking(response.booking)
  }

  async create(fields: BookingWriteFields, idempotencyKey?: string): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      "/bookings",
      createBookingPayload(fields, this.capabilities),
      { reviver: dateReviver, idempotencyKey },
    )
    return mapBooking(response.booking)
  }

  async createAndAssign(
    fields: BookingWriteFields,
    tableIds: number[],
    idempotencyKey?: string,
    confirmations: CapacityConfirmation = {},
  ): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      "/bookings/direct",
      { ...directBookingCreatePayload(fields, tableIds, this.capabilities), ...confirmations },
      { reviver: dateReviver, idempotencyKey },
    )
    return mapBooking(response.booking)
  }

  async update(current: HttpBooking, fields: Partial<BookingWriteFields>): Promise<HttpBooking> {
    const response = await this.client.put<{ booking: BackendBookingPayload }>(
      `/bookings/${current.id}`,
      fullUpdateBookingPayload(current, fields, this.capabilities),
      { reviver: dateReviver },
    )
    return mapBooking(response.booking)
  }

  async cancelVersion(id: number, version: number, reasonNote?: string): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      `/bookings/${id}/cancel`,
      cancelBookingPayload(version, reasonNote),
      { reviver: dateReviver },
    )
    return mapBooking(response.booking)
  }

  /** 22/12/2026: xóa hẳn booking nhập nhầm. */
  async purge({ id, version }: PurgeEntryInput): Promise<void> {
    await this.client.post<{ purged: true }>(`/bookings/${id}/purge`, { version })
  }

  async markNoShow(id: number, version: number): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      `/bookings/${id}/no-show`,
      { version },
      { reviver: dateReviver },
    )
    return mapBooking(response.booking)
  }

  async confirmLate(
    id: number,
    version: number,
  ): Promise<{
    bookingId: number
    lateConfirmed: true
    lateConfirmedAt: Date
    version: number
    changeSeq: string
  }> {
    return this.client.post<{
      bookingId: number
      lateConfirmed: true
      lateConfirmedAt: Date
      version: number
      changeSeq: string
    }>(`/bookings/${id}/late-confirm`, { version }, { reviver: dateReviver })
  }

  async startCall(target: CallTarget): Promise<{ callId: number; initiatedAt: Date; telUri: string }> {
    return this.client.post(`${callBase(target)}/${target.id}/call`, {}, { reviver: dateReviver })
  }

  async listCalls(target: CallTarget): Promise<BookingCallHistoryEntry[]> {
    const payload = await this.client.get<{ calls: BookingCallHistoryEntry[] }>(
      `${callBase(target)}/${target.id}/calls`,
      { reviver: dateReviver },
    )
    return payload.calls ?? []
  }

  async recordCallOutcome(
    target: CallTarget,
    callId: number,
    outcome: CallOutcome,
    bookingVersion?: number,
  ): Promise<void> {
    await this.client.post(
      `${callBase(target)}/${target.id}/calls/${callId}/outcome`,
      {
        outcome,
        ...(bookingVersion === undefined ? {} : { bookingVersion }),
      },
      { reviver: dateReviver },
    )
  }

  async assignVersion(
    id: number,
    version: number,
    tableIds: number[],
    confirmations: CapacityConfirmation = {},
  ): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      `/bookings/${id}/assign`,
      { ...assignmentPayload(version, tableIds), ...confirmations },
      { reviver: dateReviver },
    )
    return mapBooking(response.booking)
  }

  async swapTables(
    first: { id: number; version: number },
    second: { id: number; version: number },
  ): Promise<{ first: HttpBooking; second: HttpBooking }> {
    const response = await this.client.post<{ first: BackendBookingPayload; second: BackendBookingPayload }>(
      "/bookings/swap-tables",
      { first, second },
      { reviver: dateReviver },
    )
    return { first: mapBooking(response.first), second: mapBooking(response.second) }
  }

  /** 13/12/2026: khách đang ngồi đổi chỗ với booking hoặc khách đang ngồi khác. */
  async swapSeated(
    first: SeatedSwapSide,
    second: SeatedSwapSide,
    warningsConfirmed = false,
  ): Promise<{ first: SeatedSwapResultSide; second: SeatedSwapResultSide }> {
    return this.client.post<{ first: SeatedSwapResultSide; second: SeatedSwapResultSide }>(
      "/bookings/swap-seated",
      { first, second, ...(warningsConfirmed ? { warningsConfirmed: true } : {}) },
    )
  }

  async merge(
    id: number,
    version: number,
    tableIds: number[],
    confirmations: CapacityConfirmation = {},
  ): Promise<{ booking: HttpBooking; groupId: number }> {
    const response = await this.client.post<{
      booking: BackendBookingPayload
      group: { id: number; symbolNo: number; tableIds: number[] }
    }>(`/bookings/${id}/merge`, { version, tableIds, ...confirmations }, { reviver: dateReviver })
    return { booking: mapBooking(response.booking), groupId: response.group.id }
  }

  async checkIn(
    id: number,
    version: number,
    guests: { partySize: number; guestMix?: GuestMix | null },
  ): Promise<HttpBooking> {
    const response = await this.client.post<{ booking: BackendBookingPayload }>(
      `/bookings/${id}/check-in`,
      { version, ...guests },
      { reviver: dateReviver },
    )
    return mapBooking(response.booking)
  }

  async revealPhone(id: number): Promise<string> {
    const response = await this.client.post<{ phoneNumber: string }>(`/bookings/${id}/phone:reveal`, {})
    return response.phoneNumber
  }
}
