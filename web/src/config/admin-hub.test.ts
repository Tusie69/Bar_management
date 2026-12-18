import { expect, it } from "vitest"
import { hubVenue } from "./admin-hub"

it("chỉ chọn quán theo đường dẫn của cổng quản trị", () => {
  const host = "admin.gam21ofhanoi.com"
  expect(hubVenue(host, "/v/11/admin/reports")?.name).toBe("MID9")
  expect(hubVenue(host, "/v/12/admin")?.name).toBe("Blank")
  expect(hubVenue(host, "/v/1/admin")?.name).toBe("21GAM")
  expect(hubVenue(host, "/v/99/admin")).toBeUndefined()
  expect(hubVenue("mid9.gam21ofhanoi.com", "/v/1/admin")).toBeUndefined()
})
