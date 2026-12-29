import { StrictMode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it } from "vitest"
import { createBackStack, useBackLayer, type BackHistory, type BackResult } from "./use-back-layer"

interface Entry {
  page: string
  depth: number
}

/** Lịch sử giả: `go` chạy trễ như trình duyệt thật, `back()` là nút Back của máy. */
class FakeHistory implements BackHistory {
  entries: Entry[] = [
    { page: "login", depth: 0 },
    { page: "map", depth: 0 },
  ]
  index = 1
  pushes = 0
  private moves: number[] = []
  private listener: (() => void) | null = null
  private timers: Array<() => void> = []
  private timeouts: Array<() => void> = []

  get current() {
    return this.entries[this.index]!
  }
  depth = () => this.current.depth
  page = () => this.current.page
  push = (depth: number) => {
    this.pushes += 1
    this.entries = [...this.entries.slice(0, this.index + 1), { page: this.current.page, depth }]
    this.index += 1
  }
  go = (delta: number) => {
    this.moves.push(delta)
  }
  subscribe = (listener: () => void) => {
    this.listener = listener
  }
  defer = (run: () => void, ms = 0) => {
    ;(ms > 0 ? this.timeouts : this.timers).push(run)
  }

  /** Router chuyển trang: thêm một mục không có dấu. */
  navigate(page: string) {
    this.entries = [...this.entries.slice(0, this.index + 1), { page, depth: 0 }]
    this.index += 1
  }
  /** Bấm Back, chưa cho ứng dụng kịp dọn. */
  pressBack() {
    this.move(-1)
  }
  back() {
    this.pressBack()
    this.settle()
  }
  private move(delta: number) {
    const next = this.index + delta
    if (next < 0 || next >= this.entries.length) return
    this.index = next
    this.listener?.()
  }
  settle() {
    for (let guard = 0; this.timers.length || this.moves.length || this.timeouts.length; guard += 1) {
      if (guard > 50) throw new Error("Lịch sử không đứng yên")
      if (this.timers.length) this.timers.shift()!()
      else if (this.moves.length) this.move(this.moves.shift()!)
      else this.timeouts.shift()!()
    }
  }
}

let history: FakeHistory
let stack: ReturnType<typeof createBackStack>
let log: string[]

const layer = (name: string, result: BackResult = "close") =>
  stack.open(() => {
    log.push(name)
    return result
  })

beforeEach(() => {
  history = new FakeHistory()
  stack = createBackStack(history)
  log = []
})

describe("nút Back lùi từng lớp", () => {
  it("lớp mở sau đóng trước, hết lớp thì Back mới rời trang", () => {
    layer("bàn")
    history.settle()
    layer("ghi chú")
    history.settle()
    expect(history.depth()).toBe(2)

    history.back()
    expect(log).toEqual(["ghi chú"])
    history.back()
    expect(log).toEqual(["ghi chú", "bàn"])
    expect(history.current).toEqual({ page: "map", depth: 0 })

    history.back()
    expect(log).toHaveLength(2)
    expect(history.page()).toBe("login")
  })

  it("lớp trả lời stay thì vẫn mở, Back lần sau vẫn tới nó", () => {
    layer("đang lưu", "stay")
    history.settle()
    history.back()
    history.back()
    expect(log).toEqual(["đang lưu", "đang lưu"])
    expect(history.current).toEqual({ page: "map", depth: 1 })
  })

  it("stay dùng lại mục cũ, không đẩy mục mới khi người dùng chưa chạm màn hình", () => {
    // Chrome Android bỏ qua mục lịch sử được đẩy khi chưa có thao tác chạm.
    layer("form", "stay")
    history.settle()
    history.back()
    expect(history.pushes).toBe(1)
  })

  it("form còn nguyên khi Back đóng hộp hỏi", () => {
    let asking: (() => void) | null = null
    stack.open(() => {
      log.push("hỏi")
      asking = stack.open(() => {
        log.push("đóng hộp hỏi")
        return "close"
      })
      return "stay"
    })
    history.settle()
    history.back()
    expect(asking).not.toBeNull()
    expect(history.depth()).toBe(2)
    history.back()
    expect(log).toEqual(["hỏi", "đóng hộp hỏi"])
    expect(history.depth()).toBe(1)
  })

  it("đóng bằng nút trên màn hình không đóng lớp dưới, không để lại dấu", () => {
    layer("bàn")
    const closeNote = layer("ghi chú")
    history.settle()
    closeNote()
    history.settle()
    expect(log).toEqual([])
    expect(history.depth()).toBe(1)
    history.back()
    expect(log).toEqual(["bàn"])
  })

  it("gỡ hết lớp đột ngột thì sạch dấu", () => {
    const a = layer("a")
    const b = layer("b")
    history.settle()
    a()
    b()
    history.settle()
    expect(history.current).toEqual({ page: "map", depth: 0 })
    history.back()
    expect(history.page()).toBe("login")
    expect(log).toEqual([])
  })

  it("StrictMode gắn, gỡ, gắn lại chỉ đẩy một dấu", () => {
    layer("a")()
    layer("a")
    history.settle()
    expect(history.pushes).toBe(1)
    expect(history.depth()).toBe(1)
  })

  it("đóng cửa sổ này mở cửa sổ kia cùng lúc thì lịch sử không đổi", () => {
    const closeTable = layer("bàn")
    history.settle()
    closeTable()
    layer("form")
    history.settle()
    expect(history.pushes).toBe(1)
    history.back()
    expect(log).toEqual(["form"])
  })

  it("bấm Back hai lần liền: form về cửa sổ bàn, rồi về sơ đồ, không thoát", () => {
    // Form mở từ cửa sổ bàn giữ sẵn chỗ của cửa sổ bàn bên dưới.
    let closePlace = () => {}
    closePlace = layer("chỗ của bàn")
    stack.open(() => {
      log.push("form")
      closePlace()
      layer("bàn")
      return "close"
    })
    history.settle()
    const pushes = history.pushes
    history.pressBack()
    history.pressBack()
    history.settle()
    expect(log).toEqual(["form", "bàn"])
    expect(history.pushes).toBe(pushes)
    expect(history.current).toEqual({ page: "map", depth: 0 })
  })

  it("chuyển trang khi đang mở lớp: không lùi mất trang mới", () => {
    const close = layer("sửa booking")
    history.settle()
    history.navigate("list")
    close()
    history.settle()
    expect(history.page()).toBe("list")
    // Back một lần về hẳn trang cũ, không kẹt ở dấu thừa.
    history.back()
    expect(history.current).toEqual({ page: "map", depth: 0 })
    expect(log).toEqual([])
  })

  it("trình duyệt nhảy qua hai mục vẫn chỉ đóng một lớp", () => {
    layer("bàn")
    layer("ghi chú")
    history.settle()
    history.go(-2)
    // Lượt nhảy này là của trình duyệt, không phải của ứng dụng.
    history.settle()
    expect(log).toEqual(["ghi chú"])
    expect(history.depth()).toBe(1)
  })

  it("tải lại trang còn dấu cũ thì dọn khi khởi động", () => {
    history.push(1)
    history.push(2)
    createBackStack(history)
    history.settle()
    expect(history.current).toEqual({ page: "map", depth: 0 })
  })

  it("trình duyệt không nhảy được thì sau một lúc vẫn đủ dấu", () => {
    layer("form", "stay")
    history.settle()
    history.pressBack()
    history.entries.length = history.index + 1 // mục phía trước đã mất
    history.settle()
    expect(history.depth()).toBe(1)
  })

  it("gỡ một lớp hai lần không ảnh hưởng lớp khác", () => {
    const a = layer("a")
    a()
    layer("b")
    a()
    history.settle()
    expect(history.depth()).toBe(1)
    history.back()
    expect(log).toEqual(["b"])
  })
})

describe("useBackLayer", () => {
  it("dựng được phía máy chủ, không cần window", () => {
    const Screen = () => {
      useBackLayer({ open: true, onBack: () => "close" })
      return <p>ok</p>
    }
    expect(
      renderToStaticMarkup(
        <StrictMode>
          <Screen />
        </StrictMode>,
      ),
    ).toBe("<p>ok</p>")
  })
})
