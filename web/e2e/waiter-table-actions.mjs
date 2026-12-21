import { randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { chromium, expect } from "@playwright/test"

const root = fileURLToPath(new URL("../../", import.meta.url))
const apiUrl = "http://127.0.0.1:3197"
const webUrl = "http://127.0.0.1:5197"
// Run against the disposable local browser database only. Setup and cleanup replace fixture rows.
const databaseName = "gam21_platform_e2e_test"
const databasePort = process.env.DB_PORT ?? "3306"
const pnpmCli = process.env.npm_execpath
if (!pnpmCli) throw new Error("pnpm CLI path is unavailable")
const fixedNow = "2026-11-11T13:00:00.000Z"
const businessDate = "2026-11-11"

const username = `tables_${Date.now()}`
const secondUsername = `${username}_peer`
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
const credentialEnv = {
  ...common,
  E2E_SECOND_ROLE: "WAITER",
  E2E_USERNAME: username,
  E2E_SECOND_USERNAME: secondUsername,
  E2E_PASSWORD: password,
}
const children = []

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
  child.stderr.pipe(process.stderr)
  child.stdout.resume()
  children.push(child)
}
function stopChildren() {
  for (const child of children.reverse()) {
    if (!child.pid || child.exitCode !== null) continue
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
    } else child.kill()
  }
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

const cell = (page, code) =>
  page.locator(`[aria-label^="Bàn ${code},"],[aria-label^="Bàn ${code}:"],[data-combined-codes~="${code}"]`).first()
const button = (page, name) => page.getByRole("button", { name, exact: true })
async function login(portal, user) {
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(12000)
  page.setDefaultNavigationTimeout(60000)
  page.on("pageerror", (error) => console.error(error.message))
  page.on("response", async (r) => {
    if (r.status() >= 400) console.error(r.status(), new URL(r.url()).pathname)
  })
  const response = await page.request.post(apiUrl + "/api/v1/auth/login", {
    headers: { Origin: webUrl },
    data: { username: user, password, portal },
  })
  expect(response.status()).toBe(200)
  return { page, csrf: (await response.json()).csrfToken }
}
async function drag(page, from, to, path, hint) {
  console.log("drag", from, to)
  const point = async (code) => {
    const target = cell(page, code)
    await target.waitFor()
    const box = await target.boundingBox()
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  const a = await point(from),
    b = await point(to)
  await page.mouse.move(...a)
  await page.mouse.down()
  await page.waitForTimeout(420)
  await page.mouse.move(...b, { steps: 12 })
  await page.waitForTimeout(150)

  if (hint) await expect(page.getByText(hint).first()).toBeVisible()
  await mutate(page, path, () => page.mouse.up())
}
async function mutate(page, path, act) {
  console.log(path)
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(path)),
    act(),
  ])
  if (!response.ok()) throw Error(path + " " + (await response.text()))
  await page.waitForTimeout(450)
}
try {
  fixture("setup")
  fixture("set-group-permission", "grant")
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

  browser = await chromium.launch({ headless: true, executablePath: process.env.PW_CHROMIUM_PATH })
  const { page: r, csrf } = await login("receptionist", username)
  const { page: w } = await login("waiter", secondUsername)
  const post = async (path, body) => {
    const res = await r.request.post(apiUrl + "/api/v1" + path, {
      headers: { Origin: webUrl, "X-CSRF-Token": csrf, "Idempotency-Key": randomBytes(16).toString("hex") },
      data: { businessDate, partySize: 2, ...body },
    })
    if (!res.ok()) throw Error(await res.text())
    return res.json()
  }
  const first = await post("/bookings/walk-ins", { guestName: "TestOne", tableIds: [9501] })
  await post("/bookings/walk-ins", { guestName: "TestTwo", tableIds: [9502] })
  const { booking } = await post("/bookings/direct", {
    guestName: "PrivateGuest",
    tableIds: [9505],
    sourceCode: "HOTLINE",
    expectedAt: businessDate + "T21:30:00+07:00",
  })
  const reads = []
  w.on("request", (req) => {
    if (req.method() === "GET") reads.push(new URL(req.url()).pathname)
  })
  try {
    await Promise.all([r.goto(webUrl + "/letan"), w.goto(webUrl + "/phucvu")])
    await expect(cell(r, "A1")).toHaveAttribute("aria-label", /TestOne/, { timeout: 15000 })
    // Lễ tân chuyển đoàn đi trong khi Phục vụ đang chọn bàn ghép.
    await cell(w, "A1").click()
    await button(w.getByRole("dialog"), "Ghép bàn").click()
    await expect(w.getByRole("dialog")).toHaveCount(0)
    await cell(w, "A5").tap()
    await expect(button(w, "Ghép 2 bàn")).toBeEnabled()
    await drag(r, "A1", "A6", "/move")
    await expect(w.getByText(/Bàn vừa thay đổi/)).toBeVisible()
    await expect(button(w, "Ghép 2 bàn")).toBeDisabled()
    await button(w, "Hủy").click()
    await mutate(r, "/undo", () => button(r, "Hoàn tác").first().click())
    await expect(cell(w, "A1")).toHaveAttribute("aria-label", /2 khách/)
    await drag(w, "A1", "A5", "/move")
    await expect(cell(r, "A5")).toHaveAttribute("aria-label", /TestOne/)
    await mutate(w, "/undo", () => button(w, "Hoàn tác").first().click())
    await mutate(w, "/redo", () => button(w, "Làm lại").first().click())
    await drag(w, "A5", "A2", "/swap-seated")
    await expect(cell(r, "A2")).toHaveAttribute("aria-label", /TestOne/)
    await cell(w, "A2").click()
    await w.getByRole("dialog").getByRole("button", { name: "Ghép bàn", exact: true }).click()
    await expect(w.getByRole("dialog")).toHaveCount(0)
    await cell(w, "A4").tap()
    await expect(w.getByText("A4 có lịch đặt 21:30. Vẫn chuyển được.")).toBeVisible()
    await button(w, "Hủy").click()
    await w.waitForTimeout(450)
    await drag(w, "A2", "A4", "/move", /đặt 21:30/)
    const service = async () => (await w.request.get(apiUrl + "/api/v1/tables/service?date=" + businessDate)).json()
    const booked = (await service()).tables.find((t) => t.tableId === 9505)
    expect(booked.claim.visitId).toBe(first.visitId)
    expect(booked.nextBookingAt).toBeNull()
    const kept = await (await r.request.get(apiUrl + "/api/v1/bookings/" + booking.id)).json()
    expect(kept.booking).toMatchObject({ tableCodes: ["A4"], expectedAt: booking.expectedAt })
    await drag(w, "A1", "A5", "/merge")
    await cell(w, "A5").click()
    await button(w, "Tách bàn").click()
    await w.locator("#keep-9501").click()
    await mutate(w, "/split", () => w.getByRole("dialog").last().getByRole("button", { name: /Tách/ }).click())
    await expect(w.getByRole("dialog")).toHaveCount(0)
    await drag(w, "A1", "A2", "/tables/groups")
    await expect(w.getByText("G01").first()).toBeVisible()
    await cell(w, "A1").dblclick()
    await cell(w, "A2").tap()
    await mutate(w, "/members/remove", () => button(w, "Tách cụm").click())
    await expect(w.getByText("G01")).toHaveCount(0)
    await drag(w, "A1", "A2", "/tables/groups")
    await cell(w, "A5").click()
    await button(w, "Đổi bàn").click()
    await expect(w.getByRole("dialog")).toHaveCount(0)
    await w.waitForTimeout(500)
    await cell(w, "A6").tap()
    await expect(button(w, "Đổi bàn")).toBeEnabled()
    await mutate(w, "/move", () => button(w, "Đổi bàn").click())
    await expect(cell(r, "A6")).toHaveAttribute("aria-label", /TestTwo/)
    expect(reads).not.toContain("/api/v1/tables")
    const body = JSON.stringify(await service())
    for (const key of [
      "guestName",
      "displayName",
      "phone",
      "phoneLast3",
      "honorific",
      "iconKeys",
      "contactName",
      "customerName",
      "note",
      "notes",
      "activeVisit",
      "reservationId",
      "waitlistEntryId",
      "holdId",
      "lateConfirmedAt",
      "canCall",
      "reservedExpectedAt",
      "referrers",
    ])
      expect(body).not.toContain('"' + key + '":')
    expect(body).not.toMatch(/TestOne|TestTwo|PrivateGuest/)
    console.log("waiter OK")
    await drag(r, "A6", "A5", "/move")
    await expect(cell(w, "A5")).toHaveAttribute("aria-label", /2 khách/)
    await r.setViewportSize({ width: 1280, height: 800 })
    await r.waitForTimeout(600)
    await drag(r, "A5", "A6", "/move")
    await mutate(r, "/undo", () => button(r, "Hoàn tác").first().click())
    await mutate(r, "/redo", () => button(r, "Làm lại").first().click())
    await post("/bookings/direct", {
      guestName: "ReceptionGuest",
      tableIds: [9513],
      sourceCode: "HOTLINE",
      expectedAt: businessDate + "T22:00:00+07:00",
    })
    await expect(cell(r, "A5")).toHaveAttribute("aria-label", /ReceptionGuest/)
    await drag(r, "A6", "A5", "/swap-seated")
    await expect(cell(r, "A6")).toHaveAttribute("aria-label", /ReceptionGuest/)
    await cell(r, "A6").dblclick()
    await expect(r.getByText(/Đã check-in ReceptionGuest/).first()).toBeVisible()
    await cell(r, "A6").dblclick()
    await expect(r.getByText(/Đã hủy check-in ReceptionGuest/).first()).toBeVisible()
    await r.waitForTimeout(400)
    const tile = await cell(r, "A1").boundingBox()
    await r.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2)
    await r.mouse.down()
    await r.waitForTimeout(400)
    await r.mouse.move(tile.x + tile.width / 2 + 12, tile.y + tile.height / 2, { steps: 3 })
    const trash = r.locator("[data-cancel-zone]:visible").first()
    await expect(trash).toBeVisible()
    const z = await trash.boundingBox()
    await r.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 12 })
    await mutate(r, "/members/remove", () => r.mouse.up())
    console.log("trash OK")
    // A4 có cả khách đang ngồi và lịch đặt. Ghép, tách riêng cho lịch đặt.
    const focusBooking = async () => {
      await cell(r, "A4").click()
      const detail = r.getByRole("dialog", { name: /Chi tiết/ })
      await detail.getByRole("button", { name: /bấm để xem phiên này/ }).click()
      await expect(detail).toContainText("PrivateGuest")
      return detail
    }
    await button(await focusBooking(), "Ghép bàn").click()
    await cell(r, "A1").click()
    await mutate(r, "/bookings/" + booking.id + "/merge", () => button(r, "Ghép 2 bàn").click())
    const readBooking = async () =>
      (await (await r.request.get(apiUrl + "/api/v1/bookings/" + booking.id)).json()).booking
    expect((await readBooking()).tableCodes.sort()).toEqual(["A1", "A4"])
    await button(await focusBooking(), "Tách bàn").click()
    await r.locator("#keep-9501").click()
    await mutate(r, "/split", () => button(r, "Tách và nhả A1").click())
    expect((await readBooking()).tableCodes).toEqual(["A4"])
    expect((await service()).tables.find((t) => t.tableId === 9505).claim.visitId).toBe(first.visitId)
    await r.keyboard.press("Escape")
    await drag(r, "A1", "A2", "/tables/groups")
    await r.clock.install({ time: new Date(fixedNow) })
    const date = r.getByRole("button", { name: /Chọn ngày/ }).first()
    await date.click()
    await r.locator('[data-day="11/12/2026"]').first().click()
    await expect(cell(r, "A5")).toHaveAttribute("aria-label", /Trống/)
    await r.waitForTimeout(900)
    await cell(r, "A1").dblclick()
    await cell(r, "A2").click()
    await mutate(r, "/tables/groups", () => button(r, "Ghép 2 bàn").click())
    await expect(w.getByText("G01").first()).toBeVisible()
    console.log("reception OK")
  } catch (error) {
    for (const p of [r, w]) console.error(p.url(), (await p.locator("body").innerText()).slice(-550))
    throw error
  }
} finally {
  await browser?.close()
  stopChildren()
  fixture("cleanup")
}
