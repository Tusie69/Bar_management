/**
 * Ô nhập mật khẩu ẩn cho các lệnh quản trị chạy trên máy chủ
 * (`auth:bootstrap`, `auth:reset-password`). Không hiện ký tự, không vào
 * lịch sử shell, không nằm trong tham số dòng lệnh.
 */
import { emitKeypressEvents } from 'node:readline'
import { stdin, stdout } from 'node:process'

export async function hiddenQuestion(prompt: string): Promise<string> {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Lệnh này yêu cầu terminal tương tác để nhập mật khẩu an toàn.')
  stdout.write(prompt)
  emitKeypressEvents(stdin)
  stdin.setRawMode(true)
  stdin.resume()
  let answer = ''
  try {
    return await new Promise<string>((resolve, reject) => {
      function onKeypress(character: string, key: { name?: string; ctrl?: boolean }): void {
        if (key.ctrl && key.name === 'c') {
          stdin.off('keypress', onKeypress)
          reject(new Error('Đã hủy.'))
          return
        }
        if (key.name === 'return') {
          stdin.off('keypress', onKeypress)
          stdout.write('\n')
          resolve(answer)
          return
        }
        if (key.name === 'backspace') {
          answer = answer.slice(0, -1)
          return
        }
        if (character && !key.ctrl) answer += character
      }
      stdin.on('keypress', onKeypress)
    })
  } finally {
    stdin.setRawMode(false)
    stdin.pause()
  }
}
