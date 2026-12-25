import { ArrowLeftRight } from "lucide-react"
import { useNavigate } from "react-router"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { WORK_AREA } from "@/domain/work-areas"
import { useSwitchableAreas, useWorkAreas } from "./use-work-areas"

/** Các dòng "Chuyển sang …" trong menu tài khoản. Không hiện gì khi chưa được tích thêm quyền. */
export function WorkAreaMenuItems({ disabled = false }: { disabled?: boolean }) {
  return useWorkAreas().extra.length ? <MenuItems disabled={disabled} /> : null
}

function MenuItems({ disabled }: { disabled: boolean }) {
  const areas = useSwitchableAreas()
  const navigate = useNavigate()
  return (
    <>
      {areas.map((area) => (
        <DropdownMenuItem
          key={area}
          className="h-11 cursor-pointer"
          disabled={disabled}
          onSelect={() => navigate(WORK_AREA[area].path)}
        >
          <ArrowLeftRight className="mr-2 size-4" aria-hidden /> Chuyển sang {WORK_AREA[area].label}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
    </>
  )
}

/** Nút riêng cho màn không có menu tài khoản (Pha chế, bếp). */
export function WorkAreaButton() {
  return useWorkAreas().extra.length ? <SwitchButton /> : null
}

function SwitchButton() {
  const areas = useSwitchableAreas()
  const navigate = useNavigate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="min-h-11 shrink-0 px-3">
          <ArrowLeftRight className="size-4" aria-hidden /> Chuyển khu vực
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {areas.map((area) => (
          <DropdownMenuItem key={area} className="h-11 cursor-pointer" onSelect={() => navigate(WORK_AREA[area].path)}>
            {WORK_AREA[area].label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
