-- migrate:up transaction:false
-- 15/12/2026 — hoàn tác nhiều bước đọc 40 dòng nhật ký mới nhất của một phiên đăng nhập, và mọi màn đang
-- mở hỏi lại mỗi 5 giây (`GET /operations/undo-state`).
--
-- `operation_log` chưa có index theo `auth_session_id`. Không có nó, phiên mới đăng nhập (ít dòng) buộc
-- MySQL quét ngược cả bảng, và câu `FOR UPDATE` lúc bấm hoàn tác khoá luôn dòng của máy khác.
--
-- Thêm index phụ trên InnoDB chạy online (INPLACE, LOCK=NONE): API vẫn đọc ghi trong lúc chạy.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE operation_log
  ADD KEY ix_oplog_session (auth_session_id, id),
  ALGORITHM=INPLACE, LOCK=NONE;

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
