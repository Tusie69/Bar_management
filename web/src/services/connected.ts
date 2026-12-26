/**
 * Phần máy chủ thật chưa có API. Màn hình ẩn lối vào dựa trên các cờ này, thay vì vẽ bảng rỗng như thể không có
 * booking. Khi máy chủ có API thì đổi cờ tương ứng, các màn tự hiện lại.
 */
import { api } from "@/services"

const mock = api.mode === "mock"

/** Lịch sử dùng bàn (`listAllocations`): Lịch bàn, tab Thời gian, Lịch sử tối nay. */
export const tableHistoryConnected = mock

/** Nhật ký thao tác theo booking (`listOperations`). Nhật ký chung nằm ở /admin. */
export const operationLogConnected = mock

/** Luồng xin huỷ và duyệt huỷ thanh toán cũ. Máy chủ thật huỷ ở Sổ thu ngân → Bill đã thu. */
export const paymentCancelFlowConnected = mock

/** Báo cáo cũ ở `/reports`. Máy chủ thật có báo cáo ở `/admin/reports`. */
export const legacyReportsConnected = mock
