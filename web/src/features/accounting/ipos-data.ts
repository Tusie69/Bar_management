/** Mã 406 — hợp đồng với `/api/v1/accounting/ipos`. Kiểu ở đây phải khớp `api/src/modules/ipos/`. */
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { reportError } from "@/hooks/use-action"
import { httpClient } from "@/services"
import { rangeQuery, useAccountingQuery, type DateRange } from "./accounting-data"

export interface IposMoney {
  bills: number
  goodsVnd: number
  discountVnd: number
  feeVnd: number
  vatVnd: number
  roundingVnd: number
  totalVnd: number
  methods: Record<string, number>
}
export type IposNightStatus = "MATCHED" | "DIFFERENT" | "NO_APP_BILLS" | "NO_IPOS_FILE"
export interface IposNight {
  night: string
  status: IposNightStatus
  /** Trống khi chưa có file phủ đêm này. Bill 0 đồng không nằm trong các số này. */
  ipos: IposMoney | null
  app: IposMoney | null
  /** Tiền món của app trừ iPOS. */
  differenceVnd: number | null
  unpaidAppBills: number
  zeroIposBills: number
  /** Bill iPOS có tiền món nhưng chưa tải file món. */
  billsWithoutItems: number
}
export interface IposBill {
  id: string
  code: string
  table: string
  closedAt: string
  goodsVnd: number
  totalVnd: number
  method: string | null
  ambiguous: boolean
}
export interface IposPair {
  ipos: IposBill
  app: IposBill
}
export interface IposDifferences extends IposNight {
  iposOnly: IposBill[]
  appOnly: IposBill[]
  amountDiff: IposPair[]
  zero: { ipos: IposBill[]; app: IposBill[] }
}
export interface IposNightDetail extends IposDifferences {
  matched: (IposPair & { otherTable: boolean; methodDiffers: boolean })[]
}

export interface ImportPreview {
  /** `BILLS`: file không ghi khoảng ngày, máy chủ đoán theo bill đầu và cuối nên người nhập phải xác nhận. */
  period: DateRange & { source: "TITLE" | "FILE_NAME" | "BILLS" }
  sha256: string
  bills: number
  totalVnd: number
  added: number
  changed: number
  unchanged: number
  removed: number
  skippedNight: string | null
  unknownMethods: string[]
  unknownTables: string[]
}
export interface ImportEntry extends DateRange {
  importId: number
  bills: number
  added: number
  changed: number
  removed: number
  importedAt: string
  importedBy: string
  undoneAt: string | null
  canUndo: boolean
}
/** File chi tiết có món. Khoảng ngày lấy theo bill trong file, không cần hỏi vì tải thiếu đêm không xoá gì. */
export interface DetailPreview {
  sha256: string
  period: DateRange
  bills: number
  lines: number
  totalVnd: number
  skippedNight: string | null
}
export interface ImportResult {
  /** `null`: file không có gì mới. Tải file món thì không có. */
  importId?: number | null
  preview: ImportPreview | DetailPreview
}

export const useIposStatus = () => useAccountingQuery<{ enabled: boolean; appFrom?: string | null }>("/ipos/status")
export const useIposNights = (range: DateRange) =>
  useAccountingQuery<{ nights: IposNight[] }>(`/ipos/nights${rangeQuery(range)}`)
export const useIposNight = (night: string) => useAccountingQuery<IposNightDetail>(`/ipos/nights/${night}`)
export const useIposImports = () => useAccountingQuery<{ imports: ImportEntry[] }>("/ipos/imports")

function client() {
  if (!httpClient) throw new Error("Khu Kế toán cần kết nối máy chủ.")
  return httpClient
}

export const loadDifferences = async (range: DateRange) =>
  (await client().get<{ nights: IposDifferences[] }>(`/accounting/ipos/differences${rangeQuery(range)}`)).nights

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
/** Máy không cài Excel thì trình duyệt để trống loại file, nên luôn ghi rõ. */
const upload = <T>(path: string, file: File) =>
  client().post<T>(`/accounting/ipos${path}`, new Blob([file], { type: XLSX_TYPE }), {
    headers: { "X-File-Name": encodeURIComponent(file.name) },
    timeoutMs: 60_000,
  })

export const previewIposFile = (file: File, period?: DateRange) =>
  upload<ImportPreview>(`/preview${period ? rangeQuery(period) : ""}`, file)
export const saveIposFile = (file: File, period: DateRange, sha256: string) =>
  upload<ImportResult>(`/imports${rangeQuery(period)}&sha256=${sha256}`, file)

export const previewIposItems = (file: File) => upload<DetailPreview>("/lines/preview", file)
export const saveIposItems = (file: File, _period: DateRange, sha256: string) =>
  upload<ImportResult>(`/lines?sha256=${sha256}`, file)

/** Tải lại mọi số liệu của khu Kế toán, và báo cáo của admin vì doanh thu ở đó gồm số iPOS. */
export function useRefreshAccounting() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["accounting"] }),
      queryClient.invalidateQueries({ queryKey: ["admin", "business-report"] }),
      queryClient.invalidateQueries({ queryKey: ["admin", "items-sold"] }),
    ])
}

export interface AppFromPreview {
  current: string | null
  next: string | null
  nights: number
  beforeVnd: number
  afterVnd: number
}
export const loadAppFromPreview = (next: string | null) =>
  client().get<AppFromPreview>(`/accounting/ipos/app-from/preview${next ? `?date=${next}` : ""}`)

/** Lỗi cũng tải lại: lỗi hay gặp nhất là người khác vừa đổi ngày. */
export function useSaveAppFrom() {
  const refresh = useRefreshAccounting()
  return useMutation({
    mutationFn: ({ next, current }: AppFromPreview) =>
      client().put("/accounting/ipos/app-from", { appFrom: next, expected: current }),
    onError: reportError,
    onSettled: refresh,
  })
}

/** Lỗi cũng tải lại: lỗi hay gặp nhất là người khác vừa nhập hoặc gỡ. */
export function useUndoImport() {
  const refresh = useRefreshAccounting()
  return useMutation({
    mutationFn: (importId: number) => client().post(`/accounting/ipos/imports/${importId}/undo`),
    onError: reportError,
    onSettled: refresh,
  })
}
