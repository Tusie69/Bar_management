import { describe, expect, it } from "vitest"
import { freshKeys } from "./alert-sound"

describe("tiếng báo khi có việc mới", () => {
  it("lần tải đầu không kêu; việc mới kêu một lần; việc mất rồi có lại không kêu lại", () => {
    const first = freshKeys(null, ["a", "b"])
    expect(first.fresh).toEqual([])
    const second = freshKeys(first.seen, ["b", "c"])
    expect(second.fresh).toEqual(["c"])
    expect(freshKeys(second.seen, ["a", "c"]).fresh).toEqual([])
  })
})
