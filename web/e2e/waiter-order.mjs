/**
 * Module Phục vụ 3 — E2E giỏ gọi món và gửi đơn.
 *
 * Bốn viewport bắt buộc, và năm điều phải đúng ở bản đã build:
 *
 * 1. Chọn đơn vị bán, số lượng, ghi chú rồi thêm vào giỏ.
 * 2. Giá đổi → hỏi lại bằng số cụ thể, KHÔNG tự gửi đơn sau khi xác nhận.
 * 3. Bấm Gửi là về sơ đồ, 5 giây sau mới gửi; Hoàn tác trả đủ món về giỏ. Bị từ chối thì món về giỏ.
 * 4. Mất mạng giữa lúc gửi rồi gửi lại vẫn là một đơn: cùng mã chống trùng, cùng nội dung.
 * 5. Nháp giỏ nằm trong sessionStorage, phân vùng theo userId + venueId + visitId.
 *
 * Chạy: `pnpm --filter @21gam/web e2e:waiter-order` với dev server ở 5191.
 */
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { chromium, expect } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5191"
const output = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), "21gam-waiter-order")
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

const VISIT_ID = 42
const USER_ID = 6
const VENUE_ID = 1
const CART_KEY = `21gam.waiter-cart.v1:${USER_ID}:${VENUE_ID}:${VISIT_ID}`

const session = {
  user: {
    id: USER_ID,
    username: "waiter_ui",
    displayName: "Phục vụ UI",
    organizationId: 1,
    venueId: VENUE_ID,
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
    visitId: VISIT_ID,
    tableCodes: ["A1", "A2"],
    guestCount: 4,
    startedAt: "2030-01-01T13:00:00.000Z",
    status: "OPEN",
  },
  categories: [
    { id: 1, code: "SPIRITS", name: "Rượu mạnh", parentId: null, displayOrder: 1 },
    { id: 2, code: "WHISKY", name: "Single Malt Whisky", parentId: 1, displayOrder: 1 },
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
  ],
}

const priceChangedBody = {
  error: {
    code: "MENU_PRICE_CHANGED",
    message: "Giá món vừa thay đổi. Xác nhận lại giá mới với khách trước khi gửi đơn.",
    details: {
      changes: [
        {
          variantId: 1,
          itemName: "MACALLAN 12",
          variantDisplayName: "Ly",
          submittedPriceId: 101,
          submittedPriceVersion: 1,
          currentPriceId: 201,
          currentPriceVersion: 1,
          currentAmountVnd: 420000,
        },
      ],
    },
  },
}

function createdOrder(payload) {
  const lines = payload.lines.map((line, index) => ({
    lineNo: index + 1,
    menuItemId: 1,
    variantId: line.variantId,
    itemCode: "MACALLAN_12",
    itemName: "MACALLAN 12",
    variantDisplayName: line.variantId === 1 ? "Ly" : "Chai",
    unitCode: line.variantId === 1 ? "GLASS" : "BOTTLE",
    preparationStation: "BAR",
    unitPriceVnd: line.priceId === 201 ? 420000 : line.variantId === 1 ? 380000 : 6500000,
    priceId: line.priceId,
    priceVersion: line.priceVersion,
    quantity: line.quantity,
    lineTotalVnd: (line.priceId === 201 ? 420000 : line.variantId === 1 ? 380000 : 6500000) * line.quantity,
    note: line.note ?? null,
  }))
  const itemCount = lines.reduce((total, line) => total + line.quantity, 0)
  return {
    order: {
      orderId: 55,
      visitId: VISIT_ID,
      visitSequence: 1,
      status: "SUBMITTED",
      submittedAt: "2030-01-01T14:00:00.000Z",
      orderedByUserId: USER_ID,
      orderedByDisplayName: "Phục vụ UI",
      lineCount: lines.length,
      itemCount,
      totalAmountVnd: lines.reduce((total, line) => total + line.lineTotalVnd, 0),
      stations: ["BAR"],
      businessDate: "2030-01-01",
      lines,
      tickets: [{ ticketId: 9, station: "BAR", status: "QUEUED", lineCount: lines.length, itemCount }],
    },
  }
}

async function readOverflow(page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    overflow: [...document.querySelectorAll("button,input,output,main,section,li")]
      .filter((element) => !element.closest('[role="tablist"]'))
      .map((element) => ({
        label: element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 30),
        rect: element.getBoundingClientRect(),
      }))
      .filter(({ rect }) => rect.width > 0 && rect.right > document.documentElement.clientWidth + 1)
      .map(({ label, rect }) => ({ label, right: Math.round(rect.right) })),
  }))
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
  page.setDefaultTimeout(10_000)
  await page.clock.install({ time: new Date("2030-01-01T14:00:00.000Z") })

  const submissions = []
  let rejectNextWithPriceChange = true
  let loseNextAnswer = false
  const created = new Map()

  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: session }))
  await page.route("**/api/v1/waiter/menu?*", (route) => route.fulfill({ json: menu }))
  await page.route(`**/api/v1/waiter/visits/${VISIT_ID}/orders`, (route) =>
    route.fulfill({
      json: { visitId: VISIT_ID, tableCodes: ["A1", "A2"], orderCount: 0, totalAmountVnd: 0, orders: [] },
    }),
  )
  await page.route("**/api/v1/waiter/orders", async (route) => {
    const payload = route.request().postDataJSON()
    submissions.push(payload)
    if (rejectNextWithPriceChange) {
      rejectNextWithPriceChange = false
      await route.fulfill({ status: 409, json: priceChangedBody })
      return
    }
    // Như máy chủ thật: cùng mã chống trùng thì trả lại đơn cũ.
    if (!created.has(payload.idempotencyKey)) created.set(payload.idempotencyKey, createdOrder(payload))
    // Máy chủ đã ghi đơn nhưng trả lời không tới được máy.
    if (loseNextAnswer) {
      loseNextAnswer = false
      await route.abort("connectionreset")
      return
    }
    await route.fulfill({ status: 201, json: created.get(payload.idempotencyKey) })
  })

  await page.goto(`${base}/phucvu/phien/${VISIT_ID}/goi-mon`, { waitUntil: "networkidle" })
  await expect(page.getByRole("heading", { name: "Gọi món", exact: true })).toBeVisible()
  await expect(page.getByText("A1 + A2 · Đang gọi món", { exact: true })).toBeVisible()

  // Chưa chọn món thì không có thanh giỏ nào trông như dùng được.
  await expect(page.getByRole("button", { name: /Giỏ gọi món/ })).toHaveCount(0)

  // 1. Chọn đơn vị bán, số lượng và ghi chú.
  await page.getByRole("button", { name: /^MACALLAN 12/ }).click()
  await expect(page.getByRole("radio", { name: /Ly/ })).toHaveAttribute("aria-checked", "true")
  await page.getByRole("radio", { name: /Chai/ }).click()
  await page.getByRole("button", { name: "Tăng số lượng MACALLAN 12" }).click()
  await page.getByLabel("Ghi chú cho Bar", { exact: true }).fill("mở tại bàn")
  await expect(page.getByRole("button", { name: /Thêm vào giỏ · 13\.000\.000đ/ })).toBeVisible()
  await page.getByRole("button", { name: /Thêm vào giỏ/ }).click()

  // 2. Thanh giỏ nói đúng số món và tổng tiền.
  await expect(page.getByRole("button", { name: /Giỏ gọi món · 2 món/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /13\.000\.000đ/ })).toBeVisible()

  // Món tạm hết không thêm được vào giỏ.
  await page.getByRole("button", { name: /^TRUFFLE FRIES/ }).click()
  await expect(page.getByText("Món này đang tạm hết ở mọi đơn vị bán")).toBeVisible()
  await expect(page.getByRole("button", { name: "Thêm vào giỏ" })).toBeDisabled()
  await page.keyboard.press("Escape")

  // Thêm thêm một ly: giỏ gộp theo biến thể, không sinh dòng thứ hai.
  await page.getByRole("button", { name: /^MACALLAN 12/ }).click()
  await page.getByRole("radio", { name: /Ly/ }).click()
  await page.getByRole("button", { name: /Thêm vào giỏ/ }).click()
  await expect(page.getByRole("button", { name: /Giỏ gọi món · 3 món/ })).toBeVisible()

  const draftAfterAdd = await page.evaluate((key) => sessionStorage.getItem(key), CART_KEY)
  if (!draftAfterAdd || !draftAfterAdd.includes('"variantId":2')) {
    failures.push(`${viewport.name}: nháp giỏ không được ghi vào ${CART_KEY}`)
  }
  const foreignDraft = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    `21gam.waiter-cart.v1:${USER_ID}:${VENUE_ID}:999`,
  )
  if (foreignDraft !== null) failures.push(`${viewport.name}: nháp rò sang Phiên khác`)

  // 2b. Cùng một biến thể, hai ghi chú khác nhau = hai dòng.
  //
  // Đây là lý do dòng giỏ có `cartLineId`: nếu sửa/xóa đi theo variantId thì
  // chạm vào dòng nào cũng sửa cả hai, và một trong hai lời nhắn sẽ không tới
  // được Bar.
  for (const note of ["ít đá", "không đá"]) {
    await page.getByRole("button", { name: /^MACALLAN 12/ }).click()
    await page.getByRole("radio", { name: /Ly/ }).click()
    await page.getByLabel("Ghi chú cho Bar", { exact: true }).fill(note)
    await page.getByRole("button", { name: /Thêm vào giỏ/ }).click()
  }
  await page.getByRole("button", { name: /Giỏ gọi món/ }).click()
  await expect(page.getByLabel("Ghi chú cho MACALLAN 12 Ly · ít đá")).toHaveValue("ít đá")
  await expect(page.getByLabel("Ghi chú cho MACALLAN 12 Ly · không đá")).toHaveValue("không đá")
  // Gộp chỉ khi cùng ghi chú: thêm lại "ít đá" làm dòng đó thành 2, không tạo dòng thứ ba.
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: /^MACALLAN 12/ }).click()
  await page.getByRole("radio", { name: /Ly/ }).click()
  await page.getByLabel("Ghi chú cho Bar", { exact: true }).fill("Ít  Đá")
  await page.getByRole("button", { name: /Thêm vào giỏ/ }).click()
  await page.getByRole("button", { name: /Giỏ gọi món/ }).click()
  await expect(page.getByRole("button", { name: /^Giảm số lượng MACALLAN 12 Ly · ít đá$/ })).toHaveCount(1)
  await expect(page.getByLabel("Ghi chú cho MACALLAN 12 Ly · ít đá")).toHaveValue("ít đá")
  // Bỏ hai dòng vừa thêm: phần còn lại của luồng kiểm đúng một dòng như trước.
  await page.getByRole("button", { name: "Bỏ MACALLAN 12 Ly · ít đá khỏi giỏ" }).click()
  await page.getByRole("button", { name: "Bỏ MACALLAN 12 Ly · không đá khỏi giỏ" }).click()
  await page.keyboard.press("Escape")

  // 3. Mở giỏ, sửa số lượng và ghi chú.
  await page.getByRole("button", { name: /Giỏ gọi món · 3 món/ }).click()
  await expect(page.getByRole("heading", { name: /Giỏ gọi món · A1 \+ A2/ })).toBeVisible()
  await expect(page.getByText("mở tại bàn")).toHaveCount(0)
  await expect(page.getByLabel("Ghi chú cho MACALLAN 12 Chai · mở tại bàn")).toHaveValue("mở tại bàn")
  await page.getByRole("button", { name: "Giảm số lượng MACALLAN 12 Chai · mở tại bàn" }).click()
  await expect(page.getByRole("button", { name: "Gửi đơn" })).toBeVisible()

  if (viewport.name === "390x844") {
    await page.screenshot({ path: path.join(output, `${viewport.name}-cart.png`) })
  }

  // 4. Bấm Gửi: về sơ đồ ngay, không hỏi lại, và chưa có gì rời máy trong 5 giây.
  const waiting = page.getByText(/A1 \+ A2 · 2 món, gửi sau \d giây/)
  const cartButton = page.getByRole("button", { name: /Giỏ gọi món/ })
  await page.getByRole("button", { name: "Gửi đơn" }).click()
  await expect(page).toHaveURL(/\/phucvu$/)
  await expect(waiting).toBeVisible()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  if (viewport.name === "390x844") await page.screenshot({ path: path.join(output, `${viewport.name}-waiting.png`) })
  if (submissions.length) failures.push(`${viewport.name}: đơn đã gửi trong lúc còn Hoàn tác được`)

  // 4b. Hoàn tác: mở lại màn Gọi món, đủ món, và đơn không bao giờ được gửi.
  await page.getByRole("button", { name: "Hoàn tác", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`phien/${VISIT_ID}/goi-mon$`))
  await expect(page.getByRole("button", { name: "Giỏ gọi món · 2 món" })).toBeVisible()
  await page.clock.runFor(6_000)
  if (submissions.length) failures.push(`${viewport.name}: đã Hoàn tác mà đơn vẫn gửi`)

  // 4c. Hết 5 giây: máy chủ báo giá đổi → dòng đỏ trên sơ đồ, Mở giỏ → hỏi lại bằng số cụ thể.
  await page.getByRole("button", { name: /^Gửi · / }).click()
  await expect(waiting).toBeVisible()
  await page.clock.runFor(5_500)
  await expect(page.getByText("A1 + A2 · 2 món CHƯA GỬI")).toBeVisible()
  await expect(page.getByText("MACALLAN 12 vừa đổi giá")).toBeVisible()
  if (viewport.name === "390x844") await page.screenshot({ path: path.join(output, `${viewport.name}-refused.png`) })
  await page.getByRole("button", { name: "Mở giỏ: A1 + A2" }).click()
  await expect(page.getByRole("heading", { name: "Giá vừa thay đổi" })).toBeVisible()
  await expect(page.getByText("A1 + A2 · 2 món CHƯA GỬI")).toHaveCount(0)
  const priceRow = page.getByRole("alertdialog").getByRole("listitem").first()
  await expect(priceRow.locator("s")).toHaveText("380.000đ")
  await expect(priceRow.locator("strong").last()).toHaveText("420.000đ")
  await page.getByRole("button", { name: "Xác nhận giá mới" }).click()

  // Xác nhận giá KHÔNG gửi đơn: vẫn đúng một request tới giờ.
  await page.clock.runFor(6_000)
  if (submissions.length !== 1) failures.push(`${viewport.name}: xác nhận giá đã tự gửi đơn`)
  await expect(page.getByRole("alert")).toContainText("Bấm Gửi đơn")
  await expect(page.getByText("420.000đ").first()).toBeVisible()

  // 5. Gửi lại nhưng mất trả lời giữa chừng: đơn thành "chưa rõ", gửi lại đúng mã cũ, vẫn một đơn.
  loseNextAnswer = true
  await page.getByRole("button", { name: "Gửi đơn" }).dblclick()
  await page.clock.runFor(5_500)
  await expect(page.getByText("A1 + A2 · 2 món, chưa rõ đã gửi chưa")).toBeVisible()
  await page.getByRole("button", { name: "Gửi lại: A1 + A2" }).click()
  await expect(page.getByText("Đã lên đơn cho A1 + A2 · 21:00", { exact: true })).toBeVisible()
  await expect(page.getByText(/chưa rõ đã gửi chưa/)).toHaveCount(0)
  await page.clock.runFor(1_000)
  if (submissions.length !== 3) failures.push(`${viewport.name}: ${submissions.length} request gửi đơn, mong đợi 3`)
  if (created.size !== 1) failures.push(`${viewport.name}: ${created.size} đơn được tạo, mong đợi 1`)
  if (JSON.stringify(submissions[1]) !== JSON.stringify(submissions[2])) {
    failures.push(`${viewport.name}: lần gửi lại khác lần đầu`)
  }
  if (submissions[0].idempotencyKey === submissions[1].idempotencyKey) {
    failures.push(`${viewport.name}: mã chống trùng không đổi sau khi giỏ đổi`)
  }
  for (const payload of submissions) {
    const fields = Object.keys(payload).sort().join(",")
    if (fields !== "idempotencyKey,lines,visitId") {
      failures.push(`${viewport.name}: payload gửi thêm trường ngoài hợp đồng (${fields})`)
    }
    for (const line of payload.lines) {
      const lineFields = Object.keys(line).sort().join(",")
      if (
        !["priceId,priceVersion,quantity,variantId", "note,priceId,priceVersion,quantity,variantId"].includes(
          lineFields,
        )
      ) {
        failures.push(`${viewport.name}: dòng đơn gửi thêm trường (${lineFields})`)
      }
    }
  }

  // 6. Mở lại Gọi món: giỏ trống, nháp và đơn chờ đã được dọn.
  await page.goto(`${base}/phucvu/phien/${VISIT_ID}/goi-mon`, { waitUntil: "networkidle" })
  await expect(page.getByRole("heading", { name: "Gọi món", exact: true })).toBeVisible()
  await expect(cartButton).toHaveCount(0)
  const outbox = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("waiter-outbox")))
  if (outbox.length) failures.push(`${viewport.name}: đơn chờ gửi còn lại sau khi gửi thành công`)
  const draftAfterSend = await page.evaluate((key) => sessionStorage.getItem(key), CART_KEY)
  if (draftAfterSend !== null) failures.push(`${viewport.name}: nháp giỏ còn lại sau khi gửi thành công`)

  const dimensions = await readOverflow(page)
  if (dimensions.scrollWidth > dimensions.clientWidth + 1 || dimensions.overflow.length) {
    failures.push(`${viewport.name}: horizontal overflow ${JSON.stringify(dimensions)}`)
  }
  await page.screenshot({ path: path.join(output, `${viewport.name}.png`), fullPage: false })
  await context.close()
}

// Mỗi khổ màn hình là một phiên riêng, chạy cùng lúc cho nhanh.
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
console.log(`Đạt: ${viewports.length} viewport, giỏ gọi món và gửi đơn; ảnh tại ${output}`)
