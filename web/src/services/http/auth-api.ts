import { ApiError } from "../contracts"
import { isAuthPortal, type AuthPortal } from "@/domain/auth-portal"
import type { HttpClient } from "./http-client"

export interface AuthenticatedUser {
  id: number
  username: string
  displayName: string
  organizationId: number
  venueId: number
  roles: string[]
  accessLevel: "WRITE" | "READ_ONLY" | null
}

export interface AuthSession {
  venueIds?: number[]
  user: AuthenticatedUser
  permissions: string[]
  csrfToken: string
  expiresAt?: string
  portal: AuthPortal
  /**
   * TU-34: tài khoản đang dùng mật khẩu tạm. API nghiệp vụ trả 403
   * PASSWORD_CHANGE_REQUIRED cho tới khi đổi xong, nên web phải chặn ở cửa
   * thay vì để người dùng gặp lỗi ở từng màn.
   */
  mustChangePassword?: boolean
}

function validSession(value: unknown): value is AuthSession {
  if (!value || typeof value !== "object") return false
  const session = value as Partial<AuthSession>
  const user = session.user as Partial<AuthenticatedUser> | undefined
  return Boolean(
    user &&
    Number.isSafeInteger(user.id) &&
    typeof user.username === "string" &&
    typeof user.displayName === "string" &&
    Number.isSafeInteger(user.organizationId) &&
    Number.isSafeInteger(user.venueId) &&
    Array.isArray(user.roles) &&
    user.roles.every((role) => typeof role === "string") &&
    (user.accessLevel === null || user.accessLevel === "WRITE" || user.accessLevel === "READ_ONLY") &&
    Array.isArray(session.permissions) &&
    session.permissions.every((permission) => typeof permission === "string") &&
    typeof session.csrfToken === "string" &&
    session.csrfToken &&
    isAuthPortal(session.portal),
  )
}

export class AuthApi {
  private readonly client: HttpClient

  constructor(client: HttpClient) {
    this.client = client
  }

  private accept(value: unknown): AuthSession {
    if (!validSession(value)) {
      throw new ApiError(0, "INVALID_RESPONSE", "Máy chủ trả về phiên đăng nhập không hợp lệ.")
    }
    this.client.setCsrfToken(value.csrfToken)
    return value
  }

  async login(username: string, password: string, portal: AuthPortal): Promise<AuthSession> {
    const result = await this.client.post<unknown>(
      "/auth/login",
      { username, password, portal },
      { notifyUnauthorized: false },
    )
    return this.accept(result)
  }

  async me(): Promise<AuthSession> {
    const result = await this.client.get<unknown>("/auth/me")
    return this.accept(result)
  }

  async logout(): Promise<void> {
    await this.client.post<void>("/auth/logout")
    this.client.setCsrfToken(null)
  }

  clear(): void {
    this.client.setCsrfToken(null)
  }
}
