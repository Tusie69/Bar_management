/** Q27 — khai ngày sự kiện phải gọi rượu chai, và các lần nhân viên đã cho qua kèm lý do. */
import { useState } from "react"
import { toast } from "sonner"
import {
  useBottleEvents,
  useBottleWaivers,
  useChangeBottleEvent,
  type BottleEvent,
  type BottleEventInput,
} from "@/features/bottle-events/bottle-event-api"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { reportError } from "@/hooks/use-action"
import { useBusinessDate, useOrderingCategories } from "@/hooks/use-data"
import { fmtBusinessDate, fmtTime } from "@/lib/time"
import { FieldIssue, Group } from "./settings-group"

const MAX_BOTTLES = 20

export function bottleEventIssue(
  input: BottleEventInput,
  today: string,
  others: readonly BottleEvent[],
): string | null {
  if (!input.businessDate) return "Chọn ngày của ca."
  if (input.businessDate < today) return "Ngày của ca này đã qua."
  if (others.some((event) => event.businessDate === input.businessDate)) return "Ngày này đã có sự kiện."
  if (!input.name.trim()) return "Nhập tên sự kiện."
  if (!Number.isInteger(input.minBottles) || input.minBottles < 1 || input.minBottles > MAX_BOTTLES)
    return `Số chai từ 1 đến ${MAX_BOTTLES}.`
  if (!input.categoryCodes.length) return "Chọn ít nhất một nhóm món được tính là rượu chai."
  return null
}

export function BottleEventsSection({ allowed, canEdit }: { allowed: boolean; canEdit: boolean }) {
  const events = useBottleEvents()
  const waivers = useBottleWaivers(allowed).data ?? []
  const change = useChangeBottleEvent()
  const [editing, setEditing] = useState<BottleEvent | "new" | null>(null)
  if (!allowed || !events.data) return null
  const list = events.data
  const save = (input: BottleEventInput) =>
    change.mutate(
      editing === "new" || editing === null ? { kind: "create", input } : { kind: "update", event: editing, input },
      {
        onSuccess: () => {
          toast.success("Đã lưu ngày sự kiện.")
          setEditing(null)
        },
        onError: reportError,
      },
    )
  return (
    <Group
      title="Ngày sự kiện gọi rượu chai"
      description="Vào ngày đã khai, Lễ tân được nhắc khi nhận khách, Phục vụ thấy bàn chưa đủ chai và phải ghi lý do mới xem được tạm tính. Không cộng tiền vào bill. Không khai ngày nào thì không có gì đổi."
    >
      {list.length ? (
        <ul className="grid gap-2">
          {list.map((event) => (
            <li
              key={event.id}
              className="flex flex-wrap items-center gap-2 border-t border-[var(--adm-border-subtle)] pt-2"
            >
              <span className="min-w-0 flex-1 break-words">
                <strong className="block">{event.name}</strong>
                <span className="adm-supporting">
                  {fmtBusinessDate(event.businessDate)}, tối thiểu {event.minBottles} chai mỗi lượt khách
                </span>
              </span>
              {canEdit ? (
                <>
                  <Button type="button" variant="outline" className="h-11" onClick={() => setEditing(event)}>
                    Sửa
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11"
                    disabled={change.isPending}
                    aria-label={`Xoá ngày sự kiện ${event.name}`}
                    onClick={() =>
                      change.mutate(
                        { kind: "delete", event },
                        {
                          onSuccess: () => {
                            toast.success("Đã xoá ngày sự kiện.")
                            setEditing(null)
                          },
                          onError: reportError,
                        },
                      )
                    }
                  >
                    Xoá
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="adm-supporting">Chưa khai ngày nào.</p>
      )}
      {editing !== null ? (
        <EventForm
          key={editing === "new" ? "new" : `${editing.id}:${editing.version}`}
          stored={editing === "new" ? null : editing}
          others={list.filter((event) => editing === "new" || event.id !== editing.id)}
          pending={change.isPending}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      ) : canEdit ? (
        <div>
          <Button type="button" variant="outline" className="h-11" onClick={() => setEditing("new")}>
            Thêm ngày sự kiện
          </Button>
        </div>
      ) : null}
      {waivers.length ? (
        <details>
          <summary className="adm-label min-h-11 cursor-pointer py-3">Các lần cho qua ({waivers.length})</summary>
          <ul className="grid gap-2">
            {waivers.map((waiver) => (
              <li key={waiver.id} className="adm-supporting break-words">
                {fmtBusinessDate(waiver.businessDate, "short")} lúc {fmtTime(new Date(waiver.createdAt))},{" "}
                {waiver.createdBy}: lượt {waiver.visitId} có {waiver.orderedBottles}/{waiver.requiredBottles} chai (
                {waiver.eventName}). Lý do: {waiver.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Group>
  )
}

function EventForm({
  stored,
  others,
  pending,
  onSave,
  onCancel,
}: {
  stored: BottleEvent | null
  others: BottleEvent[]
  pending: boolean
  onSave: (input: BottleEventInput) => void
  onCancel: () => void
}) {
  const today = useBusinessDate()
  const categories = useOrderingCategories(true).data ?? []
  const [date, setDate] = useState(stored?.businessDate ?? today)
  const [name, setName] = useState(stored?.name ?? "")
  const [bottles, setBottles] = useState(String(stored?.minBottles ?? 1))
  const [codes, setCodes] = useState<string[]>(stored?.categoryCodes ?? [])
  const [tried, setTried] = useState(false)
  const input = { businessDate: date, name: name.trim(), minBottles: Number(bottles), categoryCodes: codes }
  const issue = bottleEventIssue(input, today, others)
  // Nhóm đã chọn mà nay tắt trong menu vẫn phải hiện để bỏ ra được.
  const options = [
    ...categories,
    ...codes.filter((code) => !categories.some((entry) => entry.code === code)).map((code) => ({ code, name: code })),
  ]
  return (
    <form
      className="grid gap-3 border-t border-[var(--adm-border-subtle)] pt-3"
      onSubmit={(event) => {
        event.preventDefault()
        setTried(true)
        if (!issue && !pending) onSave(input)
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid content-start gap-1.5">
          <Label htmlFor="adm-event-date" className="adm-label">
            Ngày của ca
          </Label>
          <Input
            id="adm-event-date"
            type="date"
            min={today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="h-11 bg-[var(--adm-surface)]"
          />
          <p className="adm-caption">Khách đến sau 0 giờ vẫn thuộc ngày của ca đêm đó.</p>
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="adm-event-name" className="adm-label">
            Tên sự kiện
          </Label>
          <Input
            id="adm-event-name"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            className="h-11 bg-[var(--adm-surface)]"
          />
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="adm-event-bottles" className="adm-label">
            Số chai tối thiểu
          </Label>
          <Input
            id="adm-event-bottles"
            inputMode="numeric"
            value={bottles}
            onChange={(event) => setBottles(event.target.value.replace(/\D/g, "").slice(0, 2))}
            className="h-11 bg-[var(--adm-surface)]"
          />
        </div>
      </div>
      <fieldset className="grid gap-1.5">
        <legend className="adm-label">Nhóm món được tính là rượu chai</legend>
        <p className="adm-caption">Chỉ đếm món bán theo chai trong nhóm này. Món bán theo ly không tính.</p>
        <div className="grid gap-x-3 sm:grid-cols-2">
          {options.map((category) => (
            <Label key={category.code} className="flex min-h-11 items-center gap-2 font-normal">
              <Checkbox
                checked={codes.includes(category.code)}
                onCheckedChange={(checked) =>
                  setCodes((current) =>
                    checked === true ? [...current, category.code] : current.filter((code) => code !== category.code),
                  )
                }
              />
              {category.name}
            </Label>
          ))}
        </div>
      </fieldset>
      <FieldIssue id="adm-event" message={tried ? (issue ?? undefined) : undefined} />
      <div className="flex gap-2">
        <Button type="submit" className="h-11" disabled={pending}>
          Lưu ngày sự kiện
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Hủy
        </Button>
      </div>
    </form>
  )
}
