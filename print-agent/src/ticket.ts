/** Một việc in do API giao (`api/src/modules/printing/print-ticket.ts`). */
export interface PrintJob {
  id: number
  leaseId: string
  station: Station
  kind: 'TICKET' | 'CANCEL'
  /** Giấy của phiếu này có thể đã ra trước đó. */
  reprint: boolean
  /** Số lượng đã đổi sau khi phiếu ra giấy: tờ này thay tờ cũ. */
  revised?: boolean
  paperMm: 58 | 80
  printer: Printer
  tableLabel: string
  sentAt: string
  orderedBy: string
  lines: { quantity: number; name: string; note: string | null }[]
}

export type Station = 'BAR' | 'KITCHEN'

export interface Printer {
  kind: 'NETWORK' | 'WINDOWS_SHARE'
  address: string
}

/** Ảnh đen trắng, mỗi điểm một bit, bit cao đứng trước, 1 là đen. `width` luôn chia hết cho 8. */
export interface Bitmap {
  width: number
  height: number
  bits: Uint8Array
}
