import { Info } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { BAR_SEATS, BAR_SEAT_SIZE, FIXTURES, FLOOR_H, FLOOR_W, type TableSpec, barSeatCode, layoutFor } from "@/domain/venue-layout"
import { cn } from "@/lib/utils"
import { formatCompactVnd, formatVnd, type PayBillSummary } from "@/services/payment"

interface SpotBox {
  code: string
  label: string
  seat: boolean
  x: number
  y: number
  w: number
  h: number
  /** Chỉ vẽ khi máy chủ trả về bàn này (bàn tuỳ chọn). */
  optional?: boolean
}

interface ViewBox {
  x: number
  y: number
  w: number
  h: number
}

interface Geo {
  w: number
  x: number
  y: number
  pt: number
}

function buildSpots(tables: TableSpec[]): SpotBox[] {
  // venue-layout.ts stores centres (x, y); convert to top-left (x - w/2, y - h/2)
  // so A10 (right edge 138) stays clear of bar seats 1-2 (left edge 146).
  const tableSpots: SpotBox[] = tables.map((t) => ({
    code: t.code,
    label: t.code,
    seat: false,
    x: t.x - t.w / 2,
    y: t.y - t.h / 2,
    w: t.w,
    h: t.h,
    optional: t.optional,
  }))
  const seatSpots: SpotBox[] = BAR_SEATS.map((s) => ({
    code: barSeatCode(s.no),
    label: String(s.no),
    seat: true,
    x: s.x - BAR_SEAT_SIZE / 2,
    y: s.y - BAR_SEAT_SIZE / 2,
    w: BAR_SEAT_SIZE,
    h: BAR_SEAT_SIZE,
  }))
  return [...tableSpots, ...seatSpots]
}

const FULL_VB: ViewBox = { x: 0, y: 0, w: FLOOR_W, h: FLOOR_H }

function groupByProximity(boxes: SpotBox[]): SpotBox[][] {
  const groups: SpotBox[][] = []
  for (const box of boxes) {
    const match = groups.find((g) =>
      g.some((q) => Math.hypot(q.x + q.w / 2 - (box.x + box.w / 2), q.y + q.h / 2 - (box.y + box.h / 2)) < 110),
    )
    if (match) match.push(box)
    else groups.push([box])
  }
  return groups
}

function fitViewBox(boxes: SpotBox[]): ViewBox {
  const x0 = Math.min(...boxes.map((r) => r.x))
  const y0 = Math.min(...boxes.map((r) => r.y))
  const x1 = Math.max(...boxes.map((r) => r.x + r.w))
  const y1 = Math.max(...boxes.map((r) => r.y + r.h))
  let w = Math.max(x1 - x0 + 80, 190)
  let h = Math.max(y1 - y0 + 80, 146)
  if (w / h < 1.3) w = h * 1.3
  else h = w / 1.3
  const clamp = (v: number, size: number, max: number) =>
    size >= max ? (max - size) / 2 : Math.max(0, Math.min(v, max - size))
  return {
    x: clamp((x0 + x1) / 2 - w / 2, w, FLOOR_W),
    y: clamp((y0 + y1) / 2 - h / 2, h, FLOOR_H),
    w,
    h,
  }
}

function toGeo(vb: ViewBox): Geo {
  return {
    w: (FLOOR_W / vb.w) * 100,
    x: (-vb.x / FLOOR_W) * 100,
    y: (-vb.y / FLOOR_H) * 100,
    pt: (vb.h / vb.w) * 100,
  }
}

function boxStyle(r: { x: number; y: number; w: number; h: number }) {
  return {
    left: `${(r.x / FLOOR_W) * 100}%`,
    top: `${(r.y / FLOOR_H) * 100}%`,
    width: `${(r.w / FLOOR_W) * 100}%`,
    height: `${(r.h / FLOOR_H) * 100}%`,
  }
}

function normalizeTableCode(code: string): string {
  const m = /^Bar(\d+)$/i.exec(code.trim())
  if (m) return barSeatCode(Number(m[1]))
  return code
}

export function PaymentFloorMap({
  sessions,
  selectedId,
  onSelectSession,
  onClearSelection,
  tableCodes,
}: {
  sessions: PayBillSummary[]
  selectedId: string | null
  onSelectSession: (visitId: string) => void
  onClearSelection: () => void
  /** Mã bàn máy chủ đang trả về. Vắng thì bàn tuỳ chọn không vẽ, trừ khi đang có bill. */
  tableCodes?: ReadonlySet<string>
}) {
  const [legendOpen, setLegendOpen] = useState(false)
  const target = useMemo(
    () => (selectedId ? (sessions.find((s) => s.visitId === selectedId) ?? null) : null),
    [selectedId, sessions],
  )

  const sessionByTable = useMemo(() => {
    const map = new Map<string, PayBillSummary>()
    for (const s of sessions) {
      for (const rawCode of s.tables) {
        map.set(normalizeTableCode(rawCode), s)
      }
    }
    return map
  }, [sessions])

  // Bàn tuỳ chọn đang hiện (hoặc còn bill) thì vài bàn khác nhường chỗ (MID9).
  const layout = useMemo(() => layoutFor([...(tableCodes ?? []), ...sessionByTable.keys()]), [tableCodes, sessionByTable])
  const spots = useMemo(() => buildSpots(layout.tables), [layout])
  const spotByCode = useMemo(() => new Map(spots.map((s) => [s.code, s])), [spots])

  const views = useMemo(() => {
    if (!target) return [{ vb: FULL_VB, label: "", full: true }]
    const boxes = target.tables
      .map((code) => spotByCode.get(normalizeTableCode(code)))
      .filter((b): b is SpotBox => Boolean(b))
    if (!boxes.length) return [{ vb: FULL_VB, label: "", full: true }]
    const groups = groupByProximity(boxes).slice(0, 2)
    return groups.map((g, idx) => ({
      vb: fitViewBox(g),
      label: groups.length > 1 ? `Phần ${idx + 1}: ${g.map((r) => r.code).join(" + ")}` : "",
      full: false,
    }))
  }, [target, spotByCode])

  const viewKey = target ? target.visitId : "full"
  const currentGeos = useMemo(() => views.map((v) => toGeo(v.vb)), [views])
  const [zoomAnim, setZoomAnim] = useState<{
    key: string
    geos: Geo[]
    prev: Geo[] | null
    flip: boolean
  }>(() => ({
    key: viewKey,
    geos: currentGeos,
    prev: null,
    flip: false,
  }))

  if (zoomAnim.key !== viewKey) {
    setZoomAnim({
      key: viewKey,
      prev: zoomAnim.geos,
      geos: currentGeos,
      flip: !zoomAnim.flip,
    })
  }

  useEffect(() => {
    if (!zoomAnim.prev) return
    const timer = window.setTimeout(() => {
      setZoomAnim((cur) => (cur.prev ? { ...cur, prev: null } : cur))
    }, 650)
    return () => window.clearTimeout(timer)
  }, [zoomAnim.key, zoomAnim.prev])

  const clusterOutlines = useMemo(() => {
    const outlines: { tag: string; sideTag: boolean; selected: boolean; style: ReturnType<typeof boxStyle> }[] = []
    for (const s of sessions) {
      if (!s.clusterCode || s.tables.length < 2) continue
      const boxes = s.tables.map((c) => spotByCode.get(normalizeTableCode(c))).filter((b): b is SpotBox => Boolean(b))
      for (const group of groupByProximity(boxes)) {
        const x0 = Math.min(...group.map((r) => r.x)) - 4
        const y0 = Math.min(...group.map((r) => r.y)) - 4
        const x1 = Math.max(...group.map((r) => r.x + r.w)) + 4
        const y1 = Math.max(...group.map((r) => r.y + r.h)) + 4
        // Vertical bar seats (1..14) sit in a 4px-spaced column: placing the pill above covers seat 7/13.
        const sideTag = group.length > 0 && group.every((r) => r.seat && r.x < 170)
        outlines.push({
          tag: s.clusterCode,
          sideTag,
          selected: s.visitId === selectedId,
          style: boxStyle({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }),
        })
      }
    }
    return outlines
  }, [selectedId, sessions, spotByCode])

  const isSplit = views.length > 1

  return (
    <section id="floor-map" aria-label="Sơ đồ bàn" className="pay-floor-card pay-card">
      <div className="pay-card-h pay-legend-h">
        <h2 style={{ marginRight: "auto" }}>Sơ đồ bàn</h2>
        <button type="button" aria-pressed={!target} onClick={onClearSelection} className="pay-icon-tog">
          Toàn sơ đồ
        </button>
        <button
          type="button"
          onClick={() => setLegendOpen((v) => !v)}
          aria-expanded={legendOpen}
          aria-controls="pay-floor-legend"
          aria-label="Ký hiệu trạng thái bàn"
          className="pay-icon-btn pay-legend-btn"
        >
          <Info className="pay-i" aria-hidden />
        </button>

        {legendOpen ? (
          <div id="pay-floor-legend" role="dialog" aria-label="Ký hiệu trạng thái bàn" className="pay-legend-pop">
            <span>
              <i
                className="pay-lg-sw"
                style={{ background: "var(--surface-2)", borderColor: "var(--st-free)", borderStyle: "dashed" }}
              />
              Trống
            </span>
            <span>
              <i
                className="pay-lg-sw"
                style={{ background: "var(--st-seated-tint)", borderColor: "var(--st-seated)" }}
              />
              Đang dùng
            </span>
            <span>
              <i
                className="pay-lg-sw"
                style={{ background: "var(--st-pending)", borderColor: "var(--st-pending-ink)" }}
              />
              Chờ thanh toán
            </span>
            <span>
              <i className="pay-lg-sw pay-lg-ask" />
              Đã báo tính tiền
            </span>
            <span>
              <i className="pay-lg-sw" style={{ borderColor: "var(--cluster)" }} />
              Cụm bàn ghép
            </span>
          </div>
        ) : null}
      </div>

      {isSplit && target ? (
        <p className="pay-hint pay-fnote">
          <Info className="pay-i sm shrink-0" aria-hidden />
          <span>{`Cụm ${target.clusterCode || target.code} có bàn ở xa nhau nên sơ đồ tách thành 2 khung.`}</span>
        </p>
      ) : null}

      <div className={cn("pay-fgrid", isSplit && "two")}>
        {views.map((view, idx) => {
          const geo = toGeo(view.vb)
          const prevGeo = zoomAnim.prev ? (zoomAnim.prev[idx] ?? zoomAnim.prev[0]) : null
          const szStyle = {
            paddingTop: `${geo.pt}%`,
            ...(prevGeo
              ? {
                  "--fpt": `${prevGeo.pt}%`,
                  animationName: zoomAnim.flip ? "pay-szA" : "pay-szB",
                }
              : {}),
          } as React.CSSProperties

          const viewStyle = {
            width: `${geo.w}%`,
            transform: `translate(${geo.x}%, ${geo.y}%)`,
            ...(prevGeo
              ? {
                  "--fw": `${prevGeo.w}%`,
                  "--fx": `${prevGeo.x}%`,
                  "--fy": `${prevGeo.y}%`,
                  animationName: zoomAnim.flip ? "pay-mzA" : "pay-mzB",
                }
              : {}),
          } as React.CSSProperties

          const wall = FIXTURES.find((f) => f.kind === "wall")
          const barCounter = FIXTURES.find((f) => f.kind === "bar-counter")
          const entrance = FIXTURES.find((f) => f.kind === "entrance")

          return (
            <figure key={`${idx}-${view.full ? "full" : "zoom"}`} className={cn("pay-fpanel mv", view.full && "full")}>
              {view.label ? <figcaption className="pay-fcap">{view.label}</figcaption> : null}
              <div className="pay-fsz" style={szStyle} />
              <div className="pay-fview" style={viewStyle}>
                <button
                  type="button"
                  onClick={onClearSelection}
                  disabled={view.full}
                  aria-label="Thu về toàn sơ đồ"
                  className="absolute inset-0 border-0 bg-transparent p-0 enabled:cursor-zoom-out disabled:cursor-default"
                />
                {layout.zones.filter((z) => z.code !== "BAR").map((z) => {
                  const [rx, ry, rw, rh] = z.rects[0]
                  return (
                    <div
                      key={z.code}
                      className="pointer-events-none absolute rounded-[calc(4*var(--u))]"
                      style={{ ...boxStyle({ x: rx, y: ry, w: rw, h: rh }), background: "var(--floor-zone)" }}
                    />
                  )
                })}
                {wall ? (
                  <div
                    className="pointer-events-none absolute"
                    style={{
                      ...boxStyle({ x: 2, y: 2, w: 370, h: 702 }),
                      border: "calc(2 * var(--u)) solid var(--floor-wall)",
                    }}
                  />
                ) : null}
                {entrance ? (
                  <div
                    className={cn(
                      "pointer-events-none absolute grid font-semibold tracking-[0.08em]",
                      entrance.gap ? "place-items-center" : "place-items-end justify-center",
                    )}
                    style={{
                      // Cơ sở mới khai khe cửa trên tường bên; cơ sở 1 giữ vị trí cũ ở tường đáy.
                      ...boxStyle(
                        entrance.gap
                          ? { x: entrance.gap.x, y: entrance.gap.y, w: entrance.gap.width, h: entrance.gap.height }
                          : { x: 82, y: 696, w: 68, h: 14 },
                      ),
                      background: "var(--floor)",
                      fontSize: "calc(7 * var(--u))",
                      color: "var(--text-subtle)",
                    }}
                  >
                    <span
                      style={
                        entrance.gap
                          ? {
                              writingMode: "vertical-rl",
                              ...(entrance.labelAt?.rotate === -90 ? { transform: "rotate(180deg)" } : {}),
                            }
                          : undefined
                      }
                    >
                      LỐI VÀO
                    </span>
                  </div>
                ) : null}
                {barCounter ? (
                  <div
                    className="pointer-events-none absolute grid place-items-center bg-surface-3"
                    style={{
                      ...boxStyle({ x: 170, y: 340, w: 26, h: 334 }),
                      border: "calc(1 * var(--u)) solid var(--border-strong)",
                    }}
                  >
                    <span
                      className="font-bold tracking-[0.12em] text-[var(--text-muted)]"
                      style={{
                        writingMode: "vertical-rl",
                        transform: "rotate(180deg)",
                        fontSize: "calc(7 * var(--u))",
                      }}
                    >
                      QUẦY BAR
                    </span>
                  </div>
                ) : null}
                {FIXTURES.filter((f) => f.kind === "block" && f.label).map((f) => {
                  // Khối có nhãn của sơ đồ cơ sở mới (BAR, Bếp mở, Cửa): path chữ nhật "Mx y Hx2 Vy2 …".
                  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = [...f.d.matchAll(/-?\d+/g)].map((m) => Number(m[0]))
                  const vertical = f.labelAt?.rotate !== undefined
                  return (
                    <div
                      key={f.id}
                      className="pointer-events-none absolute grid place-items-center bg-surface-3"
                      style={{
                        ...boxStyle({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }),
                        border: "calc(1 * var(--u)) solid var(--border-strong)",
                      }}
                    >
                      <span
                        className="font-bold tracking-[0.12em] text-[var(--text-muted)]"
                        style={{
                          ...(vertical ? { writingMode: "vertical-rl", transform: "rotate(180deg)" } : {}),
                          fontSize: "calc(7 * var(--u))",
                        }}
                      >
                        {f.label}
                      </span>
                    </div>
                  )
                })}
                {layout.zones.map((z) =>
                  z.label ? (
                    <div
                      key={`${z.code}-lbl`}
                      className="pointer-events-none absolute grid place-items-center font-bold tracking-[0.08em]"
                      style={{
                        ...boxStyle({
                          x: z.label.x - (z.label.anchor === "end" ? 44 : 16),
                          y: z.label.y - 9,
                          w: 60,
                          h: 14,
                        }),
                        fontSize: "calc(7 * var(--u))",
                        color: "var(--text-subtle)",
                      }}
                    >
                      <span>{z.name.toUpperCase()}</span>
                    </div>
                  ) : null,
                )}

                {clusterOutlines.map((o) => (
                  <div
                    key={o.tag + o.style.left + o.style.top}
                    className={cn("pay-f-cl", o.selected && "pay-f-cl-sel")}
                    style={o.style}
                  >
                    <span className={cn("pay-f-cltag", o.sideTag && "pay-f-cltag-side")}>{o.tag}</span>
                  </div>
                ))}

                {spots.map((spot) => {
                  const session = sessionByTable.get(spot.code)
                  if (spot.optional && !session && !tableCodes?.has(spot.code)) return null
                  const baseCls = cn("pay-ft", spot.seat && "pay-ft-seat")
                  if (!session) {
                    return (
                      <button
                        key={spot.code}
                        type="button"
                        disabled
                        style={boxStyle(spot)}
                        className={cn(baseCls, "pay-ft-free")}
                        aria-label={`${spot.seat ? "Ghế bar" : "Bàn"} ${spot.label}, trống`}
                      >
                        <b>{spot.label}</b>
                      </button>
                    )
                  }
                  const isPending = session.status === "AWAITING_PAYMENT" || (session.unpaidBillCount ?? 0) > 0
                  const isBarSeatCluster = spot.seat && Boolean(session.clusterCode && session.tables.length > 1)
                  const isSelected = session.visitId === selectedId && !isBarSeatCluster
                  const hasLines = session.hasOrderLines !== false
                  const firstTableNormalized = normalizeTableCode(session.tables[0] ?? "")
                  const showAmount = !spot.seat && hasLines && firstTableNormalized === spot.code
                  return (
                    <button
                      key={spot.code}
                      type="button"
                      style={boxStyle(spot)}
                      onClick={() => onSelectSession(session.visitId)}
                      className={cn(
                        baseCls,
                        session.billRequest ? "pay-ft-ask" : isPending ? "pay-ft-pend" : "pay-ft-on",
                        isSelected && "pay-ft-sel",
                      )}
                      aria-label={`${spot.code}, ${session.billRequest ? "đã báo tính tiền" : isPending ? "chờ thanh toán" : "đang dùng"}, ${hasLines ? formatVnd(session.dueVnd) : "chưa có dữ liệu món"}${session.clusterCode ? `, cụm ${session.clusterCode}` : ""}`}
                    >
                      <b>{spot.label}</b>
                      {showAmount ? <small>{formatCompactVnd(session.dueVnd)}</small> : null}
                    </button>
                  )
                })}
              </div>
            </figure>
          )
        })}
      </div>
    </section>
  )
}
