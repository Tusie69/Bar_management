/**
 * E2E màn Thu nhanh một màn, với máy chủ giả có nhớ trạng thái.
 *
 * 1. Nhả sớm hoặc trượt khỏi nút: không có gì được gửi.
 * 2. Giữ 0,8 giây: một hóa đơn, một khoản thu, về màn đầu kèm dòng báo tiền thối.
 * 3. Khách gọi thêm đúng lúc đó: không thu, hiện tổng mới, phải chọn lại tiền khách đưa.
 * 4. Mất trả lời sau khi đã xuất hoặc đã thu: giữ lại vẫn là một hóa đơn, một khoản.
 * 5. Chuyển khoản: chạm là có mã QR đúng tổng, giữ mới xác nhận.
 * 6. Bàn phím giữ được; bấm một lần kiểu trình đọc màn hình thì hỏi Thu / Thôi.
 *
 * Chạy với dev server ở chế độ http, cổng 5191.
 */
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { chromium, expect } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5191"
const output = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "21gam-quick-collect")
const executablePath = process.env.PW_CHROMIUM_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"
const viewports = [
  { name: "360x800", width: 360, height: 800 },
  { name: "390x844", width: 390, height: 844 },
  { name: "1280x800", width: 1280, height: 800 },
]
const VISIT = 7
const AT = "2030-01-01T13:00:00.000Z"
const cashier = { userId: 5, displayName: "Thu ngân UI" }
const authMe = {
  user: {
    id: 5,
    username: "cashier_ui",
    displayName: "Thu ngân UI",
    organizationId: 1,
    venueId: 1,
    roles: ["CASHIER"],
    accessLevel: null,
  },
  permissions: ["payment.collect", "order.read"],
  csrfToken: "e2e-token",
  portal: "cashier",
  mustChangePassword: false,
}

function fakeServer() {
  const state = {
    total: 620_000,
    bill: null,
    payment: null,
    replies: new Map(),
    requests: [],
    drop: null,
    late: 0,
    others: new Set(),
  }
  const place = {
    venueName: "QUÁN THỬ",
    sessionCode: "S-0007",
    code: "A1 + A2",
    tableCodes: ["A1", "A2"],
    groupSymbol: null,
    guests: 4,
    waiterName: "Lan",
    openedAt: AT,
    roundCount: 1,
  }
  const amounts = (total) => ({
    subtotalVnd: total,
    vatRateBasisPoints: 0,
    vatVnd: 0,
    preRoundTotalVnd: total,
    roundingAdjustmentVnd: 0,
    totalVnd: total,
  })
  const lines = (total) => [
    {
      lineNo: 1,
      orderRound: 1,
      state: "SERVED",
      sourceOrderLineId: 1,
      itemCode: "GIN",
      itemName: "GIN TONIC",
      variantDisplayName: "Ly",
      unitCode: "GLASS",
      note: null,
      quantity: 6,
      unitPriceVnd: total / 6,
      amountVnd: total,
    },
  ]
  const billView = () => ({
    ...place,
    ...amounts(state.bill.total),
    id: 70,
    billCode: "B0070",
    shortCode: "0070",
    visitId: VISIT,
    businessDate: "2030-01-01",
    revision: 1,
    status: state.payment?.status === "CAPTURED" ? "PAID" : "AWAITING_PAYMENT",
    orderCount: 1,
    lineCount: 1,
    itemCount: 6,
    lines: lines(state.bill.total),
    charges: [],
    closedBy: cashier,
    closedAt: AT,
    paidBy: null,
    paidAt: null,
    qr: {
      provider: "VIETQR",
      payload: `DEMO|${state.bill.total}|B0070`,
      transferNote: "B0070",
      beneficiary: { bankBin: "000000", accountNumber: "DEMO", accountName: "QUAN THU" },
      amountVnd: state.bill.total,
      isDemo: true,
    },
    backupQr: null,
    needsRecalculation: false,
    paymentMethods: [],
    notAvailable: [],
    version: 1,
  })
  const paid = () => state.payment?.status === "CAPTURED"
  const sessionView = () => ({
    ...place,
    visitId: VISIT,
    status: paid() ? "PAID" : state.bill ? "AWAITING_PAYMENT" : "SERVING",
    unbilledLineCount: state.bill ? 0 : 1,
    unbilledLines: [],
    bills: state.bill ? [billView()] : [],
    version: 1,
  })
  const result = () => ({
    payment: {
      id: 9,
      billId: 70,
      changeAmountVnd: state.payment.given ? state.payment.given - state.bill.total : null,
      amountVnd: state.bill.total,
      tenderedAmountVnd: state.payment.given ?? null,
      method: state.payment.method,
      status: state.payment.status,
      confirmationMode: "MANUAL",
      collectedBy: cashier,
      confirmedBy: paid() ? cashier : null,
      confirmedAt: paid() ? AT : null,
      qr: null,
      gatewayConfirmation: { status: "IN_DEVELOPMENT", reason: "" },
    },
    bill: billView(),
    settlement: null,
  })
  const refuse = (code, message) => ({ status: 409, json: { error: { code, message } } })

  function write(url, body) {
    if (url.endsWith("/bills")) {
      if (state.late) {
        state.total += state.late
        state.late = 0
      }
      if (body.expectedTotalVnd !== state.total) return refuse("BILL_TOTAL_CHANGED", "Tổng tiền đã thay đổi.")
      if (state.bill) return refuse("BILL_ALREADY_OPEN", "Bàn đã có hóa đơn chờ thu.")
      state.bill = { total: state.total }
      return { status: 201, json: { bill: billView() } }
    }
    if (url.endsWith("/confirm")) {
      state.payment.status = "CAPTURED"
      return { status: 200, json: result() }
    }
    if (state.payment) return refuse("BILL_ALREADY_PAID", "Hóa đơn đã thu.")
    state.payment =
      body.method === "CASH"
        ? { method: "CASH", given: body.tenderedAmountVnd, status: "CAPTURED" }
        : { method: "BANK_TRANSFER", status: "PENDING" }
    return { status: 201, json: result() }
  }

  async function handle(route) {
    const request = route.request()
    const url = new URL(request.url()).pathname
    if (request.method() === "GET") {
      if (url.endsWith("/auth/me")) return route.fulfill({ json: authMe })
      if (url.endsWith("/settings/payment-features")) return route.fulfill({ json: { quickCollect: true } })
      if (url.endsWith(`/bills/session/${VISIT}`)) return route.fulfill({ json: { session: sessionView() } })
      if (url.endsWith("/bills/preview"))
        return route.fulfill({
          json: {
            preview: {
              ...place,
              ...amounts(state.total),
              visitId: VISIT,
              version: 1,
              orderCount: 1,
              lines: lines(state.total),
              charges: [],
              previewedAt: AT,
              blockers: [],
              notAvailable: [],
            },
          },
        })
      if (url.endsWith("/bills/outstanding")) return route.fulfill({ json: { totalCount: 0, items: [] } })
      if (url.endsWith("/bills"))
        return route.fulfill({
          json: { businessDate: "2030-01-01", counts: { all: 0, serving: 0, awaitingPayment: 0 }, items: [] },
        })
      return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "Không có" } } })
    }
    if (!/\/bills(\/70\/payments(\/9\/confirm)?)?$/.test(url)) {
      state.others.add(`${request.method()} ${url}`)
      return route.fulfill({ status: 204, body: "" })
    }
    const body = request.postDataJSON()
    state.requests.push({ url, body })
    // Như máy chủ thật: cùng mã thì trả lại câu trả lời cũ, bị từ chối thì mã dùng lại được.
    const key = `${url}:${body.idempotencyKey}`
    const reply = state.replies.get(key) ?? write(url, body)
    if (reply.status < 400) state.replies.set(key, reply)
    if (state.drop && url.endsWith(state.drop)) {
      state.drop = null
      return route.abort("connectionreset")
    }
    return route.fulfill(reply)
  }
  return { state, handle }
}

await fs.mkdir(output, { recursive: true })
const servers = []
const browser = await chromium.launch({ executablePath })

async function open(viewport, step = "") {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.width < 768,
    hasTouch: viewport.width < 768,
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
  })
  await context.addInitScript(() => {
    class QuietEventSource {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: QuietEventSource })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const server = fakeServer()
  await page.route("**/api/v1/**", server.handle)
  await page.goto(`${base}/payment/${VISIT}${step}`)
  await expect(page.getByText("620.000đ").first())
    .toBeVisible()
    .catch(async (error) => {
      await page.screenshot({ path: path.join(output, "khong-mo-duoc.png") })
      const text = await page.evaluate(() => document.body.innerText.slice(0, 400))
      throw new Error(`Không mở được màn thu (${page.url()}): ${text}\n${error.message.split("\n")[0]}`)
    })
  const hold = page.locator(".qc-hold")
  const press = async (ms, { slideOff = false } = {}) => {
    await hold.scrollIntoViewIfNeeded()
    const box = await hold.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.waitForTimeout(ms / 2)
    if (slideOff) await page.mouse.move(box.x + box.width / 2, box.y - 120)
    await page.waitForTimeout(ms / 2)
    await page.mouse.up()
  }
  servers.push(server.state)
  const count = (suffix) => server.state.requests.filter(({ url }) => url.endsWith(suffix)).length
  return { context, page, hold, press, count, ...server }
}
const million = (page) => page.getByRole("button", { name: /^1\.000\.000/ })
const atHome = (page) => page.waitForURL((url) => url.pathname === "/payment")

const cases = {
  async "tiền mặt"(viewport) {
    const t = await open(viewport)
    await expect(t.hold).toBeDisabled()
    await million(t.page).click()
    await expect(t.page.getByRole("status").filter({ hasText: "Thối lại khách" })).toContainText("380.000đ")
    await t.page.screenshot({ path: path.join(output, `${viewport.name}-tien-mat.png`) })
    const width = await t.page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.clientWidth,
    ])
    expect(width[0]).toBeLessThanOrEqual(width[1] + 1)
    await t.press(500)
    await t.press(1_200, { slideOff: true })
    expect(t.state.requests).toEqual([])
    // Máy khựng hơn 0,8 giây giữa lúc chạm, ngón tay đã nhả từ sớm: vẫn là một cú chạm ngắn.
    const spot = await t.hold.boundingBox()
    await t.page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2)
    await t.page.mouse.down()
    await t.page.waitForTimeout(150)
    const stall = t.page.evaluate(() => {
      const end = performance.now() + 1_000
      while (performance.now() < end);
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    await Promise.all([t.page.mouse.up(), stall])
    await t.page.waitForTimeout(300)
    expect(t.state.requests, "máy khựng không được biến cú chạm thành khoản thu").toEqual([])
    await t.press(1_100)
    await atHome(t.page)
    await expect(t.page.getByText("Đã thu 620.000đ · A1 + A2 · thối 380.000đ")).toBeVisible()
    expect([t.count("/bills"), t.count("/payments")]).toEqual([1, 1])
    await t.page.getByRole("button", { name: "Xem biên nhận" }).click()
    await t.page.waitForURL(/\/success$/)
    await expect(t.page.getByText("B0070").first()).toBeVisible()
    await t.context.close()
  },
  async "tổng đổi giữa chừng"(viewport) {
    const t = await open(viewport)
    t.state.late = 180_000
    await million(t.page).click()
    await t.press(1_100)
    await expect(t.page.getByText("800.000đ").first()).toBeVisible()
    await expect(t.hold).toHaveText("Chọn số tiền khách đưa")
    expect([t.state.bill, t.count("/payments")]).toEqual([null, 0])
    await t.page.screenshot({ path: path.join(output, `${viewport.name}-tong-doi.png`) })
    await t.context.close()
  },
  async "mất trả lời lúc xuất hóa đơn"(viewport) {
    const t = await open(viewport)
    t.state.drop = "/bills"
    await million(t.page).click()
    await t.press(1_100)
    await expect(t.page.getByRole("alert")).toBeVisible()
    expect(t.count("/payments")).toBe(0)
    await t.press(1_100)
    await atHome(t.page)
    const keys = t.state.requests.filter(({ url }) => url.endsWith("/bills")).map(({ body }) => body.idempotencyKey)
    expect(new Set(keys).size).toBe(1)
    expect(t.state.payment.status).toBe("CAPTURED")
    await t.context.close()
  },
  async "mất trả lời lúc thu"(viewport) {
    const t = await open(viewport)
    t.state.drop = "/payments"
    await million(t.page).click()
    await t.press(1_100)
    await expect.poll(() => t.count("/payments")).toBe(1)
    await t.page.waitForTimeout(500)
    await t.page.screenshot({ path: path.join(output, `${viewport.name}-mat-tra-loi.png`) })
    // Máy chủ đã ghi. Hoặc màn tự biết đã thu, hoặc người thu giữ lại; cả hai đều không được thành khoản thứ hai.
    if (await t.hold.isEnabled().catch(() => false)) await t.press(1_100)
    const keys = t.state.requests.filter(({ url }) => url.endsWith("/payments")).map(({ body }) => body.idempotencyKey)
    expect(new Set(keys).size).toBe(1)
    expect(t.count("/bills")).toBe(1)
    console.log(
      `${viewport.name} mất trả lời lúc thu: ${keys.length} lần gửi, địa chỉ ${new URL(t.page.url()).pathname}`,
    )
    await t.context.close()
  },
  async "chuyển khoản"(viewport) {
    const t = await open(viewport)
    await t.page.getByRole("button", { name: "Chuyển khoản" }).click()
    await expect(t.page.getByRole("img", { name: /Mã QR chuyển khoản 620\.000đ, nội dung B0070/ })).toBeVisible()
    expect([t.count("/bills"), t.count("/payments")]).toEqual([1, 0])
    await expect(t.hold).toHaveText("Giữ khi đã thấy 620.000đ về")
    await t.page.screenshot({ path: path.join(output, `${viewport.name}-chuyen-khoan.png`) })
    await t.press(1_100)
    await atHome(t.page)
    expect([t.count("/bills"), t.count("/payments"), t.count("/confirm")]).toEqual([1, 1, 1])
    await t.context.close()
  },
  async "bàn phím và trình đọc màn hình"(viewport) {
    const t = await open(viewport, "/cash")
    await million(t.page).click()
    await t.hold.evaluate((button) => button.click())
    await expect(t.page.getByRole("button", { name: "Thôi", exact: true })).toBeFocused()
    await t.page.getByRole("button", { name: "Thôi", exact: true }).click()
    expect(t.state.requests).toEqual([])
    await t.hold.focus()
    await t.page.keyboard.press("Enter")
    await t.page.waitForTimeout(1_000)
    expect(t.state.requests).toEqual([])
    await t.page.keyboard.down("Enter")
    await t.page.waitForTimeout(1_000)
    await t.page.keyboard.up("Enter")
    await atHome(t.page)
    expect(t.count("/payments")).toBe(1)
    await t.context.close()
  },
}

const only = process.env.E2E_ONLY
const jobs = viewports.flatMap((viewport) => Object.entries(cases).map(([name, run]) => ({ viewport, name, run })))
if (only) jobs.splice(0, jobs.length, ...jobs.filter(({ viewport, name }) => `${viewport.name} ${name}`.includes(only)))
const failures = []
// Bốn trang một lúc: nhanh, mà nhịp giữ nút không bị máy bận làm lệch.
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      try {
        await job.run(job.viewport)
      } catch (error) {
        failures.push(`${job.viewport.name} · ${job.name}: ${error.message}`)
      }
    }
  }),
)
await browser.close()
const others = new Set(servers.flatMap(({ others }) => [...others]))
if (others.size) console.log("Lệnh ghi khác:", [...others].join(", "))
if (failures.length) {
  for (const failure of failures) console.error(`${failure}\n`)
  process.exit(1)
}
console.log(`Đạt: ${Object.keys(cases).length} tình huống ở ${viewports.length} cỡ màn hình; ảnh tại ${output}`)
