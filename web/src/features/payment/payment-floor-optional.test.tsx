// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { PayBillSummary } from "@/services/payment"
import { PaymentFloorMap } from "./payment-floor-map"

const map = (tableCodes?: string[], sessions: PayBillSummary[] = []) =>
  renderToStaticMarkup(
    <PaymentFloorMap
      sessions={sessions}
      selectedId={null}
      onSelectSession={() => {}}
      onClearSelection={() => {}}
      tableCodes={tableCodes ? new Set(tableCodes) : undefined}
    />,
  )

describe("sơ đồ Thu ngân với bàn C3, A7", () => {
  it("chỉ vẽ khi máy chủ trả về hai bàn", () => {
    expect(map()).not.toContain("Bàn C3")
    expect(map(["C2"])).not.toContain("Bàn A7")
    const html = map(["C2", "C3", "A7"])
    expect(html).toContain("Bàn C3, trống")
    expect(html).toContain("Bàn A7, trống")
  })

  it("bàn đang có bill thì luôn vẽ, kể cả khi danh mục chưa kịp cập nhật", () => {
    const session: PayBillSummary = {
      visitId: "1",
      billCode: "B0001",
      sessionCode: "S-0001",
      code: "C3",
      tables: ["C3"],
      status: "SERVING",
      openedAt: "21:00",
      waiterName: "Phục vụ",
      guests: 2,
      dueVnd: 0,
      hasOrderLines: true,
      version: 1,
    }
    expect(map([], [session])).toContain("C3, đang dùng")
    expect(map([], [session])).not.toContain("Bàn A7")
  })
})
