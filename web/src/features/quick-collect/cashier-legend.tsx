/** Chú giải của sơ đồ Thu ngân: màu ô bàn, và cách chạm, giữ. */
import { Info } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { LegendTabs } from "@/features/floor/legend-tabs"
import { GestureRows } from "@/features/floor/gesture-rows"
import { BILL_REQUEST_TONE, WAITER_PHASE_TONE, type WaiterPhaseTone } from "@/features/waiter/waiter-phase"

const TONES: readonly { tone: WaiterPhaseTone; label: string; hint: string }[] = [
  { tone: BILL_REQUEST_TONE, label: "Đã báo tính tiền", hint: "Khách đang chờ trả, thu trước." },
  { tone: WAITER_PHASE_TONE.AWAITING_PAYMENT, label: "Đã xuất hóa đơn", hint: "Có hóa đơn chưa thu." },
  { tone: WAITER_PHASE_TONE.DINING, label: "Đang dùng", hint: "Số tiền là tạm tính tới lúc này." },
]

export function CashierLegendBody({ canGroup }: { canGroup: boolean }) {
  return (
    <LegendTabs
      symbols={
        <ul className="grid gap-2">
          {TONES.map(({ tone, label, hint }) => (
            <li key={label} className="flex items-start gap-2.5">
              <span
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 rounded-[4px] border-2"
                style={{ borderColor: tone.color, background: tone.tint }}
              />
              <span>
                <b className="text-foreground">{label}</b>
                <span className="block text-muted-foreground">{hint}</span>
              </span>
            </li>
          ))}
          <li className="text-muted-foreground">Bàn mờ là bàn trống hoặc đã trả xong, chạm không mở gì.</li>
        </ul>
      }
      gestures={
        <GestureRows
          rows={[
            { title: "Chạm bàn", text: "Mở màn thu tiền của bàn đó." },
            { title: "Giữ nút thu 0,8 giây", text: "Ghi nhận tiền. Nhả sớm thì không có gì xảy ra." },
            ...(canGroup
              ? [
                  { title: "Giữ bàn rồi quẹt", text: "Chọn thêm các bàn đi qua để thu chung." },
                  { title: "Chạm bàn khi đang chọn", text: "Thêm bàn, chạm lại để bỏ." },
                ]
              : []),
          ]}
        />
      }
    />
  )
}

export function CashierLegend({ canGroup }: { canGroup: boolean }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Chú giải sơ đồ và cách thao tác" className="pay-btn pay-btn-g">
          <Info className="pay-i" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent role="dialog" aria-label="Chú giải sơ đồ" align="end" className="w-80 text-xs">
        <CashierLegendBody canGroup={canGroup} />
      </PopoverContent>
    </Popover>
  )
}
