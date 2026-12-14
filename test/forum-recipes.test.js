import assert from 'node:assert/strict';
import test from 'node:test';

import { noLimit, samplePlan, sampleRecipe, startTestApp } from './helpers.js';

test('没登录不能发布；发布后列表和详情里都能看到', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  const anonymous = await app.post('/api/recipes', sampleRecipe());
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.data.requiresLogin, true);

  await app.loginAs('author@example.com');
  const created = await app.post('/api/recipes', sampleRecipe());
  assert.equal(created.status, 200);
  const recipe = created.data.recipe;
  assert.equal(recipe.title, '埃塞水洗 · 三段式');
  assert.equal(recipe.dose, 15);
  assert.equal(recipe.ratio, 15);
  assert.equal(recipe.totalWater, 225);
  assert.equal(recipe.grinderSize, 40);
  assert.equal(recipe.pourCount, 3);
  assert.deepEqual(recipe.bean, {
    name: '耶加雪菲',
    roaster: '某烘焙商',
    origin: '埃塞俄比亚',
    process: '水洗',
    roast: '浅烘',
  });
  assert.deepEqual(recipe.tags, ['浅烘', '高温']);
  assert.equal(recipe.preview.pours.length, 3);
  assert.equal(recipe.plan.pours[1].mode, 'to');

  const list = await app.get('/api/recipes');
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0].id, recipe.id);

  const detail = await app.get(`/api/recipes/${recipe.id}`);
  assert.equal(detail.data.recipe.notes, '闷蒸 30 秒，第二段慢一点。');
  assert.deepEqual(detail.data.comments, []);
});

test('方案不合法、没起名字、链接不是 xbloom 的，都发不出去', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  await app.loginAs('author@example.com');

  const noDose = await app.post('/api/recipes', sampleRecipe({ plan: samplePlan({ dose: '' }) }));
  assert.equal(noDose.status, 400);
  assert.match(noDose.data.error, /粉量/);

  const noPours = await app.post('/api/recipes', sampleRecipe({ plan: samplePlan({ pours: [] }) }));
  assert.equal(noPours.status, 400);
  assert.match(noPours.data.error, /注水/);

  const noName = await app.post('/api/recipes', sampleRecipe({ plan: samplePlan({ name: '  ' }) }));
  assert.equal(noName.status, 400);
  assert.match(noName.data.error, /名字/);

  const badLink = await app.post('/api/recipes', sampleRecipe({ shareLink: 'https://evil.example/x' }));
  assert.equal(badLink.status, 400);
  assert.match(badLink.data.error, /xbloom/);

  const goodLink = await app.post('/api/recipes', sampleRecipe({ shareLink: 'https://share-h5.xbloomcoffee.cn/?id=abc' }));
  assert.equal(goodLink.status, 200);
  assert.equal(goodLink.data.recipe.shareLink, 'https://share-h5.xbloomcoffee.cn/?id=abc');
});

test('夹值和清洗：超范围的粉量会被夹回，枚举外的值被丢掉，标签去重', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  await app.loginAs('author@example.com');

  const { data } = await app.post(
    '/api/recipes',
    sampleRecipe({
      plan: samplePlan({ dose: '99', cupType: 'omni', name: 'x'.repeat(60) }),
      bean: { name: '豆', roast: '炭烤', process: '水洗' },
      method: '量子萃取',
      tags: ['浅烘', '浅烘', 'a'.repeat(30), '高温', '冰', '手冲', '多'],
      notes: '第一行\r\n\r\n\r\n\r\n第二行   多余空格',
    }),
  );

  assert.equal(data.recipe.dose, 18); // Omni 滤杯上限 18g
  assert.equal(data.recipe.title.length, 40);
  assert.equal(data.recipe.bean.roast, '');
  assert.equal(data.recipe.method, '');
  assert.deepEqual(data.recipe.tags, ['浅烘', 'aaaaaaaaaaaa', '高温', '冰', '手冲']);
  assert.equal(data.recipe.notes, '第一行\n\n第二行 多余空格');
  assert.ok(data.warnings.some((message) => /粉量/.test(message)));
});

test('搜索、筛选、排序', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  await app.loginAs('author@example.com');

  const recipes = [
    sampleRecipe({ plan: samplePlan({ name: '耶加 · 一刀流', dose: '20' }), method: '一刀流', bean: { name: '耶加雪菲', roast: '浅烘', process: '水洗' }, tags: ['明亮'] }),
    sampleRecipe({ plan: samplePlan({ name: '曼特宁 · 冰手冲', grind: '30' }), method: '冰手冲', bean: { name: '曼特宁', roast: '深烘', process: '湿刨' }, notes: '加冰 100g' }),
    sampleRecipe({ plan: samplePlan({ name: '肯尼亚 · 四六法', cupType: 'omni', dose: '16' }), method: '四六法', bean: { name: '肯尼亚 AA', roast: '中浅烘', process: '水洗' } }),
  ];
  for (const recipe of recipes) await app.post('/api/recipes', recipe);

  const names = (res) => res.data.items.map((item) => item.title);

  assert.deepEqual(names(await app.get('/api/recipes?method=冰手冲')), ['曼特宁 · 冰手冲']);
  assert.deepEqual(names(await app.get('/api/recipes?roast=浅烘')), ['耶加 · 一刀流']);
  assert.deepEqual(names(await app.get('/api/recipes?process=水洗')).length, 2);
  assert.deepEqual(names(await app.get('/api/recipes?cup=omni')), ['肯尼亚 · 四六法']);
  assert.deepEqual(names(await app.get('/api/recipes?ratio=lt12')), ['耶加 · 一刀流']); // 20g 粉注 225ml ≈ 1:11.25
  assert.equal((await app.get('/api/recipes?ratio=12to16')).data.total, 2);
  assert.deepEqual(names(await app.get('/api/recipes?ratio=gt16')), []);
  assert.deepEqual(names(await app.get('/api/recipes?q=曼特宁')), ['曼特宁 · 冰手冲']);
  assert.deepEqual(names(await app.get('/api/recipes?q=加冰')), ['曼特宁 · 冰手冲']); // 搜笔记
  assert.deepEqual(names(await app.get('/api/recipes?q=明亮')), ['耶加 · 一刀流']); // 搜标签
  assert.equal((await app.get('/api/recipes?q=author')).data.total, 3); // 搜作者昵称
  assert.deepEqual(names(await app.get('/api/recipes?q=%25')), []); // LIKE 的通配符被当成普通字符

  // 默认按发布时间倒序
  assert.deepEqual(names(await app.get('/api/recipes')), ['肯尼亚 · 四六法', '曼特宁 · 冰手冲', '耶加 · 一刀流']);

  // 最多导入排在前面
  const { data: first } = await app.get('/api/recipes?q=耶加');
  app.db.prepare('UPDATE recipes SET import_count = 5 WHERE id = ?').run(first.items[0].id);
  assert.equal((await app.get('/api/recipes?sort=popular')).data.items[0].title, '耶加 · 一刀流');

  // 筛选条件里的枚举值不合法就当没填
  assert.equal((await app.get('/api/recipes?method=量子萃取')).data.total, 3);
});

test('分页', async (t) => {
  const app = await startTestApp({ limiter: noLimit });
  t.after(() => app.close());
  await app.loginAs('author@example.com');

  for (let i = 0; i < 14; i += 1) {
    await app.post('/api/recipes', sampleRecipe({ plan: samplePlan({ name: `配方 ${i}` }) }));
  }

  const page1 = await app.get('/api/recipes');
  assert.equal(page1.data.total, 14);
  assert.equal(page1.data.items.length, 12);
  assert.equal(page1.data.hasMore, true);

  const page2 = await app.get('/api/recipes?page=2');
  assert.equal(page2.data.items.length, 2);
  assert.equal(page2.data.hasMore, false);
  assert.notEqual(page2.data.items[0].id, page1.data.items[0].id);
});

test('只能改、删自己发的配方', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const id = data.recipe.id;

  const stranger = app.newClient();
  await stranger.loginAs('stranger@example.com');
  assert.equal((await stranger.put(`/api/recipes/${id}`, sampleRecipe())).status, 403);
  assert.equal((await stranger.del(`/api/recipes/${id}`)).status, 403);
  assert.equal((await stranger.get(`/api/recipes/${id}`)).status, 200);

  const updated = await app.put(`/api/recipes/${id}`, sampleRecipe({ notes: '改了笔记', plan: samplePlan({ name: '新名字' }) }));
  assert.equal(updated.status, 200);
  assert.equal(updated.data.recipe.title, '新名字');
  assert.equal(updated.data.recipe.notes, '改了笔记');

  assert.equal((await app.del(`/api/recipes/${id}`)).status, 200);
  assert.equal((await app.get(`/api/recipes/${id}`)).status, 404);
  assert.equal((await app.get('/api/recipes')).data.total, 0);
});

test('不存在的配方返回 404', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  assert.equal((await app.get('/api/recipes/999')).status, 404);
  assert.equal((await app.get('/api/recipes/abc')).status, 404);
  assert.equal((await app.get('/api/nope')).status, 404);
});

test('评论：登录后能发；作者、配方作者能删，路人不能', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const recipeId = data.recipe.id;

  const commenter = app.newClient();
  await commenter.loginAs('commenter@example.com');
  const posted = await commenter.post(`/api/recipes/${recipeId}/comments`, { body: '  请问用的什么滤纸？\n谢谢 ' });
  assert.equal(posted.status, 200);
  assert.equal(posted.data.comment.body, '请问用的什么滤纸？\n谢谢');
  const commentId = posted.data.comment.id;

  assert.equal((await commenter.post(`/api/recipes/${recipeId}/comments`, { body: '   ' })).status, 400);
  const detail = await app.get(`/api/recipes/${recipeId}`);
  assert.equal(detail.data.comments.length, 1);
  assert.equal(detail.data.comments[0].author.name, 'commenter');
  assert.equal((await app.get('/api/recipes')).data.items[0].commentCount, 1);

  const anonymous = app.newClient();
  assert.equal((await anonymous.post(`/api/recipes/${recipeId}/comments`, { body: '没登录' })).status, 401);

  const stranger = app.newClient();
  await stranger.loginAs('stranger@example.com');
  assert.equal((await stranger.del(`/api/comments/${commentId}`)).status, 403);

  // 配方作者可以删自己帖子下的评论
  assert.equal((await app.del(`/api/comments/${commentId}`)).status, 200);
  assert.equal((await app.get(`/api/recipes/${recipeId}`)).data.comments.length, 0);
  assert.equal((await app.get('/api/recipes')).data.items[0].commentCount, 0);
});

test('评论作者自己也能删', async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());

  const commenter = app.newClient();
  await commenter.loginAs('commenter@example.com');
  const posted = await commenter.post(`/api/recipes/${data.recipe.id}/comments`, { body: '说错了，撤回' });
  assert.equal((await commenter.del(`/api/comments/${posted.data.comment.id}`)).status, 200);
});

test('被隐藏的配方只有作者和管理员看得到', async (t) => {
  const app = await startTestApp({ adminEmails: ['admin@example.com'] });
  t.after(() => app.close());

  await app.loginAs('owner@example.com');
  const { data } = await app.post('/api/recipes', sampleRecipe());
  const id = data.recipe.id;
  app.db.prepare("UPDATE recipes SET status = 'hidden' WHERE id = ?").run(id);

  const stranger = app.newClient();
  await stranger.loginAs('stranger@example.com');
  assert.equal((await stranger.get(`/api/recipes/${id}`)).status, 404);
  assert.equal((await stranger.get('/api/recipes')).data.total, 0);

  // 作者在「我的发布」里还能看到，并带着状态
  const mine = await app.get('/api/recipes?mine=1');
  assert.equal(mine.data.items[0].status, 'hidden');

  const admin = app.newClient();
  await admin.loginAs('admin@example.com');
  assert.equal((await admin.get(`/api/recipes/${id}`)).status, 200);
});
