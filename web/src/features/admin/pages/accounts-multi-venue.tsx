/**
 * Luật tài khoản Admin tổng ba quán (Hưng chốt 19/12/2026).
 *
 * `AdminVenuesCard`: SuperAdmin tích 21GAM / MID9 / BLANK cho một tài khoản Admin Edit hoặc Read-Only.
 * Tích thêm quán nào thì tài khoản có đúng cấp và bộ quyền tick như hiện tại ở quán đó; từ đó là MỘT bộ
 * quyền chung, sửa ở quán nào cũng áp cho mọi quán đã tích (server lo việc đồng bộ).
 *
 * `PurgeAccountDialog`: xoá cứng — phải gõ lại đúng tên đăng nhập. Dữ liệu vận hành người đó từng tạo
 * vẫn còn, ghi "Tài khoản đã xoá".
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Building2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { venues } from "@/config/admin-hub"
import { reportError } from "@/hooks/use-action"
import { api } from "@/services"
import type { AccountSummary } from "@/services/contracts"

/** Tên hiện trên ô tích, theo đúng cách anh Luân gọi. */
const VENUE_LABEL: Record<number, string> = { 1: "21GAM", 11: "MID9", 12: "BLANK" }
const label = (id: number) => VENUE_LABEL[id] ?? venues.find((venue) => venue.id === id)?.name ?? `Quán ${id}`

const adminVenuesKey = (userId: number) => ["admin", "account-venues", userId] as const

export function AdminVenuesCard({ account, editable }: { account: AccountSummary; editable: boolean }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: adminVenuesKey(account.id),
    queryFn: () => api.getAdminVenues(account.id),
    retry: false,
  })
  const [draft, setDraft] = useState<number[] | null>(null)
  const saved = query.data?.venueIds ?? []
  const chosen = draft ?? saved
  const dirty = draft !== null && (draft.length !== saved.length || draft.some((id) => !saved.includes(id)))

  const save = useMutation({
    mutationFn: () => api.setAdminVenues(account.id, account.version, chosen),
    onSuccess: async (view) => {
      queryClient.setQueryData(adminVenuesKey(account.id), view)
      setDraft(null)
      toast.success(`Đã lưu quán cho ${account.displayName}: ${view.venueIds.map(label).join(", ")}.`)
      await queryClient.invalidateQueries({ queryKey: ["admin", "accounts"] })
      await queryClient.invalidateQueries({ queryKey: ["admin", "account-permissions", account.id] })
    },
    onError: async (error) => {
      reportError(error)
      setDraft(null)
      await queryClient.invalidateQueries({ queryKey: adminVenuesKey(account.id) })
      await queryClient.invalidateQueries({ queryKey: ["admin", "accounts"] })
    },
  })

  return (
    <section data-adm-reveal className="adm-card grid min-w-0 content-start gap-3 p-4 sm:p-5">
      <div className="min-w-0">
        <h2 className="adm-h2 flex items-center gap-2 break-words">
          <Building2 className="size-5 shrink-0" aria-hidden /> Quán được áp dụng
        </h2>
        <p className="adm-supporting mt-0.5 text-[var(--adm-text-muted)]">
          Tích quán nào thì {account.displayName} có cùng cấp và cùng bộ quyền ở quán đó.
        </p>
      </div>
      {query.isPending ? (
        <Skeleton className="h-12 w-full rounded-xl" />
      ) : query.isError ? (
        <p className="adm-body rounded-xl border border-[var(--adm-state-late)]/25 bg-[var(--adm-tint-red)] p-3">
          {query.error instanceof Error ? query.error.message : "Không tải được danh sách quán."}
        </p>
      ) : (
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Quán được áp dụng">
          {venues.map((venue) => {
            const checked = chosen.includes(venue.id)
            const last = checked && chosen.length === 1
            return (
              <label
                key={venue.id}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface)] px-3 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
              >
                <Checkbox
                  checked={checked}
                  disabled={!editable || last || save.isPending}
                  onCheckedChange={(value) =>
                    setDraft(value === true ? [...chosen, venue.id] : chosen.filter((id) => id !== venue.id))
                  }
                  aria-label={label(venue.id)}
                />
                <span className="adm-body font-medium">{label(venue.id)}</span>
              </label>
            )
          })}
        </div>
      )}
      <p className="adm-supporting text-[var(--adm-text-muted)]">
        Bỏ tích một quán thì người này bị đăng xuất khỏi quán đó ngay. Được thêm quán thì đăng nhập lại để thấy
        quán mới. Phải giữ ít nhất một quán.
      </p>
      {editable ? (
        <div className="flex gap-2">
          <Button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()} className="min-h-11 flex-1">
            {save.isPending ? "Đang lưu…" : "Lưu quán"}
          </Button>
          {dirty ? (
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => setDraft(null)} className="min-h-11">
              Hoàn lại
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

export function PurgeAccountDialog({
  target,
  onClose,
}: {
  target: AccountSummary | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [typed, setTyped] = useState("")
  const purge = useMutation({
    mutationFn: (account: AccountSummary) => api.purgeAccount(account.id, account.version, typed.trim()),
    onSuccess: async (_, account) => {
      toast.success(`Đã xoá vĩnh viễn ${account.username}.`)
      setTyped("")
      onClose()
      queryClient.removeQueries({ queryKey: ["admin", "account-permissions", account.id] })
      await queryClient.invalidateQueries({ queryKey: ["admin", "accounts"] })
    },
    onError: (error) => reportError(error),
  })
  const matches = target !== null && typed.trim() === target.username

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !purge.isPending) {
          setTyped("")
          onClose()
        }
      }}
    >
      <DialogContent className="admin-portal adm-dialog border-[var(--adm-border)] sm:max-w-md" showCloseButton={false}>
        <DialogHeader className="text-left">
          <DialogTitle>Xoá vĩnh viễn tài khoản?</DialogTitle>
          <DialogDescription className="break-words">
            <strong>
              {target?.displayName} (@{target?.username})
            </strong>{" "}
            bị xoá khỏi cả ba quán: tên, tên đăng nhập, mật khẩu và quyền. Booking, lượt khách, nhật ký… người này
            từng tạo vẫn giữ nhưng ghi là "Tài khoản đã xoá". Không hoàn tác được.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1.5">
          <span className="adm-supporting">
            Gõ <strong>{target?.username}</strong> để xác nhận
          </span>
          <Input
            value={typed}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
            disabled={purge.isPending}
            className="min-h-11"
          />
        </label>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={purge.isPending} onClick={() => { setTyped(""); onClose() }}>
            Hủy
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!matches || purge.isPending}
            onClick={() => target && purge.mutate(target)}
          >
            {purge.isPending ? "Đang xoá…" : "Xoá vĩnh viễn"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
