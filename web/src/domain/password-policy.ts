/**
 * Luật mật khẩu tự nhập: tối thiểu 8 ký tự, không đòi chữ hoa, chữ số hay ký
 * tự đặc biệt. Phải khớp `PASSWORD_MIN` / `PASSWORD_MAX` trong
 * `api/src/auth/password.ts`. Lệch nhau thì người dùng gõ xong mới bị máy chủ
 * từ chối, lúc đó không còn biết mình sai ở đâu.
 */
export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 1024
