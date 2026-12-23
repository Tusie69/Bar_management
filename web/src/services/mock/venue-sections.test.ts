import { expect, it } from "vitest"
import { DEMO_USERS } from "./seed"
import { MockGamApi } from "./server"

it("đợt 2: cấu hình theo quán đọc lại đúng giá trị vừa lưu", async () => {
  const api = new MockGamApi()
  api.setSession(DEMO_USERS.find((user) => user.role === "OWNER")!)
  expect(await api.getVenueSettings()).toMatchObject({ vatRateBasisPoints: 800 })
  await api.updateVenueSection("vat", { vatRateBasisPoints: 850 })
  expect(await api.getVenueSettings()).toMatchObject({ vatRateBasisPoints: 850 })
  await api.updateVenueSection("invoice", { address: "Số 1" })
  await api.updateVenueSection("ordering", { defaultCategoryCode: "BEER", quickNotes: null })
  expect(await api.getVenueSettings()).toMatchObject({
    vatRateBasisPoints: 850,
    invoice: { address: "Số 1" },
    ordering: { defaultCategoryCode: "BEER", quickNotes: null },
  })
})

it("bản mô phỏng: Admin sửa được mục đợt 2, không sửa được mục cũ; Lễ tân không sửa được gì", async () => {
  const api = new MockGamApi()
  api.setSession({ ...DEMO_USERS[0]!, role: "ADMIN" })
  await api.updateVenueSection("vat", { vatRateBasisPoints: 900 })
  const settings = await api.getVenueSettings()
  expect(settings).toMatchObject({ vatRateBasisPoints: 900 })
  await expect(
    api.updateVenueSettings({ quickTimes: settings.quickTimes, upcomingMinutes: 11, noShowMinutes: 30 }),
  ).rejects.toThrow()
  api.setSession(DEMO_USERS.find((user) => user.role === "RECEPTIONIST")!)
  await expect(api.updateVenueSection("vat", { vatRateBasisPoints: 700 })).rejects.toThrow()
  await expect(api.getPaymentAccount()).rejects.toThrow()
})
