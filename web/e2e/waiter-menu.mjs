import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { chromium, expect } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5191"
const output = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "21gam-waiter-menu")
const launchOptions = process.env.PW_CHROMIUM_PATH
  ? { executablePath: process.env.PW_CHROMIUM_PATH }
  : { executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" }
const viewports = [
  { name: "360x800", width: 360, height: 800 },
  { name: "375x812", width: 375, height: 812 },
  { name: "390x844", width: 390, height: 844 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "1280x800", width: 1280, height: 800 },
]

const session = {
  user: {
    id: 6,
    username: "waiter_ui",
    displayName: "Phục vụ UI",
    organizationId: 1,
    venueId: 1,
    roles: ["WAITER"],
    accessLevel: null,
  },
  permissions: ["order.create", "order.read"],
  csrfToken: "e2e-token",
  portal: "waiter",
  mustChangePassword: false,
}

const variant = (variantId, unitCode, displayName, amountVnd, availabilityStatus = "AVAILABLE") => ({
  variantId,
  unitCode,
  displayName,
  quantityInUnit: null,
  availabilityStatus,
  amountVnd,
  priceId: variantId + 100,
  priceVersion: 1,
  effectiveFrom: "2029-01-01T00:00:00.000Z",
})

const menu = {
  catalogVersion: "2030-01-01T00:00:00.000Z",
  visit: {
    visitId: 42,
    tableCodes: ["A1", "A2"],
    guestCount: 4,
    startedAt: "2030-01-01T13:00:00.000Z",
    status: "OPEN",
  },
  categories: [
    { id: 1, code: "COCKTAIL", name: "Cocktail", parentId: null, displayOrder: 1 },
    { id: 5, code: "SIGNATURE", name: "Signature Cocktails rất dài", parentId: 1, displayOrder: 2 },
    { id: 2, code: "CLASSIC", name: "Classic Cocktails", parentId: 1, displayOrder: 1 },
    { id: 3, code: "FOOD_GROUP", name: "Đồ ăn", parentId: null, displayOrder: 2 },
    { id: 4, code: "FOOD", name: "Food", parentId: 3, displayOrder: 1 },
  ],
  items: [
    {
      id: 1,
      code: "MACALLAN_12",
      categoryId: 2,
      name: "MACALLAN 12",
      description: "Single malt Scotch whisky, 12 years",
      preparationStation: "BAR",
      availabilityStatus: "AVAILABLE",
      displayOrder: 1,
      variants: [variant(1, "GLASS", "Ly", 380000), variant(2, "BOTTLE", "Chai", 6500000)],
    },
    {
      id: 2,
      code: "BOTTLE_ONLY",
      categoryId: 2,
      name: "BOTTLE ONLY RESERVE",
      description: null,
      preparationStation: "BAR",
      availabilityStatus: "AVAILABLE",
      displayOrder: 2,
      variants: [variant(3, "BOTTLE", "Chai", 4200000)],
    },
    {
      id: 3,
      code: "TRUFFLE_FRIES",
      categoryId: 4,
      name: "TRUFFLE FRIES",
      description: "Khoai tây chiên nấm truffle",
      preparationStation: "KITCHEN",
      availabilityStatus: "TEMPORARILY_UNAVAILABLE",
      displayOrder: 1,
      variants: [variant(4, "PORTION", "Phần", 180000, "TEMPORARILY_UNAVAILABLE")],
    },
    {
      id: 4,
      code: "SIGNATURE_MACALLAN",
      categoryId: 5,
      name: "SIGNATURE MACALLAN",
      description: "Món thuộc classification khác",
      preparationStation: "BAR",
      availabilityStatus: "AVAILABLE",
      displayOrder: 1,
      variants: [variant(5, "GLASS", "Ly", 420000)],
    },
  ],
}

const visitItems = {
  visitId: 42,
  tableCodes: ["A1", "A2"],
  orderCount: 1,
  netAmountVnd: 4_200_000,
  items: [
    {
      variantId: 3,
      menuItemId: 2,
      itemName: "BOTTLE ONLY RESERVE",
      variantDisplayName: "Chai",
      unitCode: "BOTTLE",
      preparationStation: "BAR",
      note: null,
      quantity: 1,
      unitPriceVnd: 4_200_000,
      totalVnd: 4_200_000,
      reorder: { priceId: 103, priceVersion: 1, amountVnd: 4_200_000 },
    },
  ],
}

await fs.mkdir(output, { recursive: true })
const browser = await chromium.launch(launchOptions)
const failures = []

async function runViewport(viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.width < 768,
    hasTouch: viewport.width < 768,
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
  })
  await context.addInitScript(() => {
    class QuietEventSource {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: QuietEventSource })
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date("2030-01-01T14:00:00.000Z"))
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: session }))
  await page.route("**/api/v1/waiter/menu?*", (route) => route.fulfill({ json: menu }))
  await page.route("**/api/v1/waiter/visits/42/items", (route) => route.fulfill({ json: visitItems }))
  await page.goto(`${base}/phucvu/phien/42/goi-mon`, { waitUntil: "networkidle" })
  await expect(page.getByRole("heading", { name: "Gọi món", exact: true })).toBeVisible()
  await expect(page.getByText("A1 + A2 · Đang gọi món", { exact: true })).toBeVisible()
  await expect(page.getByText("4 khách", { exact: true })).toBeVisible()
  // Màn mở ở nhóm Signature; chạm "Tất cả" để xem cả danh mục.
  await expect(page.getByRole("tab", { name: "Signature Cocktails rất dài", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.getByText("SIGNATURE MACALLAN", { exact: true })).toBeVisible()
  await expect(page.getByText("MACALLAN 12", { exact: true })).toHaveCount(0)
  await page.getByRole("tab", { name: "Tất cả", exact: true }).click()
  await expect(page.getByText("MACALLAN 12", { exact: true })).toBeVisible()
  await expect(page.getByText("TRUFFLE FRIES", { exact: true })).toBeVisible()
  await expect(page.getByText("Tạm hết", { exact: true })).toBeVisible()
  const tablist = page.getByRole("tablist", { name: "Nhóm món" })
  await expect(tablist).toBeVisible()
  const tablistHeight = await tablist.evaluate((element) => element.getBoundingClientRect().height)
  if (tablistHeight < 40) failures.push(`${viewport.name}: thanh danh mục co còn ${tablistHeight}px`)
  await expect(page.getByRole("tab", { name: "Classic Cocktails", exact: true })).toBeVisible()

  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    overflow: [...document.querySelectorAll("button,input,main,section")]
      .filter((element) => !element.closest('[role="tablist"]'))
      .map((element) => ({
        label: element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 30),
        rect: element.getBoundingClientRect(),
      }))
      .filter(({ rect }) => rect.width > 0 && rect.right > document.documentElement.clientWidth + 1)
      .map(({ label, rect }) => ({ label, right: Math.round(rect.right) })),
  }))
  if (dimensions.scrollWidth > dimensions.clientWidth + 1 || dimensions.overflow.length) {
    failures.push(`${viewport.name}: horizontal overflow ${JSON.stringify(dimensions)}`)
  }

  if (viewport.name === "390x844") {
    // Món hai đơn vị: chạm nút Ly là thêm một Ly, không qua cửa sổ nào.
    const glass = page.getByRole("button", { name: /^Gọi thêm một Ly MACALLAN 12/ })
    const cartCount = (count) => page.getByRole("button", { name: `Giỏ gọi món · ${count} món` })
    await glass.click()
    await expect(cartCount(1)).toBeVisible()
    await glass.click()
    await expect(cartCount(2)).toBeVisible()

    // Giữ rồi thả: hiện hàng số, chưa thêm gì. Chạm 6 thì thêm đúng 6.
    const hold = async (button) => {
      const box = await button.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.waitForTimeout(450)
      await page.mouse.up()
    }
    await hold(glass)
    const numbers = page.getByRole("group", { name: /chọn số lượng$/ })
    await expect(numbers.getByRole("button")).toHaveText(["2", "3", "4", "5", "6", "10", "12"])
    await expect(cartCount(2)).toBeVisible()
    await page.screenshot({ path: path.join(output, `${viewport.name}-hold.png`) })
    await numbers.getByRole("button", { name: "Thêm 6" }).click()
    await expect(cartCount(8)).toBeVisible()
    await expect(numbers).toHaveCount(0)
    // Sau khi giữ, chạm thường vẫn thêm một.
    await glass.click()
    await expect(cartCount(9)).toBeVisible()
    await page.getByRole("button", { name: "Bớt một Ly MACALLAN 12", exact: true }).click()
    await expect(cartCount(8)).toBeVisible()

    // Bàn này đã gọi: thêm ở trên thì thẻ bên dưới hiện cùng số; đang tìm thì mục này ẩn.
    const repeat = page.getByRole("region", { name: "Bàn này đã gọi" })
    await repeat.getByRole("button", { name: "Gọi thêm một Chai BOTTLE ONLY RESERVE" }).click()
    await expect(cartCount(9)).toBeVisible()
    await expect(page.getByLabel("BOTTLE ONLY RESERVE trong giỏ", { exact: true })).toHaveText("1")
    await expect(repeat.getByRole("status")).toHaveText("1")

    await page.getByRole("searchbox", { name: "Tìm món" }).fill("macallan")
    await expect(repeat).toHaveCount(0)
    await expect(page.getByText("BOTTLE ONLY RESERVE", { exact: true })).toHaveCount(0)
    await page.getByText("MACALLAN 12", { exact: true }).click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByText("Ly", { exact: true })).toBeVisible()
    await expect(sheet.getByText("380.000đ", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Chai", { exact: true })).toBeVisible()
    await expect(sheet.getByText("6.500.000đ", { exact: true })).toBeVisible()
    // Module 3: ô chọn món giờ có chọn đơn vị bán, số lượng và ghi chú. Luồng
    // giỏ và gửi đơn được kiểm riêng ở `waiter-order.mjs`.
    await expect(page.getByRole("radio", { name: /Ly/ })).toHaveAttribute("aria-checked", "true")
    await expect(page.getByRole("button", { name: /Thêm vào giỏ · 380\.000đ/ })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.getByRole("searchbox", { name: "Tìm món" }).fill("")
    await page.getByRole("tab", { name: "Classic Cocktails", exact: true }).click()
    await expect(page.getByRole("searchbox", { name: "Tìm món" })).toHaveAttribute(
      "placeholder",
      "Tìm trong Classic Cocktails…",
    )
    await expect(page.getByText("MACALLAN 12", { exact: true })).toBeVisible()
    await expect(page.getByText("SIGNATURE MACALLAN", { exact: true })).toHaveCount(0)
    await page.getByRole("searchbox", { name: "Tìm món" }).fill("signature")
    await expect(page.getByText("SIGNATURE MACALLAN", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Không tìm thấy món", exact: true })).toBeVisible()
    await page.getByRole("searchbox", { name: "Tìm món" }).fill("")
    await page.getByRole("tab", { name: "Đồ ăn", exact: true }).click()
    await expect(page.getByText("TRUFFLE FRIES", { exact: true })).toBeVisible()
    await expect(page.getByText("MACALLAN 12", { exact: true })).toHaveCount(0)
  }
  await page.screenshot({ path: path.join(output, `${viewport.name}.png`), fullPage: false })
  await context.close()
}

const results = await Promise.allSettled(viewports.map(runViewport))
results.forEach((result, index) => {
  if (result.status === "rejected")
    failures.push(`${viewports[index].name}: ${result.reason?.message ?? result.reason}`)
})
await browser.close()
if (failures.length) {
  for (const failure of failures) console.error(failure)
  process.exit(1)
}
console.log(`Đạt: ${viewports.length} viewport, không tràn ngang; ảnh tại ${output}`)
