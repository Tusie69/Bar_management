// Feedback 09/12/2026 — giả lập 3 Lễ tân trên giao diện thật (HTTP + API + MySQL): lưu Đếm khách
// rồi bấm Xuất text ngay, cùng máy và khác máy, có và không có kênh realtime (SSE).
//
// Cần: API chạy ở localhost:3000 (APP_ENV=dev, DB đã seed), 3 tài khoản Lễ tân letan_dev,
// letan2_dev, letan3_dev mật khẩu DEV_DEMO_PASSWORD (Test21gam!2026), cổng 5173 trống.
// Chạy:  PW_CHROMIUM_PATH=... node web/e2e/reception-guest-count-3-letan.mjs
//        BLOCK_SSE=1 GAP=3000 ... (mô phỏng mạng chặn realtime, chỉ còn poll 15 giây)
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"
import { createServer } from "vite"

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
process.env.VITE_API_MODE = "http"
process.env.VITE_API_BASE_URL = "http://localhost:3000/api/v1"
const server = await createServer({
  root: webRoot,
  configFile: path.join(webRoot, "vite.config.ts"),
  server: { port: 5173, host: "localhost", strictPort: true },
  logLevel: "error",
})
await server.listen()
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH })
const API = "http://localhost:3000/api/v1"
const users = ["letan_dev", "letan2_dev", "letan3_dev"]
const pages = []
for (const username of users) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost:5173" })
  // Mô phỏng mạng/proxy chặn kênh đẩy realtime (SSE) — chỉ còn poll 15 giây.
  if (process.env.BLOCK_SSE === "1") await ctx.route("**/tables/stream", (route) => route.abort())
  const page = await ctx.newPage()
  await page.goto("http://localhost:5173/letan")
  await page.getByLabel(/tên đăng nhập/i).fill(username)
  await page.locator("#password").fill("Test21gam!2026")
  await page.locator("button[type=submit]").click()
  await page.getByTestId("guest-count-card").waitFor({ timeout: 30000 })
  await page.waitForTimeout(1500)
  pages.push({ username, page, ctx })
}
console.log("3 Lễ tân đã đăng nhập và mở sơ đồ")

const readStat = (text, label) => text.split("\n").find((l) => l.startsWith(label))?.slice(label.length).trim()

async function openEditor(page) {
  const toggle = page.getByTestId("guest-count-toggle")
  if (await toggle.isVisible().catch(() => false)) await toggle.click()
  await page.getByRole("button", { name: "Sửa bộ đếm khách" }).first().click()
}
async function saveCount(page, values) {
  await openEditor(page)
  const ed = page.getByTestId("guest-count-editor")
  await ed.waitFor()
  for (const [label, v] of Object.entries(values)) await ed.getByLabel(label, { exact: true }).fill(String(v))
  await page.waitForTimeout(800)
  const save = page.getByRole("button", { name: "Lưu", exact: true })
  let reloaded = null
  if (!(await save.isEnabled())) {
    const typed = await page.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).inputValue()
    await page.getByRole("button", { name: /^Tải lại$/ }).first().click()
    const after = await page.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).inputValue()
    reloaded = { typed, afterReload: after }
    if (typed !== after) { await page.keyboard.press("Escape"); return { locked: true, ...reloaded } }
  }
  await save.click()
  return { locked: false, reloaded }
}
async function exportNow(page) {
  await page.evaluate(() => navigator.clipboard.writeText("(rỗng)"))
  await page.getByRole("button", { name: "Xuất text Zalo" }).click()
  await page.waitForTimeout(300)
  return page.evaluate(() => navigator.clipboard.readText())
}

const results = []
// UI-1: cùng máy — lưu bộ đếm rồi bấm Xuất text ngay khi thông báo "Đã lưu" hiện
for (let i = 0; i < 5; i++) {
  const { page } = pages[0]
  const before = 500 + i
  const r = await saveCount(page, { "Trước 21:30": before, "Tổng đã tới": before + 1 })
  if (r.locked) { results.push({ case: "UI-1 cùng máy", expected: String(before), got: `KHÔNG LƯU ĐƯỢC: ${JSON.stringify(r)}` }); continue }
  await page.getByText("Đã lưu bộ đếm khách").first().waitFor({ timeout: 10000 })
  const text = await exportNow(page)
  results.push({ case: "UI-1 cùng máy, xuất ngay sau khi lưu", expected: String(before), got: readStat(text, "Khách vào trước 21:30:") })
  await page.waitForTimeout(Number(process.env.GAP ?? 16000))
}
// UI-2: máy khác — LT2 lưu, LT3 bấm Xuất text 1 giây sau
for (let i = 0; i < 3; i++) {
  const before = 700 + i
  const r = await saveCount(pages[1].page, { "Trước 21:30": before })
  if (r.locked) { results.push({ case: "UI-2 máy 2 lưu", expected: String(before), got: `KHÔNG LƯU ĐƯỢC: ${JSON.stringify(r)}` }); await pages[1].page.waitForTimeout(500); continue }
  await pages[1].page.getByText("Đã lưu bộ đếm khách").first().waitFor({ timeout: 10000 })
  await pages[2].page.waitForTimeout(1000)
  const text = await exportNow(pages[2].page)
  results.push({ case: "UI-2 máy khác, xuất sau 1 giây", expected: String(before), got: readStat(text, "Khách vào trước 21:30:") })
  await pages[2].page.waitForTimeout(Number(process.env.GAP ?? 16000))
}
// UI-3: hai máy cùng mở sửa, máy 1 lưu trước, máy 2 lưu sau
{
  const a = pages[0].page, b = pages[1].page
  for (const p of [a, b]) {
    await openEditor(p)
    await p.getByTestId("guest-count-editor").waitFor()
  }
  await a.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).fill("901")
  await b.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).fill("902")
  await a.waitForTimeout(800)
  const saveA = a.getByRole("button", { name: "Lưu", exact: true })
  if (!(await saveA.isEnabled())) {
    results.push({ case: "UI-3 máy 1 lưu", expected: "lưu được", got: "Lưu bị khoá ngay khi vừa mở sửa (số trong ô là số cũ)" })
    await a.getByRole("button", { name: /^Tải lại$/ }).first().click()
    await a.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).fill("901")
  }
  await saveA.click()
  await a.getByText("Đã lưu bộ đếm khách").first().waitFor({ timeout: 10000 })
  await b.waitForTimeout(500)
  const saveB = b.getByRole("button", { name: "Lưu", exact: true })
  {
    // Máy 2 đang gõ 902 thì máy 1 lưu. Máy 2 hoặc thấy khoá ngay (poll 3 giây / realtime), hoặc
    // bấm Lưu bị 409. Cả hai đường: bấm Tải lại → 902 phải còn → Lưu → máy 3 xuất ra 902.
    await b.waitForTimeout(3500)
    if (await saveB.isEnabled()) {
      await saveB.click()
      await b.getByText(/Dữ liệu đã thay đổi trên máy khác/).first().waitFor({ timeout: 10000 })
    }
    await b.screenshot({ path: process.env.SHOT_PATH ?? "/tmp/may2-khoa.png" })
    await b.getByRole("button", { name: /^Tải lại$/ }).first().waitFor({ timeout: 10000 })
    await b.getByRole("button", { name: /^Tải lại$/ }).first().click()
    const kept = await b.getByTestId("guest-count-editor").getByLabel("Trước 21:30", { exact: true }).inputValue()
    await saveB.click()
    await b.getByText("Đã lưu bộ đếm khách").first().waitFor({ timeout: 10000 })
    const text = await exportNow(pages[2].page)
    results.push({ case: "UI-3 máy 2 đang gõ thì máy 1 lưu → Tải lại → lưu → máy 3 xuất", expected: "902/902", got: `${kept}/${readStat(text, "Khách vào trước 21:30:")}` })
  }
}
console.log(JSON.stringify(results, null, 1))
const bad = results.filter((r) => r.expected !== r.got)
if (bad.length) process.exitCode = 1
await browser.close()
await server.close()
