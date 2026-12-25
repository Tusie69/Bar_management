/** Lời nhắc cho Lễ tân lúc đặt bàn và nhận Walk-in vào ngày có sự kiện. Chỉ nhắc, không chặn. */
import { Wine } from "lucide-react"
import { useBottleEvents, type BottleEvent } from "./bottle-event-api"

export function reminderText(event: BottleEvent): string {
  return `Mỗi lượt khách gọi ít nhất ${event.minBottles} chai rượu. Bàn ghép tính chung một lượt. Báo khách trước khi nhận.`
}

export function BottleEventReminder({ date }: { date: string }) {
  const event = useBottleEvents().data?.find((entry) => entry.businessDate === date)
  if (!event) return null
  return (
    <div
      role="status"
      className="flex shrink-0 items-start gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm text-tx-1"
    >
      <Wine className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
      <span className="min-w-0 break-words">
        <strong className="block">Ngày sự kiện: {event.name}</strong>
        {reminderText(event)}
      </span>
    </div>
  )
}
