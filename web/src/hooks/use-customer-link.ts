import { useState } from "react"
import type { BookingClassification } from "@/domain/enums"
import type { CustomerSuggestion } from "@/domain/models"

export interface CustomerLink {
  /** Khách cũ đang gắn, `null` khi chưa chạm chọn ai. */
  linked: CustomerSuggestion | null
  link: (customer: CustomerSuggestion) => void
  unlink: () => void
}

interface LinkedAt {
  customer: CustomerSuggestion
  name: string
  phone: string
}

/**
 * Gắn một khách cũ vào form (27/12/2026): form gửi `customerId`, không gửi lại SĐT nên không cần mở số đầy đủ. Sửa tên
 * hoặc SĐT sau khi gắn thì bỏ gắn, vì lúc đó có thể là người khác.
 *
 * `fill` điền hai ô của form; nhận tên trên hồ sơ (giữ chữ đang gõ khi hồ sơ chưa có tên) và ô SĐT trống.
 */
export function useCustomerLink(
  name: string,
  phone: string,
  fill: (guest: { name: string; phone: string }) => void,
): CustomerLink {
  const [state, setState] = useState<LinkedAt | null>(null)
  const current = state && state.name === name && state.phone === phone ? state : null
  // Quên hẳn, để gõ lại đúng tên cũ không tự gắn lại.
  if (state && !current) setState(null)
  return {
    linked: current?.customer ?? null,
    link: (customer) => {
      const filled = { name: customer.name ?? name, phone: "" }
      setState({ customer, ...filled })
      fill(filled)
    },
    unlink: () => setState(null),
  }
}

/** O/N máy chủ sẽ tự điền cho khách vừa gắn; form hiện sẵn, Lễ tân đổi được. */
export const suggestedClassification = (linked: CustomerSuggestion | null): BookingClassification =>
  linked === null ? "UNCLASSIFIED" : linked.visitCount > 0 ? "RETURNING" : "NEW"

/** Chỉ gửi khi Lễ tân đã tự chọn: vắng thì máy chủ tự điền theo hồ sơ khách. */
export const chosenClassification = (chosen: BookingClassification | null) =>
  chosen === null
    ? {}
    : {
        classification: chosen,
        guestType: chosen === "RETURNING" ? ("REGULAR" as const) : chosen === "NEW" ? ("NEW" as const) : null,
      }
