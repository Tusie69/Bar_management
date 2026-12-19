import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { expect, it } from "vitest"
import { BarChart } from "./bar-chart"

it("bảng số liệu có dấu chấm phân cách hàng nghìn", () => {
  const html = renderToString(
    createElement(BarChart, {
      ariaLabel: "Doanh thu",
      series: ["Doanh thu"],
      unit: "đ",
      data: [
        { key: "a", label: "01/12", values: [5_000_000] },
        { key: "b", label: "02/12", values: [12] },
      ],
    }),
  )
  expect(html).toContain("5.000.000")
  expect(html).not.toContain("5000000")
  expect(html).toContain(">12<")
})
