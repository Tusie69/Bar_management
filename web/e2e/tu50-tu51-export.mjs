// TU-50 / TU-51 — Xuất text Zalo trên điện thoại, với API thật và một MySQL test dùng một lần.
//
// Đồng hồ được đóng băng ở 00:01 ngày 29/11/2026 giờ Việt Nam: đúng tình huống của bug TU-50,
// khi Lễ tân bấm Xuất text sau nửa đêm. Ngày kinh doanh phải vẫn là thứ Bảy 28/11.
//
// Những gì file này kiểm mà unit test không kiểm được:
//   · Web không gửi `date` lên cho ca đang chạy, và server tự quyết ngày kinh doanh (TU-50).
//   · Nội dung thật sự nằm trong clipboard của trình duyệt sau khi bấm nút — đọc lại bằng
//     `navigator.clipboard.readText()`, không phải chỉ kiểm hàm clipboard có được gọi.
//   · Hai bàn cùng một booking nhưng chưa ghép ra hai dòng; sau khi Lễ tân bấm Ghép bàn trên
//     sơ đồ thì ra một dòng `A5+A6` (TU-51 §4.3).
//   · Thứ tự Khu A, các mục để trống và nhãn khách mới, đúng trên text đã dán được.
//
// Env: DB_NAME phải kết thúc bằng _test. Chạy: pnpm -C web e2e:tu50
import { randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import assert from "node:assert/strict"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium, expect } from "@playwright/test"

const root = fileURLToPath(new URL("../../", import.meta.url))
const apiUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:3112"
const webUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5185"
const databaseName = process.env.DB_NAME ?? "gam21_platform_e2e_test"
const databasePort = process.env.DB_PORT ?? "3306"
if (!/_test$/.test(databaseName)) throw new Error("Refusing browser E2E: DB_NAME must end in _test")
if (!["gam21_platform_e2e_test", "gam21_platform_it_test", "gam21_platform_test"].includes(databaseName))
  throw new Error(`Refusing browser E2E: "${databaseName}" is not an approved disposable test database`)
const pnpmCli = process.env.npm_execpath
if (!pnpmCli) throw new Error("pnpm CLI path is unavailable")
const output = process.env.TU50_OUTPUT ?? "e2e/.artifacts/tu50-tu51-export"
fs.mkdirSync(output, { recursive: true })

/** 2026-11-29 00:01 giờ Việt Nam — sau nửa đêm, vẫn trong ca của ngày kinh doanh 28/11. */
const fixedNow = "2026-11-28T17:01:00.000Z"
const businessDate = "2026-11-28"
const expectedTitle = "Danh sách bàn đặt 21Gam T7, 28/11"
/** 00:30 cùng đêm: sau giờ hiện tại, và vẫn thuộc ngày kinh doanh 28/11. */
const expectedAt = "2026-11-29T00:30:00+07:00"

const viewport = { label: "phone-390", width: 390, height: 844 }
const username = `tu50_${Date.now()}`
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  DB_PORT: databasePort,
  DB_NAME: databaseName,
  DB_USER: process.env.DB_USER ?? "gam21",
  DB_PASSWORD: process.env.DB_PASSWORD ?? "gam21_dev",
  ORGANIZATION_ID: "1",
  VENUE_ID: "1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  E2E_FIXED_NOW: fixedNow,
}
const credentialEnv = { ...common, E2E_USERNAME: username, E2E_PASSWORD: password }
const children = []
const results = []
let browser

function run(command, args, env = common) {
  const result = spawnSync(command, args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}
const runPnpm = (args, env = common) => run(process.execPath, [pnpmCli, ...args], env)
const fixture = (...args) =>
  runPnpm(["--filter", "@21gam/api", "exec", "tsx", "test/support/phase2b-e2e-fixture.ts", ...args], credentialEnv)

function startPnpm(args, env) {
  const child = spawn(process.execPath, [pnpmCli, ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  children.push(child)
}
function stopChildren() {
  for (const child of children.reverse())
    if (child.pid)
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
}
async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function step(name, fn) {
  try {
    const data = await fn()
    results.push({ name, result: "PASS", ...(data && typeof data === "object" ? data : {}) })
    console.log(`PASS ${name}`)
    return data
  } catch (error) {
    results.push({ name, result: "FAIL", error: String(error.stack ?? error) })
    console.error(`FAIL ${name}: ${error.stack ?? error}`)
    throw error
  }
}

/* ---------------- page helpers ---------------- */

const tableGlyph = (page, code) => page.locator(`[aria-label^="Bàn ${code},"], [aria-label^="Bàn ${code}:"]`).first()
const mergeRegion = (page) => page.getByRole("region", { name: "Chế độ ghép bàn" })
const layoutActions = (page) => page.locator('[aria-label="Thao tác mặt bằng"]')

async function login(page) {
  await page.goto(webUrl, { waitUntil: "domcontentloaded" })
  const form = page.getByRole("form", { name: /Đăng nhập/ }).first()
  const target = (await form.isVisible().catch(() => false)) ? form : page
  await target.getByLabel(/Tên đăng nhập|Tài khoản/).fill(username)
  await target.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await target.getByRole("button", { name: /Đăng nhập/ }).click()
  await expect(page.getByRole("button", { name: /Đăng nhập/ })).toHaveCount(0, { timeout: 20_000 })
  await expect
    .poll(
      async () =>
        page.evaluate(async (base) => {
          const response = await fetch(`${base}/api/v1/auth/me`, { credentials: "include" })
          return response.ok ? ((await response.json()).user?.username ?? null) : null
        }, apiUrl),
      { timeout: 15_000 },
    )
    .toBe(username)
}

async function clearOverlays(page) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const banner = page
      .getByRole("button", { name: /Đã xem.*xử lý sau|Đã xem, nhắc sau|Để sau|Đóng thông báo/ })
      .first()
    if (await banner.isVisible().catch(() => false)) await banner.click()
    else break
    await page.waitForTimeout(80)
  }
  for (const close of await page.locator("[data-sonner-toast] [data-close-button]").all()) {
    await close.click().catch(() => {})
  }
}

/** Tạo booking đã gán bàn qua API thật, bằng chính session của trang. */
async function createBooking(page, { guestName, partySize, tableCodes }) {
  return page.evaluate(
    async ({ base, body, codes }) => {
      const me = await (await fetch(`${base}/api/v1/auth/me`, { credentials: "include" })).json()
      const catalog = await (await fetch(`${base}/api/v1/tables/catalog`, { credentials: "include" })).json()
      const tableIds = codes.map((code) => catalog.tables.find((row) => row.code === code).id)
      const response = await fetch(`${base}/api/v1/bookings/direct`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": me.csrfToken },
        body: JSON.stringify({ ...body, tableIds }),
      })
      const payload = await response.json()
      return { status: response.status, booking: payload.booking, error: payload.error }
    },
    {
      base: apiUrl,
      codes: tableCodes,
      body: { guestName, partySize, expectedAt, businessDate, sourceCode: "HOTLINE" },
    },
  )
}

async function cancelBooking(page, id, version) {
  return page.evaluate(
    async ({ base, bookingId, expectedVersion }) => {
      const me = await (await fetch(`${base}/api/v1/auth/me`, { credentials: "include" })).json()
      const response = await fetch(`${base}/api/v1/bookings/${bookingId}/cancel`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": me.csrfToken },
        body: JSON.stringify({ version: expectedVersion }),
      })
      return response.status
    },
    { base: apiUrl, bookingId: id, expectedVersion: version },
  )
}

/**
 * Bấm nút Xuất text Zalo thật, rồi đọc lại nội dung trong clipboard của trình duyệt.
 * Trả kèm URL mà trang đã gọi, để chứng minh web không tự gửi ngày lên.
 */
async function copyExportText(page) {
  const exportCall = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/bookings/export",
    { timeout: 20_000 },
  )
  await page.getByRole("button", { name: "Xuất text Zalo" }).first().click()
  const response = await exportCall
  await expect(page.getByText("Đã sao chép danh sách bàn đặt")).toBeVisible({ timeout: 15_000 })
  const raw = await page.evaluate(() => navigator.clipboard.readText())
  // Clipboard cua Windows doi \n thanh \r\n khi doc lai; dan vao Zalo van dung dong.
  // So sanh noi dung thi chuan hoa ve \n, con `rawText` giu nguyen de kiem chinh cho xuong dong nay.
  const text = raw.replace(/\r\n/g, "\n")
  return {
    text,
    rawText: raw,
    requestUrl: response.url(),
    businessDateHeader: response.headers()["x-business-date"],
    status: response.status(),
  }
}

/** Nhãn bàn của những dòng có dữ liệu booking, theo đúng thứ tự trong text. */
function tableLabels(text) {
  return text
    .split("\n")
    .filter((line) => /^-\S.*: \S/.test(line))
    .map((line) => line.slice(1, line.indexOf(":")).replace(" (sofa)", ""))
}

/* ---------------- the flow ---------------- */

try {
  fixture("setup")
  fixture("set-group-permission", "grant")
  // Fixture để A10 là bàn sơ cua; bài này cần A10 nhận khách để kiểm thứ tự Khu A.
  fixture("set-spare", "A10", "0")
  startPnpm(["--filter", "@21gam/api", "exec", "tsx", "src/server.ts"], {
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
    PHONE_REVEAL_RATE_LIMIT_MAX: "3",
    PHONE_REVEAL_RATE_LIMIT_WINDOW_MS: "60000",
  })
  startPnpm(
    [
      "--filter",
      "@21gam/web",
      "exec",
      "vite",
      "--mode",
      "test",
      "--host",
      "127.0.0.1",
      "--port",
      new URL(webUrl).port,
      "--strictPort",
    ],
    {
      ...process.env,
      VITE_API_MODE: "http",
      VITE_API_BASE_URL: apiUrl,
      VITE_VENUE_ID: "1",
      VITE_E2E_FIXED_NOW: fixedNow,
    },
  )
  await Promise.all([waitFor(`${apiUrl}/api/v1/health`), waitFor(webUrl)])

  browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] })
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  })
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: webUrl })
  const page = await context.newPage()
  const consoleErrors = []
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`${message.text()} @ ${message.location().url}`)
  })
  page.on("pageerror", (error) => consoleErrors.push(String(error.message)))

  await step("đăng nhập Lễ tân trên điện thoại 390px", async () => {
    await login(page)
    await clearOverlays(page)
  })

  await step("seed booking: A10, A1, và A5+A6 cùng một booking nhưng chưa ghép", async () => {
    const created = []
    created.push(await createBooking(page, { guestName: "Khach A10", partySize: 2, tableCodes: ["A10"] }))
    created.push(await createBooking(page, { guestName: "Khach A1", partySize: 3, tableCodes: ["A1"] }))
    created.push(await createBooking(page, { guestName: "Khach hai ban", partySize: 8, tableCodes: ["A5", "A6"] }))
    for (const row of created) assert.equal(row.status, 201, `create failed: ${JSON.stringify(row.error)}`)
    return { ids: created.map((row) => row.booking.id) }
  })

  const unmerged = await step("TU-50 + TU-51: text trong clipboard sau nửa đêm", async () => {
    await page.reload({ waitUntil: "domcontentloaded" })
    await clearOverlays(page)
    const copied = await copyExportText(page)
    fs.writeFileSync(`${output}/clipboard-chua-ghep.txt`, copied.text)
    await page.screenshot({ path: `${output}/01-sau-khi-sao-chep.png`, fullPage: false })

    // TU-50: web không gửi ngày lên, server tự quyết, và tiêu đề là ngày kinh doanh 28/11.
    assert.equal(copied.status, 200)
    // Xuong dong khi dan vao Zalo: co ky tu xuong dong that, va khong co dong trang kep.
    assert.ok(/\r?\n/.test(copied.rawText), "clipboard phai co ky tu xuong dong that")
    assert.ok(!/\n{3}/.test(copied.text), "khong duoc co dong trang kep")
    assert.ok(!copied.requestUrl.includes("date="), `web vẫn gửi ngày lên: ${copied.requestUrl}`)
    assert.equal(copied.businessDateHeader, businessDate)
    assert.equal(copied.text.split("\n")[0], expectedTitle)
    assert.equal(copied.text.match(/Danh sách bàn đặt 21Gam [^\n]+/g).length, 2)
    assert.ok(!copied.text.includes("29/11"), "text không được chứa ngày lịch 29/11")

    // TU-51 §4.1 thứ tự Khu A, §4.3 hai bàn chưa ghép thành hai dòng.
    assert.deepEqual(tableLabels(copied.text), ["A10", "A1", "A5", "A6"])
    assert.ok(!copied.text.includes("A5+A6"), "hai bàn chưa ghép không được nối bằng dấu +")

    // TU-51 §4.2 §4.4 các mục để trống, §4.5 nhãn khách, §4.6 số tự tính.
    assert.ok(/_____\nBàn Out: \d+\n\nBàn Huỷ: \d+/.test(copied.text), "Bàn Out / Bàn Huỷ phải có số tự đếm (17/12/2026)")
    assert.ok(copied.text.includes("Khách vào trước 21:30:\nKhách vào sau 21:30:"), "hai mốc 21:30 phải để trống")
    assert.ok(!/21:30: ?\d/.test(copied.text), "hai mốc 21:30 không được kèm số")
    assert.ok(copied.text.includes("Bàn khách từng đặt bàn O: 0"))
    assert.ok(copied.text.includes("Bàn khách chưa từng đặt bàn N: 0"))
    assert.ok(copied.text.includes("O Khách từng đặt bàn"))
    assert.ok(!copied.text.includes("Khách quen"), "nhãn cũ không được còn")
    assert.ok(copied.text.includes("Tổng bàn/ Tổng khách: 3/13"), "tổng phải tự tính theo booking")
    return { requestUrl: copied.requestUrl, businessDateHeader: copied.businessDateHeader }
  })

  await step("TU-51 §4.3: ghép A5+A6 trên sơ đồ rồi xuất lại thì ra một dòng", async () => {
    // Tách / ghép chỉ được khi cụm không giữ cho ai, nên huỷ booking hai bàn trước.
    const rows = await page.evaluate(async (base) => {
      const response = await fetch(`${base}/api/v1/bookings`, { credentials: "include" })
      return (await response.json()).bookings
    }, apiUrl)
    const twoTable = rows.find((row) => row.guestName === "Khach hai ban" || row.displayName === "Khach hai ban")
    assert.ok(twoTable, "không tìm thấy booking hai bàn")
    assert.equal(await cancelBooking(page, twoTable.id, twoTable.version), 200)

    await page.reload({ waitUntil: "domcontentloaded" })
    await clearOverlays(page)

    // Ghép bàn qua đúng luồng Lễ tân dùng trên sơ đồ.
    await tableGlyph(page, "A5").click()
    const merge = layoutActions(page).getByRole("button", { name: "Ghép bàn", exact: true })
    await expect(merge).toBeVisible({ timeout: 15_000 })
    await merge.click()
    await tableGlyph(page, "A6").click()
    const region = mergeRegion(page)
    await expect(region).toBeVisible()
    const [mergeResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/tables/groups",
        { timeout: 20_000 },
      ),
      region.getByRole("button", { name: /Ghép \d+ bàn|Xác nhận ghép/ }).click(),
    ])
    assert.equal(mergeResponse.status(), 201, `merge returned ${mergeResponse.status()}`)
    await clearOverlays(page)
    await page.screenshot({ path: `${output}/02-so-do-sau-khi-ghep.png` })

    const booked = await createBooking(page, { guestName: "Khach cum ghep", partySize: 8, tableCodes: ["A5"] })
    assert.equal(booked.status, 201, `create on cluster failed: ${JSON.stringify(booked.error)}`)

    await page.reload({ waitUntil: "domcontentloaded" })
    await clearOverlays(page)
    const copied = await copyExportText(page)
    fs.writeFileSync(`${output}/clipboard-dang-ghep.txt`, copied.text)
    await page.screenshot({ path: `${output}/03-text-sau-khi-ghep.png` })

    assert.equal(copied.businessDateHeader, businessDate)
    assert.equal(copied.text.split("\n")[0], expectedTitle)
    assert.deepEqual(tableLabels(copied.text), ["A10", "A1", "A5+A6"])
    assert.ok(copied.text.includes("Tổng bàn/ Tổng khách: 3/13"), "cụm ghép không được đổi tổng bàn đặt")
    return { labels: tableLabels(copied.text) }
  })

  await step("không có lỗi JavaScript và trang không tràn ngang", async () => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }))
    assert.ok(
      metrics.scrollWidth <= metrics.clientWidth + 1,
      `page scrolls sideways (${metrics.scrollWidth} > ${metrics.clientWidth})`,
    )
    // 401 trên /auth/me là lần dò phiên trước khi đăng nhập, không phải lỗi của trang.
    const real = consoleErrors.filter(
      (line) => !/favicon|ERR_NETWORK_CHANGED/i.test(line) && !(/401/.test(line) && /auth\/me/.test(line)),
    )
    assert.deepEqual(real, [], `console errors: ${real.join(" | ")}`)
    return { ...metrics, consoleErrors: real.length }
  })

  await step("tablet 768px: nút Xuất text vẫn sao chép được", async () => {
    const tablet = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true })
    await tablet.grantPermissions(["clipboard-read", "clipboard-write"], { origin: webUrl })
    const tabletPage = await tablet.newPage()
    try {
      await login(tabletPage)
      await clearOverlays(tabletPage)
      const copied = await copyExportText(tabletPage)
      await tabletPage.screenshot({ path: `${output}/04-tablet-768.png` })
      assert.equal(copied.text.split("\n")[0], expectedTitle)
      assert.deepEqual(tableLabels(copied.text), ["A10", "A1", "A5+A6"])
      return { length: copied.text.length }
    } finally {
      await tablet.close()
    }
  })

  console.log(`\n----- clipboard (đang ghép) -----\n${fs.readFileSync(`${output}/clipboard-dang-ghep.txt`, "utf8")}`)
} finally {
  if (browser) await browser.close()
  try {
    fixture("cleanup")
    fixture("verify-clean")
  } catch (error) {
    console.error(`cleanup failed: ${error.message}`)
  }
  stopChildren()
}

fs.writeFileSync(`${output}/results.json`, JSON.stringify(results, null, 2))
const failed = results.filter((row) => row.result === "FAIL").length
const passed = results.filter((row) => row.result === "PASS").length
console.log(`TU-50 / TU-51 export: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
