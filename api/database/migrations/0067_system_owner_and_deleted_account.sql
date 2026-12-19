-- migrate:up transaction:false
-- 19/12/2026 — Luật tài khoản mới cho Admin tổng (Hưng chốt):
--
-- 1. Chủ hệ thống: đúng MỘT tài khoản (anh Luân, `luannguyen`) được tạo SuperAdmin khác, quản lý tài khoản
--    SuperAdmin khác (đặt lại mật khẩu, khoá, xoá cứng). Đánh dấu bằng cờ chứ không gán cứng tên đăng nhập.
--    Cột sinh `system_owner_slot` + UNIQUE bảo đảm không bao giờ có hai chủ hệ thống.
-- 2. "Tài khoản đã xoá": xoá cứng một tài khoản thì mọi dữ liệu vận hành nó từng tạo (booking, lượt khách,
--    nhật ký…) chuyển sang tài khoản giữ chỗ này, nên báo cáo và lịch sử còn nguyên nhưng không còn tên,
--    tên đăng nhập hay mật khẩu của người bị xoá. Tài khoản giữ chỗ không đăng nhập được: DISABLED và
--    password_hash không đúng định dạng scrypt (verifyPassword luôn trả false).

SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE users
  ADD COLUMN is_system_owner TINYINT(1) NOT NULL DEFAULT 0 AFTER must_change_password,
  ADD COLUMN system_owner_slot TINYINT GENERATED ALWAYS AS (IF(is_system_owner = 1, 1, NULL)) STORED,
  ADD UNIQUE KEY uq_users_system_owner (system_owner_slot),
  ADD CONSTRAINT ck_users_is_system_owner CHECK (is_system_owner IN (0, 1));

INSERT INTO users (username, display_name, password_hash, status)
VALUES ('#tai-khoan-da-xoa', 'Tài khoản đã xoá', '!deleted', 'DISABLED');

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
