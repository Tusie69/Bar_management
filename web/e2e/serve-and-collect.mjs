/**
 * Phục vụ và Thu ngân trên hai máy, API và MySQL thật: gọi món, báo tính tiền, thu tiền, thu chung.
 *
 * - Chạm đúp bàn → Gọi món → thêm → Gửi: 3 chạm, và đơn chỉ xuống quầy sau 5 giây.
 * - Mất trả lời lúc gửi đơn rồi gửi lại vẫn là một đơn; mất trả lời lúc thu vẫn là một khoản.
 * - Báo tính tiền hiện ngay ở máy Thu ngân. Chạm bàn → Vừa đủ → giữ nút: 3 chạm là thu xong.
 * - Giữ một bàn rồi quẹt sang bàn kia, thu chung một lần.
 * - Máy Thu ngân và máy Phục vụ không nhận tên khách.
 *
 * Môi trường: DB_* trỏ tới database `gam21_platform_it_test` hoặc `gam21_platform_module4_test` trên 127.0.0.1, cổng khác 3306. Kịch bản XOÁ SẠCH database đó.
 * Chạy: E2E_FIXTURE_VENUE_ID=1|11|12 pnpm -C web exec node e2e/serve-and-collect.mjs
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
const venueId = Number(process.env.E2E_FIXTURE_VENUE_ID ?? 11)
/** `couple`: hai bàn ghép một đoàn. `pair`: hai đoàn thu chung. `solo`: ô nhỏ hoặc xa. */
const VENUES = {
  1: { prefix: "v1", couple: ["A1", "A2"], pair: ["A4", "A5"], solo: "BAR05" },
  11: { prefix: "mid9", couple: ["V4", "V5"], pair: ["D1", "D2"], solo: "BAR03" },
  12: { prefix: "v12", couple: ["S1", "S2"], pair: ["N1", "N2"], solo: "VIP" },
}
const venue = VENUES[venueId]
const apiUrl = `http://127.0.0.1:${3300 + venueId}`
const webUrl = `http://127.0.0.1:${5300 + venueId}`
const output = path.join(
  process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/serve-and-collect"),
  String(venueId),
)
fs.mkdirSync(output, { recursive: true })
if (
  !["gam21_platform_it_test", "gam21_platform_module4_test"].includes(process.env.DB_NAME) ||
  Number(process.env.DB_PORT ?? 3306) === 3306
)
  throw new Error("Refusing browser E2E outside the throwaway test databases on its own port")

const today = "2026-11-03"
const fixedNow = `${today}T14:00:00.000Z`
const secretGuest = "Khach Bi Mat"
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  E2E_FIXED_NOW: fixedNow,
  E2E_PASSWORD: password,
  E2E_PAYMENT_FEATURES: "quickCollect,groupCollect",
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
const saved = (command) => JSON.parse(fixture(command).split(`${command}=`)[1].split("\n")[0])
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

/** Ô bàn theo mã; ghế bar có nhãn riêng. */
const cell = (page, code) =>
  code.startsWith("BAR")
    ? page.getByRole("button", { name: new RegExp(`^Ghế Bar ${Number(code.slice(3))}\\b`) }).first()
    : page.locator(`[aria-label^="Bàn ${code},"],[aria-label^="Bàn ${code}:"],[data-combined-codes~="${code}"]`).first()
const center = async (locator) => {
  const box = await locator.boundingBox()
  assert(box, "phần tử không có trên màn hình")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

let browser
try {
  fixture("setup")
  start([tsx, "src/server.ts"], apiDir, {
    ...common,
    ORGANIZATION_ID: String(venueId),
    VENUE_ID: String(venueId),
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
    {
      ...webEnv,
      VITE_API_MODE: "http",
      VITE_API_BASE_URL: apiUrl,
      VITE_VENUE_ID: String(venueId),
      VITE_E2E_FIXED_NOW: fixedNow,
    },
  )
  await Promise.all([waitFor(`${apiUrl}/api/v1/health`), waitFor(webUrl)])
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined })

  const pageErrors = []
  const leaks = []
  const pages = []
  async function device(portal, role) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "vi-VN",
      timezoneId: "Asia/Ho_Chi_Minh",
    })
    const login = await context.request.post(`${apiUrl}/api/v1/auth/login`, {
      headers: { Origin: webUrl },
      data: { username: `${venue.prefix}_${role}`, password, portal },
    })
    assert(login.ok(), `${role} login: ${login.status()} ${await login.text()}`)
    const { csrfToken } = await login.json()
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000)
    page.on("pageerror", (error) => pageErrors.push(`${role}: ${error.message}`))
    if (role !== "reception")
      page.on("response", async (response) => {
        if (!response.url().includes("/api/v1/") || response.url().includes("stream")) return
        const text = await response.text().catch(() => "")
        if (text.includes(secretGuest)) leaks.push(`${role} ${new URL(response.url()).pathname}`)
      })
    pages.push(page)
    let taps = 0
    const cdp = await context.newCDPSession(page)
    const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points })
    return {
      page,
      post: async (url, data) => {
        const response = await context.request.post(`${apiUrl}/api/v1${url}`, {
          headers: { Origin: webUrl, "X-CSRF-Token": csrfToken, "Idempotency-Key": crypto.randomUUID() },
          data,
        })
        assert(response.ok(), `POST ${url}: ${response.status()} ${await response.text()}`)
        return response.json()
      },
      /** Đếm số thao tác tay kể từ lần gọi trước. */
      taps: () => {
        const count = taps
        taps = 0
        return count
      },
      tap: async (locator) => {
        await locator.waitFor()
        await locator.scrollIntoViewIfNeeded()
        taps += 1
        await locator.tap()
      },
      doubleTap: async (locator) => {
        await locator.waitFor()
        taps += 1
        const { x, y } = await center(locator)
        for (let i = 0; i < 2; i += 1) {
          await page.touchscreen.tap(x, y)
          if (i === 0) await page.waitForTimeout(70)
        }
      },
      /** Giữ `ms` rồi, nếu có `to`, kéo ngón tay tới đó mới nhả. */
      hold: async (locator, ms, to) => {
        await locator.scrollIntoViewIfNeeded()
        const from = await center(locator)
        const target = to && (await center(to))
        taps += 1
        await touch("touchStart", [from])
        await page.waitForTimeout(ms)
        for (let step = 1; target && step <= 8; step += 1) {
          const at = (axis) => from[axis] + ((target[axis] - from[axis]) * step) / 8
          await touch("touchMove", [{ x: at("x"), y: at("y") }])
          await page.waitForTimeout(25)
        }
        await touch("touchEnd", [])
      },
    }
  }

  try {
    const [reception, waiter, cashier] = await Promise.all([
      device("receptionist", "reception"),
      device("waiter", "waiter"),
      device("cashier", "cashier"),
    ])
    const { tables } = await (await reception.page.context().request.get(`${apiUrl}/api/v1/tables/catalog`)).json()
    const seat = async (...codes) => {
      const tableIds = codes.map((code) => tables.find((row) => row.code === code)?.id)
      assert(tableIds.every(Boolean), `quán ${venueId} thiếu bàn ${codes}`)
      return (
        await reception.post("/bookings/walk-ins", {
          partySize: 1,
          guestName: secretGuest,
          businessDate: today,
          tableIds,
        })
      ).visitId
    }
    const couple = await seat(...venue.couple)
    const pair = [await seat(venue.pair[0]), await seat(venue.pair[1])]
    const solo = await seat(venue.solo)
    const money = (sum) => `${sum.toLocaleString("vi-VN").replaceAll(",", ".")}đ`
    const DRINK = 200_000 // 185.000 + VAT 8% = 199.800, làm tròn lên nghìn

    await Promise.all([
      waiter.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" }),
      cashier.page.goto(`${webUrl}/payment`, { waitUntil: "load" }),
    ])
    const ordersOf = (visitId) => saved("snapshot").filter((row) => row.visitId === visitId)
    const order = async (code) => {
      await waiter.page.waitForURL(/\/phucvu$/)
      waiter.taps()
      await waiter.doubleTap(cell(waiter.page, code))
      await waiter.page.waitForURL(/\/goi-mon$/)
      await waiter.tap(waiter.page.getByRole("button", { name: /^Gọi thêm một (phần )?Cocktail thử/ }).first())
      await waiter.tap(waiter.page.getByRole("button", { name: /^Gửi · / }))
      await waiter.page.waitForURL(/\/phucvu$/)
      return waiter.taps()
    }

    // 1. Gọi món: 3 chạm, có Hoàn tác, đơn đi sau 5 giây.
    assert.equal(await order(venue.couple[0]), 3)
    await waiter.page.waitForTimeout(1_500)
    assert.equal(ordersOf(couple).length, 0, "đơn không được đi trước 5 giây")
    await waiter.page.screenshot({ path: `${output}/1-hoan-tac.png` })
    await expect.poll(() => ordersOf(couple).length, { intervals: [2_000] }).toBe(1)
    console.log(`PASS ${venueId}: gọi một món rồi về sơ đồ, 3 chạm, có 5 giây Hoàn tác`)

    // 2. Mất trả lời lúc gửi: máy chủ đã ghi, máy Phục vụ chưa biết. Gửi lại vẫn một đơn.
    let lost = 0
    await waiter.page.route("**/api/v1/waiter/orders", async (route) => {
      if (lost > 0) return route.fallback()
      lost += 1
      await route.fetch()
      await route.abort("connectionreset")
    })
    await order(venue.solo)
    await expect.poll(() => lost, { timeout: 12_000 }).toBe(1)
    const resend = waiter.page.getByRole("button", { name: /^Gửi lại/ }).first()
    if (await resend.isVisible({ timeout: 3_000 }).catch(() => false)) await resend.tap()
    await expect(waiter.page.getByText(/^Đã lên đơn cho /).first()).toBeVisible({ timeout: 40_000 })
    assert.equal(ordersOf(solo).length, 1)
    console.log(`PASS ${venueId}: mất trả lời lúc gửi đơn, gửi lại vẫn một đơn`)
    for (const code of venue.pair) await order(code)
    await expect.poll(() => pair.map((id) => ordersOf(id).length).join(), { intervals: [2_000] }).toBe("1,1")

    // 3. Báo tính tiền, Thu ngân thấy ngay, không phải tải lại trang.
    waiter.taps()
    await waiter.tap(cell(waiter.page, venue.couple[0]))
    await waiter.tap(waiter.page.getByRole("button", { name: "Báo tính tiền", exact: true }))
    const askTaps = waiter.taps()
    await expect(cashier.page.locator(".pay-sess-ask")).toContainText("báo tính tiền")
    await cashier.page.screenshot({ path: `${output}/2-thu-ngan-thay-bao.png`, fullPage: true })
    // Ô vừa báo nhấp nháy; máy bật "giảm chuyển động" thì đứng yên, chỉ còn màu.
    const blink = cashier.page.locator('[data-testid="flash-highlight"] rect').first()
    const motion = () =>
      blink.evaluate((el) => {
        const { animationName, animationDuration, animationIterationCount } = getComputedStyle(el)
        return { animationName, seconds: parseFloat(animationDuration), times: animationIterationCount }
      })
    const moving = await motion()
    assert(
      moving.animationName !== "none" && moving.seconds > 0.1,
      `ô vừa báo phải nhấp nháy: ${JSON.stringify(moving)}`,
    )
    await cashier.page.emulateMedia({ reducedMotion: "reduce" })
    const reduced = await motion()
    assert(reduced.seconds < 0.001 && reduced.times === "1", `giảm chuyển động: ${JSON.stringify(reduced)}`)
    await cashier.page.emulateMedia({ reducedMotion: null })
    console.log(`PASS ${venueId}: báo tính tiền ${askTaps} chạm, Thu ngân thấy ngay`)

    // 4. Thu một bàn: chạm bàn, Vừa đủ, giữ nút.
    const collect = async (code) => {
      await cashier.page.waitForURL(/\/payment$/)
      cashier.taps()
      await cashier.tap(cell(cashier.page, code))
      await cashier.page.waitForURL(/\/payment\/\d+/)
      await cashier.tap(cashier.page.getByRole("button", { name: "Vừa đủ", exact: true }))
      await cashier.hold(cashier.page.locator(".qc-hold"), 1_100)
    }
    await collect(venue.couple[0])
    await cashier.page.waitForURL(/\/payment$/)
    await expect(cashier.page.getByText(new RegExp(`^Đã thu ${money(DRINK)}`)).first()).toBeVisible()
    assert.equal(cashier.taps(), 3)
    const paymentsOf = (visitId) => saved("payments").filter((row) => row.visitId === visitId)
    const paid = { status: "PAID", totalVnd: DRINK, method: "CASH", paymentStatus: "CAPTURED", paidVnd: DRINK }
    assert.deepEqual(paymentsOf(couple), [{ visitId: couple, ...paid }])
    console.log(`PASS ${venueId}: thu tiền mặt vừa đủ, 3 chạm, một hóa đơn, một khoản`)

    // 5. Mất trả lời lúc thu, trên ô nhỏ nhất: vẫn một khoản.
    let cut = false
    let answerLost = false
    await cashier.page.route("**/api/v1/bills/*/payments", async (route) => {
      if (cut) return route.fallback()
      cut = true
      await route.fetch()
      await route.abort("connectionreset")
      answerLost = true
    })
    await collect(venue.solo)
    await expect.poll(() => answerLost).toBe(true)
    // Chỉ xét trong trang: thông báo "Đã thu" của lượt trước có thể còn hiện.
    await expect(cashier.page.locator(".pay-root")).toContainText(/Đã thu/)
    assert.deepEqual(paymentsOf(solo), [{ visitId: solo, ...paid }])
    console.log(`PASS ${venueId}: mất trả lời lúc thu, vẫn một khoản`)

    // 6. Thu chung: giữ bàn này, quẹt sang bàn kia.
    await cashier.page.goto(`${webUrl}/payment`, { waitUntil: "load" })
    const [first, second] = venue.pair.map((code) => cell(cashier.page, code))
    await first.waitFor()
    await first.scrollIntoViewIfNeeded()
    const still = cell(cashier.page, venue.couple[0]) // không được chọn, nên ô chỉ dời khi cả sơ đồ dời
    const before = await still.boundingBox()
    cashier.taps()
    await cashier.hold(first, 450, second)
    const bar = cashier.page.getByRole("region", { name: "Đang chọn bàn để thu chung" })
    await expect(bar).toContainText(`2 bàn · ${money(2 * DRINK)}`)
    assert.deepEqual(await still.boundingBox(), before, "sơ đồ phải đứng yên khi đang chọn")
    await cashier.page.screenshot({ path: `${output}/3-chon-thu-chung.png` })
    // Chrome bỏ cú chạm đến quá sát (dưới 0,1 giây) sau một cú quẹt; tay người không nhanh tới vậy.
    await cashier.page.waitForTimeout(500)
    await cashier.tap(bar.getByRole("button", { name: "Thu chung", exact: true }))
    await cashier.tap(cashier.page.getByRole("button", { name: "Vừa đủ", exact: true }))
    await cashier.page.screenshot({ path: `${output}/4-thu-chung.png` })
    await cashier.hold(cashier.page.locator(".qc-hold"), 1_100)
    await expect(cashier.page.getByText(new RegExp(`^Đã thu ${money(2 * DRINK)}`)).first()).toBeVisible()
    assert.equal(cashier.taps(), 4)
    for (const id of pair) assert.deepEqual(paymentsOf(id), [{ visitId: id, ...paid }])
    await cashier.page.getByRole("button", { name: "Xem biên nhận" }).last().tap()
    await expect(cashier.page.getByRole("heading", { name: "Đã thu chung 2 bill" })).toBeVisible()
    console.log(`PASS ${venueId}: giữ rồi quẹt, thu chung hai bàn, 4 chạm`)

    assert.deepEqual(leaks, [], "tên khách lọt sang máy Phục vụ hoặc Thu ngân")
    assert.deepEqual(pageErrors, [], "lỗi trên trang")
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
