/** Các bước của hộp nhập file iPOS (D07 hoặc file món): chọn file, xem trước, rồi nhập. Không đụng React nên test được từng bước. */
import type { DateRange } from "./accounting-data"
import type { DetailPreview, ImportPreview, ImportResult } from "./ipos-data"
import { rangeProblem } from "./period"

export interface ImportCalls {
  preview: (file: File, period?: DateRange) => Promise<ImportPreview | DetailPreview>
  save: (file: File, period: DateRange, sha256: string) => Promise<ImportResult>
}
export interface ImportState {
  file: File | null
  preview: ImportPreview | DetailPreview | null
  period: DateRange | null
  /** File không ghi khoảng ngày nên người nhập phải kiểm và tích xác nhận. */
  needsConfirm: boolean
  confirmed: boolean
  busy: "preview" | "save" | null
  error: string | null
}

const EMPTY: ImportState = {
  file: null,
  preview: null,
  period: null,
  needsConfirm: false,
  confirmed: false,
  busy: null,
  error: null,
}
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Có lỗi không mong muốn. Hãy thử lại.")

export const canSubmit = (state: ImportState) =>
  state.preview !== null && state.busy === null && (!state.needsConfirm || state.confirmed)

/** `onUncertain`: lưu báo lỗi, nhưng mất mạng giữa chừng thì máy chủ có thể đã lưu, nên số trên màn hình cần tải lại. */
export function createImportFlow(calls: ImportCalls, onSaved: (result: ImportResult) => void, onUncertain: () => void) {
  let state = EMPTY
  /** Mỗi lần xem trước một số; câu trả lời của lần cũ bị bỏ. */
  let turn = 0
  const listeners = new Set<() => void>()
  const set = (next: Partial<ImportState>) => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }

  async function runPreview(file: File, period?: DateRange) {
    const mine = ++turn
    set({ busy: "preview", preview: null, confirmed: false, error: null })
    try {
      const preview = await calls.preview(file, period)
      if (mine !== turn) return
      const { from, to } = preview.period
      const needsConfirm = "source" in preview.period && preview.period.source === "BILLS"
      set({ busy: null, preview, period: { from, to }, needsConfirm })
    } catch (error) {
      if (mine === turn) set({ busy: null, error: messageOf(error) })
    }
  }

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Mở lại hộp thì bắt đầu từ đầu. */
    reset: () => {
      turn += 1
      set(EMPTY)
    },
    choose: async (file: File) => {
      if (state.busy === "save") return
      set({ ...EMPTY, file })
      await runPreview(file)
    },
    setPeriod: async (period: DateRange) => {
      if (state.busy === "save" || !state.file) return
      const problem = rangeProblem(period)
      set({ period })
      if (!problem) return runPreview(state.file, period)
      turn += 1
      set({ busy: null, preview: null, confirmed: false, error: problem })
    },
    confirm: (confirmed: boolean) => set({ confirmed }),
    submit: async () => {
      const { file, preview, period } = state
      if (!canSubmit(state) || !file || !preview || !period) return
      set({ busy: "save", error: null })
      try {
        const result = await calls.save(file, period, preview.sha256)
        set(EMPTY)
        onSaved(result)
      } catch (error) {
        set({ busy: null, error: messageOf(error) })
        onUncertain()
      }
    },
  }
}
export type ImportFlow = ReturnType<typeof createImportFlow>
