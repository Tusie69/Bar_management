/**
 * Việc 505 — gọi API kho của ĐÚNG một quán từ màn Tổng kho.
 *
 * Trong cổng quản trị chung, mỗi quán là một API riêng ở `/v/<id>/api/v1`, có phiên và mã CSRF riêng; quán được ghi do
 * phiên quyết định, không phải do nội dung gửi lên. `httpClient` luôn trỏ vào quán đang mở, nên dùng nó cho quán khác là
 * ghi nhầm kho.
 *
 * `/auth/me` ở hub trả phiên của một quán KHÁC khi quán được hỏi không còn phiên. Vì vậy phải đối chiếu mã quán trước khi
 * đọc hay ghi, và mỗi lần ghi đều hỏi lại thay vì nhớ mã cũ.
 */
import type { StockHistory, StockItemDetail } from "@/features/inventory/inventory-data"
import type { RecipeCatalog, RecipeEntry } from "@/features/inventory/recipe-model"
import type { VatCatalog, VatEntry } from "@/features/inventory/vat-model"
import type { AuthSession } from "@/services/http/auth-api"

export interface VenueClient {
  request<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T>
  setCsrfToken(token: string | null): void
}

export interface HubContext {
  origin: string
  venueIds: readonly number[]
}

export interface VenueContext {
  current: { venueId: number; userId: number; permissions: readonly string[]; client: VenueClient }
  /** `null` khi chạy ngoài cổng quản trị chung: chỉ có quán hiện tại. */
  hub: HubContext | null
  createClient: (baseUrl: string) => VenueClient
}

export type VenueRoute = { kind: "CURRENT" } | { kind: "HUB"; baseUrl: string } | { kind: "UNAVAILABLE" }

export function venueRoute(venueId: number, currentVenueId: number, hub: HubContext | null): VenueRoute {
  if (venueId === currentVenueId) return { kind: "CURRENT" }
  if (!hub?.venueIds.includes(venueId)) return { kind: "UNAVAILABLE" }
  return { kind: "HUB", baseUrl: `${hub.origin}/v/${venueId}` }
}

/** Đánh dấu đã xem và hủy lần đếm đều cần cả hai quyền ở máy chủ. */
export const canWriteStockAt = (permissions: readonly string[]): boolean =>
  permissions.includes("stock.write") && permissions.includes("stock.variance.read")

export async function openVenue(
  context: VenueContext,
  venueId: number,
): Promise<{ client: VenueClient; permissions: readonly string[] }> {
  const { current } = context
  const route = venueRoute(venueId, current.venueId, context.hub)
  if (route.kind === "CURRENT") return { client: current.client, permissions: current.permissions }
  if (route.kind === "UNAVAILABLE") throw new Error("Không mở được kho của quán này từ trang đang dùng.")
  const client = context.createClient(route.baseUrl)
  const session = await client.request<Partial<AuthSession> | undefined>("GET", "/auth/me")
  if (session?.user?.venueId !== venueId || session.user.id !== current.userId || !session.csrfToken) {
    throw new Error("Phiên quản trị ở quán này không còn hiệu lực. Hãy đăng nhập lại rồi thử tiếp.")
  }
  client.setCsrfToken(session.csrfToken)
  return { client, permissions: session.permissions ?? [] }
}

export interface VenueItemDetail {
  detail: StockItemDetail
  canWrite: boolean
}

export async function readVenueItem(context: VenueContext, venueId: number, itemId: number): Promise<VenueItemDetail> {
  const { client, permissions } = await openVenue(context, venueId)
  const detail = await client.request<StockItemDetail>("GET", `/inventory/items/${itemId}`)
  return { detail, canWrite: canWriteStockAt(permissions) }
}

export async function readVenueHistory(context: VenueContext, venueId: number): Promise<StockHistory> {
  return (await openVenue(context, venueId)).client.request<StockHistory>("GET", "/inventory/history")
}

export async function reviewVariance(
  context: VenueContext,
  venueId: number,
  input: { lineId: number; varianceSeen: number; note: string },
): Promise<void> {
  const { client } = await openVenue(context, venueId)
  await client.request("POST", `/inventory/count-lines/${input.lineId}/review`, {
    varianceSeen: input.varianceSeen,
    note: input.note.trim() || null,
  })
}

export async function voidCount(
  context: VenueContext,
  venueId: number,
  input: { countId: number; version: number; reason: string },
): Promise<void> {
  const { client } = await openVenue(context, venueId)
  await client.request("POST", `/inventory/counts/${input.countId}/void`, {
    version: input.version,
    reason: input.reason.trim(),
  })
}

export async function readVenueVat(
  context: VenueContext,
  venueId: number,
): Promise<{ catalog: VatCatalog; canEdit: boolean }> {
  const { client, permissions } = await openVenue(context, venueId)
  return {
    catalog: await client.request<VatCatalog>("GET", "/inventory/vat"),
    canEdit: permissions.includes("stock.vat.manage"),
  }
}

export async function saveVenueVat(context: VenueContext, venueId: number, entries: VatEntry[]): Promise<void> {
  const { client } = await openVenue(context, venueId)
  await client.request("PUT", "/inventory/vat", { entries })
}

export async function readVenueRecipes(
  context: VenueContext,
  venueId: number,
): Promise<{ catalog: RecipeCatalog; canEdit: boolean }> {
  const { client, permissions } = await openVenue(context, venueId)
  return {
    catalog: await client.request<RecipeCatalog>("GET", "/inventory/recipes"),
    canEdit: permissions.includes("stock.recipe.manage"),
  }
}

export async function saveVenueRecipes(context: VenueContext, venueId: number, entries: RecipeEntry[]): Promise<void> {
  const { client } = await openVenue(context, venueId)
  await client.request("PUT", "/inventory/recipes", { entries })
}

export async function setVenueDeduction(
  context: VenueContext,
  venueId: number,
  input: { enabled: boolean; version: number },
): Promise<void> {
  const { client } = await openVenue(context, venueId)
  await client.request("PUT", "/inventory/sales-deduction", input)
}
