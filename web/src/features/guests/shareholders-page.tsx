/**
 * 12/12/2026 — màn Cổ đông (menu ☰ của Lễ tân).
 *
 * - Cùng một danh sách với nút chọn cổ đông trong form đặt bàn, riêng từng quán (22/12/2026). Khách được đánh dấu
 *   💎 khi đặt bàn hoặc ở màn Tìm khách tự vào đây; Lễ tân thêm tay (tên, SĐT không bắt buộc) hoặc bỏ.
 * - Bỏ cổ đông chỉ ẩn khỏi danh sách; hồ sơ khách, lịch sử và booking cũ giữ nguyên.
 * - Xuất file CSV (mở bằng Excel).
 *
 * Như màn Tìm khách: danh sách có SĐT đầy đủ nên mỗi lần nạp là một dòng nhật ký ở server — không
 * tự nạp lại theo chu kỳ.
 */
import { ArrowLeft, Download, Plus, Search, ShieldAlert, UserMinus, Users, X } from "lucide-react"
import { useMemo, useState, type FormEvent } from "react"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { EmptyState, GuestAvatar } from "@/components/common"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { PERMISSION_LABEL } from "@/domain/access"
import type { ShareholderView } from "@/domain/models"
import { formatNationalPhone } from "@/domain/phone-shape"
import { MAX_REFERRER_NAME_LENGTH } from "@/domain/referrers"
import { useAddShareholder, useRemoveShareholder, useShareholders } from "@/hooks/use-data"
import { foldVietnamese } from "@/lib/text"
import { cn } from "@/lib/utils"
import { ApiError } from "@/services/contracts"
import { useCan } from "@/state/session"
import { shareholdersCsv, shareholdersFileName } from "./shareholders-export"

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "Tài khoản không có quyền sửa danh sách cổ đông."
    if (error.code === "VERSION_CONFLICT") return "Cổ đông này vừa được sửa trên máy khác. Tải lại trang rồi thử lại."
    return error.message
  }
  return "Không gọi được máy chủ. Kiểm tra kết nối rồi thử lại."
}

export default function ShareholdersPage() {
  const allowed = useCan("customer.directory.lookup")
  if (!allowed) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <EmptyState icon={<ShieldAlert />} title="Tài khoản không xem được danh sách cổ đông">
          Cần quyền: {PERMISSION_LABEL["customer.directory.lookup"]}.
        </EmptyState>
      </div>
    )
  }
  return <ShareholdersContent />
}

function ShareholdersContent() {
  const navigate = useNavigate()
  const canEditProfile = useCan("customer.profile.update")
  const canManageShareholders = useCan("booking.shareholder.manage")
  const canEdit = canEditProfile && canManageShareholders
  const list = useShareholders()
  const [typed, setTyped] = useState("")
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<ShareholderView | null>(null)
  const data = list.data
  const items = useMemo(() => data ?? [], [data])

  const shown = useMemo(() => {
    const q = foldVietnamese(typed.trim())
    const digits = typed.replace(/\D/g, "")
    if (!q && !digits) return items
    return items.filter((item) => {
      const phone = item.phoneNumber ? `0${item.phoneNumber.slice(3)}` : ""
      return (q && foldVietnamese(item.name).includes(q)) || (digits.length >= 3 && phone.includes(digits))
    })
  }, [items, typed])

  const exportCsv = () => {
    if (!items.length) return
    const url = URL.createObjectURL(new Blob([shareholdersCsv(items)], { type: "text/csv;charset=utf-8" }))
    const link = document.createElement("a")
    link.href = url
    link.download = shareholdersFileName(new Date())
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast.success(`Đã xuất ${items.length} cổ đông`)
  }

  return (
    <div className="h-full min-h-0 scrollbar-thin overflow-y-auto">
      <div className="mx-auto grid w-full max-w-2xl gap-3 p-4 pb-10">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-9 w-fit gap-1.5 px-2 text-muted-foreground"
          onClick={() => navigate("/floor")}
        >
          <ArrowLeft className="size-4" aria-hidden /> Sơ đồ bàn
        </Button>

        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-[-0.015em] text-tx-strong">
              <span aria-hidden>💎 </span>Cổ đông
            </h1>
            <p className="text-sm text-[var(--text-muted)]">{list.data ? `${items.length} cổ đông` : "Đang tải…"}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={exportCsv} disabled={!items.length}>
              <Download className="size-4" aria-hidden /> Xuất file
            </Button>
            {canEdit ? (
              <Button size="sm" className="h-9 gap-1.5" onClick={() => setAdding(true)} disabled={adding}>
                <Plus className="size-4" aria-hidden /> Thêm
              </Button>
            ) : null}
          </div>
        </header>

        {adding ? <AddShareholderForm onDone={() => setAdding(false)} /> : null}

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle"
            aria-hidden
          />
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="Lọc theo tên hoặc số điện thoại"
            className="h-10 pr-10 pl-9"
            aria-label="Lọc cổ đông"
            autoComplete="off"
          />
          {typed ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              aria-label="Xoá từ khoá"
              onClick={() => setTyped("")}
            >
              <X />
            </Button>
          ) : null}
        </div>

        {list.isPending ? (
          <div className="grid gap-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-14 rounded-xl" />
            ))}
          </div>
        ) : list.isError ? (
          <EmptyState icon={<ShieldAlert />} title="Không tải được danh sách cổ đông">
            {errorMessage(list.error)}
          </EmptyState>
        ) : !items.length ? (
          <EmptyState icon={<Users />} title="Chưa có cổ đông">
            Bấm Thêm, hoặc đánh dấu 💎 Cổ đông khi đặt bàn hay ở màn Tra cứu khách.
          </EmptyState>
        ) : !shown.length ? (
          <EmptyState icon={<Search />} title="Không có cổ đông khớp từ khoá" />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-1">
            {shown.map((item) => (
              <li key={item.id} className="flex min-h-14 items-center gap-3 px-3 py-2">
                <GuestAvatar name={item.name} seed={item.id} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold text-tx-strong">{item.name}</div>
                  <div className="tnum truncate text-[13px] text-[var(--text-muted)]">
                    {item.phoneNumber ? formatNationalPhone(item.phoneNumber) : "Chưa có SĐT"}
                    {` · ${item.visitCount} lượt đến`}
                  </div>
                </div>
                {canEdit ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 gap-1 px-2 text-[13px] text-[var(--text-muted)] hover:text-destructive"
                    aria-label={`Bỏ cổ đông ${item.name}`}
                    onClick={() => setRemoving(item)}
                  >
                    <UserMinus className="size-4" aria-hidden /> Bỏ
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <p className="flex items-start gap-1.5 text-xs text-subtle">
          <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>Hiện số điện thoại đầy đủ. Mỗi lần mở danh sách đều được ghi vào nhật ký.</span>
        </p>
      </div>

      <RemoveDialog customer={removing} onClose={() => setRemoving(null)} />
    </div>
  )
}

function AddShareholderForm({ onDone }: { onDone: () => void }) {
  const add = useAddShareholder()
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [error, setError] = useState<string | null>(null)
  const digits = phone.replace(/[\s().-]/g, "")
  const phoneInvalid = digits !== "" && !/^0\d{9}$/.test(digits)
  const disabled = add.isPending || phoneInvalid || name.trim() === ""

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (disabled) return
    setError(null)
    try {
      const saved = await add.mutateAsync({ name: name.trim(), phoneNumber: digits || null })
      toast.success(`Đã thêm cổ đông ${saved.name}`)
      onDone()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="grid gap-3 rounded-xl border border-border bg-surface-1 p-4 shadow-xs"
      aria-label="Thêm cổ đông"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="shareholder-name">Tên</Label>
          <Input
            id="shareholder-name"
            value={name}
            maxLength={MAX_REFERRER_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
            className="h-10"
            autoComplete="off"
            autoFocus
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="shareholder-phone">
            Số điện thoại <span className="font-normal text-tx-3">· không bắt buộc</span>
          </Label>
          <Input
            id="shareholder-phone"
            value={phone}
            inputMode="tel"
            onChange={(event) => setPhone(event.target.value)}
            placeholder="10 số, bắt đầu bằng 0"
            className={cn("tnum h-10")}
            autoComplete="off"
            aria-invalid={phoneInvalid}
          />
        </div>
      </div>
      {phoneInvalid ? (
        <span role="alert" className="text-xs text-destructive">
          Số điện thoại phải gồm 10 số và bắt đầu bằng 0.
        </span>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-subtle">
        Tên hiện ngay trong form đặt bàn. Trùng tên một cổ đông chưa có số thì thêm số cho người đó.
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" className="h-9" onClick={onDone} disabled={add.isPending}>
          Huỷ
        </Button>
        <Button type="submit" size="sm" className="h-9" disabled={disabled}>
          {add.isPending ? "Đang lưu…" : "Lưu"}
        </Button>
      </div>
    </form>
  )
}

function RemoveDialog({ customer, onClose }: { customer: ShareholderView | null; onClose: () => void }) {
  const remove = useRemoveShareholder()
  // Giữ khách vừa chọn để tiêu đề không nháy trống trong lúc dialog đóng.
  const [shown, setShown] = useState(customer)
  if (customer && customer !== shown) setShown(customer)
  return (
    <AlertDialog open={customer !== null} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Bỏ cổ đông {shown?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Tên cũng không còn trong form đặt bàn. Booking cũ, hồ sơ khách và lịch sử vẫn giữ nguyên.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Huỷ</AlertDialogCancel>
          <AlertDialogAction
            disabled={remove.isPending}
            onClick={(event) => {
              event.preventDefault()
              if (!customer) return
              remove.mutate(
                { id: customer.id, version: customer.version },
                {
                  onSuccess: () => {
                    toast.success(`Đã bỏ cổ đông ${customer.name}`)
                    onClose()
                  },
                  onError: (caught) => toast.error(errorMessage(caught)),
                },
              )
            }}
          >
            Bỏ cổ đông
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
