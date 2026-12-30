/** Hợp đồng với `/api/v1/spending`. Kiểu ở đây phải khớp `api/src/modules/spending/spending-view.repository.ts`. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { rangeProblem } from "@/features/accounting/period"
import { reportError } from "@/hooks/use-action"
import { httpClient } from "@/services"
import { useSession } from "@/state/session"

export type ProposalStatus = "PENDING" | "APPROVED" | "REJECTED" | "PAID"

export interface Proposal {
  id: number
  /** Số dùng trong `/duyệt 123`. */
  code: number
  status: ProposalStatus
  content: string
  /** `null` = chưa rõ số tiền. */
  amountVnd: number | null
  amountIsManual: boolean
  senderName: string
  sentAt: string
  decidedName: string | null
  decidedAt: string | null
  rejectReason: string | null
  paidName: string | null
  paidAt: string | null
  paidBeforeApproval: boolean
  editedAfterDecision: boolean
  receiptCount: number
  version: number
}
export interface StatusTotal {
  status: ProposalStatus
  count: number
  amountVnd: number
  unknownCount: number
}
export interface BotStatus {
  lastOkAt: string | null
  isStale: boolean
  isLinked: boolean
}
export interface ProposalList {
  items: Proposal[]
  /** Tính trên mọi trạng thái, kể cả khi đang lọc một trạng thái. */
  totals: StatusTotal[]
  senders: { key: string; name: string }[]
  bot: BotStatus
}
export interface SpendingEvent {
  id: number
  kind: string
  occurredAt: string
  actorName: string
  isFromWeb: boolean
  detail: Record<string, unknown>
}
export interface SpendingReceipt {
  id: number
  sentName: string
  sentAt: string
  hasImage: boolean
  willRetry: boolean
  lastCode: string | null
}
export interface ProposalDetail {
  proposal: Proposal
  events: SpendingEvent[]
  receipts: SpendingReceipt[]
}
export interface TelegramPerson {
  telegramUserId: number
  displayName: string
  canApprove: boolean
  canPay: boolean
  version: number
}

export interface Filter {
  from: string
  to: string
  /** Trống = mọi người gửi. */
  sender: string
  status: ProposalStatus | ""
  minVnd: number | null
  maxVnd: number | null
  unknown: boolean
}

/** `null` = lọc được. */
export function filterProblem({ from, to, minVnd, maxVnd, unknown }: Filter): string | null {
  const problem = rangeProblem({ from, to })
  if (problem || unknown || minVnd === null || maxVnd === null || minVnd <= maxVnd) return problem
  return "Số tiền từ phải nhỏ hơn hoặc bằng số tiền đến."
}

export function listPath({ from, to, sender, status, minVnd, maxVnd, unknown }: Filter): string {
  const params = new URLSearchParams({ from, to })
  if (sender) params.set("sender", sender)
  if (status) params.set("status", status)
  if (unknown) params.set("unknown", "1")
  else {
    if (minVnd !== null) params.set("min", String(minVnd))
    if (maxVnd !== null) params.set("max", String(maxVnd))
  }
  return `/proposals?${params}`
}

function client() {
  if (!httpClient) throw new Error("Trang này cần kết nối máy chủ.")
  return httpClient
}

function useSpendingQuery<T>(
  path: string,
  options: { enabled?: boolean; refetchInterval?: number; placeholderData?: typeof keepPreviousData } = {},
) {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  return useQuery({
    queryKey: ["spending", venueId, path],
    queryFn: () => client().get<T>(`/spending${path}`),
    ...options,
  })
}

/** Tự tải lại để dòng trạng thái bot và đề xuất mới luôn đúng khi trang để mở. */
export const useProposals = (filter: Filter) =>
  useSpendingQuery<ProposalList>(listPath(filter), {
    enabled: filterProblem(filter) === null,
    refetchInterval: 30_000,
    // Đổi bộ lọc thì giữ danh sách cũ tới khi có danh sách mới, để ô chọn người gửi không bị trống.
    placeholderData: keepPreviousData,
  })
export const useProposal = (id: number) =>
  useSpendingQuery<ProposalDetail>(`/proposals/${id}`, { refetchInterval: 30_000 })
export const usePeople = () => useSpendingQuery<{ people: TelegramPerson[] }>("/people")

export function useReceiptImage(proposalId: number, receiptId: number) {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  return useQuery({
    queryKey: ["spending-receipt", venueId, proposalId, receiptId],
    queryFn: async () => {
      const { receipt } = await client().get<{ receipt: { contentType: string; dataBase64: string } }>(
        `/spending/proposals/${proposalId}/receipts/${receiptId}`,
      )
      return `data:${receipt.contentType};base64,${receipt.dataBase64}`
    },
    staleTime: Infinity,
    gcTime: 60_000,
  })
}

/** Lỗi cũng tải lại: lỗi hay gặp nhất là người khác vừa sửa. */
function useSpendingMutation<T>(send: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: send,
    onError: reportError,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["spending"] }),
  })
}

export const useSetAmount = () =>
  useSpendingMutation(({ id, ...body }: { id: number; amountVnd: number; expectedVersion: number }) =>
    client().request("PATCH", `/spending/proposals/${id}/amount`, body),
  )
export const useSetPerson = () =>
  useSpendingMutation(({ telegramUserId, canApprove, canPay, version }: TelegramPerson) =>
    client().request("PATCH", `/spending/people/${telegramUserId}`, { canApprove, canPay, expectedVersion: version }),
  )
