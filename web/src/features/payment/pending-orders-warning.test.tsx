import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { pendingWarningTitle, PendingWarningList } from "./pending-orders-warning"

const order = (id: number, itemName: string) => ({
  id,
  itemCount: 2,
  items: [{ itemName, variantDisplayName: "Ly", quantity: 2 }],
})
const a1 = { visitId: 1, tableCodes: ["A1"], pendingOrders: [order(1, "Bia")] }
const b2 = { visitId: 2, tableCodes: ["B2", "B3"], pendingOrders: [order(2, "Gin"), order(3, "Trà")] }

it("nói đúng số đơn của bàn; thu chung nhiều bàn thì cộng lại", () => {
  expect(pendingWarningTitle([a1])).toBe("Bàn còn 1 đơn chờ leader")
  expect(pendingWarningTitle([a1, b2])).toBe("2 bàn còn 3 đơn chờ leader")
})

it("liệt kê bàn và tên món", () => {
  const html = renderToStaticMarkup(<PendingWarningList tables={[a1, b2]} />)
  for (const text of ["A1", "2× Bia (Ly)", "B2 + B3", "2× Gin (Ly)", "2× Trà (Ly)"]) expect(html).toContain(text)
})
