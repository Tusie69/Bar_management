import { randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium, expect } from "@playwright/test"

const root = fileURLToPath(new URL("../../", import.meta.url))
const apiUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:3101"
const webUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174"
const databaseName = process.env.DB_NAME ?? "gam21_platform_e2e_test"
if (!/_test$/.test(databaseName)) throw new Error("Refusing browser E2E: DB_NAME must end in _test")
// Cổng nào cũng được trừ 3306: đó là cổng mặc định của MySQL đang dùng thật trên máy người phát triển.
if (
  !["gam21_platform_e2e_test", "gam21_platform_it_test"].includes(databaseName) ||
  Number(process.env.DB_PORT ?? "33306") === 3306
)
  throw new Error("HTTP E2E requires an approved test database, never on the default port 3306")
const pnpmCli = process.env.npm_execpath
if (!pnpmCli) throw new Error("pnpm CLI path is unavailable")
const fixedNow = "2026-11-03T12:00:00.000Z"
const tomorrow = "2026-11-04"

const username = `phase2b_${Date.now()}`
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  DB_PORT: process.env.DB_PORT ?? "33306",
  DB_NAME: databaseName,
  DB_USER: process.env.DB_USER ?? "gam21",
  DB_PASSWORD: process.env.DB_PASSWORD ?? "gam21_dev",
  ORGANIZATION_ID: "1",
  VENUE_ID: "1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  E2E_FIXED_NOW: fixedNow,
}
const secondUsername = `${username}_peer`
const credentialEnv = { ...common, E2E_USERNAME: username, E2E_SECOND_USERNAME: secondUsername, E2E_PASSWORD: password }
const children = []
let browser
let secondContext

function run(command, args, env = common) {
  const result = spawnSync(command, args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  if (result.status !== 0)
    throw new Error(`${command} failed: ${result.error?.message || result.stderr || result.stdout}`)
  return result.stdout.trim()
}

function start(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
  children.push(child)
  return child
}

const runPnpm = (args, env = common) => run(process.execPath, [pnpmCli, ...args], env)
const startPnpm = (args, env) => start(process.execPath, [pnpmCli, ...args], env)

async function waitFor(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function waitUntil(predicate, message, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(message)
}

function stopChildren() {
  for (const child of children.reverse()) {
    if (child.pid)
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  }
}

const table = (page, code) =>
  page.locator(`[aria-label^="Bàn ${code},"], [aria-label^="Bàn ${code}:"], [data-combined-codes~="${code}"]`).first()
const bookingForm = (page) =>
  page
    .getByRole("dialog", { name: /Tạo đặt bàn|Tạo đơn đặt bàn/ })
    .or(page.getByRole("form", { name: /Tạo đặt bàn|Tạo đơn đặt bàn/ }))
    .last()
/** 13/12 (aa5d6f0): form trên sơ đồ chọn giờ bằng dải 15 phút 19:00 → 01:00, thay cho con lăn 5 phút. */
const stripSlots = (form) =>
  form
    .getByRole("button", { name: /^Chọn \d{2}:\d{2}$/ })
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label").slice(5)))
const expectedSlots = Array.from({ length: 25 }, (_, i) => {
  const minute = 19 * 60 + i * 15
  return `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
})
const calendar = (page) => page.getByRole("button", { name: /Chọn ngày/ }).first()

async function chooseDate(page, date) {
  const [year, month, day] = date.split("-").map(Number)
  const label = `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`
  if ((await calendar(page).textContent()).includes(label)) return
  const loaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/tables" &&
      new URL(response.url()).searchParams.get("date") === date,
  )
  await Promise.all([
    loaded,
    (async () => {
      await calendar(page).click()
      // Lịch mở ở tháng theo đồng hồ máy, còn kịch bản đứng ở ngày cố định: lật tới đúng tháng.
      const target = page.locator(`[data-day="${month}/${day}/${year}"]`)
      await page.locator("[data-day]").first().waitFor()
      for (let n = 0; n < 15 && !(await target.count()); n++) {
        const shown = new Date(await page.locator("[data-day]").first().getAttribute("data-day"))
        await page
          .locator(new Date(year, month - 1, day) > shown ? ".rdp-button_next" : ".rdp-button_previous")
          .click()
      }
      await target.click()
    })(),
  ])
}

async function jsonRequest(context, method, path, body) {
  const me = await context.request.get(`${apiUrl}/api/v1/auth/me`)
  const { csrfToken } = await me.json()
  const response = await context.request.fetch(`${apiUrl}/api/v1${path}`, {
    method,
    headers: { Origin: webUrl, "X-CSRF-Token": csrfToken },
    ...(body ? { data: body } : {}),
  })
  if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`)
  return response.json()
}

/** Ô tìm nằm sau nút kính lúp nổi trên sơ đồ (05/12/2026). */
async function openSearch(page) {
  const search = page.getByRole("textbox", { name: "Tìm 3 số cuối SĐT", exact: true })
  if (!(await search.isVisible())) await page.getByRole("button", { name: /^Tìm khách theo 3 số cuối/ }).click()
  return search
}

async function openBookingFromSearch(page, suffix, guestName) {
  await (await openSearch(page)).fill(suffix)
  await page.getByTestId("reception-search-summary").waitFor()
  const detail = page
    .getByRole("dialog")
    .filter({ hasText: guestName })
    .or(page.getByLabel("Bảng điều phối").filter({ hasText: guestName }))
    .or(page.getByLabel("Chi tiết").filter({ hasText: guestName }))
    .last()
  if (await detail.isVisible().catch(() => false)) return detail
  const result = page.locator('[data-search-highlighted="true"]').first()
  await result.waitFor()
  await page.waitForFunction(
    (name) =>
      [...document.querySelectorAll('[data-search-highlighted="true"]')].some((node) =>
        node.getAttribute("aria-label")?.includes(name),
      ),
    guestName,
  )
  // Bảng kết quả nổi có thể che ô ở hàng trên cùng: mở ô được đánh dấu bằng bàn phím.
  await activateTable(result)
  await detail.waitFor()
  return detail
}

/** 13/12 (a6d8db8): bản xuất in số điện thoại đầy đủ, đúng một lần, ở đúng dòng của khách; không lộ trường mã hoá. */
function assertExportPhone(text, guestName, phoneNumber) {
  const lines = text.split("\n").filter((line) => line.includes(phoneNumber))
  if (lines.length !== 1 || !lines[0].includes(guestName) || text.split(phoneNumber).length !== 2)
    throw new Error(`Guest phone must appear once, on its own booking line: ${JSON.stringify(lines)}`)
  if (/phone|ciphertext|hmac/i.test(text)) throw new Error("Internal phone fields leaked in export")
}

async function activateTable(tableButton) {
  await tableButton.focus()
  await tableButton.press("Enter")
}

async function copyBookingExport(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: webUrl })
  await page.getByRole("button", { name: "Xuất text Zalo", exact: true }).click()
  await page.getByText("Đã sao chép danh sách bàn đặt", { exact: true }).waitFor()
  return page.evaluate(() => navigator.clipboard.readText())
}

try {
  runPnpm(["--filter", "@21gam/api", "exec", "tsx", "test/support/phase2b-e2e-fixture.ts", "setup"], credentialEnv)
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

  browser = await chromium.launch({
    headless: true,
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15_000)
  let floorReads = 0
  let validWaitlistReads = 0
  let invalidWaitlistReads = 0
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname !== "/api/v1/waitlist") return
    if (url.searchParams.get("date")) validWaitlistReads += 1
    else invalidWaitlistReads += 1
  })
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/v1/tables") floorReads += 1
  })

  await page.goto(webUrl, { waitUntil: "domcontentloaded" })
  await page.getByLabel("Tên đăng nhập").fill(username)
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await table(page, "A1").waitFor()
  await waitUntil(() => validWaitlistReads >= 1, "Waitlist did not load after businessDate became available")
  const waitlistReadsBeforePolling = validWaitlistReads
  await waitUntil(
    () => validWaitlistReads > waitlistReadsBeforePolling,
    "Waitlist did not continue polling after businessDate became available",
    18_000,
  )
  if (invalidWaitlistReads !== 0) throw new Error("Waitlist was requested with an empty businessDate")

  // Single-floor receptionist navigation: the floor is the only workspace.
  await chooseDate(page, tomorrow)
  const floorReadsBeforeMutations = floorReads
  // Không dùng dãy số dài trong tên: bản xuất che mọi chuỗi trông như số điện thoại.
  const guestName = `Khách E2E ${randomBytes(3).toString("hex").replace(/\d/g, "x")}`
  const phoneNumber = "0987654789"
  const phoneLast3 = "789"

  // The time strip offers every quarter hour of the business day, with keyboard access and overflow guards.
  await table(page, "A1").click()
  await page.getByRole("button", { name: "Đặt bàn", exact: true }).click()
  let form = bookingForm(page)
  await form.waitFor()
  if ((await form.locator('input[type="time"]').count()) !== 0) throw new Error("Native time picker is still present")
  expect(await stripSlots(form)).toEqual(expectedSlots)
  const timeStrip = form.getByRole("slider")
  await timeStrip.press("Home")
  await expect(timeStrip).toHaveAttribute("aria-valuetext", "19:00")
  await expect(form.getByRole("button", { name: "Lùi 15 phút", exact: true })).toBeDisabled()
  await timeStrip.press("ArrowRight")
  await expect(timeStrip).toHaveAttribute("aria-valuetext", "19:15")
  await timeStrip.press("End")
  await expect(timeStrip).toHaveAttribute("aria-valuetext", "01:00")
  await expect(form.getByRole("button", { name: "Tiến 15 phút", exact: true })).toBeDisabled()
  if (await form.evaluate((node) => node.scrollWidth > node.clientWidth + 1)) {
    throw new Error("Time picker caused form overflow")
  }
  for (const guarded of [table(page, "A10"), table(page, "A3")]) {
    if ((await guarded.getAttribute("aria-disabled")) !== "true" && !(await guarded.isDisabled())) {
      throw new Error("Spare/out-of-service table was selectable")
    }
  }
  await form
    .getByRole("button", { name: /^(Hủy|Quay lại|Đóng form)$/ })
    .first()
    .click()
  const leave = page.getByRole("alertdialog", { name: /Bỏ đơn đang nhập/ })
  if (await leave.isVisible().catch(() => false)) await leave.getByRole("button", { name: "Bỏ đơn" }).click()
  await form.waitFor({ state: "hidden" })

  // Create an assigned booking: fast reception search is a map highlight, not an unassigned-booking list.
  const createdPayload = await jsonRequest(page.context(), "POST", "/bookings/direct", {
    guestName,
    phoneNumber,
    partySize: 3,
    expectedAt: `${tomorrow}T19:30:00+07:00`,
    businessDate: tomorrow,
    sourceCode: "HOTLINE",
    classification: "RETURNING",
    guestType: "REGULAR",
    isBirthday: true,
    note: "Khách cần khu yên tĩnh",
    tableIds: [9501],
  })
  let booking = createdPayload.booking
  if (booking.guestType !== "REGULAR" || booking.isBirthday !== true) {
    throw new Error("NA-14 booking metadata was not persisted")
  }

  // Exact-three-digit search is scoped to the selected business date.
  let detailSheet = await openBookingFromSearch(page, phoneLast3, guestName)
  const highlighted = page.locator('[data-search-highlighted="true"]').first()
  await expect(highlighted).toHaveAttribute("aria-label", /đã từng đặt bàn.*sinh nhật|sinh nhật.*đã từng đặt bàn/i)
  await expect(highlighted.locator('[data-icon="fire"]')).toBeVisible()
  await expect(highlighted.locator('[data-icon="cake"]')).toBeVisible()
  if ((await page.locator("body").innerText()).includes(phoneNumber))
    throw new Error("Full phone leaked into receptionist UI")

  const maskedDetail = await jsonRequest(page.context(), "GET", `/bookings/${booking.id}`)
  if (/phoneNumber|ciphertext|hmac/i.test(JSON.stringify(maskedDetail))) {
    throw new Error("Sensitive phone fields leaked through booking detail")
  }
  await closeTopDialog(page)
  await detailSheet.waitFor({ state: "hidden" })

  // Guest-total/Zalo overlay preserves classification statistics without phone data.
  const returningExport = await copyBookingExport(page)
  expect(returningExport).toContain("Bàn khách từng đặt bàn O: 1")
  expect(returningExport).toContain("Bàn khách chưa từng đặt bàn N: 0")
  assertExportPhone(returningExport, guestName, phoneNumber)

  // The direct hold is projected on the same canonical map used by search.
  await table(page, "A1").waitFor()
  await page.waitForFunction(() =>
    document.querySelector('[aria-label^="Bàn A1,"]')?.getAttribute("aria-label")?.includes("Khách E2E"),
  )

  // Search/detail remain reachable from the single-floor controls; metadata writes stay on the authenticated contract.
  detailSheet = await openBookingFromSearch(page, phoneLast3, guestName)
  await expect(detailSheet.getByRole("heading", { name: "Bàn A1", exact: true })).toBeVisible()
  await closeTopDialog(page)
  booking = (await jsonRequest(page.context(), "GET", `/bookings/${booking.id}`)).booking
  booking = (
    await jsonRequest(page.context(), "PUT", `/bookings/${booking.id}`, {
      guestName,
      partySize: 5,
      expectedAt: booking.expectedAt,
      businessDate: booking.businessDate,
      sourceCode: booking.sourceCode,
      classification: "NEW",
      guestType: "NEW",
      isBirthday: true,
      version: booking.version,
    })
  ).booking
  if (booking.classification !== "NEW" || booking.guestType !== "NEW" || booking.isBirthday !== true) {
    throw new Error("Metadata-only edit lost classification or birthday")
  }
  // Historical raw notes are redacted on read and preserved when an unrelated API edit omits note.
  runPnpm(
    [
      "--filter",
      "@21gam/api",
      "exec",
      "tsx",
      "test/support/phase2b-e2e-fixture.ts",
      "inject-historical-note",
      guestName,
    ],
    credentialEnv,
  )
  const redacted = await jsonRequest(page.context(), "GET", `/bookings/${booking.id}`)
  if (JSON.stringify(redacted).includes("0987 654 321")) throw new Error("Historical phone leaked through booking note")
  booking = (
    await jsonRequest(page.context(), "PUT", `/bookings/${booking.id}`, {
      guestName,
      partySize: booking.partySize,
      expectedAt: booking.expectedAt,
      businessDate: booking.businessDate,
      sourceCode: booking.sourceCode,
      classification: booking.classification,
      guestType: booking.guestType,
      isBirthday: false,
      version: booking.version,
    })
  ).booking
  runPnpm(
    [
      "--filter",
      "@21gam/api",
      "exec",
      "tsx",
      "test/support/phase2b-e2e-fixture.ts",
      "verify-historical-note",
      guestName,
    ],
    credentialEnv,
  )

  // Migration 0061 (13/12): Lễ tân xem được số đầy đủ của booking, mỗi lần xem ghi đúng một dòng nhật ký.
  const me = await page.context().request.get(`${apiUrl}/api/v1/auth/me`)
  const auth = await me.json()
  const reveal = await page.context().request.post(`${apiUrl}/api/v1/bookings/${booking.id}/phone:reveal`, {
    headers: { Origin: webUrl, "X-CSRF-Token": auth.csrfToken },
    data: {},
  })
  if (reveal.status() !== 200) throw new Error(`Receptionist phone reveal returned ${reveal.status()}`)
  const revealed = (await reveal.json()).phoneNumber.replace(/\D/g, "")
  if (revealed.slice(-9) !== phoneNumber.slice(1)) throw new Error("Phone reveal returned another number")
  if (!/no-store/.test(reveal.headers()["cache-control"] ?? "")) throw new Error("Revealed phone must not be cached")
  runPnpm(
    ["--filter", "@21gam/api", "exec", "tsx", "test/support/phase2b-e2e-fixture.ts", "verify-phone-audit", phoneNumber],
    credentialEnv,
  )

  // Second context: mobile single-floor keeps date, slot reachability and export privacy.
  secondContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  })
  const secondPage = await secondContext.newPage()
  await secondPage.goto(webUrl, { waitUntil: "domcontentloaded" })
  await secondPage.getByLabel("Tên đăng nhập").fill(secondUsername)
  await secondPage.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await secondPage.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await table(secondPage, "A1").waitFor()
  await chooseDate(secondPage, tomorrow)
  await table(secondPage, "A2").tap()
  await secondPage.getByRole("button", { name: "Đặt bàn", exact: true }).click()
  const mobileForm = bookingForm(secondPage)
  await mobileForm.waitFor()
  if (await mobileForm.evaluate((node) => node.scrollWidth > node.clientWidth + 1)) {
    throw new Error("Mobile booking form has horizontal overflow")
  }
  expect(await stripSlots(mobileForm)).toEqual(expectedSlots)
  await mobileForm.getByRole("button", { name: "Chọn 01:00", exact: true }).evaluate((node) => node.click())
  await expect(mobileForm.getByRole("slider")).toHaveAttribute("aria-valuetext", "01:00")
  await mobileForm
    .getByRole("button", { name: /^(Hủy|Quay lại|Đóng form)$/ })
    .first()
    .click()
  const mobileLeave = secondPage.getByRole("alertdialog", { name: /Bỏ đơn đang nhập/ })
  if (await mobileLeave.isVisible().catch(() => false))
    await mobileLeave.getByRole("button", { name: "Bỏ đơn" }).click()
  await mobileForm.waitFor({ state: "hidden" })
  const secondText = await copyBookingExport(secondPage)
  expect(secondText).toContain("Bàn khách từng đặt bàn O: 0")
  expect(secondText).toContain("Bàn khách chưa từng đặt bàn N: 1")
  expect(secondText).toMatch(/^Tổng bàn\/ Tổng khách: 1\/5$/m)
  assertExportPhone(secondText, guestName, phoneNumber)
  await secondContext.close()
  secondContext = null

  // Reassign to two same-zone tables for the updated party size.
  await page.reload({ waitUntil: "networkidle" })
  await chooseDate(page, tomorrow)
  detailSheet = await openBookingFromSearch(page, phoneLast3, guestName)
  await detailSheet.getByRole("button", { name: "Đổi bàn", exact: true }).click()
  const availabilityMap = page.getByRole("group", { name: /^Sơ đồ khả dụng/ })
  await expect(availabilityMap).toBeVisible()
  const a1Btn = table(page, "A1")
  if ((await a1Btn.getAttribute("aria-pressed")) === "true") await activateTable(a1Btn)
  for (const code of ["A2", "A4"]) {
    const button = table(page, code)
    if ((await button.getAttribute("aria-pressed")) !== "true") await activateTable(button)
  }
  const [assignment] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/v1/bookings/${booking.id}/assign`,
    ),
    page.getByRole("button", { name: "Đổi bàn", exact: true }).click(),
  ])
  expect(assignment.status()).toBe(200)
  await expect(availabilityMap).toBeHidden()
  await page.waitForFunction(
    (name) =>
      ["A2", "A4"].every((code) => {
        const node = document.querySelector(`[aria-label^="Bàn ${code},"], [data-combined-codes~="${code}"]`)
        return (
          node?.getAttribute("data-search-highlighted") === "true" && node.getAttribute("aria-label")?.includes(name)
        )
      }),
    guestName,
  )
  detailSheet = await openBookingFromSearch(page, phoneLast3, guestName)
  await expect(detailSheet).toContainText(/Nhóm G\d+: A2 \+ A4/)
  await closeTopDialog(page)

  // Reload proves assignment persistence on the selected business date.
  await page.reload({ waitUntil: "networkidle" })
  await chooseDate(page, tomorrow)
  detailSheet = await openBookingFromSearch(page, phoneLast3, guestName)
  await expect(detailSheet).toContainText(/Nhóm G\d+: A2 \+ A4/)

  // Cancellation keeps the reason workflow and releases the Floor Projection.
  await detailSheet.getByRole("button", { name: "Hủy booking" }).click()
  const cancelDialog = page.getByRole("alertdialog", { name: /^Hủy booking/ })
  const reasons = cancelDialog.getByRole("radiogroup", { name: "Lý do hủy" })
  await expect(reasons.getByRole("radio")).toHaveCount(5)
  await reasons.getByRole("radio", { name: "Lý do khác", exact: true }).click()
  await expect(reasons.getByRole("radio", { name: "Lý do khác", exact: true })).toBeChecked()
  const cancelButton = cancelDialog.getByRole("button", { name: "Hủy booking", exact: true })
  await expect(cancelButton).toBeDisabled()
  const cancelNote = "Kiểm thử Phase 2B"
  const noteField = cancelDialog.getByRole("textbox", { name: "Ghi chú (bắt buộc)" })
  await expect(noteField).toBeVisible()
  await noteField.fill(cancelNote)
  const [cancelResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/v1/bookings/${booking.id}/cancel`,
    ),
    cancelButton.click(),
  ])
  expect(cancelResponse.status()).toBe(200)
  expect(cancelResponse.request().postDataJSON()).toMatchObject({ reasonNote: cancelNote })
  await cancelDialog.waitFor({ state: "hidden" })
  await waitUntil(() => floorReads > floorReadsBeforeMutations, "Floor State was not refetched after booking mutations")

  await page.reload({ waitUntil: "networkidle" })
  await chooseDate(page, tomorrow)
  const cancelled = await jsonRequest(page.context(), "GET", `/bookings/${booking.id}`)
  if (cancelled.booking.status !== "CANCELLED") throw new Error("Cancelled booking status was not persisted")
  await table(page, "A2").waitFor()
  const releasedFloor = await jsonRequest(page.context(), "GET", `/tables?date=${tomorrow}`)
  const releasedA2 = releasedFloor.tables.find((row) => row.id === 9502)
  if (releasedA2?.claim !== null || releasedA2?.displayState !== "EMPTY") {
    throw new Error("Cancelled booking still owns A2 in the server Floor Projection")
  }
  if (!/(trống|chưa đặt)/i.test((await table(page, "A2").getAttribute("aria-label")) ?? "")) {
    throw new Error("Cancelled booking did not release A2")
  }

  const cookies = await page.context().cookies(`${apiUrl}/api/v1`)
  const session = cookies.find((cookie) => cookie.name === "21gam_session")
  if (!session?.httpOnly) throw new Error("Session cookie is missing or not HttpOnly")
  await page.getByRole("button", { name: /^Menu/ }).click()
  // 12/12: Đăng xuất nằm trong màn con "Cài đặt" của sheet Tài khoản.
  await page
    .getByRole("dialog", { name: "Tài khoản", exact: true })
    .getByRole("button", { name: "Cài đặt", exact: true })
    .click()
  await page.getByRole("button", { name: "Đăng xuất", exact: true }).click()
  await page.getByText("Đăng nhập Lễ tân", { exact: true }).waitFor()

  console.log(
    JSON.stringify({
      login: "PASS",
      singleFloor: "PASS",
      search: "PASS",
      create: "PASS",
      detail: "PASS",
      assign: "PASS",
      reassign: "PASS",
      assignmentPersistence: "PASS",
      update: "PASS",
      classification: "PASS",
      exportStatistics: "PASS",
      twoBrowserSync: "PASS",
      cancel: "PASS",
      reload: "PASS",
      floorRefetch: "PASS",
      waitlistPolling: "PASS",
      logout: "PASS",
    }),
  )
} catch (error) {
  // Ảnh lúc lỗi của mọi trang còn mở, để biết kịch bản dừng ở màn nào.
  const open = browser?.contexts().flatMap((context) => context.pages()) ?? []
  fs.mkdirSync("e2e/.artifacts/phase2b", { recursive: true })
  for (const [index, page] of open.entries())
    await page.screenshot({ path: `e2e/.artifacts/phase2b/failure-${index}.png` }).catch(() => {})
  throw error
} finally {
  if (secondContext) await secondContext.close()
  if (browser) await browser.close()
  stopChildren()
  try {
    runPnpm(["--filter", "@21gam/api", "exec", "tsx", "test/support/phase2b-e2e-fixture.ts", "cleanup"], credentialEnv)
    const clean = runPnpm(
      ["--filter", "@21gam/api", "exec", "tsx", "test/support/phase2b-e2e-fixture.ts", "verify-clean"],
      credentialEnv,
    )
    console.log(clean)
  } catch (cleanupError) {
    console.error(cleanupError)
    process.exitCode = 1
  }
}

async function closeTopDialog(page) {
  const close = page.getByRole("dialog").last().getByRole("button", { name: "Đóng", exact: true })
  if (await close.count()) await close.first().click()
  else {
    const back = page.getByRole("button", { name: /Ca tối nay/ }).first()
    if (await back.count()) await back.click()
    else await page.keyboard.press("Escape")
  }
  // Đóng luôn ô tìm nổi để sơ đồ và thanh nút lại bấm được.
  const closeSearch = page.getByRole("button", { name: "Đóng ô tìm", exact: true })
  if (await closeSearch.isVisible()) await closeSearch.click()
}
