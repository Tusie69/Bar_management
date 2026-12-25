import { isAuthPortal, PORTAL_SLUGS, portalFromPath, type AuthPortal } from "./auth-portal"

/**
 * Tên và manifest mà iPhone/Android dùng khi nhân viên bấm "Thêm vào Màn hình chính".
 *
 * Mỗi cổng có một manifest riêng trong `web/public` (manifest-<slug>.webmanifest):
 * tên app theo vai trò ("21GAM - Lễ Tân"), start_url là đường dẫn cổng đó, và icon
 * dựng sẵn trong `web/public/icons`. Có test ràng buộc file manifest với bảng dưới,
 * nên thêm cổng mới mà quên tạo manifest thì test đỏ.
 *
 * start_url là `/<slug>` chứ không phải trang chủ của cổng: web app trên iPhone giữ
 * cookie riêng, tách khỏi Safari, nên lần mở đầu tiên luôn chưa đăng nhập. `/thungan`
 * khi chưa đăng nhập sẽ ra đúng form Thu ngân; còn `/payment` thì ra form Lễ tân mặc định.
 */
export const INSTALL_APP_NAME = "21GAM"
export const DEFAULT_MANIFEST_HREF = "/manifest.webmanifest"

export const PORTAL_INSTALL_LABELS: Readonly<Record<AuthPortal, string>> = {
  receptionist: "Lễ Tân",
  cashier: "Thu Ngân",
  waiter: "Phục Vụ",
  preparation: "Chế Biến",
  warehouse: "Kho",
  accountant: "Kế Toán",
  admin: "Quản Trị",
  "customer-care": "Chăm Sóc KH",
}

export interface InstallIdentity {
  name: string
  manifestHref: string
}

export function portalManifestHref(portal: AuthPortal): string {
  return `/manifest-${PORTAL_SLUGS[portal]}.webmanifest`
}

export function installIdentity(portal: AuthPortal | null): InstallIdentity {
  if (!portal) return { name: INSTALL_APP_NAME, manifestHref: DEFAULT_MANIFEST_HREF }
  return {
    name: `${INSTALL_APP_NAME} - ${PORTAL_INSTALL_LABELS[portal]}`,
    manifestHref: portalManifestHref(portal),
  }
}

/**
 * Cổng quyết định tên app: đã đăng nhập thì theo cổng của phiên (máy chủ xác nhận),
 * chưa đăng nhập thì theo URL đang mở (/letan/login, /thungan/login…).
 */
export function resolveInstallPortal(
  sessionPortal: AuthPortal | null,
  authenticated: boolean,
  pathname: string,
): AuthPortal | null {
  if (authenticated && sessionPortal) return sessionPortal
  // portalFromPath tra bảng alias bằng object thường, nên "/constructor" trả về một hàm
  // chứ không phải null. Lọc lại để tên app không thành "21GAM - undefined".
  const portal = portalFromPath(pathname)
  return isAuthPortal(portal) ? portal : null
}
