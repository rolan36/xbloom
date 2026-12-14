import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 论坛的 SQLite 存储。用 Node 自带的 node:sqlite，不引入原生依赖，
 * 库文件就是普通的 SQLite 文件，以后想搬到 Postgres 也只需要换这一层。
 */

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  xbloom_region TEXT NOT NULL DEFAULT 'cn',
  xbloom_client_secret TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE login_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_login_codes_email ON login_codes(email, id DESC);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  bean_name TEXT NOT NULL DEFAULT '',
  roaster TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '',
  process TEXT NOT NULL DEFAULT '',
  roast_level TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  cup_type TEXT NOT NULL,
  dose REAL NOT NULL,
  ratio REAL NOT NULL,
  total_water REAL NOT NULL,
  grinder_size INTEGER NOT NULL,
  pour_count INTEGER NOT NULL,
  temperature REAL,
  color TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  preview_json TEXT NOT NULL,
  share_link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  import_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_recipes_list ON recipes(status, created_at DESC);
CREATE INDEX idx_recipes_author ON recipes(author_id, created_at DESC);
CREATE INDEX idx_recipes_method ON recipes(method);
CREATE INDEX idx_recipes_roast ON recipes(roast_level);
CREATE INDEX idx_recipes_process ON recipes(process);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_comments_recipe ON comments(recipe_id, status, id);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  -- 配方举报里是配方 id；评论举报里是它所属的配方 id，内容被删后也能链回去
  context_id INTEGER NOT NULL DEFAULT 0,
  reporter_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT NOT NULL DEFAULT '',
  snapshot TEXT NOT NULL DEFAULT '',
  resolved_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE UNIQUE INDEX idx_reports_unique ON reports(target_type, target_id, reporter_id);
CREATE INDEX idx_reports_target ON reports(target_type, target_id, status);
CREATE INDEX idx_reports_status ON reports(status, id DESC);
`;

export const nowIso = () => new Date().toISOString();

export async function openDatabase(file) {
  let sqlite;
  try {
    sqlite = await import('node:sqlite');
  } catch {
    throw new Error('论坛需要 Node 22.5 以上（内置 node:sqlite）。当前版本是 ' + process.version + '，请升级 Node 后重试。');
  }

  if (file && file !== ':memory:' && !String(file).startsWith('file:')) {
    await fs.mkdir(path.dirname(file), { recursive: true });
  }

  const db = new sqlite.DatabaseSync(file);
  // WAL：读写互不阻塞；foreign_keys：删配方时级联删评论
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');

  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version === 0) {
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  } else if (version > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${version} 比这个程序支持的 ${SCHEMA_VERSION} 新，请更新代码后再启动`);
  }
  return db;
}

/** node:sqlite 是同步的，一个事务里不能有 await */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
