/** Đợt 4 — thu xong thì khách còn ngồi hay trả bàn. Một ô dùng cho mọi màn thu tiền. */
import { Info } from "lucide-react"
import type { Seating } from "./split-merge-model"

export function SeatedChoice({
  keepSeated,
  onChange,
  disabled,
  label = "Thu xong",
}: {
  keepSeated: boolean
  onChange: (keepSeated: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <div className="sm-seat">
      <span>{label}</span>
      <div role="group" aria-label={label} className="pay-seg">
        {[true, false].map((value) => (
          <button
            key={String(value)}
            type="button"
            aria-pressed={keepSeated === value}
            disabled={disabled}
            onClick={() => onChange(value)}
          >
            {value ? "Khách còn ngồi" : "Trả bàn"}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Chỗ của câu hỏi trên màn thu một bill; bill thường thì không hiện gì. */
export function BillSeating({
  seating,
  chosen,
  busy,
  onChange,
}: {
  seating: Seating
  chosen: boolean | null
  busy: boolean
  onChange: (keepSeated: boolean) => void
}) {
  if (seating === null) return null
  if (seating === "held")
    return (
      <p className="pay-hint">
        <Info className="pay-i sm" aria-hidden />
        <span>Bàn còn món chưa thu nên vẫn giữ bàn sau khi thu bill này.</span>
      </p>
    )
  return <SeatedChoice keepSeated={chosen ?? true} disabled={busy} onChange={onChange} />
}
