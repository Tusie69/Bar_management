// Run with pnpm -C web exec node e2e/standing-guests.mjs. All data stays in a fresh browser context.
import path from "node:path"
import { chromium, expect as baseExpect } from "@playwright/test"
import { createServer } from "vite"

const expect = baseExpect.configure({ timeout: 15000 })
const root = path.resolve(import.meta.dirname, "..")
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH })
try {
  for (const venueId of [11, 12, 1]) {
    process.env.VITE_API_MODE = "mock"
    process.env.VITE_VENUE_ID = String(venueId)
    const server = await createServer({
      root,
      cacheDir: path.join(root, "node_modules/.vite-standing"),
      server: { host: "127.0.0.1", port: Number(process.env.PW_PORT ?? 52814), strictPort: true },
    })
    try {
      await server.listen()
      for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" })
        try {
          await page.addInitScript(() => localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1 })))
          await page.goto(new URL("/floor", server.resolvedUrls.local[0]).href, { waitUntil: "domcontentloaded", timeout: 120000 })
          const table = page.locator('[aria-label^="Bàn "][role="button"], button[aria-label^="Bàn "]').first()
          await expect(table).toBeVisible({ timeout: 90000 })
          // Seed a stale enabled flag even for unsupported venues.
          await page.evaluate(async () => {
            const { api } = await import("/src/services/index.ts")
            await api.setSocialEnabled(true)
          })
          const standing = page.getByRole("button", { name: /^Khách đứng,/ })
          if (venueId === 11) {
            await expect(standing).toHaveAccessibleName("Khách đứng, 0 nhóm · 0 khách", { timeout: 15000 })
            await standing.click()
            for (const name of ["Nhóm A", "Nhóm B"]) {
              await page.getByRole("button", { name: "Thêm nhóm", exact: true }).click()
              await page.locator("#social-name").fill(name)
              // Quốc tịch là bắt buộc ở MID9 từ 27/12/2026.
              await page.getByRole("button", { name: /^Tăng khách/ }).first().click()
              await page.getByRole("button", { name: "Thêm nhóm", exact: true }).click()
              await expect(page.getByRole("dialog").getByRole("listitem").filter({ hasText: name })).toBeVisible()
            }
            await expect(page.getByRole("dialog").getByText("2 nhóm · 2 khách", { exact: true })).toBeVisible()
            const group = (name) => page.getByRole("dialog").getByRole("listitem").filter({ hasText: name })
            await group("Nhóm A").getByRole("button", { name: "Khách về" }).click()
            await page.getByRole("alertdialog").getByRole("button", { name: "Khách về", exact: true }).click()
            await expect(group("Nhóm A")).toHaveCount(0)
            await expect(group("Nhóm B")).toBeVisible()
            await expect(page.getByRole("dialog").getByText("1 nhóm · 1 khách", { exact: true })).toBeVisible()
            // Nhập nhầm: xóa hẳn ngay trong hộp Khách về, không tính vào tổng khách.
            await group("Nhóm B").getByRole("button", { name: "Khách về" }).click()
            await page.getByRole("button", { name: "Xóa hẳn (nhập nhầm)" }).click()
            if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/purge-${width}.png` })
            await page.getByRole("alertdialog").last().getByRole("button", { name: "Xóa hẳn", exact: true }).click()
            await expect(group("Nhóm B")).toHaveCount(0)
            await expect(page.getByRole("alertdialog")).toHaveCount(0)
          } else {
            await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 })
            await expect(table).toBeVisible({ timeout: 90000 })
            await expect(standing).toHaveCount(0)
          }
          console.log("PASS", venueId, width)
        } catch (error) {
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
