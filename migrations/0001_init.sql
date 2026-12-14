-- Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
-- Bothy initial schema. Forward-only: never edit an applied migration.
-- All timestamps are ISO 8601 UTC strings. Key material and ciphertext are
-- stored as text (base64) except message ciphertext, which is a BLOB.

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'active',
  salt TEXT NOT NULL,
  auth_key_hash TEXT NOT NULL,
  key_suite TEXT NOT NULL,
  public_key TEXT NOT NULL,
  enc_private_key TEXT NOT NULL,
  totp_secret_enc TEXT NOT NULL,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER NULL,
  avatar_media_id TEXT NULL,
  created_at TEXT NOT NULL,
  password_changed_at TEXT NULL
);

CREATE TABLE channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  topic TEXT NULL,
  position INTEGER NOT NULL,
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT NULL
);

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  channel_id INTEGER NOT NULL,
  sender_id INTEGER NOT NULL,
  key_version INTEGER NOT NULL,
  ciphertext BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE server_keys (
  account_id INTEGER NOT NULL,
  key_version INTEGER NOT NULL,
  sealed_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, key_version)
);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT UNIQUE NOT NULL,
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_by INTEGER NULL,
  used_at TEXT NULL,
  revoked_at TEXT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE login_pending (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  totp_attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT NULL
);

CREATE TABLE password_resets (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT NULL
);

CREATE TABLE admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NULL,
  ip TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT NULL
);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE rate_limits (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL,
  blocked_until TEXT NULL,
  PRIMARY KEY (scope, key)
);

CREATE INDEX idx_messages_channel_seq ON messages(channel_id, seq);
CREATE INDEX idx_messages_created_at ON messages(created_at);
CREATE INDEX idx_server_keys_key_version ON server_keys(key_version);
CREATE INDEX idx_sessions_account_id ON sessions(account_id);
CREATE INDEX idx_login_pending_expires_at ON login_pending(expires_at);
CREATE INDEX idx_password_resets_account_id ON password_resets(account_id);
CREATE INDEX idx_admin_audit_created_at ON admin_audit(created_at);
CREATE INDEX idx_media_created_at ON media(created_at);
CREATE INDEX idx_media_deleted_at ON media(deleted_at);
CREATE INDEX idx_rate_limits_window_start ON rate_limits(window_start);
