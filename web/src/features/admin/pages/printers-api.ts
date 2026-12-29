/** Đợt 4 — đọc và lưu mục Máy in. Bản mô phỏng không có phần này, nên truy vấn đứng yên và mục tự ẩn. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { reportError } from "@/hooks/use-action"
import { httpClient } from "@/services"
import {
  printerUpdate,
  testResult,
  type PrintAgentView,
  type PrinterForm,
  type PrinterSettings,
  type PrinterStation,
} from "./printers-model"

const KEY = ["printer-settings"] as const

const client = () => {
  if (!httpClient) throw new Error("HTTP client chưa được cấu hình.")
  return httpClient
}

const waitingForTest = (settings: PrinterSettings | undefined) =>
  settings?.printers.some((row) => testResult(row.lastTest)?.waiting) === true

export function usePrinterSettings(allowed: boolean) {
  return useQuery({
    queryKey: KEY,
    queryFn: () => client().get<PrinterSettings>("/settings/printers"),
    enabled: allowed && httpClient !== null,
    // "Lần cuối thấy máy" phải tự mới; đang chờ tờ in thử thì hỏi nhanh hơn.
    refetchInterval: (query) => (waitingForTest(query.state.data) ? 2_000 : 20_000),
  })
}

/** Ba thao tác dưới đây đều trả về cả mục Máy in, nên ghi thẳng vào bộ nhớ đệm. */
function useSettingsMutation<T>(run: (input: T) => Promise<PrinterSettings>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: (next) => queryClient.setQueryData(KEY, next),
    onError: reportError,
  })
}

export const useSavePrinter = () =>
  useSettingsMutation((form: PrinterForm) =>
    client().put<PrinterSettings>("/settings/printers", { printers: [printerUpdate(form)] }),
  )

export const useTestPrinter = () =>
  useSettingsMutation((station: PrinterStation) =>
    client().post<PrinterSettings>(`/settings/printers/${station}/test`, {}),
  )

export const useRevokeAgent = () =>
  useSettingsMutation((agent: PrintAgentView) => client().delete<PrinterSettings>(`/settings/print-agents/${agent.id}`))

export function useCreateAgent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (name: string) =>
      client().post<{ agent: { id: number; name: string }; token: string }>("/settings/print-agents", { name }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: KEY }),
    onError: reportError,
    // Mã chỉ sống trên màn đang mở: không để lại trong bộ nhớ đệm.
    gcTime: 0,
  })
}
