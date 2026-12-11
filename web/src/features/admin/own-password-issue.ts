import { newPasswordIssue } from "./accounts-model"

/** Lý do chưa gửi được, hoặc `null` khi đủ điều kiện. Tách ra để test. */
export function ownPasswordIssue(current: string, next: string, confirm: string): string | null {
  if (!current) return "Chưa nhập mật khẩu hiện tại."
  const issue = newPasswordIssue(next)
  if (issue) return issue
  if (next !== confirm) return "Hai ô mật khẩu mới chưa giống nhau."
  if (next === current) return "Mật khẩu mới phải khác mật khẩu hiện tại."
  return null
}
