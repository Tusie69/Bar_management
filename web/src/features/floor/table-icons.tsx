/**
 * TableIcons - Presentational component for small icons overlapping the top right of a table cell.
 * Follows HU-32 H4 with Nam's decisions:
 * - 4 supported icons:
 *     star: Bàn sếp (VIP / Boss table)
 *     fire: Đã từng đặt bàn (Regular / Returning customer)
 *     pin:  Chỉ định (Designated table)
 *     cake: Sinh nhật (Birthday customer)
 * - Multiple icons show together in one small row anchored at the top-right
 * - Icons sit on the top border, never covering the center table code
 * - Empty input renders nothing (returns null)
 *
 * Props:
 * - iconKeys?: TableIconKey[] | null - Array of icon keys ("star", "fire", "pin", "cake" or domain flags).
 * - icons?: TableIconKey[] | null - Alias for iconKeys.
 * - x?: number, y?: number - Position coordinates in SVG context (anchored to cell top-right: hw, -hh).
 * - as?: "svg" | "html" - Render mode (default "svg").
 * - className?: string - Additional CSS classes.
 * - data-testid?: string - Optional test identifier.
 */

import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { EVENT_GUEST_LABEL, EVENT_STICKER_SRC } from "./event-sticker"
import {
  normalizeIconKey,
  TABLE_ICON_MAX_STEP,
  TABLE_ICON_RADIUS,
  TABLE_ICON_STROKE,
  type TableIconCanonicalKey,
} from "./floor-visual-rules"

export type TableIconKey =
  | "star"
  | "shareholder"
  | "event"
  | "fire"
  | "pin"
  | "cake"
  | "new"
  | "VIP"
  | "RETURNING"
  | "DESIGNATED"
  | "BIRTHDAY"
  | "NEW"
  | string

export interface TableIconMeta {
  key: TableIconCanonicalKey
  glyph: string
  label: string
  /**
   * 05/12/2026 (a Luân): khách từng / chưa từng đặt bàn là chữ O / N đơn giản — vẽ chữ đậm, không
   * vòng tròn, không làm thành icon.
   */
  badgeLetter?: string
  /** 12/12/2026: icon là ảnh (sticker Khách sự kiện) thay cho ký tự emoji. */
  imageSrc?: string
}

const TABLE_ICON_DEFS: Record<TableIconCanonicalKey, TableIconMeta> = {
  star: { key: "star", glyph: "⭐", label: "Sếp đặt" },
  // 12/12/2026: khách cổ đông, Lễ tân chọn khi đặt bàn.
  shareholder: { key: "shareholder", glyph: "💎", label: "Khách cổ đông" },
  fire: { key: "fire", glyph: "O", label: "Đã từng đặt bàn", badgeLetter: "O" },
  pin: { key: "pin", glyph: "📌", label: "Chỉ định" },
  cake: { key: "cake", glyph: "🎂", label: "Sinh nhật" },
  // 12/12/2026: khách được áp dụng sự kiện — sticker tờ giấy + bút chì.
  event: { key: "event", glyph: "📝", label: EVENT_GUEST_LABEL, imageSrc: EVENT_STICKER_SRC },
  new: { key: "new", glyph: "N", label: "Chưa từng đặt bàn", badgeLetter: "N" },
}

export interface TableIconsProps {
  /** Array of icon keys to display. */
  iconKeys?: TableIconKey[] | null
  /** Alias for iconKeys. */
  icons?: TableIconKey[] | null
  /** Position coordinates in SVG mode (anchored to corner of cell). */
  x?: number
  y?: number
  /** Expansion direction when multiple icons are present ("left" default, or "right"). */
  direction?: "left" | "right"
  /** Optional circle radius in SVG mode (default TABLE_ICON_RADIUS = 5.5). */
  radius?: number
  /** Center-to-center spacing when multiple icons are shown (default 12). */
  step?: number
  /** Render mode: "svg" (default SVG <g>) or "html" (HTML <div>). */
  as?: "svg" | "html"
  /** Additional CSS classes. */
  className?: string
  /** Optional test identifier. */
  "data-testid"?: string
}

export function TableIcons({
  iconKeys,
  icons,
  x = 0,
  y = 0,
  direction = "left",
  radius = TABLE_ICON_RADIUS,
  step = TABLE_ICON_MAX_STEP,
  as = "svg",
  className,
  "data-testid": testId = "table-icons",
}: TableIconsProps): ReactNode {
  const rawList = iconKeys ?? icons
  if (!rawList || !Array.isArray(rawList) || rawList.length === 0) {
    return null
  }

  // Deduplicate and resolve normalized metadata in fixed priority order
  const resolvedKeys = new Set<TableIconCanonicalKey>()
  for (const item of rawList) {
    if (!item) continue
    const norm = normalizeIconKey(String(item))
    if (norm) resolvedKeys.add(norm)
  }

  // Never render both "fire" (regular) and "new" (new guest) together
  if (resolvedKeys.has("fire") && resolvedKeys.has("new")) {
    resolvedKeys.delete("new")
  }

  if (resolvedKeys.size === 0) {
    return null
  }

  // Desired ordering: star > fire > new > pin > cake
  // 12/12/2026: 💎 Cổ đông ngay sau ⭐ Sếp đặt.
  // 12/12/2026: 📝 Khách sự kiện đứng cuối.
  const priorityOrder: TableIconCanonicalKey[] = ["star", "shareholder", "fire", "new", "pin", "cake", "event"]
  const activeItems: TableIconMeta[] = []
  for (const k of priorityOrder) {
    if (resolvedKeys.has(k)) {
      activeItems.push(TABLE_ICON_DEFS[k])
    }
  }

  const combinedLabel = activeItems.map((item) => item.label).join(", ")

  if (as === "html") {
    return (
      <div
        className={cn(
          "table-icons-container pointer-events-none inline-flex items-center gap-0.5 select-none",
          className,
        )}
        role="group"
        aria-label={combinedLabel}
        data-testid={testId}
      >
        {activeItems.map((item) => (
          <span
            key={item.key}
            className={cn(
              "inline-flex size-3.5 items-center justify-center rounded-full border bg-background text-[8.5px] leading-none shadow-2xs",
              item.badgeLetter
                ? "border-transparent bg-transparent font-extrabold text-foreground shadow-none"
                : "border-border",
            )}
            title={item.label}
            aria-label={item.label}
            data-icon={item.key}
          >
            {item.imageSrc ? (
              <img src={item.imageSrc} alt="" aria-hidden draggable={false} className="size-[80%] object-contain" />
            ) : (
              (item.badgeLetter ?? item.glyph)
            )}
          </span>
        ))}
      </div>
    )
  }

  const sign = direction === "right" ? 1 : -1
  return (
    <g
      transform={`translate(${x} ${y})`}
      className={cn("table-icons-svg select-none", className)}
      role="group"
      aria-label={combinedLabel}
      data-testid={testId}
      pointerEvents="none"
    >
      {activeItems.map((item, index) => {
        const offsetX = index * step * sign
        return (
          <g
            key={item.key}
            transform={`translate(${offsetX} 0)`}
            role="img"
            aria-label={item.label}
            data-icon={item.key}
          >
            {item.badgeLetter ? null : (
              <circle
                r={radius}
                fill="var(--background, #ffffff)"
                stroke="var(--border-strong, #b4b2a9)"
                strokeWidth={TABLE_ICON_STROKE}
              />
            )}
            {item.badgeLetter ? (
              // Chữ O / N trơn; viền nền mỏng quanh nét chữ để đọc rõ trên mọi màu ô.
              <text
                y={radius * 0.5}
                textAnchor="middle"
                fontSize={radius * 1.55}
                fontWeight={800}
                fontFamily="var(--font-sans)"
                fill="var(--foreground, #1f1f1f)"
                stroke="var(--background, #ffffff)"
                strokeWidth={1.4}
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {item.badgeLetter}
              </text>
            ) : item.imageSrc ? (
              <image
                href={item.imageSrc}
                x={-radius * 0.78}
                y={-radius * 0.78}
                width={radius * 1.56}
                height={radius * 1.56}
                preserveAspectRatio="xMidYMid meet"
              />
            ) : (
              <text
                y={radius * 0.48}
                textAnchor="middle"
                fontSize={radius * 1.36}
                fontFamily="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif"
              >
                {item.glyph}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}
