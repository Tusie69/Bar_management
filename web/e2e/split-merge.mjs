/**
 * Tách và gộp bill ở Thu ngân, API và MySQL thật, màn 390 và 1280 px.
 *
 * - B6 có 5 món, 2 món trả trước: tách, thu tiền mặt, khách còn ngồi, gọi thêm, thu nốt thì bàn trống.
 * - B6 trả hộ B7: gộp thành một tờ, B7 gọi thêm món thì không tự vào, thu một lần. Doanh thu vẫn theo từng bàn,
 *   két và báo cáo khớp tổng các bill.
 * - B7 đã có tạm tính: tách tiếp thì tờ tách trước giữ nguyên, bỏ tách thì món về tờ còn lại. Thu tờ còn lại trước, thu tờ tách sau cùng ở màn thu tiền cũ thì được hỏi, bàn vẫn mở.
 *
 * Kịch bản XOÁ SẠCH database `DB_NAME`, nên phải ghi lại đúng tên đó ở `E2E_WIPE_DB`.
 * Chạy: DB_NAME=x_test E2E_WIPE_DB=x_test pnpm -C web exec node e2e/split-merge.mjs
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
const apiUrl = "http://127.0.0.1:3343"
const webUrl = "http://127.0.0.1:5343"
const output = process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/split-merge")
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
  const result = spawnSync(process.execPath, [tsx, "test/support/split-merge-e2e-fixture.ts", command], {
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
      data: { username: `split_${name}`, password, portal },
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
    const [reception, waiter, phone, desk, manager] = await Promise.all([
      device("letan", "letan", "receptionist", 1280),
      device("phucvu", "phucvu", "waiter", 390),
      device("thungan-390", "thungan", "cashier", 390),
      device("thungan-1280", "thungan2", "cashier", 1280),
      device("quanly", "quanly", "admin", 1280),
    ])
    const { tables } = await reception.get("/tables/catalog")
    const seat = async (code) =>
      (
        await reception.send("POST", "/bookings/walk-ins", {
          partySize: 5,
          businessDate: today,
          tableIds: [tables.find((row) => row.code === code).id],
        })
      ).visitId
    const order = (visitId, ...lines) =>
      waiter.send("POST", "/waiter/orders", {
        visitId,
        idempotencyKey: crypto.randomUUID(),
        lines: lines.map(([drink, quantity]) => ({ ...menu[drink], priceVersion: 1, quantity })),
      })
    const billsOf = (visitId) => state().filter((bill) => bill.visitId === visitId)
    const sum = (bills) => bills.reduce((total, bill) => total + bill.totalVnd, 0)
    const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" })
    const hold = async ({ page }) => {
      await button(page, "Vừa đủ").click()
      const target = page.locator(".qc-hold")
      await target.scrollIntoViewIfNeeded()
      const box = await target.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.waitForTimeout(1_100)
      await page.mouse.up()
    }
    const openTable = async ({ page }, code) => {
      await page.goto(`${webUrl}/payment`, { waitUntil: "load" })
      await cell(page, code).click()
      await page.waitForURL(/\/payment\/\d+/)
    }
    await desk.send("POST", "/cash-drawer/shifts", { openingVnd: 0, idempotencyKey: crypto.randomUUID() })

    // 1. Hai khách ở B6 về trước.
    const b6 = await seat("B6")
    await order(b6, ["beer", 3], ["cocktail", 2])
    await openTable(phone, "B6")
    await button(phone.page, "Tách bill").click()
    await button(phone.page, "Thêm Bia thử").click()
    await button(phone.page, "Thêm Cocktail thử").click()
    const split = button(phone.page, /^Tách bill, thu /)
    await expect(split).toBeEnabled()
    await phone.shot("01-tach-bill-390")
    await split.click()
    await expect(phone.page.getByText("Bàn còn món chưa thu nên vẫn giữ bàn")).toBeVisible()
    await phone.shot("02-thu-bill-tach-390")
    await hold(phone)
    await expect.poll(() => billsOf(b6).map((bill) => bill.status), { intervals: [1_000] }).toContain("PAID")
    const [first] = billsOf(b6).filter((bill) => bill.isSplit)
    assert.equal(first.status, "PAID")
    assert.equal(first.items, "Bia thửx1,Cocktail thửx1")
    assert.equal(first.visitStatus, "SEATED", "khách còn ngồi thì bàn vẫn mở")
    await phone.page.waitForTimeout(400)
    await phone.shot("03-da-thu-bill-tach-390")
    console.log("PASS tách 2 món, thu trước, khách còn ngồi")

    // 2. Khách ở lại gọi thêm rồi thu nốt.
    await order(b6, ["beer", 1])
    await openTable(phone, "B6")
    const again = button(phone.page, /^Tính lại/)
    await phone.page.locator(".qc-hold, .pay-bn").first().waitFor()
    if (await again.count()) await again.first().click()
    await phone.page.waitForTimeout(800)
    await phone.shot("04-thu-not-390")
    await hold(phone)
    await expect.poll(() => billsOf(b6).filter((bill) => bill.status === "PAID").length, { intervals: [1_000] }).toBe(2)
    if (billsOf(b6)[0].visitStatus === "SEATED") {
      await openTable(phone, "B6")
      await phone.shot("05-mon-goi-them-390")
      await hold(phone)
      await expect
        .poll(() => billsOf(b6).filter((bill) => bill.status === "PAID").length, { intervals: [1_000] })
        .toBe(3)
    }
    const done = billsOf(b6)
    assert(
      done.every((bill) => bill.status === "PAID" && bill.visitStatus !== "SEATED"),
      JSON.stringify(done),
    )
    const sold = (name) =>
      done
        .flatMap((bill) => bill.items.split(","))
        .filter((item) => item.startsWith(name))
        .reduce((total, item) => total + Number(item.split("thửx")[1]), 0)
    assert.deepEqual([sold("Bia"), sold("Cocktail")], [4, 2], "mỗi phần món nằm trên đúng một bill")
    console.log("PASS khách ở lại gọi thêm, thu nốt, bàn trống")

    // 3. B6 trả hộ B7 trên máy bàn.
    const payer = await seat("B6")
    const guest = await seat("B7")
    await order(payer, ["beer", 2])
    await order(guest, ["cocktail", 1], ["beer", 1])
    await openTable(desk, "B6")
    await button(desk.page, "Gộp bill").click()
    await desk.page.getByRole("checkbox", { name: /B7/ }).check()
    await desk.shot("06-chon-ban-gop-1280")
    await button(desk.page, "Xem trước").click()
    const merge = button(desk.page, /^Gộp thành một bill /)
    await expect(merge).toBeEnabled()
    await desk.shot("07-xem-truoc-1280")
    await merge.click()
    await expect(desk.page.getByText(/^Bàn B7 · gộp vào lúc \d\d:\d\d · Minh$/)).toBeVisible()
    await order(guest, ["beer", 2])
    await desk.page.reload({ waitUntil: "load" })
    await expect(desk.page.getByText("B7 có 1 món mới").or(desk.page.getByText("B7 có 2 món mới"))).toBeVisible()
    await desk.page.screenshot({ path: `${output}/08-bill-gop-1280.png`, fullPage: true })
    await openTable(phone, "B7")
    await expect(phone.page.getByText(/^Đã gộp vào bill bàn B6 lúc /)).toBeVisible()
    await phone.shot("09-ban-da-gop-390")
    await button(phone.page, "Mở bill gộp").click()
    await expect(phone.page.getByRole("heading", { name: "BILL GỘP · B6 trả", exact: true })).toBeVisible()
    await phone.shot("10-bill-gop-390")
    await waiter.page.goto(`${webUrl}/phucvu/phien/${guest}/thanh-toan`, { waitUntil: "load" })
    await expect(waiter.page.getByText(/^Đã gộp vào bill bàn B6 lúc /)).toBeInViewport({ ratio: 1 })
    await waiter.shot("11-phuc-vu-thay-da-gop-390")

    await button(desk.page, "Để B7 tự trả").click()
    await hold(desk)
    await expect
      .poll(() => state().filter((bill) => bill.grouped && bill.status === "PAID").length, { intervals: [1_000] })
      .toBe(2)
    await expect(desk.page.getByRole("heading", { name: "Bill gộp đã thu" })).toBeVisible()
    await desk.page.waitForTimeout(400)
    await desk.page.screenshot({ path: `${output}/12-da-thu-bill-gop-1280.png`, fullPage: true })
    const [paidB6] = billsOf(payer)
    const [paidB7] = billsOf(guest)
    assert.deepEqual([paidB6.items, paidB6.visitStatus === "SEATED"], ["Bia thửx2", false], "B6 tính món của B6")
    assert.deepEqual(
      [paidB7.items, paidB7.visitStatus],
      ["Cocktail thửx1,Bia thửx1", "SEATED"],
      "B7 còn món mới nên còn bàn",
    )

    // 4. B7 trả phần gọi sau khi gộp.
    await openTable(phone, "B7")
    await hold(phone)
    await expect
      .poll(() => billsOf(guest).filter((bill) => bill.status === "PAID").length, { intervals: [1_000] })
      .toBe(2)
    assert.equal(billsOf(guest).at(-1).items, "Bia thửx2")
    console.log("PASS gộp B7 vào B6, thu một lần, món gọi sau B7 tự trả")

    // 5. Két và báo cáo khớp tổng các bill.
    const total = sum(state())
    assert.equal((await desk.get("/cash-drawer")).current.expectedVnd, total, "két")
    assert.equal((await manager.get(`/reports/business?from=${today}&to=${today}`)).totals.revenueVnd, total, "báo cáo")
    console.log(`PASS két và báo cáo khớp ${total}đ`)

    // 6. Bàn đã có tạm tính thì tách ra hai tờ. Thu tờ còn lại trước; tờ tách là tờ cuối nên app hỏi khách còn ngồi.
    const last = await seat("B7")
    await order(last, ["beer", 2], ["cocktail", 1])
    await phone.send("POST", "/bills", { visitId: last, idempotencyKey: crypto.randomUUID() })
    await openTable(phone, "B7")
    await button(phone.page, "Tách bill").click()
    await button(phone.page, "Thêm Bia thử").click()
    await split.click()
    const open = () => billsOf(last).filter((bill) => bill.status === "AWAITING_PAYMENT")
    await expect.poll(() => open().length, { intervals: [1_000] }).toBe(2)
    const kept = open().find((bill) => bill.isSplit)
    await button(phone.page, "Tách bill").click()
    await expect(button(phone.page, /^Bỏ tách bill /)).toHaveCount(1)
    await button(phone.page, "Thêm Bia thử").click()
    await split.click()
    await expect.poll(() => open().length, { intervals: [1_000] }).toBe(3)
    assert.deepEqual(
      open().map((bill) => [bill.isSplit, bill.items]),
      [
        [true, "Bia thửx1"],
        [true, "Bia thửx1"],
        [false, "Cocktail thửx1"],
      ],
    )
    assert.deepEqual(open()[0], kept, "tách tiếp không đụng tờ tách trước")
    await button(phone.page, "Tách bill").click()
    await expect(button(phone.page, /^Bỏ tách bill /)).toHaveCount(2)
    await phone.shot("13a-tach-tiep-bo-tach-390")
    await button(phone.page, /^Bỏ tách bill /)
      .last()
      .click()
    await expect(button(phone.page, /^Bỏ tách bill /)).toHaveCount(1)
    assert.deepEqual(
      open()
        .map((bill) => bill.items)
        .sort(),
      ["Bia thửx1", "Bia thửx1,Cocktail thửx1"],
    )
    assert.deepEqual(open()[0], kept, "bỏ tách tờ sau không đụng tờ trước")
    await button(phone.page, "Quay lại").click()
    console.log("PASS tách tiếp giữ tờ trước, bỏ tách trả món về tờ còn lại")
    await button(phone.page, /^Còn lại /).click()
    await expect(button(phone.page, /^Còn lại /)).toHaveAttribute("aria-pressed", "true")
    await phone.shot("13-hai-to-chua-thu-390")
    await hold(phone)
    await expect
      .poll(() => billsOf(last).filter((bill) => bill.status === "PAID").length, { intervals: [1_000] })
      .toBe(1)

    // 7. Màn thu tiền cũ, máy bàn.
    fixture("classic")
    await desk.page.goto(`${webUrl}/payment/${last}`, { waitUntil: "load" })
    await expect(button(desk.page, "Tách bill")).toBeVisible()
    await desk.shot("14-man-cu-chi-tiet-1280")
    await desk.page.goto(`${webUrl}/payment/${last}/cash`, { waitUntil: "load" })
    await expect(button(desk.page, "Khách còn ngồi")).toHaveAttribute("aria-pressed", "true")
    await desk.shot("15-man-cu-hoi-khach-con-ngoi-1280")
    await button(desk.page, "51.000").click()
    await button(desk.page, /^Xác nhận đã nhận/).click()
    await expect
      .poll(() => billsOf(last).filter((bill) => bill.status === "PAID").length, { intervals: [1_000] })
      .toBe(2)
    assert.equal(billsOf(last)[0].visitStatus, "SEATED", "khách còn ngồi thì bàn vẫn mở dù đã hết nợ")
    assert.equal((await desk.get("/cash-drawer")).current.expectedVnd, sum(state()), "két")
    console.log("PASS màn thu tiền cũ: hỏi khách còn ngồi, giữ bàn sau khi hết nợ")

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
