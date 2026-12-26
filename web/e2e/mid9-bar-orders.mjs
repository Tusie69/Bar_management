/**
 * MID9 trên trình duyệt với API và MySQL thật (việc 202, 301, 303, 304).
 *
 * - 303: Bartender chạm từng ghế quầy 1–9 và bàn B10 trên sơ đồ, gọi món và gửi được đơn; mỗi đơn vào đúng khách.
 * - 301: quầy thấy phiếu của đơn vừa gửi, làm xong thì Phục vụ thấy món sẵn sàng.
 * - 202: Phục vụ hủy món trực tiếp, tiền của bàn giảm ngay và quầy thấy món đã hủy.
 * - 304: B10 gọi ba lần, đơn của bàn gộp đủ ba đơn; bill Thu ngân = tiền món + VAT, làm tròn lên nghìn.
 *
 * Môi trường: DB_* trỏ tới database `gam21_platform_it_test` trên 127.0.0.1, cổng khác 3306. Kịch bản XOÁ SẠCH database đó.
 * Chạy: pnpm -C web exec node e2e/mid9-bar-orders.mjs
 */
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, expect as baseExpect } from "@playwright/test"

const expect = baseExpect.configure({ timeout: 15_000 })
const root = fileURLToPath(new URL("../../", import.meta.url))
const apiDir = path.join(root, "api")
const webDir = path.join(root, "web")
const apiUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:3111"
const webUrl = process.env.E2E_BASE_URL || "http://127.0.0.1:5184"
const output = process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/mid9-bar-orders")
fs.mkdirSync(output, { recursive: true })
if (process.env.DB_NAME !== "gam21_platform_it_test" || Number(process.env.DB_PORT ?? 3306) === 3306)
  throw new Error("Refusing browser E2E outside the throwaway database gam21_platform_it_test on its own port")

const today = "2026-11-03"
const fixedNow = `${today}T14:00:00.000Z`
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  E2E_FIXED_NOW: fixedNow,
  E2E_PASSWORD: password,
}
const tsx = path.join(apiDir, "node_modules/tsx/dist/cli.mjs")
const fixture = (command) => {
  const result = spawnSync(process.execPath, [tsx, "test/support/mid9-bar-e2e-fixture.ts", command], {
    cwd: apiDir,
    env: { ...common, ORGANIZATION_ID: "1", VENUE_ID: "1" },
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error(`fixture ${command} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
const savedOrders = () => JSON.parse(fixture("snapshot").split("snapshot=")[1])
const children = []
const start = (args, cwd, env) =>
  children.push(spawn(process.execPath, args, { cwd, env, stdio: "ignore", windowsHide: true }))
async function waitFor(url) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (
      await fetch(url).then(
        (response) => response.ok,
        () => false,
      )
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function api(context, method, url, data) {
  const { csrfToken } = await (await context.request.get(`${apiUrl}/api/v1/auth/me`)).json()
  const response = await context.request.fetch(`${apiUrl}/api/v1${url}`, {
    method,
    headers: { Origin: webUrl, "X-CSRF-Token": csrfToken, "Idempotency-Key": crypto.randomUUID() },
    ...(data ? { data } : {}),
  })
  assert(response.ok(), `${method} ${url}: ${response.status()} ${await response.text()}`)
  return response.json()
}
async function signIn(page, portalPath, username) {
  await page.goto(`${webUrl}${portalPath}`, { waitUntil: "domcontentloaded" })
  await page.getByLabel("Tên đăng nhập").fill(username)
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await page.waitForURL((url) => !url.pathname.includes("login"))
  // Trang Bar/Phục vụ giữ kết nối SSE nên không bao giờ "networkidle"; sau đăng nhập trang còn tự tải lại một lần.
  await page.waitForLoadState("load")
  await page.waitForTimeout(1_500)
}
const money = (amount) => new RegExp(`${amount.toLocaleString("vi-VN").replaceAll(".", "\\.")}\\s*(?:đ|₫)?`)

let browser
try {
  fixture("setup")
  start([tsx, "src/server.ts"], apiDir, {
    ...common,
    ORGANIZATION_ID: "11",
    VENUE_ID: "11",
    PORT: new URL(apiUrl).port,
    WEB_ORIGIN: webUrl,
    SESSION_CSRF_SECRET: randomBytes(32).toString("hex"),
    SESSION_COOKIE_SECURE: "false",
    SESSION_COOKIE_SAME_SITE: "lax",
    PHONE_ENCRYPTION_KEYS: `1:${randomBytes(32).toString("base64")}`,
    PHONE_HMAC_KEYS: `1:${randomBytes(32).toString("base64")}`,
    PHONE_ACTIVE_ENCRYPTION_KEY_ID: "1",
    PHONE_ACTIVE_HMAC_KEY_ID: "1",
  })
  const { NODE_ENV: _ignored, ...webEnv } = process.env
  start(
    [
      path.join(webDir, "node_modules/vite/bin/vite.js"),
      "--mode",
      "test",
      "--host",
      "127.0.0.1",
      "--port",
      new URL(webUrl).port,
      "--strictPort",
    ],
    webDir,
    {
      ...webEnv,
      VITE_API_MODE: "http",
      VITE_API_BASE_URL: apiUrl,
      VITE_VENUE_ID: "11",
      VITE_E2E_FIXED_NOW: fixedNow,
    },
  )
  await Promise.all([waitFor(`${apiUrl}/api/v1/health`), waitFor(webUrl)])

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined })
  const newPage = async (width, height = 844) => {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 768,
      reducedMotion: "reduce",
      locale: "vi-VN",
      timezoneId: "Asia/Ho_Chi_Minh",
    })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.setDefaultNavigationTimeout(60_000)
    page.on("pageerror", (error) => pageErrors.push(error.message))
    pages.push(page)
    return page
  }
  const pageErrors = []
  const pages = []

  try {
    // Lễ tân mở bàn cho mười vị trí ở quầy, mỗi vị trí một khách riêng.
    const reception = await browser.newContext()
    const login = await reception.request.post(`${apiUrl}/api/v1/auth/login`, {
      headers: { Origin: webUrl },
      data: { username: "mid9_reception", password, portal: "receptionist" },
    })
    assert(login.ok(), `reception login: ${login.status()}`)
    const { tables } = await api(reception, "GET", "/tables/catalog")
    const seats = [...Array.from({ length: 9 }, (_, i) => `BAR0${i + 1}`), "B10"].map((code) => {
      const table = tables.find((row) => row.code === code)
      assert(table, `MID9 has no ${code}`)
      return { code, tableId: table.id }
    })
    const d1 = { code: "D1", tableId: tables.find((row) => row.code === "D1").id }
    for (const seat of [...seats, d1])
      seat.visitId = (
        await api(reception, "POST", "/bookings/walk-ins", {
          partySize: 1,
          businessDate: today,
          tableIds: [seat.tableId],
        })
      ).visitId

    const bar = await newPage(390)
    await signIn(bar, "/phucvu/login", "mid9_bar")
    /** Đúng các bước tay: chạm chỗ ngồi trên sơ đồ → Gọi món → chọn món → giỏ → gửi đơn → xác nhận. */
    const orderFor = async (page, seat, itemName) => {
      if (new URL(page.url()).pathname !== "/phucvu") await page.goto(`${webUrl}/phucvu`)
      // B10: nhãn có thể kèm biểu tượng ghế, nên chỉ đòi có chữ B10.
      const name = seat.code.startsWith("BAR")
        ? new RegExp(`^Ghế Bar ${Number(seat.code.slice(3))}\\b`)
        : new RegExp(`^Bàn .*\\b${seat.code}\\b`)
      await page.getByRole("button", { name }).first().click()
      await page.getByRole("button", { name: "Gọi món", exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/phucvu/phien/${seat.visitId}/goi-mon$`))
      await expect(page.getByRole("heading", { name: "Gọi món", exact: true })).toBeVisible()
      // Món đã gọi còn nằm ở mục "Bàn này đã gọi", nên có thể có hai dòng.
      await page
        .getByRole("button", { name: new RegExp(`^${itemName}`) })
        .first()
        .click()
      await page.getByRole("button", { name: /Thêm vào giỏ/ }).click()
      const sent = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/waiter/orders",
      )
      // Gửi ngay trên thanh đáy: về sơ đồ, và đơn đi sau 5 giây Hoàn tác.
      await page.getByRole("button", { name: /^Gửi · / }).click()
      await expect(page).toHaveURL(/\/phucvu$/)
      assert.equal((await sent).status(), 201, `${seat.code} order`)
      await expect(page.getByText(/^Đã lên đơn cho /).first()).toBeVisible()
    }

    for (const seat of seats) {
      await orderFor(bar, seat, "Cocktail thử")
      if (["BAR01", "BAR09", "B10"].includes(seat.code))
        await bar.screenshot({ path: `${output}/order-${seat.code}.png` })
      console.log(`PASS 303 Bartender gửi đơn cho ${seat.code}`)
    }
    const saved = savedOrders()
    assert.deepEqual(
      saved.map((row) => [row.tables, row.visitId, row.venueId, row.items]),
      seats.map((seat) => [seat.code, seat.visitId, 11, 1]),
      "each order belongs to the guest sitting at that seat",
    )
    console.log("PASS 303 mười đơn đã lưu đúng ghế, đúng khách, đúng quán")

    const b10 = seats.at(-1)
    await orderFor(bar, b10, "Cocktail thử")
    await orderFor(bar, b10, "Đồ nhắm thử")
    await bar.goto(`${webUrl}/phucvu/orders/${b10.visitId}`)
    await expect(bar.getByText(/^3 đơn · còn phải trả/)).toContainText(money(465_500))
    await bar.screenshot({ path: `${output}/b10-three-orders.png`, fullPage: true })
    console.log("PASS 202/304 B10 gọi ba lần, đơn của bàn gộp đủ ba đơn 465.500đ, chưa có VAT")

    // 304: bill Thu ngân gộp đủ ba lần gọi, cộng VAT 8% rồi mới làm tròn lên nghìn.
    const cashier = await newPage(1280, 800)
    await signIn(cashier, "/thungan/login", "mid9_cashier")
    const openBill = async (seat) => {
      await cashier.goto(`${webUrl}/payment/${seat.visitId}`)
      return cashier.locator("body")
    }
    const amount = (label, value) => new RegExp(`${label}\\s*\\+?${money(value).source}`)
    const bill = await openBill(b10)
    await expect(bill).toContainText(/3 đơn/)
    await expect(bill).toContainText(amount("Tổng tiền món \\(3 món\\)", 465_500))
    await expect(bill).toContainText(amount("VAT 8%", 37_240))
    await expect(bill).toContainText(amount("Làm tròn lên nghìn \\(bước cuối\\)", 260))
    await expect(bill).toContainText(amount("Số tiền phải trả", 503_000))
    await cashier.screenshot({ path: `${output}/bill-b10.png` })
    console.log("PASS 304 bill B10 gộp ba đơn: 465.500 + VAT 37.240, làm tròn 503.000đ")

    // 301: quầy thấy đủ phiếu Bar, làm xong một phiếu thì máy Phục vụ có báo.
    const prep = await newPage(1280, 800)
    await signIn(prep, "/chebien/login", "mid9_bar")
    await expect(prep.getByRole("heading", { name: "Hàng đợi Bar" })).toBeVisible()
    const tickets = prep.locator("[data-ticket-id]")
    await expect(tickets).toHaveCount(11)
    await expect(prep.getByText("Đồ nhắm thử")).toHaveCount(0)
    const waiter = await newPage(390)
    await signIn(waiter, "/phucvu/login", "mid9_waiter")
    await orderFor(waiter, d1, "Cocktail thử")
    const ticket = tickets.filter({ hasText: "D1" })
    await expect(ticket).toHaveCount(1, { timeout: 15_000 })
    const ticketId = await ticket.getAttribute("data-ticket-id")
    await waiter.goto(`${webUrl}/phucvu/orders/${d1.visitId}`)
    await expect(waiter.getByText(/^1 đơn · còn phải trả/)).toBeVisible()
    const ready = waiter.getByText(/phiếu món đã xong cho bàn này/)
    await expect(ready).toHaveCount(0)
    for (const action of ["Tiếp nhận", "Bắt đầu pha", "Báo hoàn thành"])
      await prep.locator(`[data-ticket-id="${ticketId}"]`).getByRole("button", { name: action, exact: true }).click()
    // Báo về đúng người đã gọi món (và Thu ngân), không báo cho mọi Phục vụ.
    await expect(ready).toBeVisible({ timeout: 30_000 })
    await prep.screenshot({ path: `${output}/queue.png` })
    await waiter.screenshot({ path: `${output}/waiter-ready.png` })
    console.log("PASS 301 đơn Phục vụ gửi hiện ngay ở quầy Bar, làm xong thì máy Phục vụ có báo")

    // 202: Phục vụ hủy món trực tiếp, không qua duyệt; tiền của bàn giảm ngay.
    await waiter.goto(`${webUrl}/phucvu/orders/${seats[1].visitId}`)
    await waiter.getByRole("button", { name: /^Đơn 1\b/ }).click()
    await waiter.getByRole("button", { name: "Hủy món", exact: true }).click()
    await waiter.getByLabel("Lý do (bắt buộc)").fill("Khách đổi ý")
    await waiter.getByRole("button", { name: "Xác nhận hủy", exact: true }).click()
    await expect(waiter.getByRole("alertdialog")).toHaveCount(0)
    await expect(waiter.getByText(/^1 đơn · còn phải trả 0/)).toBeVisible()
    // Phiếu ở lại quầy với món gạch ngang, để Bar đang cầm phiếu biết là không làm nữa.
    const cancelled = tickets.filter({ hasText: "BAR02" })
    await expect(cancelled).toContainText("Đã hủy toàn bộ, không làm", { timeout: 30_000 })
    await expect(cancelled.locator('[data-cancelled="all"]')).toHaveCount(1)
    await waiter.screenshot({ path: `${output}/cancelled.png` })
    console.log("PASS 202 Phục vụ hủy món trực tiếp ở BAR02: còn phải trả 0đ, quầy thấy món đã hủy")
    assert.deepEqual(pageErrors, [], "browser errors")
  } catch (error) {
    for (const [index, page] of pages.entries())
      await page.screenshot({ path: `${output}/failure-${index}.png` }).catch(() => {})
    throw error
  }
} finally {
  await browser?.close()
  for (const child of children)
    if (child.pid)
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  fixture("cleanup")
}
