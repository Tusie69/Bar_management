/**
 * Trang "Đối chiếu iPOS" của Trang Quản trị. Chủ quán và Admin không mở được khu Kế toán (/ketoan), nên cùng một nội dung
 * được đặt thêm ở đây. Số iPOS chỉ để xem và so; doanh thu của đêm nào lấy số iPOS thì theo ngày đặt ở `AppFromCard`.
 */
import { useState } from "react"
import { LoadGate, Notice } from "@/features/inventory/keeper-ui"
import { httpClient } from "@/services"
import { useAccountingToday, type DateRange } from "./accounting-data"
import { useIposStatus } from "./ipos-data"
import { AppFromCard } from "./ipos-app-from"
import { IposTab } from "./ipos-tab"
import { PeriodPicker } from "./period-picker"
import { rangeProblem, recentRange } from "./period"

export default function IposPage() {
  const status = useIposStatus()
  const today = useAccountingToday()
  if (httpClient === null) return <Notice>Trang này cần kết nối máy chủ.</Notice>
  return (
    <div className="grid min-w-0 gap-3">
      <LoadGate query={status}>
        {({ enabled, appFrom = null }) =>
          enabled ? (
            <>
              <AppFromCard appFrom={appFrom} />
              <LoadGate query={today}>{({ businessDate }) => <Nights today={businessDate} />}</LoadGate>
            </>
          ) : (
            <Notice>Quán này chưa khai cửa hàng iPOS nên chưa có số để đối chiếu.</Notice>
          )
        }
      </LoadGate>
    </div>
  )
}

function Nights({ today }: { today: string }) {
  const [range, setRange] = useState<DateRange>(() => recentRange(today))
  const problem = rangeProblem(range)
  return (
    <>
      <PeriodPicker range={range} today={today} onChange={setRange} />
      {problem ? <Notice>{problem}</Notice> : <IposTab range={range} />}
    </>
  )
}
