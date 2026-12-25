import { chromium } from "@playwright/test"

const base = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5173"
const launchOptions = {
  headless: true,
  ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
}
const browser = await chromium.launch(launchOptions)
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

let signedIn = false
let currentUser = "operator"
let csrfSeenOnLogout = false
let networkDown = false

const session = () => ({
  user: {
    id: currentUser === "owner" ? 9 : 7,
    username: currentUser,
    displayName: currentUser === "owner" ? "Chủ quán" : "Lễ tân",
    organizationId: 1,
    venueId: 1,
    roles: [currentUser === "owner" ? "OWNER" : "RECEPTIONIST"],
    accessLevel: null,
  },
  roles: [currentUser === "owner" ? "OWNER" : "RECEPTIONIST"],
  permissions:
    currentUser === "owner"
      ? [
          "reservation.create",
          "reservation.update",
          "reservation.cancel",
          "reservation.mark_no_show",
          "table.assign",
          "table.assign_override",
          "visit.checkin",
          "visit.walkin",
          "visit.move",
          "visit.combine",
          "visit.split",
          "visit.end",
          "visit.mark_paid",
          "waitlist.create",
          "waitlist.cancel",
          "waitlist.claim",
          "waitlist.record_contact",
          "waitlist.accept_offer",
          "hold.set_deadline",
          "hold.release",
          "customer.view_masked",
          "customer.phone.reveal",
          "booking.phone.call",
          "booking.phone.reveal",
          "customer.anonymize",
          "audit.read",
          "report.read",
          "venue.configure",
          "user.manage",
          "operation.undo",
        ]
      : [
          "reservation.create",
          "reservation.update",
          "reservation.cancel",
          "reservation.mark_no_show",
          "table.assign",
          "visit.checkin",
          "visit.walkin",
          "visit.move",
          "visit.combine",
          "visit.split",
          "visit.end",
          "waitlist.create",
          "waitlist.cancel",
          "waitlist.claim",
          "waitlist.record_contact",
          "waitlist.accept_offer",
          "hold.set_deadline",
          "hold.release",
          "customer.view_masked",
          "booking.phone.call",
          "operation.undo",
        ],
  csrfToken: "csrf-from-server",
  portal: currentUser === "owner" ? "admin" : "receptionist",
  expiresAt: "2026-10-29T00:00:00.000Z",
})

await page.route("**/api/v1/**", async (route) => {
  if (networkDown) return route.abort("connectionrefused")
  const request = route.request()
  const reqUrl = new URL(request.url())
  const path = reqUrl.pathname
  const reqDate = reqUrl.searchParams.get("date") ?? new Date().toISOString().slice(0, 10)
  const headers = { "access-control-allow-origin": base, "access-control-allow-credentials": "true" }

  if (path === "/api/v1/auth/me") {
    if (!signedIn) {
      return route.fulfill({
        status: 401,
        headers,
        json: { error: { code: "AUTHENTICATION_REQUIRED", message: "Vui lòng đăng nhập." } },
      })
    }
    return route.fulfill({ status: 200, headers, json: session() })
  }
  if (path === "/api/v1/auth/login") {
    const body = request.postDataJSON()
    if (body.password !== "correct-password") {
      return route.fulfill({
        status: 401,
        headers,
        json: { error: { code: "INVALID_CREDENTIALS", message: "Tên đăng nhập hoặc mật khẩu không hợp lệ." } },
      })
    }
    const allowedPortal = body.username === "owner" ? "admin" : "receptionist"
    if (body.portal !== allowedPortal) {
      return route.fulfill({
        status: 403,
        headers,
        json: { error: { code: "PORTAL_ACCESS_DENIED", message: "Tài khoản không được phép đăng nhập tại cổng này." } },
      })
    }
    currentUser = body.username
    signedIn = true
    return route.fulfill({
      status: 200,
      headers: { ...headers, "set-cookie": "21gam_session=fake; HttpOnly; Path=/api/v1; SameSite=Lax" },
      json: session(),
    })
  }
  if (path === "/api/v1/auth/logout") {
    csrfSeenOnLogout = request.headers()["x-csrf-token"] === "csrf-from-server"
    if (!csrfSeenOnLogout) {
      return route.fulfill({
        status: 403,
        headers,
        json: { error: { code: "CSRF_TOKEN_INVALID", message: "Sai CSRF" } },
      })
    }
    signedIn = false
    return route.fulfill({ status: 204, headers })
  }
  if (path === "/api/v1/tables/catalog") {
    return route.fulfill({
      status: 200,
      headers,
      json: {
        venue: {
          id: 1,
          version: 1,
          name: "21GAM",
          timezone: "Asia/Ho_Chi_Minh",
          businessDayStartLocal: "17:00:00",
          businessDayCutoffLocal: "05:00:00",
          lateWarningMinutes: 15,
          noShowWarningMinutes: 30,
          waitlistHoldDefaultMinutes: 30,
          waitlistClaimLeaseSeconds: 300,
          reservationHoldPolicy: "SEQUENTIAL",
          reservationWindowMinutes: null,
          groupSymbolCount: 12,
          changeSeq: 1,
        },
        zones: [{ id: 1, version: 1, code: "A", name: "Khu A", isBookable: true, isWaitingArea: false }],
        tables: [
          {
            id: 1,
            version: 1,
            code: "A1",
            displayName: "Bàn A1",
            zoneId: 1,
            zoneCode: "A",
            kind: "TABLE",
            capacity: 4,
            seqNo: null,
            isSpare: false,
            status: "ACTIVE",
            x: 80,
            y: 654,
            width: 46,
            height: 32,
          },
          {
            id: 2,
            version: 1,
            code: "A10",
            displayName: "Bàn A10",
            zoneId: 1,
            zoneCode: "A",
            kind: "TABLE",
            capacity: 4,
            seqNo: null,
            isSpare: true,
            status: "ACTIVE",
            x: 231,
            y: 685,
            width: 38,
            height: 38,
          },
        ],
        combinations: [],
      },
    })
  }
  if (path === "/api/v1/bookings/sources") {
    return route.fulfill({ status: 200, headers, json: { sources: [{ code: "HOTLINE", name: "Hotline" }] } })
  }
  if (path === "/api/v1/tables") {
    return route.fulfill({
      status: 200,
      headers,
      json: {
        businessDate: reqDate,
        serverNow: new Date().toISOString(),
        changeSeq: "1",
        tables: [
          {
            tableId: 1,
            tableCode: "A1",
            catalogStatus: "ACTIVE",
            isSpare: false,
            displayState: "EMPTY",
            arrivalPhase: null,
            arrivalTime: null,
            minutesLate: 0,
            claim: null,
            groupId: null,
            groupDisplayCode: null,
            groupMemberTableIds: [],
            id: 1,
            code: "A1",
            state: "AVAILABLE",
            isBackup: false,
            activeVisit: null,
          },
          {
            tableId: 2,
            tableCode: "A10",
            catalogStatus: "ACTIVE",
            isSpare: true,
            displayState: "EMPTY",
            arrivalPhase: null,
            arrivalTime: null,
            minutesLate: 0,
            claim: null,
            groupId: null,
            groupDisplayCode: null,
            groupMemberTableIds: [],
            id: 2,
            code: "A10",
            state: "AVAILABLE",
            isBackup: true,
            activeVisit: null,
          },
        ],
        groups: [],
      },
    })
  }
  if (path === "/api/v1/bookings") {
    return route.fulfill({ status: 200, headers, json: { businessDate: reqDate, bookings: [] } })
  }
  if (path === "/api/v1/waitlist") {
    return route.fulfill({ status: 200, headers, json: { businessDate: reqDate, entries: [] } })
  }
  return route.fulfill({ status: 404, headers, json: { error: { code: "NOT_FOUND", message: "Không tìm thấy." } } })
})

const expectText = async (text) => page.getByText(text, { exact: false }).first().waitFor()

try {
  for (const viewport of [
    { width: 360, height: 800 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
  ]) {
    await page.setViewportSize(viewport)
    await page.goto(`${base}/receptionist/login`, { waitUntil: "domcontentloaded" })
    await expectText("Đăng nhập Lễ tân")
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    if (overflow) throw new Error(`Portal login overflows at ${viewport.width}px`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${base}/super-admin/login`, { waitUntil: "domcontentloaded" })
  await expectText("Cổng SuperAdmin đang xây dựng")
  await page.setViewportSize({ width: 1280, height: 800 })

  await page.goto(base, { waitUntil: "domcontentloaded" })
  await expectText("Đăng nhập Lễ tân")

  await page.getByLabel("Tên đăng nhập").fill("operator")
  await page.getByLabel("Mật khẩu", { exact: true }).fill("wrong")
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await expectText("Tên đăng nhập hoặc mật khẩu không hợp lệ")

  await page.getByLabel("Mật khẩu", { exact: true }).fill("correct-password")
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  try {
    await page.getByRole("group", { name: "Sơ đồ bàn, trạng thái hiện tại", exact: true }).waitFor({ timeout: 10_000 })
  } catch (error) {
    console.error(
      `Auth E2E floor diagnostic url=${page.url()} body=${(await page.locator("body").innerText()).slice(0, 1500)}`,
    )
    throw error
  }
  await page.getByRole("button", { name: /Bàn A10, Bàn sơ cua/ }).waitFor()

  await page.reload({ waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: /^Menu/ }).click()
  const account = page.getByRole("dialog", { name: "Tài khoản", exact: true })
  await account.getByText("Phiên đăng nhập", { exact: true }).waitFor()
  await account.getByText("Lễ tân", { exact: true }).first().waitFor()
  await account.getByRole("button", { name: "Đăng xuất", exact: true }).click()
  await expectText("Đăng nhập Lễ tân")
  if (!csrfSeenOnLogout) throw new Error("Logout did not send x-csrf-token")

  await page.goto(`${base}/admin/login`, { waitUntil: "domcontentloaded" })
  await expectText("Đăng nhập Quản trị")
  await page.getByLabel("Tên đăng nhập").fill("operator")
  await page.getByLabel("Mật khẩu", { exact: true }).fill("correct-password")
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await expectText("Tài khoản không được phép đăng nhập tại cổng này")

  await page.getByLabel("Tên đăng nhập").fill("owner")
  await page.getByLabel("Mật khẩu", { exact: true }).fill("correct-password")
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click()
  await page.getByTestId("admin-sidebar-footer").getByText("Chủ quán", { exact: true }).waitFor()
  if (await page.getByText("Lễ tân", { exact: true }).count())
    throw new Error("Previous account state leaked after account change")

  signedIn = false
  await page.reload({ waitUntil: "domcontentloaded" })
  await expectText("Đăng nhập Quản trị")

  networkDown = true
  await page.reload({ waitUntil: "domcontentloaded" })
  await expectText("Không thể khôi phục phiên")
  await expectText("Không thể kết nối tới máy chủ")

  console.log(
    "PASS auth bootstrap, invalid login, login, reload, CSRF logout, account change, revoked session, network error",
  )
} finally {
  await browser.close()
}
