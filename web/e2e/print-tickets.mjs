/**
 * In phiếu Bar/Bếp ở 21GAM: API, MySQL và chương trình in thật; hai máy in là hai cổng mạng giả trên máy này.
 *
 * - Đơn gửi trước khi nối máy in không bao giờ tự in ra.
 * - Quản lý tạo mã, khai hai máy in, In thử.
 * - Phục vụ gửi đơn → leader duyệt → mỗi quầy ra đúng một phiếu → trả một ly → Bar ra phiếu HUỶ.
 * - Máy in Bar tắt: Bếp vẫn in, màn Bar có dải đỏ, bấm In lại thì phiếu ra.
 * - Xong, Hoàn tác, rồi Xong thật. Chương trình in tắt: có dòng đỏ; mở lại thì in bù, giữ giờ gửi đơn.
 *
 * Mỗi phiếu nhận được so từng điểm ảnh với phiếu vẽ từ nội dung phải có. Dùng giờ thật, nên chạy trong giờ ca (17:00–05:00).
 * Kịch bản XOÁ SẠCH database `DB_NAME`, nên phải ghi lại đúng tên đó ở `E2E_WIPE_DB`.
 * Chạy: DB_NAME=x_test E2E_WIPE_DB=x_test pnpm -C web exec node e2e/print-tickets.mjs
 */
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, expect as baseExpect } from "@playwright/test"
import { renderTicket } from "../../print-agent/src/render.ts"
import { toPng } from "../../print-agent/test/support.ts"

const expect = baseExpect.configure({ timeout: 15_000 })
const root = fileURLToPath(new URL("../../", import.meta.url))
const apiDir = path.join(root, "api")
const webDir = path.join(root, "web")
const agentDir = path.join(root, "print-agent")
const apiUrl = "http://127.0.0.1:3342"
const webUrl = "http://127.0.0.1:5342"
const output = process.env.E2E_SHOTS ?? path.join(webDir, "e2e/.artifacts/print-tickets")
fs.mkdirSync(output, { recursive: true })
if (!process.env.DB_NAME?.endsWith("_test") || process.env.E2E_WIPE_DB !== process.env.DB_NAME)
  throw new Error("E2E_WIPE_DB must repeat the name of the *_test database this script may wipe")

const HOUR = 3_600_000
/** Ngày của ca: 05:00 mới sang ngày mới, giờ Việt Nam. */
const today = new Date(Date.now() + 7 * HOUR - 5 * HOUR).toISOString().slice(0, 10)
const password = randomBytes(24).toString("base64url")
const common = {
  ...process.env,
  NODE_ENV: "test",
  DB_HOST: "127.0.0.1",
  ORGANIZATION_ID: "1",
  VENUE_ID: "1",
  NO_SHOW_WORKER_ENABLED: "false",
  BUSINESS_DAY_WORKER_ENABLED: "false",
  MENU_ALLOW_PENDING_DEMO: "false",
  E2E_PASSWORD: password,
}
const tsx = path.join(apiDir, "node_modules/tsx/dist/cli.mjs")
const fixture = (command) => {
  const result = spawnSync(process.execPath, [tsx, "test/support/leader-e2e-fixture.ts", command], {
    cwd: apiDir,
    env: common,
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error(`fixture ${command} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
const prints = () => JSON.parse(fixture("prints").split("state=")[1].split("\n")[0])
const children = new Set()
const start = (args, cwd, env) => {
  const child = spawn(process.execPath, args, { cwd, env, stdio: "ignore", windowsHide: true })
  children.add(child)
  return child
}
const stop = (child) => {
  children.delete(child)
  if (child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
}
async function until(check, what, timeout = 60_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Hết giờ chờ ${what}`)
}
const waitFor = (url) =>
  until(
    () =>
      fetch(url).then(
        (response) => response.ok,
        () => false,
      ),
    url,
  )

/** Máy in giả: gom các dải ảnh `GS v 0` thành một phiếu, tới lệnh cắt giấy là xong. Tắt rồi bật lại cùng một cổng. */
class FakePrinter {
  slips = []
  #sockets = new Set()
  async on() {
    this.server = net.createServer((socket) => {
      const chunks = []
      this.#sockets.add(socket)
      socket.on("error", () => undefined)
      socket.on("data", (chunk) => chunks.push(chunk))
      socket.on("close", () => {
        this.#sockets.delete(socket)
        const slip = readSlip(Buffer.concat(chunks))
        if (slip) this.slips.push(slip)
      })
    })
    await new Promise((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(this.port ?? 0, "127.0.0.1", resolve)
    })
    this.port = this.server.address().port
    this.address = `127.0.0.1:${this.port}`
  }
  async off() {
    for (const socket of this.#sockets) socket.destroy()
    await new Promise((resolve) => this.server.close(resolve))
  }
}
function readSlip(data) {
  const parts = []
  let width = 0
  for (let at = data.indexOf("\x1dv0"); at >= 0;) {
    const rowBytes = data.readUInt16LE(at + 4)
    const size = rowBytes * data.readUInt16LE(at + 6)
    width = rowBytes * 8
    parts.push(data.subarray(at + 8, at + 8 + size))
    at = data.indexOf("\x1dv0", at + 8 + size)
  }
  const bits = Buffer.concat(parts)
  return bits.length ? { width, height: bits.length / (width / 8), bits: new Uint8Array(bits) } : null
}

const barPrinter = new FakePrinter()
const kitchenPrinter = new FakePrinter()
const agentHome = fs.mkdtempSync(path.join(os.tmpdir(), "in-phieu-e2e-"))
let shotNo = 0
/** Chờ đúng một phiếu mới ở máy in này và đúng nội dung này. */
async function expectSlip(printer, count, station, content) {
  await until(() => printer.slips.length >= count, `phiếu thứ ${count} ở ${station}`)
  assert.equal(printer.slips.length, count, `${station}: ra nhiều phiếu hơn số phải có`)
  const slip = printer.slips[count - 1]
  shotNo += 1
  const file = path.join(output, `giay-${String(shotNo).padStart(2, "0")}-${station}-${content.kind}.png`)
  fs.writeFileSync(file, toPng(slip))
  const wanted = renderTicket({
    ...{ id: 0, leaseId: "", station, reprint: false, paperMm: 58, printer: { kind: "NETWORK", address: "" } },
    ...content,
  })
  const same = wanted.height === slip.height && Buffer.compare(Buffer.from(wanted.bits), Buffer.from(slip.bits)) === 0
  if (!same) fs.writeFileSync(file.replace(".png", "-phai-la.png"), toPng(wanted))
  assert(same, `${file}: khác nội dung phải có`)
}

let browser
try {
  fixture("setup")
  await Promise.all([barPrinter.on(), kitchenPrinter.on()])
  start([tsx, "src/server.ts"], apiDir, {
    ...common,
    PORT: new URL(apiUrl).port,
    WEB_ORIGIN: webUrl,
    SESSION_CSRF_SECRET: randomBytes(32).toString("hex"),
    SESSION_COOKIE_SECURE: "false",
    SESSION_COOKIE_SAME_SITE: "lax",
    PHONE_ENCRYPTION_KEYS: `1:${randomBytes(32).toString("base64")}`,
    PHONE_HMAC_KEYS: `1:${randomBytes(32).toString("base64")}`,
    PHONE_ACTIVE_ENCRYPTION_KEY_ID: "1",
    PHONE_ACTIVE_HMAC_KEY_ID: "1",
  })
  const { NODE_ENV: _ignored, ...webEnv } = process.env
  start(
    [
      path.join(webDir, "node_modules/vite/bin/vite.js"),
      ...["--mode", "test", "--host", "127.0.0.1", "--port", new URL(webUrl).port, "--strictPort"],
    ],
    webDir,
    { ...webEnv, VITE_API_MODE: "http", VITE_API_BASE_URL: apiUrl, VITE_VENUE_ID: "1" },
  )
  await Promise.all([waitFor(`${apiUrl}/api/v1/health`), waitFor(webUrl)])
  browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  })

  const pageErrors = []
  const pages = new Map()
  async function device(name, portal, width, height) {
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: width < 700,
      hasTouch: width < 1200,
      locale: "vi-VN",
      timezoneId: "Asia/Ho_Chi_Minh",
    })
    const login = await context.request.post(`${apiUrl}/api/v1/auth/login`, {
      headers: { Origin: webUrl },
      data: { username: `leader_${name}`, password, portal },
    })
    assert(login.ok(), `${name} login: ${login.status()} ${await login.text()}`)
    const { csrfToken } = await login.json()
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000)
    page.on("pageerror", (error) => pageErrors.push(`${name}: ${error.message}`))
    pages.set(name, page)
    return {
      page,
      send: async (method, url, data) => {
        const response = await context.request.fetch(`${apiUrl}/api/v1${url}`, {
          method,
          headers: { Origin: webUrl, "X-CSRF-Token": csrfToken, "Idempotency-Key": crypto.randomUUID() },
          data,
        })
        assert(response.ok(), `${method} ${url}: ${response.status()} ${await response.text()}`)
        return response.status() === 204 ? null : response.json()
      },
      get: async (url) => (await context.request.get(`${apiUrl}/api/v1${url}`)).json(),
      shot: async (file) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert(wide <= 0, `${name}: trang tràn ngang ${wide} px ở ${file}`)
        await page.screenshot({ path: `${output}/${file}.png` })
      },
    }
  }

  try {
    const [manager, reception, hoa, lan, bar] = await Promise.all([
      device("quanly", "admin", 1280, 900),
      device("letan", "receptionist", 1280, 900),
      device("hoa", "waiter", 360, 780),
      device("lan", "waiter", 390, 780),
      device("bar", "preparation", 1024, 768),
    ])
    const { tables } = await reception.get("/tables/catalog")
    const seat = async (code) =>
      (
        await reception.send("POST", "/bookings/walk-ins", {
          partySize: 2,
          businessDate: today,
          tableIds: [tables.find((row) => row.code === code).id],
        })
      ).visitId
    const order = async (who, visitId, items) => {
      await who.page.goto(`${webUrl}/phucvu/phien/${visitId}/goi-mon`, { waitUntil: "load" })
      for (const item of items)
        await who.page
          .getByRole("button", { name: new RegExp(`^Gọi thêm một (phần )?${item}`) })
          .first()
          .tap()
      await who.page.getByRole("button", { name: /^Gửi · / }).tap()
      await who.page.waitForURL(/\/phucvu$/)
    }
    const barTicket = (code) =>
      bar.page
        .locator("[data-ticket-id]")
        .filter({ has: bar.page.getByText(code, { exact: true }) })
        .first()

    // 1. Chưa khai máy in: màn Bar y như trước, đơn vẫn xuống quầy.
    const visit1 = await seat("A1")
    await bar.page.goto(`${webUrl}/chebien`, { waitUntil: "load" })
    await order(hoa, visit1, ["Cocktail thử"])
    await expect(barTicket("A1")).toBeVisible({ timeout: 25_000 })
    await expect(bar.page.getByRole("switch", { name: "Dùng kèm phiếu giấy" })).toHaveCount(0)
    await expect(bar.page.locator("[data-printer-notice],[data-print-failed]")).toHaveCount(0)
    console.log("PASS chưa khai máy in: màn Bar như cũ")

    // 2. Quản lý tạo mã, khai hai máy in, In thử.
    const admin = manager.page
    await admin.goto(`${webUrl}/admin/settings`, { waitUntil: "load" })
    await admin.getByLabel("Thêm máy tính").fill("Máy Thu ngân")
    await admin.getByRole("button", { name: "Tạo mã" }).click()
    const token = await admin.locator("code.select-all").innerText()
    assert.match(token, /^\S{30,}$/)
    await admin.getByRole("button", { name: "Đã chép xong" }).click()
    await expect(admin.getByText(token)).toHaveCount(0)
    for (const [name, printer] of [
      ["Bar", barPrinter],
      ["Bếp", kitchenPrinter],
    ]) {
      const form = admin.getByRole("form", { name: `Máy in ${name}` })
      await form.getByRole("switch").click()
      await form.getByLabel("Địa chỉ máy in").fill("may-in")
      await form.getByRole("button", { name: `Lưu máy in ${name}` }).click()
      await expect(form.getByRole("alert")).toContainText("số IP")
      await form.getByLabel("Địa chỉ máy in").fill(printer.address)
      await form.getByRole("combobox", { name: "Máy tính chạy chương trình in" }).click()
      await admin.getByRole("option", { name: "Máy Thu ngân" }).click()
      await form.getByRole("button", { name: `Lưu máy in ${name}` }).click()
      await expect(admin.getByText(`Đã lưu máy in ${name}.`).first()).toBeVisible()
    }
    fs.writeFileSync(path.join(agentHome, "cau-hinh.json"), JSON.stringify({ apiUrl, token }))
    const runAgent = () =>
      start(["src/main.ts"], agentDir, { ...process.env, NODE_ENV: "test", IN_PHIEU_THU_MUC: agentHome })
    let agent = runAgent()
    await expect(admin.getByText("Đang kết nối")).toBeVisible({ timeout: 40_000 })
    const barForm = admin.getByRole("form", { name: "Máy in Bar" })
    await barForm.getByRole("button", { name: "In thử ở Bar" }).click()
    await expect(barForm.getByText(/đã gửi tới máy in/)).toBeVisible({ timeout: 30_000 })
    await until(() => barPrinter.slips.length === 1, "phiếu in thử")
    barPrinter.slips.length = 0
    await barForm.scrollIntoViewIfNeeded()
    await manager.shot("01-cau-hinh-may-in-1280")
    await admin.setViewportSize({ width: 390, height: 844 })
    await barForm.scrollIntoViewIfNeeded()
    await manager.shot("02-cau-hinh-may-in-390")
    await admin.setViewportSize({ width: 1280, height: 900 })
    console.log("PASS quản lý tạo mã, khai máy in, In thử ra giấy")

    // 3. Leader duyệt rồi mới in; đơn gửi trước khi nối máy in không ra giấy.
    let schedule = await manager.get("/service-teams")
    const idOf = (name) => schedule.people.find((person) => person.displayName === name).membershipId
    for (const [index, leader] of ["Lan", "Minh", "Chi", "Dũng"].entries())
      schedule = await manager.send("POST", "/service-teams", {
        name: `Nhóm ${index + 1}`,
        leaderMembershipId: idOf(leader),
        memberIds: index === 0 ? [idOf("Hoa")] : [],
        sortOrder: index,
        isActive: true,
      })
    const teams = Object.fromEntries(schedule.zones.map((zone, index) => [zone.code, schedule.teams[index].id]))
    await manager.send("PUT", `/service-teams/weeks/${schedule.weeks[0].weekStart}`, { teams })
    await manager.send("PUT", "/settings/leader-orders", { enabled: true })
    await Promise.all([hoa, lan].map((who) => who.page.goto(`${webUrl}/phucvu`, { waitUntil: "load" })))
    const visit2 = await seat("A2")
    await order(hoa, visit2, ["Cocktail thử", "Cocktail thử", "Đồ nhắm thử"])
    const badge = lan.page.getByRole("button", { name: "Đơn chờ: 1 việc cần duyệt" })
    await expect(badge).toBeVisible({ timeout: 25_000 })
    assert.deepEqual([barPrinter.slips.length, kitchenPrinter.slips.length], [0, 0], "chưa duyệt mà đã in")
    await badge.tap()
    await lan.page
      .getByRole("button", { name: /^Duyệt/ })
      .first()
      .tap()
    await expect(lan.page.getByText(/^Không có đơn nào chờ/)).toBeVisible()
    const sentAt = prints().find((row) => row.visitId === visit2).sentAt
    const slip = { kind: "TICKET", tableLabel: "A2", sentAt, orderedBy: "Hoa" }
    const cocktail = (quantity, note = null) => ({ quantity, name: "Cocktail thử (Ly)", note })
    const snack = { quantity: 1, name: "Đồ nhắm thử (Ly)", note: null }
    await expectSlip(barPrinter, 1, "BAR", { ...slip, lines: [cocktail(2)] })
    await expectSlip(kitchenPrinter, 1, "KITCHEN", { ...slip, lines: [snack] })
    console.log("PASS leader duyệt xong mỗi quầy ra đúng một phiếu; đơn trước khi nối máy in không ra")

    // 4. Trả một ly: Bar ra phiếu HUỶ, Bếp không.
    await hoa.page.goto(`${webUrl}/phucvu/orders/${visit2}`, { waitUntil: "load" })
    await hoa.page.getByRole("button", { name: /Đơn 1/ }).tap()
    await hoa.page
      .getByRole("button", { name: /Xin trả/ })
      .first()
      .tap()
    await hoa.page.getByLabel("Lý do (bắt buộc)").fill("Khách đổi ý")
    await hoa.page.getByRole("button", { name: "Gửi leader" }).tap()
    await expect(hoa.page.getByText(/^Đã gửi leader/).first()).toBeVisible()
    await lan.page.goto(`${webUrl}/phucvu/don-cho`, { waitUntil: "load" })
    await lan.page.getByRole("button", { name: /^Chưa pha/ }).tap()
    await lan.page.getByRole("button", { name: "Xác nhận", exact: true }).tap()
    await expectSlip(barPrinter, 2, "BAR", { ...slip, kind: "CANCEL", lines: [cocktail(1, "Còn lại 1")] })
    assert.equal(kitchenPrinter.slips.length, 1)
    console.log("PASS trả một ly: Bar ra phiếu HUỶ ghi số còn lại, Bếp không ra gì")

    // 5. Bật Dùng kèm phiếu giấy; máy in Bar tắt giữa chừng.
    await bar.page.reload({ waitUntil: "load" })
    await bar.page.getByRole("switch", { name: "Dùng kèm phiếu giấy" }).click()
    await expect(barTicket("A2").getByRole("button", { name: "Xong", exact: true })).toBeVisible()
    await barPrinter.off()
    const visit3 = await seat("A3")
    await order(lan, visit3, ["Cocktail thử", "Đồ nhắm thử"])
    const waiting = await until(() => prints().find((row) => row.visitId === visit3), "đơn A3 xuống quầy", 25_000)
    const slip3 = { kind: "TICKET", tableLabel: "A3", sentAt: waiting.sentAt, orderedBy: "Lan" }
    await expectSlip(kitchenPrinter, 2, "KITCHEN", { ...slip3, lines: [snack] })
    const barJob = () => prints().find((row) => row.visitId === visit3 && row.station === "BAR")
    await until(
      () => {
        fixture("hurry-prints")
        return barJob().status === "FAILED"
      },
      "phiếu Bar báo hỏng",
      90_000,
    )
    const strip = barTicket("A3").locator("[data-print-failed]")
    await expect(strip).toContainText("Chưa in được", { timeout: 25_000 })
    const done = barTicket("A3").getByRole("button", { name: "Xong", exact: true })
    for (const [width, height] of [
      [1024, 768],
      [768, 1024],
    ]) {
      await bar.page.setViewportSize({ width, height })
      const [button, card] = await Promise.all([done.boundingBox(), barTicket("A3").boundingBox()])
      assert(button.height >= 64, `nút Xong cao ${button.height} px ở ${width}`)
      assert(button.width >= card.width - 30, `nút Xong rộng ${button.width} trên thẻ ${card.width} ở ${width}`)
      await bar.shot(`03-bar-phieu-hong-${width}`)
    }
    await barPrinter.on()
    await strip.getByRole("button", { name: "In lại" }).tap()
    await expectSlip(barPrinter, 3, "BAR", { ...slip3, lines: [cocktail(1)] })
    await expect(strip).toHaveCount(0, { timeout: 25_000 })
    console.log("PASS máy in Bar tắt: Bếp vẫn in, màn Bar có dải đỏ, bấm In lại thì phiếu ra")

    // 6. Xong, hoàn tác, rồi Xong thật.
    await done.tap()
    const undo = barTicket("A3").getByRole("button", { name: "Hoàn tác" })
    await expect(undo).toBeVisible()
    await bar.page.waitForTimeout(900)
    await bar.shot("04-bar-hoan-tac-768")
    await undo.tap()
    await bar.page.waitForTimeout(5_500)
    await expect(done).toBeEnabled()
    await done.tap()
    await expect(bar.page.getByText(/^Đã xong, chờ lấy \(1\)$/)).toBeVisible({ timeout: 20_000 })
    const { tickets } = await bar.get("/preparation/BAR/tickets")
    assert.deepEqual(
      tickets.filter((ticket) => ticket.status === "READY").map((ticket) => ticket.visitId),
      [visit3],
    )
    await bar.shot("05-bar-da-xong-768")
    console.log("PASS Hoàn tác không gửi gì; Xong chuyển thẳng tới chờ lấy")

    // 7. Chương trình in tắt: dòng đỏ; mở lại thì in bù đúng giờ gửi.
    stop(agent)
    fixture("silence-printer")
    const notice = bar.page.getByText("Máy in Bar mất kết nối, làm theo màn hình")
    await expect(notice).toBeVisible({ timeout: 30_000 })
    const visit4 = await seat("A4")
    await order(lan, visit4, ["Cocktail thử"])
    await expect(barTicket("A4")).toBeVisible({ timeout: 25_000 })
    await bar.shot("06-bar-mat-ket-noi-768")
    await bar.page.setViewportSize({ width: 1024, height: 768 })
    await bar.shot("07-bar-mat-ket-noi-1024")
    assert.equal(barPrinter.slips.length, 3)
    // Qua phút khác, để thấy giờ trên giấy là giờ gửi đơn chứ không phải giờ in.
    const sent4 = prints().find((row) => row.visitId === visit4).sentAt
    await until(() => Math.floor(Date.now() / 60_000) > Math.floor(Date.parse(sent4) / 60_000), "sang phút mới", 70_000)
    agent = runAgent()
    await expectSlip(barPrinter, 4, "BAR", {
      ...{ kind: "TICKET", tableLabel: "A4", sentAt: sent4, orderedBy: "Lan" },
      lines: [cocktail(1)],
    })
    await expect(notice).toHaveCount(0, { timeout: 30_000 })
    console.log("PASS chương trình in tắt: có dòng đỏ, đơn vẫn lên màn; mở lại thì in bù, giữ giờ gửi")

    // 8. Cả buổi: đơn trước khi nối máy in không ra giấy, không phiếu nào in hai lần, mã không nằm trong nhật ký.
    const all = prints()
    assert.deepEqual(
      all.filter((row) => row.visitId === visit1).map((row) => [row.status, row.printed]),
      [["PENDING", 0]],
    )
    assert(all.filter((row) => row.visitId !== visit1).every((row) => row.status === "DELIVERED" && row.printed === 1))
    assert(!fs.readFileSync(path.join(agentHome, "nhat-ky.log"), "utf8").includes(token), "mã nằm trong nhật ký")
    assert.deepEqual(pageErrors, [], "lỗi trên trang")
    console.log("PASS mỗi phiếu ra đúng một lần; không lỗi trên trang")
  } catch (error) {
    for (const [name, page] of pages) await page.screenshot({ path: `${output}/failure-${name}.png` }).catch(() => {})
    throw error
  }
} finally {
  await browser?.close()
  for (const child of children) stop(child)
  await Promise.allSettled([barPrinter.off(), kitchenPrinter.off()])
  fs.rmSync(agentHome, { recursive: true, force: true })
  fixture("cleanup")
}
