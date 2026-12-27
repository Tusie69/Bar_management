// Run with pnpm -C web exec node e2e/guest-form-by-venue.mjs [cơ sở]. Dữ liệu giả, không cần API.
// 21GAM (1) giữ form số khách cũ; MID9 (11) và Blank (12) đếm khách theo quốc tịch.
import fs from "node:fs"
import path from "node:path"
import { chromium, expect as baseExpect } from "@playwright/test"
import { createServer } from "vite"

const expect = baseExpect.configure({ timeout: 15000 })
const root = path.resolve(import.meta.dirname, "..")
const shots = process.env.PW_SHOTS
if (shots) fs.mkdirSync(shots, { recursive: true })
const venueIds = process.argv[2] ? [Number(process.argv[2])] : [1, 11, 12]
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH })
try {
  for (const venueId of venueIds) {
    const groups = venueId !== 1
    process.env.VITE_API_MODE = "mock"
    process.env.VITE_VENUE_ID = String(venueId)
    const server = await createServer({
      root,
      cacheDir: path.join(root, `node_modules/.vite-guest-form-${venueId}`),
      server: { host: "127.0.0.1", port: Number(process.env.PW_PORT ?? 52830) + venueId, strictPort: true },
    })
    try {
      await server.listen()
      for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" })
        const shot = (name) => shots && page.screenshot({ path: path.join(shots, `${venueId}-${width}-${name}.png`) })
        try {
          // Chủ quán dùng màn điện thoại, Lễ tân trên màn rộng dùng màn Điều phối.
          await page.addInitScript(
            (userId) => localStorage.setItem("21gam.session.v1", JSON.stringify({ userId })),
            width === 390 ? 1 : 3,
          )
          await page.goto(new URL("/floor", server.resolvedUrls.local[0]).href, {
            waitUntil: "domcontentloaded",
            timeout: 120000,
          })
          const tables = page.locator('[aria-label^="Bàn "][role="button"], button[aria-label^="Bàn "]')
          await expect(tables.first()).toBeVisible({ timeout: 40000 })
          if (width === 390) {
            // Bàn phím thay cho chạm: thông báo khách trễ có thể đang che ô bàn.
            await page.locator('[aria-label^="Bàn "][aria-label*=", Trống"]').first().press("Enter")
            await page.getByRole("button", { name: "Đặt bàn", exact: true }).click()
          } else await page.getByRole("button", { name: "Tạo đặt bàn", exact: true }).click()
          const quick = page.getByRole("radio", { name: "5 khách", exact: true })
          if (groups) {
            // Mọi quốc tịch bắt đầu từ 0: chạm để thêm một, ô gõ số đi theo quốc tịch vừa chạm.
            await expect(page.getByText("0 khách", { exact: true })).toBeVisible()
            await page.getByRole("button", { name: "Tăng khách Việt", exact: true }).click()
            await page.getByLabel("Việt", { exact: true }).fill("4")
            await page.getByRole("button", { name: "Tăng khách Hàn", exact: true }).click()
            await expect(page.getByText("5 khách", { exact: true })).toBeVisible()
          } else {
            await quick.click()
            await expect(quick).toHaveAttribute("aria-checked", "true")
            await expect(page.getByRole("group", { name: "Số khách theo quốc tịch" })).toHaveCount(0)
          }
          await shot("dat-ban")
          if (!groups) {
            await page.getByRole("radio", { name: "9 khách trở lên", exact: true }).click()
            const other = page.getByLabel("Số khách (9 trở lên)", { exact: true })
            await expect(other).toBeFocused()
            await page.keyboard.type("12")
            await expect(other).toHaveValue("12")
            await shot("tu-9-khach")
            await other.blur()
            await expect(other).toHaveValue("12")
            await quick.click()
            await expect(other).toHaveCount(0)
          }
          if (venueId === 1 && width === 1280) {
            // Nhận khách ở 21GAM: hộp check-in chỉ hiện số khách, muốn đổi thì sửa booking.
            await page.reload({ waitUntil: "domcontentloaded" })
            await page.locator('[aria-label^="Bàn B4,"]').first().press("Enter", { timeout: 20000 })
            await shot("ban-b4")
            await page
              .getByRole("button", { name: /^(Check-in|Khách đã đến)/ })
              .first()
              .click()
            await expect(page.getByText("Đổi số khách cần sửa booking trước", { exact: true })).toBeVisible()
            await expect(page.getByRole("button", { name: /Phân loại|Tăng/ })).toHaveCount(0)
            await shot("check-in")
          }
          // Form nào cũng gửi qua `api`; 21GAM phải lưu bản ghi chưa phân loại.
          const saved = await page.evaluate(async () => {
            const { api } = await import("/src/services/index.ts")
            const { clock } = await import("/src/services/clock.ts")
            const day = (await api.getShiftOverview()).businessDate
            const mix = { local: 2, russian: 3, european: 0, asian: 0, foreignUnknown: 0 }
            await api.addWaitlist({
              kind: "WALK_IN",
              contactName: "Khách thử tệp",
              partySize: 5,
              guestMix: mix,
              channel: "IN_PERSON",
              preferenceMode: "ANY",
              preferences: [],
            })
            const list = await api.listWaitlist(day)
            const entry = list.find((row) => row.displayName === "Khách thử tệp")
            return { now: clock.now().toISOString(), partySize: entry?.partySize, guestMix: entry?.guestMix ?? null }
          })
          expect(saved.partySize).toBe(5)
          if (groups) expect(saved.guestMix).toMatchObject({ local: 2, russian: 3 })
          else expect(saved.guestMix).toBeNull()
          console.log("PASS", venueId, width)
        } catch (error) {
          await shot("loi")
          console.error("Venue", venueId, "viewport", width)
          throw error
        } finally {
          await page.close()
        }
      }
    } finally {
      await server.close()
    }
  }
} finally {
  await browser.close()
}
