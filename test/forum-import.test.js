import assert from 'node:assert/strict';
import test from 'node:test';

import { fakeXbloom, samplePlan, sampleRecipe, startTestApp } from './helpers.js';

const CREDENTIALS = { email: 'me@xbloom.com', password: 'correct-horse' };

test('填一次 xbloom 密码就能把方案建到 App 里，密码不落库', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  const result = await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS });
  assert.equal(result.status, 200);
  assert.equal(result.data.tableId, 1234);
  assert.equal(result.data.shareLink, 'https://share-h5.xbloomcoffee.cn/?id=abc');
  assert.equal(result.data.connected.email, 'me@xbloom.com');
  assert.equal(result.data.preview.totalWater, 225);

  const login = xbloom.calls.find((call) => call.op === 'login');
  assert.equal(login.email, 'me@xbloom.com');
  assert.equal(login.region, 'cn');
  assert.match(login.clientSecret, /^[0-9a-f-]{36}$/); // 每个论坛用户一个设备标识

  const added = xbloom.calls.find((call) => call.op === 'addRecipe');
  assert.equal(added.form.theName, '埃塞水洗 · 三段式');
  assert.equal(added.form.dose, 15);
  assert.equal(added.form.theSubsetId, 7);
  assert.equal(JSON.parse(added.form.pourDataJSONStr).length, 3);

  // 密码和 xbloom 令牌都不在数据库里
  const dump = JSON.stringify(
    ['users', 'login_codes', 'sessions', 'recipes', 'comments', 'reports'].flatMap((table) =>
      app.db.prepare(`SELECT * FROM ${table}`).all(),
    ),
  );
  assert.equal(dump.includes('correct-horse'), false);
  assert.equal(dump.includes('token-me@xbloom.com'), false);
});

test('导入成功后 30 分钟内不用再输密码；退出登录就清掉', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS });
  assert.equal(xbloom.calls.filter((call) => call.op === 'login').length, 1);

  const status = await app.get('/api/import/session');
  assert.equal(status.data.connected, true);
  assert.equal(status.data.email, 'me@xbloom.com');
  assert.ok(status.data.expiresInSeconds > 0);

  const second = await app.post('/api/import', { plan: samplePlan({ name: '第二份' }) });
  assert.equal(second.status, 200);
  assert.equal(second.data.preview.name, '第二份');
  assert.equal(xbloom.calls.filter((call) => call.op === 'login').length, 1); // 没有再登录

  await app.post('/api/auth/logout');
  app.limiter.reset(); // 跳过 60 秒的发码冷却
  await app.loginAs('brewer@example.com');
  assert.equal((await app.get('/api/import/session')).data.connected, false);
  const afterLogout = await app.post('/api/import', { plan: samplePlan() });
  assert.equal(afterLogout.status, 401);
  assert.equal(afterLogout.data.requiresXbloomLogin, true);
});

test('主动断开 xbloom 连接后要重新输密码', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS });
  await app.post('/api/import/disconnect');
  assert.equal((await app.post('/api/import', { plan: samplePlan() })).status, 401);
});

test('密码错了返回 401，不会建配方', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  const result = await app.post('/api/import', { plan: samplePlan(), email: 'me@xbloom.com', password: 'wrong' });
  assert.equal(result.status, 401);
  assert.equal(result.data.requiresXbloomLogin, true);
  assert.equal(result.data.requiresLogin, undefined);
  assert.equal(xbloom.calls.some((call) => call.op === 'addRecipe'), false);
});

test('缓存的 xbloom 令牌被服务端踢掉时，清掉连接并只要求重登 xbloom', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({
    clientFactory: ({ region, clientSecret }) => {
      const base = xbloom.factory({ region, clientSecret });
      return {
        ...base,
        async addRecipe(session, form) {
          if (xbloom.calls.filter((call) => call.op === 'addRecipe').length > 0) {
            const { XbloomError } = await import('../src/xbloom/client.js');
            throw new XbloomError('请重新登录 xbloom', { status: 401, requiresLogin: true });
          }
          return base.addRecipe(session, form);
        },
      };
    },
  });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  assert.equal((await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS })).status, 200);
  assert.equal((await app.get('/api/import/session')).data.connected, true);

  const expired = await app.post('/api/import', { plan: samplePlan({ name: '第二次' }) });
  assert.equal(expired.status, 401);
  assert.equal(expired.data.requiresXbloomLogin, true);
  assert.equal(expired.data.requiresLogin, undefined);
  assert.equal((await app.get('/api/import/session')).data.connected, false);
});

test('没登录论坛不能导入', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  const result = await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS });
  assert.equal(result.status, 401);
  assert.equal(xbloom.calls.length, 0);
});

test('导入论坛里的配方：计数 +1，作者导入时自动挂上官方分享链接', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('author@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const id = data.recipe.id;

  // 别人导入：只加计数，不改作者的帖子
  const reader = app.newClient();
  await reader.loginAs('reader@example.com');
  const imported = await reader.post('/api/import', { recipeId: id, email: 'reader@xbloom.com', password: 'correct-horse' });
  assert.equal(imported.status, 200);
  assert.equal(imported.data.recipeId, id);
  let recipe = (await app.get(`/api/recipes/${id}`)).data.recipe;
  assert.equal(recipe.importCount, 1);
  assert.equal(recipe.shareLink, '');

  // 作者自己导入：分享链接挂上去
  await app.post('/api/import', { recipeId: id, ...CREDENTIALS });
  recipe = (await app.get(`/api/recipes/${id}`)).data.recipe;
  assert.equal(recipe.importCount, 2);
  assert.equal(recipe.shareLink, 'https://share-h5.xbloomcoffee.cn/?id=abc');

  // 被隐藏的配方别人导入不了
  app.db.prepare("UPDATE recipes SET status = 'hidden' WHERE id = ?").run(id);
  const hidden = await reader.post('/api/import', { recipeId: id });
  assert.equal(hidden.status, 404);
});

test('导入的方案不合法时不碰 xbloom', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  const result = await app.post('/api/import', { plan: samplePlan({ dose: '' }), ...CREDENTIALS });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /粉量/);
  assert.equal(xbloom.calls.length, 0);
});

test('海外账号走 client-api 端点，选择会被记住', async (t) => {
  const xbloom = fakeXbloom();
  const app = await startTestApp({ clientFactory: xbloom.factory });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  await app.post('/api/import', { plan: samplePlan(), ...CREDENTIALS, region: 'global' });
  assert.equal(xbloom.calls.find((call) => call.op === 'login').region, 'global');
  assert.equal((await app.get('/api/config')).data.user.xbloomRegion, 'global');
});

test('模型设置只有管理员能改；没配 Key 时自动转换给出明确提示', async (t) => {
  const calls = [];
  const app = await startTestApp({
    adminEmails: ['admin@example.com'],
    ai: {
      ping: async () => ({ content: 'ok', model: 'glm' }),
      parseFromText: async (input) => {
        calls.push(input);
        return { plan: samplePlan(), notes: [], missing: [], confidence: 'high' };
      },
      parseFromImage: async () => ({ plan: samplePlan() }),
      parseFromSearch: async () => ({ plan: samplePlan() }),
    },
  });
  t.after(() => app.close());

  await app.loginAs('brewer@example.com');
  assert.equal((await app.post('/api/settings', { zhipuApiKey: 'id.secret' })).status, 403);
  assert.equal((await app.post('/api/parse/text', { text: '15g 1:15' })).status, 503);
  assert.match((await app.post('/api/parse/text', { text: '15g 1:15' })).data.error, /站长/);

  const admin = app.newClient();
  await admin.loginAs('admin@example.com');
  const saved = await admin.post('/api/settings', { zhipuApiKey: 'id.secret' });
  assert.equal(saved.data.hasKey, true);
  assert.equal(saved.data.keyHint, '••••cret');

  const parsed = await admin.post('/api/parse/text', { text: '15g 1:15' });
  assert.equal(parsed.status, 200);
  assert.equal(calls[0].apiKey, 'id.secret');

  // 登录用户都能用站长配好的模型
  const parsedByUser = await app.post('/api/parse/text', { text: '15g 1:15' });
  assert.equal(parsedByUser.status, 200);
  assert.equal((await app.get('/api/config')).data.ai.available, true);
});
