/**
 * Chủ quán tạo tài khoản Bartender và Bếp ngay trên trang Tài khoản; hai người đó đăng nhập bằng
 * mật khẩu tạm, đổi mật khẩu và vào được màn quầy của mình. Dùng DB `*_dev` thử, không dùng DB thật.
 * Cần E2E_BASE_URL và DEV_DEMO_PASSWORD (tài khoản từ `pnpm dev:accounts`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { chromium, expect } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5196"
const ownerPassword = process.env.DEV_DEMO_PASSWORD
if (!ownerPassword) throw new Error("Thiếu DEV_DEMO_PASSWORD.")
const shots = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "21gam-create-prep")
fs.mkdirSync(shots, { recursive: true })
const chrome = process.env.PW_CHROMIUM_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"
const browser = await chromium.launch(fs.existsSync(chrome) ? { executablePath: chrome } : {})
const stamp = Date.now().toString(36)

async function login(portal, username, password) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "vi-VN" })).newPage()
  page.setDefaultTimeout(10_000)
  await page.goto(`${base}${portal}/login`)
  await page.getByLabel("Tên đăng nhập").fill(username)
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  return page
}

try {
  const owner = await login("/admin", "superadmin_dev", ownerPassword)
  await owner.waitForURL((url) => !url.pathname.endsWith("/login"))
  for (const [role, code] of [
    ["Bartender", "bar"],
    ["Bếp", "kitchen"],
  ]) {
    const username = `e2e_${code}_${stamp}`
    await owner.goto(`${base}/admin/accounts`)
    await owner.getByRole("button", { name: "Tạo tài khoản" }).first().click()
    const form = owner
      .locator("section")
      .filter({ has: owner.getByRole("heading", { name: "Tạo tài khoản" }) })
      .last()
    await form.getByLabel("Tên đăng nhập").fill(username)
    await form.getByLabel("Tên hiển thị").fill(`${role} thử ${stamp}`)
    await form.getByRole("button", { name: role, exact: true }).click()
    await owner.screenshot({ path: path.join(shots, `tao-${code}.png`) })
    await form.getByRole("button", { name: "Tạo tài khoản" }).click()
    await owner.getByRole("heading", { name: `Mật khẩu tạm của ${username}` }).waitFor()
    const temporary = (await owner.locator("code.select-all").innerText()).trim()
    await owner.getByRole("button", { name: "Đã ghi lại, đóng" }).click()
    const row = owner.getByRole("row").filter({ hasText: username })
    await expect(row).toContainText(role)
    await expect(row).toContainText("/chebien")

    const staff = await login("/chebien", username, temporary)
    const next = crypto.randomBytes(9).toString("hex")
    await staff.getByLabel("Mật khẩu tạm").fill(temporary)
    await staff.getByLabel(/^Mật khẩu mới/).fill(next)
    await staff.getByLabel("Nhập lại mật khẩu mới").fill(next)
    await staff.locator('button[type="submit"]').click()
    await staff
      .getByText(/Đã đổi mật khẩu/)
      .first()
      .waitFor()
    const again = await login("/chebien", username, next)
    await again.getByRole("heading", { name: role === "Bartender" ? "Hàng đợi Bar" : "Hàng đợi Bếp" }).waitFor()
    await again.screenshot({ path: path.join(shots, `quay-${code}.png`) })
    console.log(`✓ ${role}: tạo, đổi mật khẩu tạm, vào đúng màn quầy`)
  }
} catch (error) {
  for (const [i, context] of browser.contexts().entries())
    for (const page of context.pages())
      await page.screenshot({ path: path.join(shots, `loi-${i}.png`) }).catch(() => {})
  console.error(String(error.stack ?? error).slice(0, 1200))
  process.exitCode = 1
} finally {
  await browser.close()
}
