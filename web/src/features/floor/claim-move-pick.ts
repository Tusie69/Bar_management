import type { ClaimView } from "@/domain/models"
import type { useAction } from "@/hooks/use-action"
import { api } from "@/services"
import { useUi } from "@/state/ui"
import type { FloorModel } from "./use-floor-model"

/**
 * Luồng "Đổi bàn" của một claim. `preselected` (12/12/2026): kéo thả bàn mở luồng này với bàn đích
 * chọn sẵn, Lễ tân vẫn bấm "Đổi bàn" để xác nhận.
 */
export function startClaimMovePick(
  claim: ClaimView,
  model: FloorModel,
  run: ReturnType<typeof useAction>["run"],
  preselected?: number[],
) {
  const ui = useUi.getState()
  const claimRef = claim.visitId
    ? { visitId: claim.visitId, version: claim.version }
    : { reservationId: claim.reservationId!, version: claim.version }
  const codes = claim.tableIds.map((id) => model.label(id)).join(" + ")
  ui.startPick({
    intent: "move",
    title: `Đổi ${codes} sang bàn mới`,
    hint: `Chạm một hoặc nhiều bàn trống cho đoàn ${claim.partySize} khách. Lịch sử bàn cũ được giữ nguyên.`,
    multi: true,
    excludeIds: claim.tableIds,
    ...(preselected ? { preselected } : {}),
    confirmLabel: "Đổi bàn",
    onConfirm: async (toIds) => {
      const r = await run((o) => api.moveClaim({ claim: claimRef, tableIds: toIds, overrideReason: o }))
      if (r && toIds.length) useUi.getState().selectTable(toIds[0])
      return !!r
    },
  })
}
