import { describe, expect, it } from "vitest"
import { AUTH_PORTALS, PORTAL_SLUGS, portalFromPath } from "./auth-portal"
import {
  DEFAULT_MANIFEST_HREF,
  INSTALL_APP_NAME,
  installIdentity,
  portalManifestHref,
  resolveInstallPortal,
} from "./install-identity"

import indexHtml from "../../index.html?raw"

// Đọc file trong web/public qua Vite (không dùng node:fs, vì tsconfig.app chỉ có kiểu vite/client).
const MANIFESTS = import.meta.glob<string>("../../public/*.webmanifest", {
  query: "?raw",
  import: "default",
  eager: true,
})
const PUBLIC_FILES = new Set(
  Object.keys(import.meta.glob("../../public/**/*.png")).map((key) => key.slice("../../public".length)),
)

interface Manifest {
  name: string
  short_name: string
  id: string
  start_url: string
  scope: string
  display: string
  icons: { src: string; sizes: string; purpose?: string }[]
}

function readManifest(href: string): Manifest {
  const raw = MANIFESTS[`../../public${href}`]
  if (raw === undefined) throw new Error(`Thiếu file web/public${href}`)
  return JSON.parse(raw) as Manifest
}

describe("installIdentity", () => {
  it("đặt tên theo cổng, ví dụ Lễ tân thành 21GAM - Lễ Tân", () => {
    expect(installIdentity("receptionist")).toEqual({
      name: "21GAM - Lễ Tân",
      manifestHref: "/manifest-letan.webmanifest",
    })
  })

  it("chưa xác định cổng thì dùng tên và manifest chung", () => {
    expect(installIdentity(null)).toEqual({ name: INSTALL_APP_NAME, manifestHref: DEFAULT_MANIFEST_HREF })
  })
})

describe("resolveInstallPortal", () => {
  it("đã đăng nhập thì theo cổng của phiên, kể cả khi URL không mang tên cổng", () => {
    expect(resolveInstallPortal("cashier", true, "/payment")).toBe("cashier")
  })

  it("chưa đăng nhập thì theo URL trang đăng nhập", () => {
    expect(resolveInstallPortal(null, false, "/letan/login")).toBe("receptionist")
    expect(resolveInstallPortal(null, false, "/thungan/login")).toBe("cashier")
  })

  it("không đoán cổng khi URL không có tên cổng", () => {
    expect(resolveInstallPortal(null, false, "/")).toBeNull()
    expect(resolveInstallPortal(null, false, "/constructor/login")).toBeNull()
  })
})

describe("manifest trong web/public", () => {
  const all = [DEFAULT_MANIFEST_HREF, ...AUTH_PORTALS.map(portalManifestHref)]

  it.each(all)("%s mở toàn màn hình và có đủ icon dựng sẵn", (href) => {
    const manifest = readManifest(href)
    expect(manifest.display).toBe("standalone")
    expect(manifest.scope).toBe("/")
    const sizes = manifest.icons.map((icon) => icon.sizes)
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]))
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true)
    for (const icon of manifest.icons) expect(PUBLIC_FILES.has(icon.src), icon.src).toBe(true)
  })

  it.each(AUTH_PORTALS)("cổng %s có manifest đúng tên và mở đúng cổng", (portal) => {
    const manifest = readManifest(portalManifestHref(portal))
    expect(manifest.name).toBe(installIdentity(portal).name)
    expect(manifest.short_name).toBe(installIdentity(portal).name)
    expect(manifest.start_url).toBe(`/${PORTAL_SLUGS[portal]}`)
    expect(manifest.id).toBe(manifest.start_url)
    // start_url phải dẫn về form đăng nhập của chính cổng này, không phải cổng mặc định.
    expect(portalFromPath(manifest.start_url)).toBe(portal)
  })

  it("index.html trỏ tới manifest chung và icon iPhone dựng sẵn", () => {
    expect(indexHtml).toContain(`<link rel="manifest" href="${DEFAULT_MANIFEST_HREF}" />`)
    expect(indexHtml).toContain('href="/icons/apple-touch-icon-180.png"')
    expect(PUBLIC_FILES.has("/icons/apple-touch-icon-180.png")).toBe(true)
  })
})

/**
 * Script đầu trang trong index.html đổi tên và manifest trước khi React chạy. Nó không
 * import được TypeScript, nên test chạy chính đoạn script đó trên một DOM giả và so với
 * `installIdentity(resolveInstallPortal(...))` để hai bảng không lệch nhau.
 */
describe("script đầu trang trong index.html", () => {
  const match = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)
  const source = match?.[1] ?? ""

  function runEarlyScript(pathname: string) {
    const attrs = { title: INSTALL_APP_NAME, manifest: DEFAULT_MANIFEST_HREF }
    const element = (key: keyof typeof attrs) => ({
      setAttribute: (_name: string, value: string) => {
        attrs[key] = value
      },
    })
    const fakeDocument = {
      querySelector: (selector: string) =>
        selector.includes("apple-mobile-web-app-title")
          ? element("title")
          : selector.includes('rel="manifest"')
            ? element("manifest")
            : null,
    }
    new Function("location", "document", source)({ pathname }, fakeDocument)
    return { name: attrs.title, manifestHref: attrs.manifest }
  }

  it("có trong index.html, ngay sau thẻ manifest", () => {
    expect(source).toContain("manifest-")
    expect(indexHtml.indexOf("<script>")).toBeGreaterThan(indexHtml.indexOf('rel="manifest"'))
    expect(indexHtml.indexOf("<script>")).toBeLessThan(indexHtml.indexOf('type="module"'))
  })

  const paths = [
    "/",
    "/floor",
    "/payment",
    "/login",
    "/warehouse",
    "/__proto__",
    "/constructor/login",
    ...AUTH_PORTALS.flatMap((portal) => {
      const slug = PORTAL_SLUGS[portal]
      return [`/${slug}`, `/${slug}/login`, `/login/${slug}`, `/${slug}/abc`, `/${portal}/login`]
    }),
  ]

  it.each(paths)("%s cho cùng kết quả với installIdentity", (pathname) => {
    expect(runEarlyScript(pathname)).toEqual(installIdentity(resolveInstallPortal(null, false, pathname)))
  })
})
