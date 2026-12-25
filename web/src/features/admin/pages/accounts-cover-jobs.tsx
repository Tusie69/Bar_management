import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { COVER_JOBS, coverJobStates, toggleCoverJobs, type CoverPermission } from "@/domain/work-areas"

const ALL_JOBS = COVER_JOBS.map((job) => job.key)

/** Phần "Làm thay ca": tích trọn một việc, hoặc đủ mọi việc trong ca, cho người thay. */
export function CoverJobsSection({
  idPrefix,
  permissions,
  draft,
  onDraft,
  disabled,
}: {
  idPrefix: string
  permissions: readonly CoverPermission[]
  draft: Record<string, boolean>
  onDraft: (next: Record<string, boolean>) => void
  disabled: boolean
}) {
  const states = coverJobStates(permissions, draft)
  const covering = states.some((state) => state.checked && !state.native)
  const full = states.every((state) => state.checked)
  const toggle = (keys: readonly string[], enabled: boolean) =>
    onDraft(toggleCoverJobs(permissions, draft, keys, enabled))

  return (
    <div role="group" aria-labelledby={`${idPrefix}-title`} className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${idPrefix}-title`} className="adm-body font-semibold">
          Làm thay ca
        </h3>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={disabled || full} onClick={() => toggle(ALL_JOBS, true)}>
            Tích đủ quyền trong ca
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !covering}
            onClick={() => toggle(ALL_JOBS, false)}
          >
            Bỏ quyền làm thay
          </Button>
        </div>
      </div>
      <ul className="grid gap-2">
        {states.map((state) => {
          const id = `${idPrefix}-${state.job.key}`
          const locked = disabled || !state.editable
          return (
            <li key={state.job.key}>
              <label
                htmlFor={id}
                className={`flex items-start gap-3 rounded-xl border border-[var(--adm-border)] px-3.5 py-3 ${locked ? "cursor-not-allowed bg-[var(--adm-surface-sunken)]/55" : "cursor-pointer bg-[var(--adm-surface)]"}`}
              >
                <Checkbox
                  id={id}
                  checked={state.checked}
                  disabled={locked}
                  onCheckedChange={(next) => toggle([state.job.key], next === true)}
                  className="mt-0.5"
                />
                <span className="min-w-0 flex-1">
                  <span className="adm-body block font-medium">{state.job.label}</span>
                  {state.native ? <span className="adm-caption mt-0.5 block">Vai trò đã có sẵn.</span> : null}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <p className="adm-caption">
        Sau khi lưu, người thay ca tải lại trang rồi chọn "Chuyển sang…" trong menu tài khoản. Không gồm quyền quản lý
        tài khoản và quyền sửa VAT, tài khoản nhận tiền.
      </p>
    </div>
  )
}
