/**
 * Hoàn tiền từng món trên bill đã thu, API và MySQL thật, màn 390 và 1280 px. Quán bật Leader duyệt đơn, không bật Huỷ bill đã thu.
 *
 * - Thu bill ở màn Thu ngân, quản lý hoàn một chai còn nguyên ở "Bill đã thu". Bill, két, báo cáo và Đối soát cùng một số.
 * - Khách trả trước vài món rồi ngồi lại: trả món đã thu ở trang Duyệt hủy món thì mở thẳng hộp hoàn tiền.
 * - Thu ngân thấy lần hoàn nhưng không có nút hoàn.
 *
 * Kịch bản XOÁ SẠCH database `DB_NAME`, nên phải ghi lại đúng tên đó ở `E2E_WIPE_DB`.
 * Chạy: DB_NAME=x_test E2E_WIPE_DB=x_test pnpm -C web exec node e2e/item-refund.mjs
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
const apiUrl = "http://127.0.0.1:3344"
const webUrl = "http://127.0.0.1:5344"
const output = process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/item-refund")
fs.mkdirSync(output, { recursive: true })
if (!process.env.DB_NAME?.endsWith("_test") || process.env.E2E_WIPE_DB !== process.env.DB_NAME)
  throw new Error("E2E_WIPE_DB must repeat the name of the *_test database this script may wipe")

const today = "2026-11-03"
const fixedNow = `${today}T14:00:00.000Z`
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  ORGANIZATION_ID: "1",
  VENUE_ID: "1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  MENU_ALLOW_PENDING_DEMO: "false",
  E2E_FIXED_NOW: fixedNow,
  E2E_PASSWORD: password,
}
const tsx = path.join(apiDir, "node_modules/tsx/dist/cli.mjs")
const fixture = (command) => {
  const result = spawnSync(process.execPath, [tsx, "test/support/refund-e2e-fixture.ts", command], {
    cwd: apiDir,
    env: common,
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error(`fixture ${command} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
const state = () => JSON.parse(fixture("state").split("state=")[1].split("\n")[0])
const children = []
const start = (args, cwd, env) =>
  children.push(spawn(process.execPath, args, { cwd, env, stdio: "ignore", windowsHide: true }))
async function waitFor(url) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const up = await fetch(url).then(
      (response) => response.ok,
      () => false,
    )
    if (up) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}
const cell = (page, code) => page.locator(`[aria-label^="Bàn ${code},"],[aria-label^="Bàn ${code}:"]`).first()

let browser
try {
  const menu = JSON.parse(fixture("setup").split("menu=")[1].split("\n")[0])
  start([tsx, "src/server.ts"], apiDir, {
    ...common,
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
      ...["--mode", "test", "--host", "127.0.0.1", "--port", new URL(webUrl).port, "--strictPort"],
    ],
    webDir,
    { ...webEnv, VITE_API_MODE: "http", VITE_API_BASE_URL: apiUrl, VITE_VENUE_ID: "1", VITE_E2E_FIXED_NOW: fixedNow },
  )
  await Promise.all([waitFor(`${apiUrl}/api/v1/health`), waitFor(webUrl)])
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  })

  const pageErrors = []
  const pages = new Map()
  async function device(label, name, portal, width) {
    const phone = width < 700
    const context = await browser.newContext({
      viewport: { width, height: phone ? 780 : 900 },
      isMobile: phone,
      hasTouch: phone,
      locale: "vi-VN",
      timezoneId: "Asia/Ho_Chi_Minh",
    })
    const login = await context.request.post(`${apiUrl}/api/v1/auth/login`, {
      headers: { Origin: webUrl },
      data: { username: `refund_${name}`, password, portal },
    })
    assert(login.ok(), `${name} login: ${login.status()} ${await login.text()}`)
    const { csrfToken } = await login.json()
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000)
    page.on("pageerror", (error) => pageErrors.push(`${name}: ${error.message}`))
    pages.set(label, page)
    return {
      page,
      send: async (method, url, data) => {
        const response = await context.request.fetch(`${apiUrl}/api/v1${url}`, {
          method,
          headers: {
            Origin: webUrl,
            "X-CSRF-Token": csrfToken,
            "Idempotency-Key": data?.idempotencyKey ?? crypto.randomUUID(),
          },
          data,
        })
        assert(response.ok(), `${method} ${url}: ${response.status()} ${await response.text()}`)
        return response.status() === 204 ? null : response.json()
      },
      get: async (url) => (await context.request.get(`${apiUrl}/api/v1${url}`)).json(),
      shot: async (file) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert(wide <= 0, `${name}: trang tràn ngang ${wide} px ở ${file}`)
        await page.screenshot({ path: `${output}/${file}.png` })
      },
    }
  }

  try {
    const [reception, phone, manager] = await Promise.all([
      device("letan", "letan", "receptionist", 1280),
      device("thungan-390", "thungan", "cashier", 390),
      device("quanly", "quanly", "admin", 1280),
    ])
    const money = (amount) => amount.toLocaleString("vi-VN")
    const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" })
    const { tables } = await reception.get("/tables/catalog")
    const seat = async (code) =>
      (
        await reception.send("POST", "/bookings/walk-ins", {
          partySize: 2,
          businessDate: today,
          tableIds: [tables.find((row) => row.code === code).id],
        })
      ).visitId
    // Quản lý lên đơn thì đi thẳng, không chờ leader.
    const order = (visitId, ...lines) =>
      manager.send("POST", "/waiter/orders", {
        visitId,
        idempotencyKey: crypto.randomUUID(),
        lines: lines.map(([drink, quantity]) => ({ ...menu[drink], priceVersion: 1, quantity })),
      })
    const billOf = (visitId) => state().bills.find((bill) => bill.visitId === visitId && bill.status === "PAID")
    const revenue = async () => (await manager.get(`/reports/business?from=${today}&to=${today}`)).totals.revenueVnd
    const drawer = async () => (await phone.get("/cash-drawer")).current.expectedVnd
    await phone.send("POST", "/cash-drawer/shifts", { openingVnd: 1_000_000, idempotencyKey: crypto.randomUUID() })

    // 1. Thu bill ở màn Thu ngân.
    const b6 = await seat("B6")
    await order(b6, ["beer", 3], ["cocktail", 2])
    await phone.page.goto(`${webUrl}/payment`, { waitUntil: "load" })
    await cell(phone.page, "B6").click()
    await phone.page.waitForURL(/\/payment\/\d+/)
    await button(phone.page, "Vừa đủ").click()
    const target = phone.page.locator(".qc-hold")
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    await phone.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await phone.page.mouse.down()
    await phone.page.waitForTimeout(1_100)
    await phone.page.mouse.up()
    await expect.poll(() => billOf(b6)?.status, { intervals: [1_000] }).toBe("PAID")
    const total = billOf(b6).totalVnd
    assert.deepEqual([await revenue(), await drawer()], [total, 1_000_000 + total])
    console.log(`PASS thu bill ${money(total)}đ`)

    // 2. Quản lý hoàn một chai còn nguyên.
    const page = manager.page
    await page.goto(`${webUrl}/admin/cashier/bills`, { waitUntil: "load" })
    await expect(button(page, "Hoàn món")).toBeVisible()
    await expect(button(page, "Huỷ bill")).toHaveCount(0)
    await button(page, "Hoàn món").click()
    const dialog = page.getByRole("dialog")
    await button(dialog, "Tăng số lượng hoàn Bia thử").click()
    await expect(button(dialog, "Hoàn tiền")).toBeDisabled()
    await button(dialog, "Chai còn nguyên").click()
    await button(dialog, "Tiền mặt").click()
    await dialog.getByLabel("Lý do hoàn").fill("Khách trả một chai")
    const submit = button(dialog, /^Hoàn tiền \d/)
    await expect(submit).toBeEnabled()
    await manager.shot("01-hop-hoan-mon-1280")
    await page.setViewportSize({ width: 390, height: 780 })
    await manager.shot("02-hop-hoan-mon-390")
    await submit.scrollIntoViewIfNeeded()
    await manager.shot("03-hop-hoan-mon-cuoi-390")
    await page.setViewportSize({ width: 1280, height: 900 })
    await submit.click()
    await expect(dialog).toHaveCount(0)
    const refunded = billOf(b6).refundedVnd
    // 45.500đ và VAT 10% là 50.050đ, làm tròn theo bill.
    assert(refunded > 49_000 && refunded < 51_100, String(refunded))
    assert.deepEqual(state().returns, ["1 Bia thử UNOPENED APPROVED"])
    await expect(page.getByText(/^Hoàn 1 Bia thử /)).toBeVisible()
    await expect(page.getByText(new RegExp(`^Còn ${money(total - refunded).replaceAll(".", "\\.")}`))).toBeVisible()
    await manager.shot("04-bill-da-thu-1280")
    assert.deepEqual([await revenue(), await drawer()], [total - refunded, 1_000_000 + total - refunded])
    console.log(`PASS hoàn một chai ${money(refunded)}đ, két và doanh thu cùng giảm`)

    // 3. Đối soát và lịch sử bill ở Thu ngân.
    await page.goto(`${webUrl}/admin/reconciliation`, { waitUntil: "load" })
    const section = page.getByRole("region", { name: "Hoàn tiền từng món" })
    await expect(section.getByText("1 Bia thử", { exact: false })).toBeVisible()
    await expect(section.getByText("Khách trả một chai", { exact: false })).toBeVisible()
    await section.scrollIntoViewIfNeeded()
    await page.waitForTimeout(600)
    await manager.shot("05-doi-soat-1280")
    const day = await manager.get(`/reports/reconciliation?date=${today}`)
    assert.deepEqual([day.collectedVnd, day.differenceVnd, day.mismatchCount], [total - refunded, 0, 0])
    await phone.page.goto(`${webUrl}/payment/${b6}`, { waitUntil: "load" })
    await expect(phone.page.getByText(/^Hoàn 1 Bia thử /)).toBeVisible()
    await phone.page.getByText(/^Hoàn 1 Bia thử /).scrollIntoViewIfNeeded()
    await phone.shot("06-lich-su-bill-390")
    const settled = await phone.get("/bills/settled")
    assert.equal(settled.canRefund, false, "Thu ngân không hoàn được")
    console.log("PASS đối soát không lệch, lịch sử bill ghi lần hoàn")

    // 4. Trả món đã thu ở bàn còn khách ngồi: mở thẳng hộp hoàn tiền.
    const b7 = await seat("B7")
    await order(b7, ["beer", 2])
    const { draft } = await phone.get(`/bills/session/${b7}/split`)
    const selection = [{ orderLineId: draft.items[0].orderLineId, quantity: 2 }]
    // Tách phải chừa lại món cho bill còn lại.
    await order(b7, ["cocktail", 1])
    const { draft: fresh } = await phone.get(`/bills/session/${b7}/split`)
    const { preview } = await phone.send("POST", "/bills/split/preview", { visitId: b7, selection })
    const { now } = await phone.send("POST", "/bills/split", {
      visitId: b7,
      selection,
      openBillIds: fresh.openBillIds,
      expectedNowTotalVnd: preview.now.totals.totalVnd,
      idempotencyKey: crypto.randomUUID(),
    })
    await phone.send("POST", `/bills/${now.id}/payments`, {
      method: "CASH",
      tenderedAmountVnd: 1_000_000,
      keepSeated: true,
      idempotencyKey: crypto.randomUUID(),
    })
    await page.goto(`${webUrl}/admin/cancellations`, { waitUntil: "load" })
    await page.getByLabel("Hủy trực tiếp theo bàn hoặc nhóm").selectOption(String(b7))
    await page.getByText("Đơn 1", { exact: true }).click()
    await button(page, /^Trả đồ/)
      .first()
      .click()
    const back = page.getByRole("alertdialog")
    await button(back, /^Chai còn nguyên/).click()
    await back.getByLabel("Lý do (bắt buộc)").fill("Khách trả một chai")
    await button(back, "Xác nhận").click()
    await expect(back.getByText("Nhờ quản lý hoàn tiền món này", { exact: false })).toBeVisible()
    await manager.shot("07-tra-do-mon-da-thu-1280")
    await button(back, "Mở hoàn tiền").click()
    await button(dialog, "Tăng số lượng hoàn Bia thử").click()
    await button(dialog, "Lỗi của quán").click()
    await button(dialog, "Tiền mặt").click()
    await dialog.getByLabel("Lý do hoàn").fill("Bia bị hỏng")
    await expect(submit).toBeEnabled()
    await submit.click()
    await expect(dialog).toHaveCount(0)
    assert.deepEqual(state().returns, ["1 Bia thử UNOPENED APPROVED", "1 Bia thử VENUE_FAULT APPROVED"])
    const kept = state()
      .bills.filter((bill) => bill.status === "PAID")
      .reduce((sum, bill) => sum + bill.totalVnd - bill.refundedVnd, 0)
    assert.deepEqual([await revenue(), await drawer()], [kept, 1_000_000 + kept])
    console.log("PASS trả món đã thu: báo quản lý, mở thẳng hộp hoàn tiền")

    assert.deepEqual(pageErrors, [], "lỗi trên trang")
  } catch (error) {
    for (const [name, page] of pages) await page.screenshot({ path: `${output}/failure-${name}.png` }).catch(() => {})
    throw error
  }
} finally {
  await browser?.close()
  for (const child of children)
    if (child.pid)
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  fixture("cleanup")
}
