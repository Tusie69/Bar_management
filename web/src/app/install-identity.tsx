import { hubBase } from "@/config/admin-hub"
import { useEffect } from "react"
import { installIdentity, resolveInstallPortal, type InstallIdentity } from "@/domain/install-identity"
import { useSession } from "@/state/session"

/**
 * Ghi tên app và manifest của cổng hiện tại vào <head>, để "Thêm vào Màn hình chính"
 * lấy đúng "21GAM - Lễ Tân" thay vì tên chung.
 *
 * Không đụng `document.title`: EnvBanner đã gắn tiền tố "[DEV]" vào đó, và iOS ưu tiên
 * `apple-mobile-web-app-title` hơn title khi đặt tên icon.
 */
function applyInstallIdentity(doc: Document, identity: InstallIdentity) {
  doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", identity.name)
  const manifest = doc.querySelector('link[rel="manifest"]')
  if (manifest && manifest.getAttribute("href") !== identity.manifestHref) {
    manifest.setAttribute("href", identity.manifestHref)
  }
}

/** Đứng ngoài AuthBoundary để chạy cả ở trang đăng nhập lẫn sau khi đăng nhập. */
export function InstallIdentitySync() {
  const portal = useSession((state) => state.portal)
  const authenticated = useSession((state) => state.authStatus === "authenticated")
  // Trang đăng nhập và các lần đổi cổng đều đi qua `location.replace`, tức là tải lại
  // trang, nên đọc pathname lúc render là đủ.
  const pathname = typeof window === "undefined" ? "" : window.location.pathname.slice(hubBase.length)
  const { name, manifestHref } = installIdentity(resolveInstallPortal(portal, authenticated, pathname))

  useEffect(() => {
    applyInstallIdentity(document, { name, manifestHref })
  }, [name, manifestHref])

  return null
}
