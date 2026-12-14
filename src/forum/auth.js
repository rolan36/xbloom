import crypto from 'node:crypto';

import { HttpError } from './errors.js';
import { cleanText } from './validate.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CODE_ATTEMPTS = 5;

export const CODE_TTL_MS = 10 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!email || email.length > 120 || !EMAIL_RE.test(email)) {
    throw new HttpError('请填写正确的邮箱', { status: 400 });
  }
  return email;
}

/** 昵称：压成一行、去掉 @ 之类容易冒充的字符 */
export function cleanDisplayName(value) {
  return cleanText(value, 20).replace(/[<>@]/g, '').trim();
}

function defaultDisplayName(email) {
  const local = email.split('@')[0].split('+')[0];
  return cleanDisplayName(local) || '咖啡人';
}

export function userView(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isAdmin: Boolean(row.is_admin),
    xbloomRegion: row.xbloom_region,
    createdAt: row.created_at,
  };
}

/**
 * 发登录验证码。同一个邮箱 60 秒内只能发一次，一小时最多 10 次。
 * 新发一个就把旧的作废，避免旧码还能用。
 */
export async function requestLoginCode({ db, mailer, limiter, email: rawEmail, ip }) {
  const email = normalizeEmail(rawEmail);

  const cooldown = limiter.hit(`code:${email}`, 1, 60_000);
  if (!cooldown.ok) {
    const seconds = Math.ceil(cooldown.retryAfter / 1000);
    throw new HttpError(`验证码刚发过，${seconds} 秒后再试（上一条在 10 分钟内仍然有效）`, { status: 429 });
  }
  const perHour = limiter.hit(`code-hour:${email}`, 10, 60 * 60_000);
  if (!perHour.ok) {
    throw new HttpError('这个邮箱今天发太多次了，过一会儿再试', { status: 429 });
  }
  if (ip) {
    const perIp = limiter.hit(`code-ip:${ip}`, 30, 60 * 60_000);
    if (!perIp.ok) throw new HttpError('请求太频繁，过一会儿再试', { status: 429 });
  }

  const now = Date.now();
  db.prepare('DELETE FROM login_codes WHERE created_at < ?').run(now - 24 * 60 * 60_000);
  db.prepare('UPDATE login_codes SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL').run(now, email);

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare(
    'INSERT INTO login_codes (email, code_hash, salt, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(email, sha256(salt + code), salt, now + CODE_TTL_MS, now);

  await mailer.sendCode({ email, code, minutes: Math.round(CODE_TTL_MS / 60_000) });
  return { email, devCode: mailer.echo ? code : undefined };
}

/**
 * 验证码通过就登录；没这个邮箱就顺手注册。
 * 返回 { user, token, isNew }，token 是要放进 Cookie 的原始值（库里只存哈希）。
 */
export function verifyLoginCode({ db, limiter, email: rawEmail, code, displayName, adminEmails = [] }) {
  const email = normalizeEmail(rawEmail);
  const digits = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(digits)) throw new HttpError('验证码是 6 位数字', { status: 400 });

  const attempt = limiter.hit(`verify:${email}`, 10, CODE_TTL_MS);
  if (!attempt.ok) throw new HttpError('试太多次了，等几分钟再试', { status: 429 });

  const row = db.prepare(
    'SELECT * FROM login_codes WHERE email = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1',
  ).get(email);
  if (!row || row.expires_at < Date.now() || row.attempts >= MAX_CODE_ATTEMPTS) {
    throw new HttpError('验证码已失效，重新发一个', { status: 400 });
  }

  db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
  if (!safeEqual(sha256(row.salt + digits), row.code_hash)) {
    throw new HttpError('验证码不对', { status: 400 });
  }
  db.prepare('UPDATE login_codes SET consumed_at = ? WHERE id = ?').run(Date.now(), row.id);

  const now = Date.now();
  let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const isNew = !user;
  if (!user) {
    const name = cleanDisplayName(displayName) || defaultDisplayName(email);
    const info = db
      .prepare(
        'INSERT INTO users (email, display_name, is_admin, xbloom_client_secret, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(email, name, adminEmails.includes(email) ? 1 : 0, crypto.randomUUID(), new Date().toISOString());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  } else {
    if (user.status !== 'active') throw new HttpError('这个账号已被停用', { status: 403 });
    if (adminEmails.includes(email) && !user.is_admin) {
      db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(user.id);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }
  }

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    sha256(token),
    user.id,
    now + SESSION_TTL_MS,
    now,
  );
  return { user: userView(user), token, isNew };
}

export function getSessionUser(db, token) {
  if (!token) return null;
  const row = db
    .prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?',
    )
    .get(sha256(token), Date.now());
  return row && row.status === 'active' ? userView(row) : null;
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
}

export function updateDisplayName(db, userId, value) {
  const name = cleanDisplayName(value);
  if (!name) throw new HttpError('昵称不能为空', { status: 400 });
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, userId);
  return userView(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return cookies;
}

export function setSessionCookie(res, token, { name, secure, ttlMs }) {
  const parts = [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(ttlMs / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res, { name, secure }) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
