/**
 * Leader duyệt đơn ở 21GAM, năm máy, API và MySQL thật.
 *
 * - Quản lý khai nhóm, xếp khu, giao người giữ khu, rồi mới bật được công tắc.
 * - Phục vụ gửi hai món → chờ leader, quầy chưa nhận → leader bỏ một món rồi duyệt → Bar nhận đúng món còn lại →
 *   phục vụ nhận tin → Thu ngân thu đúng số tiền món còn lại.
 * - Bàn còn đơn chờ thì Thu ngân được hỏi: Quay lại không thu, Vẫn tiếp tục thì thu và đơn chờ tự huỷ.
 * - Phục vụ xin trả đồ, leader quyết. Đơn leader tự lên đi thẳng và có trong Đối soát.
 * - Tắt công tắc: đơn lại xuống quầy ngay như trước, Thu ngân thu không bị hỏi.
 *
 * Kịch bản XOÁ SẠCH database `DB_NAME`, nên phải ghi lại đúng tên đó ở `E2E_WIPE_DB`.
 * Chạy: DB_NAME=x_test E2E_WIPE_DB=x_test pnpm -C web exec node e2e/leader-orders.mjs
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
const apiUrl = "http://127.0.0.1:3341"
const webUrl = "http://127.0.0.1:5341"
const output = process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/leader-orders")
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
  const result = spawnSync(process.execPath, [tsx, "test/support/leader-e2e-fixture.ts", command], {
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
  fixture("setup")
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
  async function device(name, portal, width) {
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
      data: { username: `leader_${name}`, password, portal },
    })
    assert(login.ok(), `${name} login: ${login.status()} ${await login.text()}`)
    const { csrfToken } = await login.json()
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000)
    page.on("pageerror", (error) => pageErrors.push(`${name}: ${error.message}`))
    pages.set(name, page)
    return {
      page,
      send: async (method, url, data) => {
        const response = await context.request.fetch(`${apiUrl}/api/v1${url}`, {
          method,
          headers: { Origin: webUrl, "X-CSRF-Token": csrfToken, "Idempotency-Key": crypto.randomUUID() },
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
    const [manager, reception, hoa, lan, bar, cashier] = await Promise.all([
      device("quanly", "admin", 1280),
      device("letan", "receptionist", 1280),
      device("hoa", "waiter", 360),
      device("lan", "waiter", 390),
      device("bar", "preparation", 1280),
      device("thungan", "cashier", 390),
    ])
    const { tables } = await reception.get("/tables/catalog")
    const seat = async (code) =>
      (
        await reception.send("POST", "/bookings/walk-ins", {
          partySize: 2,
          businessDate: today,
          tableIds: [tables.find((row) => row.code === code).id],
        })
      ).visitId

    // 1. Quản lý khai nhóm và khu. Thiếu leader thì không bật được.
    const admin = manager.page
    await admin.goto(`${webUrl}/admin/settings`, { waitUntil: "load" })
    const toggle = admin.getByRole("switch", { name: "Đơn phải qua leader" })
    await toggle.click()
    await expect(admin.getByText(/chưa có leader/i).first()).toBeVisible()
    await expect(toggle).not.toBeChecked()

    await admin.goto(`${webUrl}/admin/service-teams`, { waitUntil: "load" })
    await expect(admin.getByRole("alert").first()).toContainText("Khu B chưa có leader")
    await expect(admin.getByRole("link", { name: "Nhóm và khu" }).locator("svg")).toHaveCount(1)
    await manager.shot("01-khu-thieu-leader")
    for (const [index, leader] of ["Lan", "Minh", "Chi", "Dũng"].entries()) {
      await admin.getByRole("button", { name: "Thêm nhóm" }).click()
      const form = admin
        .getByRole("listitem")
        .filter({ has: admin.getByPlaceholder("Nhóm 1") })
        .last()
      await form.getByLabel("Tên nhóm").fill(`Nhóm ${index + 1}`)
      await form.getByLabel("Leader", { exact: true }).selectOption({ label: leader })
      if (index === 0) await form.getByLabel("Hoa").check()
      await form.getByRole("button", { name: "Lưu nhóm" }).click()
      await expect(admin.getByText(`Đã lưu Nhóm ${index + 1}.`).first()).toBeVisible()
    }
    const week = admin.getByRole("listitem").filter({ hasText: "tuần này" })
    const zones = await week.getByRole("combobox").count()
    assert.equal(zones, 4, "21GAM có bốn khu A, B, C và Bar")
    for (let index = 0; index < zones; index += 1)
      await week
        .getByRole("combobox")
        .nth(index)
        .selectOption({ label: `Nhóm ${index + 1}` })
    await week.getByRole("button", { name: "Lưu tuần này" }).click()
    await expect(admin.getByRole("alert")).toHaveCount(0)
    await manager.shot("02-nhom-va-khu")
    await admin.setViewportSize({ width: 390, height: 844 })
    await manager.shot("03-nhom-va-khu-390")
    await admin.setViewportSize({ width: 1280, height: 900 })
    await admin.goto(`${webUrl}/admin/settings`, { waitUntil: "load" })
    await toggle.click()
    await expect(admin.getByText(/^Đã bật leader duyệt đơn/).first()).toBeVisible()
    await expect(toggle).toBeChecked()
    console.log("PASS quản lý khai nhóm, xếp khu rồi mới bật được công tắc")

    // 2. Phục vụ gửi hai món ở khu A: đơn nằm chờ, quầy chưa có gì.
    const visit = await seat("A1")
    await Promise.all([
      hoa.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" }),
      lan.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" }),
      bar.page.goto(`${webUrl}/chebien`, { waitUntil: "load" }),
      cashier.page.goto(`${webUrl}/payment`, { waitUntil: "load" }),
    ])
    const order = async (who, visitId, items) => {
      await who.page.goto(`${webUrl}/phucvu/phien/${visitId}/goi-mon`, { waitUntil: "load" })
      for (const item of items)
        await who.page
          .getByRole("button", { name: new RegExp(`^Gọi thêm một (phần )?${item}`) })
          .first()
          .tap()
      await who.page.getByRole("button", { name: /^Gửi · / }).tap()
      await who.page.waitForURL(/\/phucvu$/)
    }
    await order(hoa, visit, ["Cocktail thử", "Đồ nhắm thử"])
    await expect(hoa.page.getByText(/chờ leader duyệt/).first()).toBeVisible()
    await expect.poll(() => state().pending.length, { intervals: [2_000], timeout: 25_000 }).toBe(1)
    assert.deepEqual(state().orders, [], "đơn chưa duyệt không được xuống quầy")
    await expect(cell(hoa.page, "A1")).toContainText("leader")
    await hoa.shot("04-phuc-vu-so-do-360")
    await cell(hoa.page, "A1").tap()
    await expect(hoa.page.getByText(/^Chờ leader · /).first()).toBeVisible()
    await expect(hoa.page.getByRole("button", { name: /^Rút lại đơn/ })).toBeVisible()
    await hoa.page.waitForTimeout(400)
    await hoa.shot("05-phuc-vu-cua-so-ban-360")
    await hoa.page.keyboard.press("Escape")
    console.log("PASS đơn của phục vụ nằm chờ, quầy chưa nhận, có nút Rút lại")

    // 3. Leader bỏ một món rồi duyệt.
    const badge = lan.page.getByRole("button", { name: "Đơn chờ: 1 việc cần duyệt" })
    await expect(badge).toBeVisible()
    await lan.shot("06-leader-so-do-390")
    await badge.tap()
    await lan.page.waitForURL(/\/phucvu\/don-cho$/)
    await expect(lan.page.getByText(/^Hoa gọi lúc \d\d:\d\d$/)).toBeVisible()
    await lan.shot("07-don-cho-390")
    await lan.page.getByRole("button", { name: "Sửa Đồ nhắm thử" }).tap()
    await lan.page.getByRole("button", { name: "Bỏ món", exact: true }).tap()
    await expect(lan.page.getByRole("button", { name: /^Duyệt phần còn lại/ })).toBeDisabled()
    await lan.page.getByRole("button", { name: "Hết món", exact: true }).tap()
    await lan.shot("08-bo-mot-mon-390")
    await lan.page.setViewportSize({ width: 360, height: 780 })
    await lan.shot("09-bo-mot-mon-360")
    await lan.page.setViewportSize({ width: 390, height: 780 })
    await lan.page.getByRole("button", { name: "Duyệt phần còn lại · 185.000đ" }).tap()
    await expect(lan.page.getByText(/^Không có đơn nào chờ/)).toBeVisible()
    assert.deepEqual(state().orders, [
      { visitId: visit, orderedBy: "leader_hoa", approval: "LEADER", item: "Cocktail thử", quantity: 1 },
    ])
    await expect(bar.page.getByText("Cocktail thử").first()).toBeVisible()
    await expect(bar.page.getByText("Đồ nhắm thử")).toHaveCount(0)
    await bar.shot("10-bar-nhan-phieu")
    await hoa.page
      .getByRole("button", { name: /^Thông báo|thông báo/ })
      .first()
      .tap()
    await expect(hoa.page.getByText("Leader duyệt bớt món · A1")).toBeVisible()
    await expect(hoa.page.getByText(/Đồ nhắm thử \(.*\): 1 còn 0\. Hết món/)).toBeVisible()
    await hoa.page.waitForTimeout(400)
    await hoa.shot("11-phuc-vu-nhan-tin-360")
    await hoa.page.getByRole("button", { name: "Đã đọc" }).first().tap()
    await hoa.page.keyboard.press("Escape")
    console.log("PASS leader bỏ một món rồi duyệt; Bar nhận đúng một món; phục vụ nhận tin")

    // 4. Phục vụ xin trả một ly ở bàn khác, leader nói chưa pha.
    const visit4 = await seat("A4")
    await order(lan, visit4, ["Cocktail thử", "Cocktail thử"])
    await expect.poll(() => state().orders.length, { intervals: [2_000], timeout: 25_000 }).toBe(2)
    assert.equal(state().orders[1].approval, "SELF")
    await hoa.page.goto(`${webUrl}/phucvu/orders/${visit4}`, { waitUntil: "load" })
    await hoa.page.getByRole("button", { name: /Đơn 1/ }).tap()
    await hoa.page
      .getByRole("button", { name: /Xin trả/ })
      .first()
      .tap()
    await hoa.page.getByLabel("Lý do (bắt buộc)").fill("Khách đổi ý")
    await hoa.page.waitForTimeout(300)
    await hoa.shot("12-xin-tra-do-360")
    await hoa.page.getByRole("button", { name: "Gửi leader" }).tap()
    await expect(hoa.page.getByText(/^Đã gửi leader/).first()).toBeVisible()
    await lan.page.goto(`${webUrl}/phucvu/don-cho`, { waitUntil: "load" })
    await lan.page.getByRole("button", { name: /^Chưa pha/ }).tap()
    await expect(lan.page.getByRole("button", { name: /^Chưa pha/ })).toHaveAttribute("aria-pressed", "true")
    await lan.page.waitForTimeout(300)
    await lan.shot("13-leader-quyet-tra-do-390")
    await lan.page.getByRole("button", { name: "Xác nhận", exact: true }).tap()
    await expect.poll(() => state().orders[1].quantity, { intervals: [1_000] }).toBe(1)
    console.log("PASS leader tự lên đơn đi thẳng; phục vụ xin trả, leader quyết, món ra khỏi đơn")

    // 5. Bàn A1 còn một đơn chờ mới: Thu ngân được hỏi trước khi thu.
    await order(hoa, visit, ["Đồ nhắm thử"])
    await expect.poll(() => state().pending.length, { intervals: [2_000], timeout: 25_000 }).toBe(2)
    const collect = async () => {
      await cashier.page.getByRole("button", { name: "Vừa đủ", exact: true }).tap()
      const hold = cashier.page.locator(".qc-hold")
      await hold.scrollIntoViewIfNeeded()
      const box = await hold.boundingBox()
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      const cdp = await cashier.page.context().newCDPSession(cashier.page)
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] })
      await cashier.page.waitForTimeout(1_100)
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    await cell(cashier.page, "A1").tap()
    await cashier.page.waitForURL(/\/payment\/\d+/)
    await collect()
    const warning = cashier.page.getByRole("alertdialog")
    await expect(warning).toContainText("Bàn còn 1 đơn chờ leader")
    await expect(warning).toContainText("1× Đồ nhắm thử")
    await cashier.page.waitForTimeout(300)
    await cashier.shot("14-thu-ngan-duoc-hoi-390")
    await warning.getByRole("button", { name: "Quay lại" }).tap()
    await expect(warning).toHaveCount(0)
    assert.deepEqual(state().payments, [], "Quay lại thì chưa thu đồng nào")
    await collect()
    await cashier.page.getByRole("button", { name: "Vẫn tiếp tục" }).tap()
    await expect
      .poll(() => state().payments, { intervals: [1_000] })
      .toEqual([{ visitId: visit, subtotalVnd: 185_000 }])
    assert.deepEqual(
      state().pending.map((row) => row.status),
      ["APPROVED", "EXPIRED"],
    )
    console.log("PASS Thu ngân được hỏi khi còn đơn chờ; thu đúng tiền món đã duyệt; đơn chờ tự huỷ")

    // 6. Đối soát thấy đơn leader tự lên, gồm cả phần đã trả.
    await admin.goto(`${webUrl}/admin/reconciliation`, { waitUntil: "load" })
    const self = admin.getByRole("region", { name: "Leader tự duyệt" })
    await expect(self).toContainText("Lan")
    await expect(self).toContainText("2× Cocktail thử")
    await expect(self).toContainText("đã trả 1")
    await self.scrollIntoViewIfNeeded()
    await manager.shot("15-doi-soat")
    console.log("PASS Đối soát liệt kê đơn leader tự duyệt")

    // 7. Tắt công tắc: luồng cũ.
    await admin.goto(`${webUrl}/admin/settings`, { waitUntil: "load" })
    await toggle.click()
    await expect(admin.getByText(/^Đã tắt leader duyệt đơn/).first()).toBeVisible()
    const visit5 = await seat("A5")
    await hoa.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" })
    await order(hoa, visit5, ["Cocktail thử"])
    await expect(hoa.page.getByText(/^Đã lên đơn cho A5/).first()).toBeVisible({ timeout: 25_000 })
    assert.deepEqual(state().orders.at(-1), {
      visitId: visit5,
      orderedBy: "leader_hoa",
      approval: null,
      item: "Cocktail thử",
      quantity: 1,
    })
    await hoa.page.goto(`${webUrl}/phucvu/orders/${visit5}`, { waitUntil: "load" })
    await hoa.page.getByRole("button", { name: /Đơn 1/ }).tap()
    await expect(hoa.page.getByRole("button", { name: /Hủy món|Hủy Cocktail/ }).first()).toBeVisible()
    await expect(hoa.page.getByText(/trả đồ/i)).toHaveCount(0)
    await lan.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" })
    await cell(lan.page, "A5").waitFor()
    await expect(lan.page.getByRole("button", { name: /^Đơn chờ/ })).toHaveCount(0)
    await bar.page.reload({ waitUntil: "load" })
    await expect(bar.page.getByText("A5", { exact: true }).first()).toBeVisible()
    await cashier.page.goto(`${webUrl}/payment`, { waitUntil: "load" })
    await cell(cashier.page, "A5").tap()
    await cashier.page.waitForURL(/\/payment\/\d+/)
    await collect()
    await expect
      .poll(() => state().payments.at(-1), { intervals: [1_000] })
      .toEqual({ visitId: visit5, subtotalVnd: 185_000 })
    await expect(cashier.page.getByRole("alertdialog")).toHaveCount(0)
    console.log("PASS tắt công tắc: đơn xuống quầy ngay, nút hủy món như cũ, thu tiền không bị hỏi")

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
