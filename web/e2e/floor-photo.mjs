// Run against a VITE_API_MODE=mock dev server.
import assert from "node:assert/strict"
import { chromium } from "@playwright/test"

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH })
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } })
    await page.addInitScript((blocked) => {
      localStorage.setItem("21gam.session.v1", JSON.stringify({ userId: 1, theme: blocked ? "light" : "dark" }))
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async write([item]) {
            if (blocked) throw new DOMException("Denied", "NotAllowedError")
            window.copiedPhoto = await item.getType("image/png")
          },
        },
      })
    }, width === 1280)
    await page.goto((process.env.E2E_BASE_URL ?? "http://127.0.0.1:5173") + "/floor")
    await page.locator("svg[data-plan-bounds] g[role=button]").first().waitFor()
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 10000 }),
      page.getByRole("button", { name: "Chụp ảnh sơ đồ" }).click(),
    ])
    assert.match(download.suggestedFilename(), /^so-do-.*\.png$/)
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    const png = Buffer.concat(chunks)
    assert.equal(png.subarray(1, 4).toString(), "PNG")
    assert.ok(png.readUInt32BE(16) > 1000 && png.readUInt32BE(20) > 1000)
    if (width === 390) {
      assert.equal(await page.evaluate(() => window.copiedPhoto.size), png.length)
    } else {
      await page.getByText(/Trình duyệt không cho phép tự sao chép ảnh/).waitFor()
    }
    await page.close()
    console.log("PASS floor photo", width)
  }
} finally {
  await browser.close()
}
