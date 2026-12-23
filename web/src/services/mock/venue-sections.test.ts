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
