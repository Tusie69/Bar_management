/** Mã 406 — hộp nhập file D07 và file món của iPOS. Chọn file chỉ xem trước; bấm Nhập mới lưu. */
import { Upload } from "lucide-react"
import { useRef, useState, useSyncExternalStore } from "react"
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
  DialogTrigger,
} from "@/components/ui/dialog"
import { Notice } from "@/features/inventory/keeper-ui"
import { DateField, dateText, money } from "./accounting-ui"
import {
  previewIposFile,
  previewIposItems,
  saveIposFile,
  saveIposItems,
  useRefreshAccounting,
  type DetailPreview,
  type ImportPreview,
} from "./ipos-data"
import { canSubmit, createImportFlow, type ImportCalls, type ImportFlow, type ImportState } from "./ipos-import-flow"

interface FileKind {
  calls: ImportCalls
  button: string
  title: string
  description: string
  saved: (bills: number) => string
}
const KINDS: Readonly<Record<"D07" | "ITEMS", FileKind>> = {
  D07: {
    calls: { preview: previewIposFile, save: saveIposFile },
    button: "Tải file D07",
    title: "Nhập bill iPOS",
    description:
      "Trên iPOS, mở báo cáo D07 - Bảng kê chi tiết hoá đơn bán hàng rồi bấm Xuất báo cáo. Doanh thu của những đêm quán còn bán trên iPOS lấy theo file này.",
    saved: (bills) => `Đã nhập ${bills} bill iPOS.`,
  },
  ITEMS: {
    calls: { preview: previewIposItems, save: saveIposItems },
    button: "Tải file món",
    title: "Nhập món của bill iPOS",
    description:
      "Tải D07 của cùng khoảng ngày trước. Sau đó trên iPOS, mở danh sách hoá đơn và xuất file chi tiết có món. File này chỉ thêm món đã bán, không đổi doanh thu.",
    saved: (bills) => `Đã nhập món của ${bills} bill iPOS.`,
  },
}

export function ImportDialog({ kind }: { kind: keyof typeof KINDS }) {
  const { calls, button, title, description, saved } = KINDS[kind]
  const [isOpen, setOpen] = useState(false)
  const refresh = useRefreshAccounting()
  const [flow] = useState(() =>
    createImportFlow(
      calls,
      ({ importId, preview }) => {
        setOpen(false)
        if (importId === null) toast.info("File này không có gì mới so với lần nhập trước.")
        else toast.success(saved(preview.bills))
        void refresh()
      },
      () => void refresh(),
    ),
  )
  const state = useSyncExternalStore(flow.subscribe, flow.get)
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        // Đang lưu mà đóng thì không biết kết quả.
        if (state.busy === "save") return
        if (next) flow.reset()
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button type="button">
          <Upload aria-hidden /> {button}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <ImportForm state={state} flow={flow} />
        <DialogFooter>
          <Button type="button" disabled={!canSubmit(state)} onClick={() => void flow.submit()}>
            {state.busy === "save" ? "Đang nhập…" : "Nhập"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ImportForm({ state, flow }: { state: ImportState; flow: ImportFlow }) {
  const input = useRef<HTMLInputElement>(null)
  const { period, preview } = state
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* Ô chọn file của trình duyệt luôn ghi "chưa chọn file" sau khi được xoá để chọn lại, nên giấu đi và hiện tên file riêng. */}
        <input
          ref={input}
          type="file"
          accept=".xlsx"
          hidden
          aria-label="File iPOS (.xlsx)"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) void flow.choose(file)
          }}
        />
        <Button type="button" variant="outline" disabled={state.busy === "save"} onClick={() => input.current?.click()}>
          {state.file ? "Chọn file khác" : "Chọn file .xlsx"}
        </Button>
        {state.file ? <p className="min-w-0 text-sm break-all text-muted-foreground">{state.file.name}</p> : null}
      </div>
      {state.needsConfirm && period ? (
        <fieldset disabled={state.busy === "save"} className="grid gap-2">
          <legend className="mb-2 text-sm">
            File không ghi khoảng ngày. Hãy chọn đúng khoảng ngày bạn đã chọn trên iPOS khi xuất.
          </legend>
          <div className="flex flex-wrap gap-2">
            <DateField
              label="Từ ngày"
              value={period.from}
              onChange={(from) => void flow.setPeriod({ ...period, from })}
            />
            <DateField label="Đến ngày" value={period.to} onChange={(to) => void flow.setPeriod({ ...period, to })} />
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox
              checked={state.confirmed}
              disabled={!preview}
              onCheckedChange={(checked) => flow.confirm(checked === true)}
            />
            Khoảng ngày này đúng với lúc xuất file
          </label>
        </fieldset>
      ) : null}
      {state.busy === "preview" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Đang đọc file…
        </p>
      ) : null}
      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
      {preview ? "lines" in preview ? <ItemsPreview preview={preview} /> : <PreviewView preview={preview} /> : null}
    </div>
  )
}

function Facts({ facts }: { facts: [string, string][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="tnum text-right">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const SkippedNight = ({ night }: { night: string | null }) =>
  night ? <Notice>Đêm {dateText(night)} chưa kết thúc nên chưa nhập.</Notice> : null

function ItemsPreview({ preview }: { preview: DetailPreview }) {
  const { period, bills, lines, totalVnd, skippedNight } = preview
  return (
    <>
      <Facts
        facts={[
          ["Khoảng ngày", `${dateText(period.from)} đến ${dateText(period.to)}`],
          ["Số bill", money(bills)],
          ["Số dòng món", money(lines)],
          ["Tổng tiền", `${money(totalVnd)} đ`],
        ]}
      />
      <SkippedNight night={skippedNight} />
    </>
  )
}

function PreviewView({ preview }: { preview: ImportPreview }) {
  const { period, removed, skippedNight, unknownMethods, unknownTables } = preview
  const facts: [string, string][] = [
    ["Khoảng ngày", `${dateText(period.from)} đến ${dateText(period.to)}`],
    ["Số bill", money(preview.bills)],
    ["Tổng tiền", `${money(preview.totalVnd)} đ`],
    ["Bill mới", money(preview.added)],
    ["Bill thay đổi", money(preview.changed)],
    ["Bill giữ nguyên", money(preview.unchanged)],
  ]
  return (
    <>
      <Facts facts={facts} />
      {removed ? (
        <Notice>
          {removed} bill đã nhập trước đây không còn trong file này và sẽ thôi được tính. Kiểm lại xem có đúng file và
          đúng khoảng ngày không.
        </Notice>
      ) : null}
      <SkippedNight night={skippedNight} />
      {unknownMethods.length ? (
        <Notice>Hình thức trả chưa có tên trong app: {unknownMethods.join(", ")}.</Notice>
      ) : null}
      {unknownTables.length ? (
        <Notice>Bàn không có trong sơ đồ của app: {unknownTables.join(", ")}. Các bill này vẫn được nhập.</Notice>
      ) : null}
    </>
  )
}
