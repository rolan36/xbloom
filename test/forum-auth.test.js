import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { openDatabase } from '../src/forum/db.js';
import { RateLimiter } from '../src/forum/rate-limit.js';
import { startTestApp } from './helpers.js';

test('第一次登录会建号，昵称用邮箱前缀；再登录还是同一个人', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  const first = await app.loginAs('Alice@example.com');
  assert.equal(first.status, 200);
  assert.equal(first.data.isNew, true);
  assert.equal(first.data.user.email, 'alice@example.com');
  assert.equal(first.data.user.displayName, 'alice');
  assert.equal(first.data.user.isAdmin, false);

  const me = await app.get('/api/config');
  assert.equal(me.data.user.id, first.data.user.id);
  assert.equal(me.data.auth.devEcho, true);

  // 老用户登录时传的昵称不会覆盖原来的
  app.limiter.reset(); // 跳过 60 秒的发码冷却
  const again = await app.loginAs('alice@example.com', '爱丽丝');
  assert.equal(again.data.isNew, false);  assert.equal(again.data.user.id, first.data.user.id);
  // 老用户登录时传的昵称不会覆盖原来的
  assert.equal(again.data.user.displayName, 'alice');
});

test('注册时可以指定昵称，昵称里的 @ < > 会被去掉', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  const { data } = await app.loginAs('bob@example.com', '<script>@bob');
  assert.equal(data.user.displayName, 'scriptbob');
});

test('验证码错了不行；重发之后旧验证码作废', async (t) => {
  const limiter = new RateLimiter();
  const app = await startTestApp({ limiter });
  t.after(() => app.close());

  const first = await app.post('/api/auth/code', { email: 'carol@example.com' });
  const oldCode = first.data.devCode;
  assert.match(oldCode, /^\d{6}$/);

  const wrong = await app.post('/api/auth/verify', { email: 'carol@example.com', code: '000000' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /不对/);

  limiter.reset();
  const second = await app.post('/api/auth/code', { email: 'carol@example.com' });
  const newCode = second.data.devCode;
  assert.notEqual(newCode, oldCode);

  const stale = await app.post('/api/auth/verify', { email: 'carol@example.com', code: oldCode });
  assert.equal(stale.status, 400);
  const ok = await app.post('/api/auth/verify', { email: 'carol@example.com', code: newCode });
  assert.equal(ok.status, 200);

  // 同一个验证码不能用两次
  const replay = await app.post('/api/auth/verify', { email: 'carol@example.com', code: newCode });
  assert.equal(replay.status, 400);
});

test('同一个邮箱 60 秒内只能发一次验证码', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  assert.equal((await app.post('/api/auth/code', { email: 'dave@example.com' })).status, 200);
  const second = await app.post('/api/auth/code', { email: 'dave@example.com' });
  assert.equal(second.status, 429);
  assert.match(second.data.error, /秒后再试/);
});

test('邮箱格式不对直接拒绝', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  for (const email of ['', 'not-an-email', 'a@b', 'a b@c.com']) {
    const res = await app.post('/api/auth/code', { email });
    assert.equal(res.status, 400, email);
  }
});

test('退出登录后 Cookie 被清掉，接口不再认人', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('erin@example.com');
  assert.equal((await app.get('/api/config')).data.user.email, 'erin@example.com');

  const out = await app.post('/api/auth/logout');
  assert.equal(out.status, 200);
  assert.match(out.cookie, /^test_sid=$/);
  assert.equal((await app.get('/api/config')).data.user, null);
  assert.equal((await app.post('/api/recipes', { plan: {} })).status, 401);
});

test('ADMIN_EMAILS 里的邮箱登录后是管理员', async (t) => {
  const app = await startTestApp({ adminEmails: ['boss@example.com'] });
  t.after(() => app.close());

  const { data } = await app.loginAs('boss@example.com');
  assert.equal(data.user.isAdmin, true);
  assert.equal((await app.get('/api/admin/reports')).status, 200);

  const other = app.newClient();
  await other.loginAs('staff@example.com');
  assert.equal((await other.get('/api/admin/reports')).status, 403);
});

test('已存在的普通用户之后被加入 ADMIN_EMAILS，再次登录会自动升为管理员', async (t) => {
  const adminEmails = [];
  const app = await startTestApp({ adminEmails });
  t.after(() => app.close());

  const first = await app.loginAs('late-admin@example.com');
  assert.equal(first.status, 200);
  assert.equal(first.data.user.isAdmin, false);

  adminEmails.push('late-admin@example.com');
  app.limiter.reset();
  const second = await app.loginAs('late-admin@example.com');
  assert.equal(second.status, 200);
  assert.equal(second.data.user.isAdmin, true);
  assert.equal((await app.get('/api/admin/reports')).status, 200);
});

test('改昵称', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('frank@example.com');
  const updated = await app.patch('/api/account', { displayName: '  弗兰克  ' });
  assert.equal(updated.data.user.displayName, '弗兰克');
  assert.equal((await app.patch('/api/account', { displayName: '   ' })).status, 400);
});

test('跨站提交的写请求被拒绝', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('grace@example.com');
  const evil = await app.post('/api/recipes', { plan: {} }, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const evilFetch = await app.post('/api/auth/logout', undefined, { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(evilFetch.status, 403);
  // 同源的 Origin 正常放行
  const same = await app.post('/api/auth/logout', undefined, { Origin: app.base });
  assert.equal(same.status, 200);
});

test('静态文件不能跳出 public 目录；没有扩展名的路径回落到首页', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  const escaped = await fetch(`${app.base}/%2e%2e%2fsrc%2fserver.js`);
  assert.equal(escaped.status, 403);

  const spa = await fetch(`${app.base}/recipes/12`);
  assert.equal(spa.status, 200);
  assert.match(spa.headers.get('content-type'), /text\/html/);

  const missing = await fetch(`${app.base}/js/nope.js`);
  assert.equal(missing.status, 404);
});

test('数据库父目录不存在时自动创建', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xbloom-db-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const dbPath = path.join(dir, 'nested', '.data', 'forum.db');
  const db = await openDatabase(dbPath);
  t.after(() => db.close());

  const version = db.prepare('PRAGMA user_version').get().user_version;
  assert.equal(version, 1);
});
