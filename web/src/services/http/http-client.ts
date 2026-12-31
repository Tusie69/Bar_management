import { ApiError, type ApiErrorCode } from "../contracts"
import { apiErrorMessage } from "../error-messages"
import { incidents } from "../incident/recorder"
import { liveRefresh } from "../live-refresh"
import { deviceId } from "./device-id"

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

interface RequestOptions {
  reviver?: (key: string, value: unknown) => unknown
  timeoutMs?: number
  /** FX-04: mã chống trùng cho request tạo; gửi lại cùng mã thì máy chủ trả lại kết quả cũ. */
  idempotencyKey?: string
  /** Login failures must not expire an already valid browser session. */
  notifyUnauthorized?: boolean
  /** Yêu cầu sống tiếp khi trang bị ẩn hoặc đóng (khóa máy, chuyển app). */
  keepalive?: boolean
  headers?: Record<string, string>
}

type SecurityHandler = (error: ApiError) => void

function apiRoot(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, "")
  return normalized.endsWith("/api/v1") ? normalized : `${normalized}/api/v1`
}

function errorPayload(data: unknown): {
  code: ApiErrorCode
  message: string | null
  details: Record<string, unknown>
} {
  if (!data || typeof data !== "object") {
    return { code: "HTTP_ERROR", message: null, details: {} }
  }
  const root = data as Record<string, unknown>
  const envelope = root.error && typeof root.error === "object" ? (root.error as Record<string, unknown>) : root
  return {
    code: typeof envelope.code === "string" ? envelope.code : "HTTP_ERROR",
    message: typeof envelope.message === "string" ? envelope.message : null,
    details:
      envelope.details && typeof envelope.details === "object" ? (envelope.details as Record<string, unknown>) : {},
  }
}

async function responseBody(response: Response, reviver?: RequestOptions["reviver"]): Promise<unknown> {
  if (response.status === 204) return undefined
  const raw = await response.text()
  if (!raw) return undefined
  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.includes("json")) return raw
  try {
    return JSON.parse(raw, reviver)
  } catch {
    throw new ApiError(response.status, "INVALID_RESPONSE", "Máy chủ trả về dữ liệu không hợp lệ.")
  }
}

export class HttpClient {
  readonly root: string
  private readonly defaultTimeoutMs: number
  private csrfToken: string | null = null
  private sessionRevisionValue = 0
  private unauthorizedHandler: SecurityHandler | null = null
  private csrfFailureHandler: SecurityHandler | null = null
  private groupConflictHandler: (() => Promise<void>) | null = null

  constructor(baseUrl: string, defaultTimeoutMs = 15_000) {
    this.root = apiRoot(baseUrl)
    this.defaultTimeoutMs = defaultTimeoutMs
  }

  setCsrfToken(token: string | null): void {
    this.csrfToken = token
    this.sessionRevisionValue += 1
  }

  /** Đã có mã bảo mật của phiên, nên máy chủ sẽ nhận yêu cầu ghi. */
  get canWrite(): boolean {
    return this.csrfToken !== null
  }

  /**
   * Gửi nền cho nhật ký sự cố: không báo lỗi ra màn hình, không đụng tới trạng thái đăng nhập và không tự
   * sinh thêm dòng nhật ký.
   */
  async sendQuietly(path: string, body: unknown, keepalive = false): Promise<"sent" | "rejected" | "retry"> {
    if (!this.csrfToken) return "retry"
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), this.defaultTimeoutMs)
    try {
      const response = await fetch(`${this.root}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": this.csrfToken, "X-Device-Id": deviceId() },
        credentials: "include",
        signal: controller.signal,
        keepalive,
        body: JSON.stringify(body),
      })
      if (response.ok) return "sent"
      // Lô sai khuôn hoặc máy chủ chưa có đường dẫn này: gửi lại cũng vô ích.
      return [400, 404, 413, 422].includes(response.status) ? "rejected" : "retry"
    } catch {
      return "retry"
    } finally {
      globalThis.clearTimeout(timeout)
    }
  }

  get sessionRevision(): number {
    return this.sessionRevisionValue
  }

  setUnauthorizedHandler(handler: SecurityHandler): void {
    this.unauthorizedHandler = handler
  }

  setCsrfFailureHandler(handler: SecurityHandler): void {
    this.csrfFailureHandler = handler
  }

  setGroupConflictHandler(handler: () => Promise<void>): void {
    this.groupConflictHandler = handler
  }

  async request<T>(method: HttpMethod, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? this.defaultTimeoutMs)
    const headers: Record<string, string> = { Accept: "application/json", ...options.headers }
    // File gửi nguyên vẹn; mọi thứ khác là JSON.
    if (body !== undefined) headers["Content-Type"] = body instanceof Blob ? body.type : "application/json"
    if (method !== "GET" && this.csrfToken) headers["x-csrf-token"] = this.csrfToken
    if (method !== "GET" && options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey
    // TU-33: mã thiết bị để màn hình quản trị gọi tên được máy đang đăng nhập.
    // Backend chỉ đọc nó ở /auth/login; gửi kèm mọi request cũng không cấp
    // thêm quyền gì, vì nó không bao giờ là yếu tố xác thực.
    headers["X-Device-Id"] = deviceId()
    const startedAt = performance.now()
    const log = (status: number, failure?: ApiError) =>
      incidents.request({
        method,
        path,
        status,
        code: failure?.code,
        message: failure?.message,
        durationMs: Math.round(performance.now() - startedAt),
      })

    try {
      const response = await fetch(`${this.root}${path.startsWith("/") ? path : `/${path}`}`, {
        method,
        headers,
        credentials: "include",
        signal: controller.signal,
        ...(options.keepalive ? { keepalive: true } : {}),
        body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
      })
      const data = await responseBody(response, options.reviver)
      if (!response.ok) {
        const normalized = errorPayload(data)
        const failure = new ApiError(
          response.status,
          normalized.code,
          apiErrorMessage(
            normalized.code,
            normalized.message ?? `Yêu cầu thất bại (${response.status}).`,
            normalized.details,
          ),
          normalized.details,
        )
        log(response.status, failure)
        if (response.status === 401 && options.notifyUnauthorized !== false) this.unauthorizedHandler?.(failure)
        if (response.status === 403 && normalized.code === "CSRF_TOKEN_INVALID") this.csrfFailureHandler?.(failure)
        if (normalized.code === "TABLE_GROUP_VERSION_CONFLICT")
          await this.groupConflictHandler?.().catch(() => undefined)
        throw failure
      }
      log(response.status)
      const changeSeq = method === "GET" ? null : response.headers.get("x-change-seq")
      if (changeSeq) liveRefresh.noteOwnChange(Number(changeSeq))
      return data as T
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (error instanceof DOMException && error.name === "AbortError") {
        const slow = new ApiError(0, "REQUEST_TIMEOUT", "Máy chủ phản hồi quá chậm. Vui lòng thử lại.")
        log(0, slow)
        throw slow
      }
      const offline = new ApiError(0, "NETWORK_ERROR", "Không thể kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.")
      log(0, offline)
      throw offline
    } finally {
      globalThis.clearTimeout(timeout)
    }
  }

  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request("GET", path, undefined, options)
  }

  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request("POST", path, body, options)
  }

  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request("PUT", path, body, options)
  }

  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request("PATCH", path, body, options)
  }

  delete<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request("DELETE", path, body, options)
  }
}
