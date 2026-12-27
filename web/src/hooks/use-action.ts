/**
 * Runs a mutation with consistent UX:
 * - success toast that is honest about the mock ("bản mô phỏng"),
 *   with an inline Undo when the operation is undoable;
 * - OVERRIDE_REQUIRED -> asks for a reason, then retries once;
 * - data changed on another device -> conflict dialog naming who changed what;
 * - a rule the server refused (cross-zone merge…) -> short error toast (`error-presentation.ts`);
 * - everything else -> error toast.
 */
import { useQueryClient } from "@tanstack/react-query"
import { useCallback, useRef, useState } from "react"
import { toast } from "sonner"
import type { MutationResult } from "@/domain/models"
import { api, isApiError } from "@/services"
import { refreshAll } from "@/services/live-refresh"
import { useUi } from "@/state/ui"
import { errorPresentation } from "./error-presentation"

/**
 * Codes where the server refused the write until an operator takes
 * responsibility. Each maps to the confirmation flag the retry carries, so the
 * decision is recorded on the server and audited there, not assumed in the browser.
 */
const CONFIRM_REQUIRED: Record<string, { key: keyof ActionConfirmations; title: string; confirmLabel: string }> = {
  SPARE_TABLE_OVERRIDE_REQUIRED: {
    key: "spareOverrideConfirmed",
    title: "Có bàn sơ cua trong cụm",
    confirmLabel: "Vẫn ghép bàn sơ cua",
  },
  // 13/12/2026: đổi chỗ khách đang ngồi với booking chỉ định bàn / sát giờ: chỉ cảnh báo, không chặn.
  SWAP_CONFIRMATION_REQUIRED: {
    key: "swapWarningsConfirmed",
    title: "Đổi chỗ có lưu ý",
    confirmLabel: "Vẫn đổi chỗ",
  },
  // 27/12/2026: lượt đang gắn người khác; chỉ chuyển lượt này, không gộp hai hồ sơ.
  CUSTOMER_TRANSFER_CONFIRM_REQUIRED: {
    key: "customerTransferConfirmed",
    title: "Chuyển sang khách khác?",
    confirmLabel: "Chuyển khách",
  },
}

export interface ActionConfirmations {
  capacityOverrideConfirmed?: boolean
  spareOverrideConfirmed?: boolean
  swapWarningsConfirmed?: boolean
  customerTransferConfirmed?: boolean
}

function ruleDescription(code: string, message: string | undefined): string | undefined {
  if (code === "PERMISSION_DENIED") return "Quyền do máy chủ kiểm tra (RBAC)."
  if (code === "GROUP_SYMBOL_UNAVAILABLE" || code === "NO_SYMBOL_AVAILABLE") {
    return "Ký hiệu được trả lại khi một nhóm tan. Tách một nhóm đã xong, hoặc tăng “Số ký hiệu ghép bàn trong ca” ở Cài đặt."
  }
  return message
}

export const MOCK_NOTE = "Bản mô phỏng: chỉ cập nhật dữ liệu trên máy này, chưa gửi máy chủ."

export function reportError(e: unknown) {
  const ui = useUi.getState()
  if (isApiError(e)) {
    const shown = errorPresentation(e.code, e.status)
    if (shown.kind === "dialog") {
      ui.showConflict({
        title: shown.title,
        message: e.message,
        by: typeof e.details.by === "string" ? e.details.by : undefined,
        hint:
          e.code === "UNDO_CONFLICT_MODIFIED"
            ? "Thao tác gốc vẫn giữ nguyên. Kiểm tra lại trên sơ đồ rồi xử lý thủ công nếu cần. Liên hệ đã gửi cho khách (gọi, Zalo) không hoàn tác được."
            : e.code === "TABLE_CONFLICT"
              ? "Chọn bàn khác, nhận trước xếp sau, hoặc thêm khách vào danh sách chờ."
              : undefined,
      })
      return
    }
    // Luật từ chối: một thông báo ngắn. Có tiêu đề riêng thì tiêu đề trên, câu chi tiết dưới.
    toast.error(shown.title ?? e.message, { description: ruleDescription(e.code, shown.title ? e.message : undefined) })
    return
  }
  toast.error("Có lỗi không mong muốn", { description: e instanceof Error ? e.message : String(e) })
}

export async function undoOperation(id: number, summary: string) {
  const ui = useUi.getState()
  try {
    const res = await api.undo(id)
    ui.pushRedo({ id: res.operationId!, summary })
    toast.success(`Đã hoàn tác: ${summary}`, { description: api.mode === "mock" ? MOCK_NOTE : undefined })
    return true
  } catch (e) {
    reportError(e)
    return false
  }
}

/** 14/12/2026: id + thời gian cho thông báo thành công (sơ đồ giữ một thông báo Hoàn tác duy nhất). */
export interface ActionToastOptions {
  /** Gọi lúc hiện thông báo: ẩn cái cũ cùng nhóm và trả id mới. */
  nextId: () => string
  durationMs: number
}

export function useAction(defaults: { toast?: ActionToastOptions } = {}) {
  // Phụ thuộc theo giá trị (không theo object): `useAction({ toast: {...} })` tạo object mới mỗi lần vẽ.
  const defaultNextId = defaults.toast?.nextId
  const defaultToastMs = defaults.toast?.durationMs
  const qc = useQueryClient()
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)

  const run = useCallback(
    async <T extends MutationResult>(
      fn: (overrideReason?: string, confirmations?: ActionConfirmations) => Promise<T>,
      opts: { silent?: boolean; toast?: ActionToastOptions } = {},
    ): Promise<T | null> => {
      const toastOptions =
        opts.toast ??
        (defaultNextId !== undefined && defaultToastMs !== undefined
          ? { nextId: defaultNextId, durationMs: defaultToastMs }
          : undefined)
      if (inFlight.current) return null
      inFlight.current = true
      setPending(true)
      try {
        let result: T
        // One pass per distinct confirmation the server can ask for, so a request
        // needing both capacity and spare confirmation still resolves, and a server
        // that keeps asking cannot loop.
        const confirmations: ActionConfirmations = {}
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await fn(undefined, confirmations)
            break
          } catch (e) {
            const needed = isApiError(e) ? CONFIRM_REQUIRED[e.code] : undefined
            if (needed && !confirmations[needed.key] && attempt <= Object.keys(CONFIRM_REQUIRED).length) {
              const accepted = await useUi.getState().askConfirm({
                title: needed.title,
                message: (e as { message: string }).message,
                confirmLabel: needed.confirmLabel,
              })
              // Declining saves nothing: the server already refused the write.
              if (!accepted) return null
              confirmations[needed.key] = true
              continue
            }
            if (api.mode === "mock" && isApiError(e) && e.code === "OVERRIDE_REQUIRED") {
              const reason = await useUi.getState().askOverride(e.message)
              if (!reason) return null
              result = await fn(reason, confirmations)
              break
            }
            throw e
          }
        }
        const ui = useUi.getState()
        if (result.undoable && result.operationId) {
          ui.pushUndo({ id: result.operationId, summary: result.summary })
          useUi.setState({ redoStack: [] })
        }
        if (!opts.silent) {
          toast.success(result.summary, {
            ...(toastOptions ? { id: toastOptions.nextId(), duration: toastOptions.durationMs } : {}),
            description: api.mode === "mock" ? MOCK_NOTE : undefined,
            action:
              result.undoable && result.operationId
                ? {
                    label: "Hoàn tác",
                    onClick: () => {
                      const stack = useUi.getState().undoStack
                      useUi.setState({ undoStack: stack.filter((i) => i.id !== result.operationId) })
                      void undoOperation(result.operationId!, result.summary)
                    },
                  }
                : undefined,
          })
        }
        return result
      } catch (e) {
        reportError(e)
        return null
      } finally {
        inFlight.current = false
        // Keep the action pending until active screens have fresh data. Forms
        // close only after this resolves, so counters do not briefly show the
        // value from before the write.
        try {
          await refreshAll(qc)
        } finally {
          setPending(false)
        }
      }
    },
    [qc, defaultNextId, defaultToastMs],
  )

  return { run, pending }
}
