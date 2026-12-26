/** Trang "Thao tác" của chú giải: mỗi cử chỉ một dòng. Màn gọi chỉ đưa vào những cử chỉ dùng được. */
export interface GestureRow {
  title: string
  text: string
}

export function GestureRows({ rows }: { rows: readonly GestureRow[] }) {
  return (
    <dl className="grid gap-2" data-testid="gesture-rows">
      {rows.map(({ title, text }) => (
        <div key={title} className="rounded-lg border border-border/50 bg-background/50 p-2.5">
          <dt className="font-semibold text-foreground">{title}</dt>
          <dd className="mt-0.5 leading-snug text-muted-foreground">{text}</dd>
        </div>
      ))}
    </dl>
  )
}
