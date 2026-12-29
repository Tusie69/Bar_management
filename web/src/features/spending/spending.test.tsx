import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { buildXlsx } from "@/features/accounting/xlsx"
import type { Proposal, ProposalDetail, SpendingEvent } from "./spending-data"
import { filterProblem, listPath, type Filter } from "./spending-data"
import { eventText, parseAmountDigits, spendingSheets } from "./spending-format"
import { BotLine, ProposalDetailView, ProposalSummary } from "./spending-parts"

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: 7,
  code: 3,
  status: "PENDING",
  content: "cọc loa",
  amountVnd: 5_000_000,
  amountIsManual: false,
  senderName: "Nhân viên A",
  sentAt: "2026-12-25T12:00:00.000Z",
  decidedName: null,
  decidedAt: null,
  rejectReason: null,
  paidName: null,
  paidAt: null,
  paidBeforeApproval: false,
  editedAfterDecision: false,
  receiptCount: 0,
  version: 1,
  ...over,
})
const event = (kind: string, detail: Record<string, unknown> = {}): SpendingEvent => ({
  id: 1,
  kind,
  occurredAt: "2026-12-25T12:00:00.000Z",
  actorName: "Người duyệt",
  isFromWeb: false,
  detail,
})
const html = (node: ReactElement) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)
const summary = (over: Partial<Proposal>) => html(<ProposalSummary proposal={proposal(over)} />)

describe("một dòng đề xuất", () => {
  it.each([
    ["PENDING", "Chờ duyệt"],
    ["APPROVED", "Đã duyệt"],
    ["REJECTED", "Từ chối"],
    ["PAID", "Đã chi"],
  ] as const)("%s hiện là %s", (status, label) => {
    expect(summary({ status })).toContain(label)
  })

  it("chỉ hiện dấu cần chú ý khi có", () => {
    const plain = summary({})
    for (const label of ["Chi trước khi duyệt", "Tin đã sửa sau khi duyệt", "Chưa rõ số tiền"]) {
      expect(plain).not.toContain(label)
    }
    expect(plain).toContain("5.000.000")
    expect(summary({ status: "PAID", paidBeforeApproval: true })).toContain("Chi trước khi duyệt")
    expect(summary({ status: "APPROVED", editedAfterDecision: true })).toContain("Tin đã sửa sau khi duyệt")
    expect(summary({ amountVnd: null })).toContain("Chưa rõ số tiền")
  })

  it("nội dung từ Telegram là chữ thuần", () => {
    expect(summary({ content: "<img src=x onerror=alert(1)>" })).toContain("&lt;img src=x")
  })
})

describe("chi tiết", () => {
  const data = (over: Partial<ProposalDetail> = {}): ProposalDetail => ({
    proposal: proposal(),
    events: [event("PROPOSED", { content: "cọc loa", amount: 5_000_000 })],
    receipts: [],
    ...over,
  })
  const receipt = { id: 9, sentName: "Kế toán", sentAt: "2026-12-25T13:00:00.000Z", hasImage: false }

  it("chỉ người có quyền mới thấy ô sửa số tiền", () => {
    expect(html(<ProposalDetailView data={data()} canEditAmount />)).toContain("Sửa số tiền")
    expect(html(<ProposalDetailView data={data()} canEditAmount={false} />)).not.toContain("Sửa số tiền")
  })

  it("nói rõ khi ảnh chưa tải được và khi đã thôi thử", () => {
    const view = (willRetry: boolean) =>
      html(
        <ProposalDetailView
          data={data({ receipts: [{ ...receipt, willRetry, lastCode: "FILE_TOO_LARGE" }] })}
          canEditAmount={false}
        />,
      )
    expect(view(true)).toContain("Chưa tải được ảnh, bot đang thử lại")
    expect(view(false)).toContain("Không tải được ảnh. Xem ảnh trong nhóm Telegram.")
  })

  it("mỗi loại lịch sử có câu riêng, kèm bản cũ khi tin bị sửa", () => {
    expect(eventText(event("EDITED", { contentBefore: "mua 1 loa", contentAfter: "mua 2 loa" }))).toEqual({
      title: "Sửa tin",
      note: "Trước: mua 1 loa\nSau: mua 2 loa",
    })
    expect(eventText(event("AMOUNT_SET", { amountBefore: null, amountAfter: 2_000_000 })).note).toBe(
      "Chưa rõ số tiền → 2.000.000đ",
    )
    expect(eventText(event("REJECTED", { reason: "đắt" })).note).toBe("đắt")
    expect(eventText(event("DENIED", { text: "/duyệt" })).title).toBe("Gõ lệnh nhưng không có quyền")
    expect(eventText(event("DENIED", { photo: true, text: null })).title).toBe(
      "Gửi ảnh nhưng chưa được khai là Kế toán",
    )
    for (const kind of ["PROPOSED", "EDITED_LATE", "APPROVED", "PAID", "RECEIPT", "IGNORED"]) {
      expect(eventText(event(kind)).title, kind).not.toBe(kind)
    }
  })
})

describe("dòng trạng thái bot", () => {
  const line = (over: object) =>
    html(<BotLine bot={{ lastOkAt: "2026-12-25T12:00:00.000Z", isStale: false, isLinked: true, ...over }} />)

  it("đỏ khi quá 10 phút, và nói rõ khi chưa chạy hoặc chưa gắn nhóm", () => {
    expect(line({})).toContain("Bot nhận tin lần cuối lúc 19:00")
    expect(line({})).not.toContain('role="alert"')
    expect(line({ isStale: true })).toContain('role="alert"')
    expect(line({ isStale: true, lastOkAt: null })).toContain("Bot chưa chạy lần nào")
    expect(line({ isLinked: false })).toContain("Chưa gắn nhóm Telegram")
  })
})

describe("bộ lọc", () => {
  const filter: Filter = {
    from: "2026-12-01",
    to: "2026-12-31",
    sender: "",
    status: "",
    minVnd: null,
    maxVnd: null,
    unknown: false,
  }

  it("chỉ gửi những gì đã chọn", () => {
    expect(listPath(filter)).toBe("/proposals?from=2026-12-01&to=2026-12-31")
    expect(listPath({ ...filter, sender: "503", status: "PAID", minVnd: 0, maxVnd: 5 })).toBe(
      "/proposals?from=2026-12-01&to=2026-12-31&sender=503&status=PAID&min=0&max=5",
    )
    // Tin chưa rõ số tiền thì không có khoảng tiền nào khớp.
    expect(listPath({ ...filter, unknown: true, minVnd: 1, maxVnd: 5 })).toBe(
      "/proposals?from=2026-12-01&to=2026-12-31&unknown=1",
    )
  })

  it("chặn khoảng ngược trước khi gửi", () => {
    expect(filterProblem(filter)).toBeNull()
    expect(filterProblem({ ...filter, from: "2027-01-01" })).not.toBeNull()
    expect(filterProblem({ ...filter, minVnd: 6, maxVnd: 5 })).not.toBeNull()
    expect(filterProblem({ ...filter, minVnd: 6, maxVnd: 5, unknown: true })).toBeNull()
  })

  it("nhập được số tiền từ 1 tỷ trở lên, không âm thầm cắt bớt chữ số", () => {
    expect(parseAmountDigits("1.500.000.000")).toBe(1_500_000_000)
    expect(parseAmountDigits("")).toBeNull()
  })
})

describe("file Excel", () => {
  const rows = [
    proposal({ content: '=HYPERLINK("http://x")', senderName: "+Tên" }),
    proposal({ code: 4, status: "PAID", amountVnd: null, paidBeforeApproval: true }),
  ]
  const totals = [{ status: "PENDING" as const, count: 1, amountVnd: 5_000_000, unknownCount: 0 }]
  const text = new TextDecoder().decode(buildXlsx(spendingSheets(rows, totals)))

  it("nội dung bắt đầu bằng dấu = là chữ, không thành công thức", () => {
    expect(text).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(')
    expect(text).not.toContain("<f>")
  })

  it("có dấu cần chú ý và tổng theo trạng thái", () => {
    expect(text).toContain("Chưa rõ số tiền, Chi trước khi duyệt")
    expect(text).toContain("<v>5000000</v>")
    expect(text).not.toContain("NaN")
  })
})
