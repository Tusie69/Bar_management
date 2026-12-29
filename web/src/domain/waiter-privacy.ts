/**
 * Module Phục vụ 1 — luật "Phục vụ không thấy khách là ai", viết thành hàm thuần.
 *
 * Chốt thật nằm ở máy chủ: endpoint `GET /tables/service` chỉ trả về phép
 * chiếu đã lược (xem api/src/modules/tables/waiter-floor-projection.ts), nên
 * tên và số điện thoại không bao giờ tới được trình duyệt của Phục vụ. Hàm ở
 * đây KHÔNG phải lớp bảo mật thứ hai; nó có hai việc cụ thể:
 *
 * 1. Chế độ mock của prototype không có máy chủ, nên nó phải tự lược trước khi
 *    đưa dữ liệu vào màn Phục vụ. Nếu không, bản demo sẽ hiện tên khách và
 *    người xem demo sẽ tin rằng đó là thiết kế.
 * 2. Nó là nơi duy nhất mô tả "trường nào là dữ liệu khách", nên test kiểm
 *    được bằng một assert thay vì đọc mắt qua từng component.
 *
 * Không dùng hàm này để "che" dữ liệu đã nhận từ một endpoint đầy đủ. Nếu một
 * màn hình của Phục vụ phải lược dữ liệu ở trình duyệt thì nó đang gọi sai
 * endpoint.
 */
import type { ClaimView, FloorGroup, FloorState, FloorTableState, WaiterVisitPhase } from "./models"

/** Các trường của `ClaimView` mang thông tin nhận dạng khách. */
export const WAITER_REDACTED_CLAIM_FIELDS = [
  "displayName",
  "phoneLast3",
  "honorific",
  "iconKeys",
  "flags",
  "sourceCode",
  "origin",
  "canCall",
  "contactStatus",
  "contactedAt",
  // 20/12/2026: tên cổ đông / nhân viên giới thiệu.
  "referrers",
  // 22/12/2026: khách theo tệp chỉ dành cho Lễ tân; Phục vụ chỉ cần tổng số khách.
  "guestMix",
] as const

function redactClaim(claim: ClaimView | null | undefined): ClaimView | null {
  if (!claim) return null
  return {
    ...claim,
    customerId: null,
    displayName: "",
    phoneLast3: null,
    honorific: null,
    iconKeys: [],
    flags: [],
    sourceCode: null,
    origin: null,
    // 29/12/2026: Phục vụ đọc được ghi chú của bàn đang ngồi, như máy chủ gửi.
    note: claim.kind === "visit" ? claim.note : null,
    canCall: false,
    contactStatus: null,
    contactedAt: null,
    referrers: [],
    guestMix: null,
  }
}

function redactGroup(group: FloorGroup): FloorGroup {
  if (group.claim === undefined) return group
  return { ...group, claim: redactClaim(group.claim) }
}

/**
 * Trạng thái bàn mà sơ đồ Phục vụ được phép hiện.
 *
 * v1.1: sơ đồ chỉ nói về khách đang ngồi, nên mọi trạng thái đặt bàn của Lễ
 * tân thu về "trống". Ở chế độ HTTP việc này do máy chủ làm; ở đây là để bản
 * demo kể đúng câu chuyện đó thay vì hiện bảng màu của Lễ tân. `sessions` cũng rỗng như máy chủ gửi:
 * mỗi phiên mang đủ tên khách và khách theo tệp.
 */
function redactTableState(table: FloorTableState): FloorTableState {
  const seated = table.state === "seated"
  const nextBookingAt = mockNextBookingAt(table)
  if (!seated && table.state !== "oos" && table.state !== "spare") {
    return { ...table, state: "free", claim: null, sessions: [], waiterPhase: null, nextBookingAt, billRequest: null }
  }
  if (!seated) {
    return {
      ...table,
      claim: redactClaim(table.claim),
      sessions: [],
      waiterPhase: null,
      nextBookingAt,
      billRequest: null,
    }
  }
  return {
    ...table,
    claim: redactClaim(table.claim),
    sessions: [],
    waiterPhase: mockVisitPhase(table),
    nextBookingAt,
  }
}

/**
 * Giờ đặt sớm nhất của bàn, cùng luật với `nextBookingAt` của máy chủ: so theo thời điểm, bỏ phiên
 * đang ngồi, bàn đang có khách ngồi là `null`. Chỉ lấy giờ; không mang tên hay mã booking đi theo.
 * Mock chưa mang phiên thì dùng claim hiện tại.
 */
function mockNextBookingAt(table: FloorTableState): Date | null {
  if (table.state === "seated") return null
  const times = table.sessions
    ? table.sessions
        .filter((session) => session.kind !== "visit")
        .map((session) => session.claim?.startsAt ?? session.arrivalAt)
    : table.claim && table.claim.kind !== "visit"
      ? [table.claim.startsAt]
      : []
  return times.reduce<Date | null>((first, at) => (first === null || at.getTime() < first.getTime() ? at : first), null)
}

/**
 * Trạng thái lượt khách trong chế độ mock.
 *
 * Mock không có đơn và không có phiếu Bar/Bếp, nên nó KHÔNG thể biết bàn đang
 * chờ đồ hay đang dùng. Nó nói đúng hai điều nó biết — đã thanh toán, hoặc vừa
 * ngồi xuống — thay vì bịa ra một trạng thái giữa chừng. Bản demo hiện ít màu
 * hơn thật, nhưng không màu nào trong đó là sai.
 */
function mockVisitPhase(table: FloorTableState): WaiterVisitPhase {
  return table.claim?.paid ? "PAYMENT" : "ARRIVED"
}

/**
 * Giữ nguyên mọi thông tin vận hành (trạng thái bàn, số khách, giờ mở Phiên,
 * cờ đã thanh toán, cụm bàn, version) và xoá mọi thông tin nhận dạng khách.
 */
export function redactFloorForWaiter(floor: FloorState): FloorState {
  return {
    ...floor,
    tables: floor.tables.map(redactTableState),
    groups: floor.groups.map(redactGroup),
    // Tên nhóm Social giữ lại: Phục vụ cần nó để gọi món đúng nhóm.
    ...(floor.social
      ? {
          social: {
            ...floor.social,
            groups: floor.social.groups.map(
              ({ guestMix: _mix, phoneLast3: _phone, customerId: _customer, ...group }) => group,
            ),
          },
        }
      : {}),
  }
}

/** True khi không còn trường nhận dạng khách nào mang giá trị. Dùng cho test. */
export function isRedactedForWaiter(floor: FloorState): boolean {
  const claims = [...floor.tables.map((table) => table.claim), ...floor.groups.map((group) => group.claim ?? null)]
  if (floor.social?.groups.some((group) => group.guestMix != null || group.phoneLast3 != null)) return false
  return claims.every((claim) => {
    if (!claim) return true
    return (
      claim.displayName === "" &&
      claim.phoneLast3 === null &&
      (claim.honorific ?? null) === null &&
      (claim.iconKeys?.length ?? 0) === 0 &&
      (claim.flags?.length ?? 0) === 0 &&
      claim.sourceCode === null &&
      claim.origin === null &&
      (claim.note === null || claim.kind === "visit") &&
      claim.canCall !== true &&
      (claim.guestMix ?? null) === null &&
      (claim.contactStatus ?? null) === null &&
      (claim.contactedAt ?? null) === null
    )
  })
}
