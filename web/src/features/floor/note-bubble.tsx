/**
 * 29/12/2026 — bong bóng ghi chú trên ô bàn: dải bên phải ở ô lớn (MID9, Blank), huy hiệu góc trên phải ở ô nhỏ
 * (21GAM). Hình vẽ nằm trong ô (không nhận chạm); vùng chạm là
 * phần tử ngang hàng với ô, như góc gấp phiên: ô bàn đã là một nút, nút lồng trong nút làm hỏng trình đọc màn hình.
 */
import type { KeyboardEvent, MouseEvent } from "react"
import type { RectBox } from "./floor-visual-rules"

/** Hình bong bóng trong khung 16 x 14, tâm ở (0, 0). */
const BUBBLE_PATH =
  "M -5.6 -6.4 H 5.6 A 2.2 2.2 0 0 1 7.8 -4.2 V 1.6 A 2.2 2.2 0 0 1 5.6 3.8 H 0.4 L -3 6.8 V 3.8 H -5.6 A 2.2 2.2 0 0 1 -7.8 1.6 V -4.2 A 2.2 2.2 0 0 1 -5.6 -6.4 Z"
const BUBBLE_BODY_PATH =
  "M -5.6 -6.4 H 5.6 A 2.2 2.2 0 0 1 7.8 -4.2 V 1.6 A 2.2 2.2 0 0 1 5.6 3.8 H -5.6 A 2.2 2.2 0 0 1 -7.8 1.6 V -4.2 A 2.2 2.2 0 0 1 -5.6 -6.4 Z"
const BUBBLE_W = 15.6
const BUBBLE_H = 13.2

const Bubble = ({ color, background, path = BUBBLE_PATH }: { color: string; background: string; path?: string }) => (
  <>
    <path d={path} fill={color} />
    {[-3.4, 0, 3.4].map((cx) => (
      <circle key={cx} cx={cx} cy={-1.3} r={1.05} fill={background} />
    ))}
  </>
)

/** Bong bóng cỡ huy hiệu, có viền trắng như số khách và số lượt để tách khỏi viền ô. */
export function NoteCornerGlyph({
  x,
  y,
  h,
  tail,
  color,
  background,
}: {
  x: number
  y: number
  h: number
  tail: boolean
  color: string
  background: string
}) {
  const scale = Number((h / BUBBLE_H).toFixed(3))
  const path = tail ? BUBBLE_PATH : BUBBLE_BODY_PATH
  return (
    <g data-note-bubble="" aria-hidden pointerEvents="none" transform={`translate(${x} ${y}) scale(${scale})`}>
      <path d={path} fill="none" stroke="#ffffff" strokeWidth={2} strokeLinejoin="round" />
      <Bubble color={color} background={background} path={path} />
    </g>
  )
}

export function NoteBubbleGlyph({
  box,
  foldLeg = 0,
  strokeWidth,
  color,
  background,
}: {
  box: RectBox
  /** Góc gấp phiên khác ở góc trên phải: bong bóng nằm dưới nó. */
  foldLeg?: number
  strokeWidth: number
  color: string
  /** Màu nền ô, để ba chấm trong bong bóng đọc như khoét. */
  background: string
}) {
  const top = box.top + (foldLeg > 0 ? foldLeg * 0.8 : 0)
  const width = box.right - box.left - strokeWidth / 2
  const scale = Number(Math.min(1.4, (width - 4) / BUBBLE_W, (box.bottom - top - 5) / BUBBLE_H).toFixed(2))
  const x = Number(((box.left + box.right - strokeWidth / 2) / 2).toFixed(2))
  const y = Number(((top + box.bottom) / 2).toFixed(2))
  return (
    <g data-note-bubble="" aria-hidden pointerEvents="none">
      <line
        x1={box.left}
        x2={box.left}
        y1={box.top + strokeWidth / 2 + 2.5}
        y2={box.bottom - strokeWidth / 2 - 2.5}
        stroke={color}
        strokeOpacity={0.3}
        strokeWidth={0.8}
      />
      <g transform={`translate(${x} ${y}) scale(${scale})`}>
        <Bubble color={color} background={background} />
      </g>
    </g>
  )
}

export function NoteBubbleHit({
  x,
  y,
  box,
  label,
  onOpen,
}: {
  x: number
  y: number
  box: RectBox
  /** Tên bàn đã đọc được, ví dụ "bàn A3". */
  label: string
  onOpen: () => void
}) {
  return (
    <g
      transform={`translate(${x} ${y})`}
      data-note-hit=""
      role="button"
      tabIndex={0}
      aria-label={`Ghi chú ${label}`}
      className="cursor-pointer outline-none [&:focus-visible_.focus-ring]:opacity-100"
      onClick={(e: MouseEvent) => {
        e.stopPropagation()
        onOpen()
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return
        e.preventDefault()
        e.stopPropagation()
        onOpen()
      }}
    >
      <rect x={box.left} y={box.top} width={box.right - box.left} height={box.bottom - box.top} fill="transparent" />
      <rect
        className="focus-ring opacity-0"
        x={box.left}
        y={box.top}
        width={box.right - box.left}
        height={box.bottom - box.top}
        rx={5}
        fill="none"
        stroke="var(--ring)"
        strokeWidth={1.5}
        pointerEvents="none"
      />
    </g>
  )
}
