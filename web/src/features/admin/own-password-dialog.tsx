/**
 * "Đổi mật khẩu của tôi" trong cổng Quản trị.
 *
 * SuperAdmin không có ai ở trên để reset hộ, nên cần một chỗ tự đổi: nhập
 * mật khẩu hiện tại và mật khẩu mới (`POST /accounts/me/password`). Đổi xong
 * máy chủ thu hồi mọi phiên, kể cả phiên này, nên đưa người dùng về màn đăng
 * nhập luôn thay vì để họ gặp 401 ở thao tác kế tiếp.
 */
import { KeyRound, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { reportError } from "@/hooks/use-action"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { PASSWORD_MIN } from "./accounts-model"
import { ownPasswordIssue } from "./own-password-issue"

export function OwnPasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const expire = useSession((state) => state.expire)
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [touched, setTouched] = useState(false)
  const [pending, setPending] = useState(false)

  const issue = ownPasswordIssue(current, next, confirm)

  const close = (value: boolean) => {
    if (pending) return
    if (!value) {
      setCurrent("")
      setNext("")
      setConfirm("")
      setTouched(false)
    }
    onOpenChange(value)
  }

  const submit = () => {
    setTouched(true)
    if (issue || pending) return
    setPending(true)
    void api
      .changeOwnPassword(current, next)
      .then(() => expire("Đã đổi mật khẩu. Vui lòng đăng nhập lại."))
      .catch(reportError)
      .finally(() => setPending(false))
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="admin-portal adm-dialog gap-0 border-[var(--adm-border)] p-0"
        data-testid="admin-own-password-dialog"
      >
        <form
          className="grid gap-4 p-5 sm:p-6"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <DialogHeader className="text-left">
            <DialogTitle className="adm-h2 pr-10">Đổi mật khẩu của tôi</DialogTitle>
            <DialogDescription className="adm-supporting text-[var(--adm-text-muted)]">
              Tối thiểu {PASSWORD_MIN} ký tự. Đổi xong, mọi máy đang đăng nhập bằng tài khoản này đều phải đăng nhập
              lại.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="adm-own-current" className="adm-label">
              Mật khẩu hiện tại
            </Label>
            <Input
              id="adm-own-current"
              type="password"
              autoComplete="current-password"
              value={current}
              disabled={pending}
              onChange={(event) => setCurrent(event.target.value)}
              className="h-11 bg-[var(--adm-surface)]"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="adm-own-new" className="adm-label">
              Mật khẩu mới
            </Label>
            <Input
              id="adm-own-new"
              type="password"
              autoComplete="new-password"
              value={next}
              disabled={pending}
              placeholder={`Tối thiểu ${PASSWORD_MIN} ký tự`}
              onChange={(event) => setNext(event.target.value)}
              className="h-11 bg-[var(--adm-surface)]"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="adm-own-confirm" className="adm-label">
              Nhập lại mật khẩu mới
            </Label>
            <Input
              id="adm-own-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              disabled={pending}
              onChange={(event) => setConfirm(event.target.value)}
              className="h-11 bg-[var(--adm-surface)]"
            />
          </div>
          {touched && issue ? (
            <p className="adm-error" role="alert">
              {issue}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} className="w-full" data-testid="admin-own-password-submit">
            {pending ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <KeyRound className="size-4" aria-hidden />
            )}
            Đổi mật khẩu
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
