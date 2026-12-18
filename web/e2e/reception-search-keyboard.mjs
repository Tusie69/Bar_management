// Kính lúp trên sơ đồ Lễ tân: bàn phím ảo mở/đóng không được làm sơ đồ co giãn, và tìm thấy khách thì
// bàn của khách nhấp nháy như lúc vừa đặt bàn (chạy mock).
// Dùng: node web/e2e/reception-search-keyboard.mjs
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"
import { createServer } from "vite"

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
process.env.VITE_API_MODE = "mock"
process.env.VITE_API_BASE_URL = ""
const port = Number(process.env.PW_PORT || 5183)
const server = await createServer({
  root: webRoot,
  configFile: path.join(webRoot, "vite.config.ts"),
  server: { port, host: "127.0.0.1", strictPort: true, open: false },
})
await server.listen()

const chrome = process.env.PW_CHROMIUM_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
const browser = await chromium.launch(fs.existsSync(chrome) ? { executablePath: chrome } : {})

const W = 390
const H = 844
// Bàn phím trượt lên/xuống theo nhiều nấc, như máy thật báo về.
const OPENING = [800, 700, 600, 520, 500]
const CLOSING = [560, 680, 800, H]

/** Android: trang tự co (interactive-widget=resizes-content). iPhone: chỉ visualViewport co và dời. */
const keyboards = {
  android: (page, height) => page.setViewportSize({ width: W, height }),
  iphone: (page, height) =>
    page.evaluate(
      ([height, offsetTop]) => {
        Object.defineProperty(window.visualViewport, "height", { configurable: true, get: () => height })
        Object.defineProperty(window.visualViewport, "offsetTop", { configurable: true, get: () => offsetTop })
        window.visualViewport.dispatchEvent(new Event("resize"))
        window.visualViewport.dispatchEvent(new Event("scroll"))
      },
      [height, height < 600 ? 40 : 0],
    ),
}

const planSize = (page) =>
  page.evaluate(() => {
    const box = (id) => document.querySelector(`[role="button"][aria-label^="Bàn ${id}"]`).getBoundingClientRect()
    const a = box("C4")
    const b = box("B7")
    return [a.width, a.height, b.x - a.x, b.y - a.y].map((n) => Math.round(n * 10) / 10).join(" × ")
  })

const failures = []
const check = (ok, message) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${message}`)
  if (!ok) failures.push(message)
}

try {
  for (const [name, setKeyboard] of Object.entries(keyboards)) {
    const context = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: true })
    await context.addInitScript(() =>
      localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1, theme: "light" })),
    )
    const page = await context.newPage()
    const errors = []
    page.on("pageerror", (e) => errors.push(e.message))
    await page.goto(`http://127.0.0.1:${port}/floor`, { waitUntil: "networkidle" })
    const openButton = page.getByRole("button", { name: /^Tìm khách theo 3 số cuối/ })
    await openButton.waitFor()
    await page.waitForTimeout(500)

    const slide = async (steps) => {
      const seen = []
      for (const height of steps) {
        await setKeyboard(page, height)
        await page.waitForTimeout(60)
        seen.push(await planSize(page))
      }
      return seen
    }

    const before = await planSize(page)
    await openButton.click()
    const opening = await slide(OPENING)
    check(new Set([before, ...opening]).size === 1, `${name}: mở bàn phím, sơ đồ giữ nguyên (${[before, ...opening].join(" | ")})`)

    // Thông báo khách trễ 15 phút (mock luôn có một khách trễ) không được đè lên ô tìm.
    const toast = await page.locator(".gm-toast-banner").boundingBox()
    const field = await page.getByLabel("Tìm 3 số cuối SĐT").boundingBox()
    check(toast && field && field.y >= toast.y + toast.height, `${name}: thông báo khách trễ không che ô tìm`)

    // Lấy 3 số cuối của một khách có bàn qua chế độ tìm theo tên.
    await page.getByRole("button", { name: "Chuyển sang tìm theo tên" }).click({ timeout: 3000 })
    await page.getByLabel("Tìm theo tên khách").fill("a")
    const hit = page.getByRole("button", { name: /\*\*\*\d{3} · \d+ bàn/ }).first()
    await hit.waitFor()
    const last3 = (await hit.textContent()).match(/\*\*\*(\d{3})/)[1]
    const flash = page.getByTestId("flash-highlight")
    check(await page.getByLabel("Tìm theo tên khách").evaluate((el) => el === document.activeElement), `${name}: đang gõ tên thì không tự đóng bàn phím`)
    await page.getByLabel("Tìm theo tên khách").press("Enter")
    check(await page.getByLabel("Tìm theo tên khách").evaluate((el) => el !== document.activeElement), `${name}: Enter đóng bàn phím`)
    check((await flash.count()) === 1, `${name}: Enter thì bàn nhấp nháy lại`)
    await page.getByRole("button", { name: "Chuyển sang tìm theo SĐT" }).click({ timeout: 3000 })
    await page.waitForTimeout(2300)
    check((await flash.count()) === 0, `${name}: hết 2 giây thì thôi nhấp nháy`)

    const input = page.getByLabel("Tìm 3 số cuối SĐT")
    await input.fill(last3)
    const flashed = await flash.waitFor({ timeout: 1500 }).then(
      () => true,
      () => false,
    )
    check(flashed, `${name}: tìm ***${last3} thấy khách thì bàn nhấp nháy`)
    if (flashed) {
      const ids = (sel, attr) => page.evaluate(([s, a]) => [...document.querySelectorAll(s)].map((e) => e.getAttribute(a)).sort().join(), [sel, attr])
      const blinking = await page.locator('[data-testid="flash-highlight"] .gm-move-blink').count()
      const marked = await page.locator("[data-search-highlighted]").count()
      check(blinking > 0 && blinking === marked, `${name}: đúng các bàn được đánh dấu nhấp nháy (${blinking}/${marked}; ${await ids('[data-testid="flash-highlight"] rect', "data-table-id")})`)
    }
    check(await input.evaluate((el) => el !== document.activeElement), `${name}: đủ 3 số và thấy bàn thì đóng bàn phím`)

    await input.focus()
    await page.waitForTimeout(2500)
    check(await input.evaluate((el) => el === document.activeElement), `${name}: chạm lại ô tìm để sửa số thì bàn phím không bị đóng`)
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, `search-${name}.png`) })

    await page.getByRole("button", { name: "Đóng ô tìm" }).click({ timeout: 3000 })
    const closing = await slide(CLOSING)
    check(new Set([before, ...closing]).size === 1, `${name}: đóng ô tìm, sơ đồ giữ nguyên (${closing.join(" | ")})`)

    // Khoá chỉ dành cho bàn phím: hết tìm thì sơ đồ lại khớp theo màn hình như cũ.
    await page.waitForTimeout(800)
    if (name === "android") {
      await page.setViewportSize({ width: W, height: 700 })
      await page.waitForTimeout(200)
      check((await planSize(page)) !== before, `${name}: không tìm kiếm thì sơ đồ vẫn khớp lại khi màn hình đổi cỡ`)
      await page.setViewportSize({ width: W, height: H })
      await page.waitForTimeout(200)
      await openButton.click()
      await page.setViewportSize({ width: H, height: W })
      await page.waitForTimeout(300)
      const main = await page.evaluate(() => {
        const svg = document.querySelector("main svg[role], main svg").closest("main").getBoundingClientRect()
        const c = document.querySelector("[data-plan-viewport]")?.getBoundingClientRect()
        return c ? [c.height, svg.height] : null
      })
      check(main && main[0] <= main[1] + 1, `${name}: xoay ngang lúc đang tìm thì sơ đồ khớp lại (${main})`)
    }
    check(errors.length === 0, `${name}: không có lỗi trang ${errors.join("; ")}`)
    await context.close()
  }
} finally {
  await browser.close()
  await server.close()
}
assert.equal(failures.length, 0, `${failures.length} kiểm tra hỏng`)
console.log("Xong, tất cả đạt.")
