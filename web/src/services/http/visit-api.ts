import type { PurgeEntryInput } from "@/domain/entry-purge"
import type { GuestMix } from "@/domain/guest-mix"
import type { CreateSocialGroupInput, UpdateSocialGroupInput } from "../contracts"
import type { HttpClient } from "./http-client"

/**
 * §3.1: the server refuses a write that exceeds the tables''' capacity until the
 * request says an operator confirmed it. Sent as-is so the server, not the
 * browser, decides whether the confirmation is present.
 */
export interface CapacityConfirmation {
  capacityOverrideConfirmed?: boolean
}

/** Booking đã về Đã đặt sau khi hủy check-in, kèm số khách để hoàn tác nhập lại đúng. */
export interface UndoneCheckIn {
  id: number
  version: number
  partySize: number
  guestMix: GuestMix | null
}

export interface MovedVisit {
  id: number
  businessDate: string
  version: number
  previousTables: Array<{ id: number; code: string }>
  tables: Array<{ id: number; code: string }>
}

export interface MergedVisit {
  visit: MovedVisit
  group: { id: number; symbolNo: number; tableIds: number[] }
}

export class HttpVisitApi {
  private readonly client: HttpClient

  constructor(client: HttpClient) {
    this.client = client
  }

  /** 13/12/2026: trả về dòng nhật ký để nút Hoàn tác mở lại lượt khách. */
  async close(id: number, version: number): Promise<{ operationId: number | null; undoable: boolean }> {
    const body = await this.client.post<{ visit?: { operationId?: number; undoable?: boolean } }>(
      `/visits/${id}/close`,
      { version, mode: "MANUAL", reason: "GUEST_LEFT" },
    )
    const operationId = Number(body?.visit?.operationId)
    return Number.isSafeInteger(operationId) && operationId > 0
      ? { operationId, undoable: body?.visit?.undoable === true }
      : { operationId: null, undoable: false }
  }

  /** 14/12/2026: hủy check-in; máy chủ trả booking đã về Đã đặt. */
  async undoCheckIn(id: number, version: number): Promise<UndoneCheckIn> {
    const body = await this.client.post<{ booking: UndoneCheckIn }>(`/visits/${id}/undo-check-in`, { version })
    const { id: bookingId, version: bookingVersion, partySize, guestMix } = body.booking
    return { id: bookingId, version: bookingVersion, partySize, guestMix: guestMix ?? null }
  }

  /** 22/12/2026: xóa hẳn lượt khách nhập nhầm. */
  async purge({ id, version }: PurgeEntryInput): Promise<void> {
    await this.client.post<{ purged: true }>(`/visits/${id}/purge`, { version })
  }

  async move(
    id: number,
    version: number,
    tableIds: number[],
    confirmations: CapacityConfirmation = {},
  ): Promise<MovedVisit> {
    const response = await this.client.post<{ visit: MovedVisit }>(`/visits/${id}/move`, {
      version,
      tableIds,
      ...confirmations,
    })
    return response.visit
  }

  /** 22/12/2026: thêm nhóm khách đứng vào khu Social. */
  async createSocialGroup(input: CreateSocialGroupInput): Promise<{ visitId: number }> {
    return this.client.post<{ visitId: number }>(
      "/social/groups",
      {
        partySize: input.partySize,
        guestMix: input.guestMix,
        ...(input.guestName ? { guestName: input.guestName } : {}),
        ...(input.phone ? { phoneNumber: input.phone } : {}),
        ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
      },
      { idempotencyKey: input.idempotencyKey },
    )
  }

  async updateSocialGroup({ visitId, ...input }: UpdateSocialGroupInput): Promise<void> {
    await this.client.patch(`/social/groups/${visitId}`, input)
  }

  async merge(
    id: number,
    version: number,
    tableIds: number[],
    confirmations: CapacityConfirmation = {},
  ): Promise<MergedVisit> {
    return this.client.post<MergedVisit>(`/visits/${id}/merge`, { version, tableIds, ...confirmations })
  }
}
