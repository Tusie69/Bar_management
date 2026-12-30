/**
 * Đợt 4 — mục Máy in: máy tính nào ở quán chạy chương trình in, và máy in của Bar, Bếp ở đâu.
 * Mã của chương trình in chỉ hiện đúng một lần; máy chủ chỉ giữ bản băm nên không xem lại được.
 */
import { Copy, Printer } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useCreateAgent, usePrinterSettings, useRevokeAgent, useSavePrinter, useTestPrinter } from "./printers-api"
import {
  agentStatus,
  PRINTER_STATIONS,
  printerErrorText,
  printerForm,
  printerIssue,
  printerUpdate,
  stationName,
  testResult,
  type AddressKind,
  type PrintAgentView,
  type PrinterForm,
  type PrinterRow,
  type PrinterStation,
} from "./printers-model"
import { FieldIssue, Group } from "./settings-group"

export function PrintersSection({ allowed, canEdit }: { allowed: boolean; canEdit: boolean }) {
  const settings = usePrinterSettings(allowed)
  if (!allowed || !settings.data) return null
  const { agents, printers } = settings.data
  return (
    <Group
      title="Máy in phiếu Bar, Bếp"
      icon={Printer}
      description="Đơn xuống quầy thì phiếu tự in ở quán. Cần một máy tính ở quán bật suốt ca để chạy chương trình in. Chưa khai gì ở đây thì màn Bar và Bếp vẫn như cũ."
    >
      <AgentList agents={agents} canEdit={canEdit} />
      {PRINTER_STATIONS.map((station) => {
        const row = printers.find((item) => item.station === station)
        return (
          <PrinterFields
            // Máy khác vừa lưu thì ô nhập theo bản mới.
            key={`${station}:${JSON.stringify(printerForm(station, row))}`}
            station={station}
            row={row}
            agents={agents}
            canEdit={canEdit}
          />
        )
      })}
    </Group>
  )
}

function AgentList({ agents, canEdit }: { agents: PrintAgentView[]; canEdit: boolean }) {
  const [name, setName] = useState("")
  const [token, setToken] = useState<{ name: string; value: string } | null>(null)
  const [revoking, setRevoking] = useState<PrintAgentView | null>(null)
  const create = useCreateAgent()
  const revoke = useRevokeAgent()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token!.value)
      toast.success("Đã chép mã.")
    } catch {
      toast.error("Trình duyệt không cho chép. Hãy bôi đen mã rồi chép tay.")
    }
  }
  return (
    <div className="grid gap-3">
      <h3 className="adm-label">Máy tính chạy chương trình in</h3>
      {agents.length ? (
        <ul className="grid gap-2">
          {agents.map((agent) => (
            <li
              key={agent.id}
              className="flex min-w-0 flex-wrap items-center gap-2 border-t border-[var(--adm-border-subtle)] pt-2"
            >
              <span className="min-w-0 flex-1 break-words">
                <strong className="block">{agent.name}</strong>
                <span className={agent.isOnline ? "adm-supporting" : "adm-error"}>{agentStatus(agent)}</span>
              </span>
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  disabled={revoke.isPending}
                  aria-label={`Thu hồi mã của ${agent.name}`}
                  onClick={() => setRevoking(agent)}
                >
                  Thu hồi
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="adm-supporting">Chưa có máy nào.</p>
      )}
      {token ? (
        <div
          role="status"
          className="grid min-w-0 gap-2 rounded-lg border border-[var(--adm-border)] bg-[var(--adm-surface-sunken)] p-3"
        >
          <p className="adm-label">Mã của {token.name}. Mã chỉ hiện lần này, hãy chép ngay.</p>
          <code className="adm-body break-all select-all">{token.value}</code>
          <p className="adm-caption">Dán vào file cau-hinh.json trên máy đó. Đừng gửi mã qua Zalo hay chụp màn hình.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-11" onClick={() => void copy()}>
              <Copy className="size-4" aria-hidden />
              Chép mã
            </Button>
            <Button type="button" variant="outline" className="h-11" onClick={() => setToken(null)}>
              Đã chép xong
            </Button>
          </div>
        </div>
      ) : canEdit ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim() || create.isPending) return
            create.mutate(name.trim(), {
              onSuccess: (made) => {
                setToken({ name: made.agent.name, value: made.token })
                setName("")
              },
            })
          }}
        >
          <div className="grid min-w-48 flex-1 gap-1.5">
            <Label htmlFor="adm-print-agent" className="adm-label">
              Thêm máy tính
            </Label>
            <Input
              id="adm-print-agent"
              value={name}
              maxLength={60}
              placeholder="Ví dụ: Máy Thu ngân"
              onChange={(event) => setName(event.target.value)}
              className="h-11 bg-[var(--adm-surface)]"
            />
          </div>
          <Button type="submit" variant="outline" className="h-11" disabled={!name.trim() || create.isPending}>
            Tạo mã
          </Button>
        </form>
      ) : null}
      <AlertDialog open={revoking !== null} onOpenChange={(open) => (open ? undefined : setRevoking(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Thu hồi mã của {revoking?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Máy này ngừng in ngay. Muốn in lại phải tạo mã mới. Đơn vẫn hiện đủ trên màn Bar và Bếp.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Giữ lại</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                revoking &&
                revoke.mutate(revoking, {
                  onSuccess: () => void toast.success(`Đã thu hồi mã của ${revoking.name}.`),
                })
              }
            >
              Thu hồi
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function PrinterFields({
  station,
  row,
  agents,
  canEdit,
}: {
  station: PrinterStation
  row: PrinterRow | undefined
  agents: PrintAgentView[]
  canEdit: boolean
}) {
  const stored = printerForm(station, row)
  const [form, setForm] = useState<PrinterForm>(stored)
  const [tried, setTried] = useState(false)
  const set = (patch: Partial<PrinterForm>) => setForm((current) => ({ ...current, ...patch }))
  const issue = printerIssue(form)
  const dirty = JSON.stringify(printerUpdate(form)) !== JSON.stringify(stored)
  const name = stationName(station)
  const id = `adm-printer-${station.toLowerCase()}`
  const save = useSavePrinter()
  const test = useTestPrinter()
  const lastTest = testResult(row?.lastTest ?? null)
  const disabled = !canEdit || save.isPending
  return (
    <form
      className="grid min-w-0 gap-3 border-t border-[var(--adm-border-subtle)] pt-3"
      aria-label={`Máy in ${name}`}
      onSubmit={(event) => {
        event.preventDefault()
        setTried(true)
        if (!issue && !disabled) save.mutate(form, { onSuccess: () => void toast.success(`Đã lưu máy in ${name}.`) })
      }}
    >
      <div className="flex min-h-11 items-center gap-3">
        <Label htmlFor={`${id}-on`} className="adm-label min-w-0 flex-1">
          Máy in {name}
        </Label>
        <span className="adm-caption" aria-hidden>
          {form.isEnabled ? "Bật" : "Tắt"}
        </span>
        <Switch
          id={`${id}-on`}
          checked={form.isEnabled}
          disabled={disabled}
          onCheckedChange={(isEnabled) => set({ isEnabled })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          id={`${id}-agent`}
          label="Máy tính chạy chương trình in"
          value={form.agentId === null ? "" : String(form.agentId)}
          placeholder={agents.length ? "Chọn máy" : "Tạo mã cho máy trước"}
          options={agents.map((agent) => [String(agent.id), agent.name])}
          disabled={disabled || !agents.length}
          onChange={(value) => set({ agentId: Number(value) })}
        />
        <Choice
          id={`${id}-paper`}
          label="Khổ giấy"
          value={String(form.paperMm)}
          options={[
            ["58", "58 mm"],
            ["80", "80 mm"],
          ]}
          disabled={disabled}
          onChange={(value) => set({ paperMm: value === "80" ? 80 : 58 })}
        />
        <Choice
          id={`${id}-kind`}
          label="Cách nối máy in"
          value={form.addressKind}
          options={[
            ["NETWORK", "Dây mạng hoặc Wi-Fi"],
            ["WINDOWS_SHARE", "Máy in chia sẻ của Windows (USB)"],
          ]}
          disabled={disabled}
          onChange={(value) => set({ addressKind: value as AddressKind })}
        />
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-address`} className="adm-label">
            Địa chỉ máy in
          </Label>
          <Input
            id={`${id}-address`}
            value={form.address}
            maxLength={160}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            placeholder={form.addressKind === "NETWORK" ? "192.0.2.10" : "\\\\MAY-BAR\\MAYINBAR"}
            onChange={(event) => set({ address: event.target.value })}
            className="h-11 bg-[var(--adm-surface)]"
          />
        </div>
      </div>
      <FieldIssue id={id} message={tried ? (issue ?? undefined) : undefined} />
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant="outline"
            className="h-11"
            aria-label={`Lưu máy in ${name}`}
            disabled={!dirty || save.isPending}
          >
            Lưu
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            aria-label={`In thử ở ${name}`}
            // In thử dùng cấu hình đã lưu, nên đang sửa dở thì chưa cho bấm.
            disabled={dirty || !stored.isEnabled || test.isPending || lastTest?.waiting === true}
            onClick={() => test.mutate(station)}
          >
            In thử
          </Button>
        </div>
      ) : null}
      {lastTest ? (
        <p role="status" className={lastTest.failed ? "adm-error" : "adm-supporting"}>
          {lastTest.text}
        </p>
      ) : null}
      {row?.lastError && !lastTest?.failed ? (
        <p role="status" className="adm-error">
          Lần in gần nhất: {printerErrorText(row.lastError)}
        </p>
      ) : null}
    </form>
  )
}

function Choice({
  id,
  label,
  value,
  options,
  placeholder,
  disabled,
  onChange,
}: {
  id: string
  label: string
  value: string
  options: [value: string, text: string][]
  placeholder?: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id} className="adm-label">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="h-11 w-full bg-[var(--adm-surface)] data-[size=default]:h-11">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => (
            <SelectItem key={option} value={option}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
