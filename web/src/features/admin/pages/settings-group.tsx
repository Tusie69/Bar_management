/** Khung một nhóm cấu hình và dòng báo lỗi của ô nhập, dùng chung cho các mục của trang Cấu hình. */
import type { LucideIcon } from "lucide-react"

export function Group({
  title,
  description,
  icon: Icon,
  muted,
  children,
}: {
  title: string
  description: string | null
  icon?: LucideIcon
  muted?: boolean
  children: React.ReactNode
}) {
  return (
    <section
      data-adm-reveal
      className={`adm-card grid min-w-0 gap-3.5 p-4 sm:p-5 ${muted ? "bg-[var(--adm-surface-sunken)]" : ""}`}
    >
      <div className="grid min-w-0 gap-1">
        <h2 className="adm-h3 flex items-center gap-2">
          {Icon ? <Icon className="size-4 shrink-0 text-[var(--adm-text-muted)]" aria-hidden /> : null}
          {title}
        </h2>
        {description ? <p className="adm-supporting break-words">{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

export function FieldIssue({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null
  return (
    <p id={`${id}-issue`} role="alert" className="adm-error">
      {message}
    </p>
  )
}
