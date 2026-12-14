import assert from 'node:assert/strict';
import test from 'node:test';

import { sampleRecipe, startTestApp } from './helpers.js';

/** 登录 n 个路人，返回他们的客户端 */
async function bystanders(app, count) {
  const clients = [];
  for (let i = 0; i < count; i += 1) {
    const client = app.newClient();
    await client.loginAs(`user${i}@example.com`);
    clients.push(client);
  }
  return clients;
}

test('不能举报自己发的内容，重复举报会被拒绝', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const id = data.recipe.id;

  const own = await app.post('/api/reports', { targetType: 'recipe', targetId: id, reason: '其他' });
  assert.equal(own.status, 400);
  assert.match(own.data.error, /自己/);

  const [reporter] = await bystanders(app, 1);
  const first = await reporter.post('/api/reports', { targetType: 'recipe', targetId: id, reason: '参数明显不对', detail: '粉量写错了吧' });
  assert.equal(first.status, 200);
  assert.equal(first.data.autoHidden, false);

  const again = await reporter.post('/api/reports', { targetType: 'recipe', targetId: id, reason: '其他' });
  assert.equal(again.status, 409);

  const missing = await reporter.post('/api/reports', { targetType: 'recipe', targetId: 999, reason: '其他' });
  assert.equal(missing.status, 404);
  const badReason = await reporter.post('/api/reports', { targetType: 'recipe', targetId: id, reason: '我不开心' });
  assert.equal(badReason.status, 400);
});

test('三个人举报同一份内容，先自动藏起来', async (t) => {
  const app = await startTestApp({ adminEmails: ['admin@example.com'] });
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const id = data.recipe.id;

  const reporters = await bystanders(app, 3);
  const results = [];
  for (const client of reporters) {
    results.push(await client.post('/api/reports', { targetType: 'recipe', targetId: id, reason: '灌水 / 广告' }));
  }
  assert.deepEqual(results.map((res) => res.data.autoHidden), [false, false, true]);

  // 路人看不到了，作者还看得到
  const stranger = app.newClient();
  await stranger.loginAs('stranger@example.com');
  assert.equal((await stranger.get(`/api/recipes/${id}`)).status, 404);
  assert.equal((await app.get(`/api/recipes/${id}`)).data.recipe.status, 'hidden');

  // 队列里已经空了，处理记录里留着快照
  const admin = app.newClient();
  await admin.loginAs('admin@example.com');
  assert.equal((await admin.get('/api/admin/reports')).data.reports.length, 0);
  const closed = await admin.get('/api/admin/reports?status=closed');
  assert.equal(closed.data.reports.length, 3);
  assert.equal(closed.data.reports[0].resolution, 'auto-hide');
  assert.equal(closed.data.reports[0].snapshot, '埃塞水洗 · 三段式');
  // 内容只是被隐藏了，没删，所以还能链回去
  assert.equal(closed.data.reports[0].contentGone, false);
  assert.equal(closed.data.reports[0].contentStatus, 'hidden');

  // 管理员确认没问题就恢复
  const restored = await admin.post('/api/admin/moderate', { targetType: 'recipe', targetId: id, action: 'restore' });
  assert.equal(restored.status, 200);
  assert.equal((await stranger.get(`/api/recipes/${id}`)).status, 200);
});

test('管理员在队列里隐藏、忽略、删除', async (t) => {
  const app = await startTestApp({ adminEmails: ['admin@example.com'] });
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const recipeId = data.recipe.id;
  const spam = await app.post(`/api/recipes/${recipeId}/comments`, { body: '加微信领福利' });
  const moreSpam = await app.post(`/api/recipes/${recipeId}/comments`, { body: '另一条广告' });

  const [reporter] = await bystanders(app, 1);
  await reporter.post('/api/reports', { targetType: 'recipe', targetId: recipeId, reason: '冒用他人方案' });
  await reporter.post('/api/reports', { targetType: 'comment', targetId: spam.data.comment.id, reason: '灌水 / 广告' });
  await reporter.post('/api/reports', { targetType: 'comment', targetId: moreSpam.data.comment.id, reason: '灌水 / 广告' });

  const admin = app.newClient();
  await admin.loginAs('admin@example.com');
  const queue = await admin.get('/api/admin/reports');
  assert.equal(queue.data.reports.length, 3);
  const byText = Object.fromEntries(queue.data.reports.map((item) => [item.snapshot, item]));
  assert.equal(byText['埃塞水洗 · 三段式'].targetId, recipeId);
  assert.equal(byText['加微信领福利'].contextId, recipeId);
  assert.equal(byText['加微信领福利'].reporter.name, 'user0');
  assert.equal(byText['埃塞水洗 · 三段式'].contentGone, false);

  // 隐藏第一条评论：作者自己还看得到（带着「已隐藏」标记），路人看不到了
  const hidden = await admin.post(`/api/admin/reports/${byText['加微信领福利'].id}/resolve`, { action: 'hide' });
  assert.equal(hidden.status, 200);
  assert.deepEqual(
    (await app.get(`/api/recipes/${recipeId}`)).data.comments.map((item) => [item.body, item.status]),
    [['加微信领福利', 'hidden'], ['另一条广告', 'published']],
  );
  const stranger = app.newClient();
  await stranger.loginAs('stranger@example.com');
  assert.deepEqual(
    (await stranger.get(`/api/recipes/${recipeId}`)).data.comments.map((item) => item.body),
    ['另一条广告'],
  );
  assert.equal((await admin.get(`/api/recipes/${recipeId}`)).data.comments.length, 2);

  // 忽略对配方的举报
  const dismissed = await admin.post(`/api/admin/reports/${byText['埃塞水洗 · 三段式'].id}/resolve`, { action: 'dismiss' });
  assert.equal(dismissed.status, 200);
  assert.equal((await app.get(`/api/recipes/${recipeId}`)).status, 200);

  // 处理过的举报不能再处理一次
  assert.equal((await admin.post(`/api/admin/reports/${byText['埃塞水洗 · 三段式'].id}/resolve`, { action: 'hide' })).status, 409);

  // 删除第二条评论；第一条只是隐藏，管理员仍然看得到
  const deleted = await admin.post(`/api/admin/reports/${byText['另一条广告'].id}/resolve`, { action: 'delete' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(
    (await admin.get(`/api/recipes/${recipeId}`)).data.comments.map((item) => [item.body, item.status]),
    [['加微信领福利', 'hidden']],
  );

  const closed = await admin.get('/api/admin/reports?status=closed');
  assert.deepEqual(
    closed.data.reports.map((item) => item.resolution).sort(),
    ['delete', 'dismissed', 'hide'],
  );
  assert.equal(closed.data.reports.find((item) => item.resolution === 'delete').contentGone, true);
});

test('不是管理员碰不了审核接口', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());

  assert.equal((await app.get('/api/admin/reports')).status, 403);
  assert.equal((await app.post('/api/admin/moderate', { targetType: 'recipe', targetId: data.recipe.id, action: 'hide' })).status, 403);
  assert.equal((await app.post('/api/admin/reports/1/resolve', { action: 'hide' })).status, 403);
  // 管理员专属的模型设置也一样
  assert.equal((await app.get('/api/settings')).status, 403);
});

test('作者删掉被举报的内容，举报自动结案并留下快照', async (t) => {
  const app = await startTestApp({ adminEmails: ['admin@example.com'] });
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const recipeId = data.recipe.id;
  const comment = await app.post(`/api/recipes/${recipeId}/comments`, { body: '我这条评论会被删掉' });

  const [reporter] = await bystanders(app, 1);
  await reporter.post('/api/reports', { targetType: 'recipe', targetId: recipeId, reason: '其他' });
  await reporter.post('/api/reports', { targetType: 'comment', targetId: comment.data.comment.id, reason: '其他' });

  // 作者先删评论，再删配方
  assert.equal((await app.del(`/api/comments/${comment.data.comment.id}`)).status, 200);
  assert.equal((await app.del(`/api/recipes/${recipeId}`)).status, 200);

  const admin = app.newClient();
  await admin.loginAs('admin@example.com');
  assert.equal((await admin.get('/api/admin/reports')).data.reports.length, 0);
  const closed = (await admin.get('/api/admin/reports?status=closed')).data.reports;
  assert.equal(closed.length, 2);
  for (const report of closed) {
    assert.equal(report.resolution, 'deleted-by-author');
    assert.equal(report.contentGone, true);
  }
  assert.deepEqual(closed.map((report) => report.snapshot).sort(), ['埃塞水洗 · 三段式', '我这条评论会被删掉'].sort());
});
