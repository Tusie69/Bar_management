import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef } from "react"
import { isOutcomeUnknown } from "@/features/payment/payment-submit"
import { isApiError, newIdempotencyKey } from "@/services"
import { refreshAll } from "@/services/live-refresh"

/**
 * Một thao tác tiền gửi máy chủ, chống bấm hai lần.
 *
 * Mất mạng giữa chừng thì không biết máy chủ đã ghi hay chưa: gửi lại đúng nội dung cũ sẽ dùng lại mã cũ, nên không ghi
 * lần hai. Đổi nội dung, hoặc máy chủ đã trả lời rõ ràng, thì lần sau là một yêu cầu mới.
 */
export function useMoneyAction<Input, Result>(
  run: (input: Input, idempotencyKey: string) => Promise<Result>,
  onDone?: (result: Result, input: Input) => void,
) {
  const queryClient = useQueryClient()
  const slot = useRef<{ signature: string; key: string } | null>(null)
  const mutation = useMutation({
    mutationFn: (input: Input) => {
      const signature = JSON.stringify(input)
      if (slot.current?.signature !== signature) slot.current = { signature, key: newIdempotencyKey() }
      return run(input, slot.current.key)
    },
    onSuccess: (result, input) => {
      slot.current = null
      onDone?.(result, input)
    },
    onError: (error) => {
      if (!isOutcomeUnknown(error)) slot.current = null
    },
    onSettled: () => refreshAll(queryClient),
  })
  return {
    submit: (input: Input) => {
      if (!mutation.isPending) mutation.mutate(input)
    },
    busy: mutation.isPending,
    error: mutation.error ? moneyErrorText(mutation.error) : null,
    result: mutation.data,
    reset: mutation.reset,
  }
}

export function moneyErrorText(error: unknown): string {
  if (isOutcomeUnknown(error))
    return "Mất kết nối, chưa biết đã lưu hay chưa. Bấm lại để kiểm tra, máy chủ không ghi hai lần."
  return isApiError(error) ? error.message : "Không lưu được. Thử lại."
}
