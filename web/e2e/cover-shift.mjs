/**
 * Người thay ca (25/12/2026) trên trình duyệt thật với máy chủ thật.
 *
 * Chủ quán tích đủ quyền trong ca cho Phục vụ, Lễ tân, Thu ngân, Bếp và Bartender; từng
 * người mở được khu vực của người vắng và API trả dữ liệu thật. Trước khi tích và sau khi
 * bỏ, họ chỉ có khu vực của mình.
 *
 * Cần API và web đang chạy với DB `*_dev` đã có tài khoản từ `pnpm dev:accounts`:
 *   E2E_BASE_URL, DEV_DEMO_PASSWORD.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { chromium, expect } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5196"
const password = process.env.DEV_DEMO_PASSWORD
if (!password) throw new Error("Thiếu DEV_DEMO_PASSWORD.")
const shots = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "21gam-cover-shift")
fs.mkdirSync(shots, { recursive: true })
const chrome = process.env.PW_CHROMIUM_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"
const browser = await chromium.launch(fs.existsSync(chrome) ? { executablePath: chrome } : {})
let passed = 0
const ok = (name) => console.log(`✓ ${name}`, ++passed && "")

async function login(portalPath, username, viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ viewport, locale: "vi-VN" })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  // Thông báo "khách trễ giờ" có thể che nút menu tuỳ giờ chạy: đóng như người dùng đóng.
  const toast = page.locator("[data-gm-toast-host] button").last()
  await page.addLocatorHandler(toast, () => toast.click())
  page.denied = []
  page.on("response", (r) => r.status() === 403 && page.denied.push(new URL(r.url()).pathname))
  await page.goto(`${base}${portalPath}/login`)
  await page.getByLabel("Tên đăng nhập").fill(username)
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await page.waitForURL((url) => !url.pathname.endsWith("/login"))
  return page
}

const at = (page, pathname) => page.waitForURL((url) => url.pathname === pathname, { timeout: 15_000 })
const openMenu = (page) =>
  page
    .getByRole("button", { name: /^(Tài khoản|Menu)/ })
    .first()
    .click()

// Đăng nhập lại là thay phiên cũ, nên chỉ có một phiên Chủ quán và các lần cấp quyền xếp hàng.
const owner = await login("/admin", "superadmin_dev")
let queue = Promise.resolve()
function setCover(name, enabled) {
  const job = queue.then(() => saveCover(name, enabled))
  queue = job.catch(() => {})
  return job
}
async function saveCover(name, enabled) {
  await owner.goto(`${base}/admin/accounts`)
  await owner.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "Đổi quyền" }).click()
  await owner.getByRole("heading", { name: `Quyền của: ${name}` }).waitFor()
  await owner.getByRole("button", { name: enabled ? "Tích đủ quyền trong ca" : "Bỏ quyền làm thay" }).click()
  if (enabled && name === "Phục vụ (Dev)")
    await owner.screenshot({ path: path.join(shots, "admin.png"), fullPage: true })
  const [saved] = await Promise.all([
    owner.waitForResponse((r) => r.request().method() === "POST" && /\/accounts\/\d+\/permissions$/.test(r.url())),
    owner.getByRole("button", { name: "Lưu thay đổi quyền" }).click(),
  ])
  expect(saved.status(), `Lưu quyền của ${name}`).toBe(200)
}

const people = [
  {
    name: "Phục vụ (Dev)",
    user: "phucvu_dev",
    portal: "/phucvu",
    home: "/phucvu",
    go: ["/payment", "/floor", "/chebien"],
  },
  {
    name: "Lễ tân (Dev)",
    user: "letan_dev",
    portal: "/letan",
    home: "/floor",
    go: ["/payment", "/phucvu", "/chebien"],
  },
  {
    name: "Thu ngân (Dev)",
    user: "thungan_dev",
    portal: "/thungan",
    home: "/payment",
    go: ["/floor", "/phucvu", "/chebien"],
  },
  { name: "Bếp (Dev)", user: "bep_dev", portal: "/chebien", home: "/chebien", go: ["/floor", "/phucvu", "/payment"] },
  {
    name: "Bartender (Dev)",
    user: "bartender_dev",
    portal: "/chebien",
    home: "/chebien",
    go: ["/floor", "/phucvu", "/payment"],
  },
]
const LABEL = { "/payment": "Thu tiền", "/floor": "Lễ tân", "/phucvu": "Phục vụ", "/chebien": "Pha chế, bếp" }

async function choose(page, target) {
  const current = new URL(page.url()).pathname
  if (current === "/chebien") {
    await page.getByRole("button", { name: "Chuyển khu vực" }).click()
    await page.getByRole("menuitem", { name: LABEL[target], exact: true }).click()
  } else {
    await openMenu(page)
    // Khung điện thoại của Lễ tân có sẵn mục "Thu tiền" và dùng nút thường, không phải menuitem.
    const label = new RegExp(`(^|Chuyển sang )${LABEL[target]}$`)
    await page
      .getByRole("menuitem", { name: label })
      .or(page.getByRole("button", { name: label }))
      .first()
      .click()
  }
  await at(page, target)
}

try {
  const coverOne = async (person) => {
    const before = await login(person.portal, person.user)
    await before.waitForLoadState("networkidle")
    await at(before, person.home)
    if (person.home !== "/payment") {
      await before.goto(`${base}/payment`)
      await at(before, person.home)
    } else {
      await before.goto(`${base}/floor`)
      await at(before, person.home)
    }
    await expect(before.getByText(/Chuyển (sang|khu vực)/)).toHaveCount(0)
    ok(`${person.name}: chưa tích thì chỉ có khu vực của mình`)

    await setCover(person.name, true)
    await before.goto(`${base}${person.home}`)
    before.denied.length = 0
    for (const target of person.go) {
      await choose(before, target)
      await before.waitForTimeout(1_200)
      await before.screenshot({ path: path.join(shots, `${person.user}${target.replace("/", "-")}.png`) })
      await expect(before.getByText("Không có quyền truy cập")).toHaveCount(0)
      expect(before.denied, `${person.name} ở ${target} bị API từ chối`).toEqual([])
      ok(`${person.name}: chuyển sang ${LABEL[target]}, API không từ chối`)
      if (target !== person.go.at(-1)) continue
      await choose(before, person.home)
      ok(`${person.name}: quay về khu vực của mình`)
    }

    await setCover(person.name, false)
    await before.goto(`${base}${person.go[0]}`)
    if (person.go[0] !== "/phucvu") await at(before, person.home)
    ok(`${person.name}: bỏ quyền thì cửa đóng lại`)
    await before.context().close()
  }
  // Năm người dùng năm phiên khác nhau nên chạy song song được.
  const results = await Promise.allSettled(people.map(coverOne))
  const failures = results.filter((result) => result.status === "rejected")
  if (failures.length)
    throw new AggregateError(
      failures.map((result) => result.reason),
      "Có người chưa thay ca được",
    )

  // Điện thoại: Phục vụ thay Lễ tân dùng khung điện thoại, không có trang cấu hình quán.
  await setCover("Phục vụ (Dev)", true)
  const phone = await login("/phucvu", "phucvu_dev", { width: 390, height: 844 })
  await choose(phone, "/floor")
  await phone.waitForTimeout(1_200)
  await phone.screenshot({ path: path.join(shots, "phone-floor.png") })
  await phone.goto(`${base}/settings`)
  await at(phone, "/phucvu")
  expect(phone.denied).toEqual([])
  await setCover("Phục vụ (Dev)", false)
  ok("Điện thoại: Phục vụ vào màn Lễ tân, không vào được Cài đặt quán")
  console.log(`Đạt ${passed} bước. Ảnh: ${shots}`)
} catch (error) {
  for (const [i, context] of browser.contexts().entries())
    for (const page of context.pages())
      await page.screenshot({ path: path.join(shots, `loi-${i}.png`) }).catch(() => {})
  for (const item of error.errors ?? [error]) console.error(String(item.stack ?? item).slice(0, 900), "\n---")
  process.exitCode = 1
} finally {
  await browser.close()
}
