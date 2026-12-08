import assert from 'node:assert/strict';
import test from 'node:test';

import { extractJson } from '../src/ai/prompt.js';
import { modelOutputToPlan, parseMcpResults } from '../src/ai/parse.js';
import { TEMPLATES, applyTemplate } from '../src/library.js';
import { normalizePlan } from '../src/xbloom/plan.js';

/* ---------------- JSON 提取 ---------------- */

test('直接是 JSON 就直接解析', () => {
  assert.deepEqual(extractJson('{"dose":15}'), { dose: 15 });
});

test('包在 ```json 代码块里也能抠出来', () => {
  assert.deepEqual(extractJson('```json\n{"dose":15,"pours":[]}\n```'), { dose: 15, pours: [] });
});

test('前后有废话也能抠出来', () => {
  const text = '好的，解析结果如下：\n{"dose":15,"name":"测试"}\n希望对你有帮助。';
  assert.deepEqual(extractJson(text), { dose: 15, name: '测试' });
});

test('字符串里的花括号不会把 JSON 截断', () => {
  const data = extractJson('{"notes":["原文写了 {闷蒸} 30g"],"dose":15}');
  assert.deepEqual(data.notes, ['原文写了 {闷蒸} 30g']);
  assert.equal(data.dose, 15);
});

test('没有 JSON 就返回 null', () => {
  assert.equal(extractJson('这张图里没有配方'), null);
  assert.equal(extractJson('{"dose":15'), null);
  assert.equal(extractJson(null), null);
});

/* ---------------- 模型输出 → 冲煮方案 ---------------- */

const modelOutput = {
  name: '埃塞水洗 · 三段式',
  dose: 15,
  ratio: 15,
  totalWater: 225,
  grind: { unit: 'c40', value: 20 },
  temperature: 92,
  pours: [
    { name: '闷蒸', cumulative: 30, wait: 30, pattern: 'center', flowRate: 3.0 },
    { name: '第二段', cumulative: 150, wait: 30, pattern: 'spiral' },
    { name: '第三段', water: 75, wait: 0, pattern: 'circular' },
  ],
  confidence: 'high',
  notes: [],
  missing: [],
};

test('累计写法的段落转成「累计到」模式', () => {
  const { plan } = modelOutputToPlan(modelOutput);
  assert.deepEqual(plan.pours.map((p) => p.mode), ['to', 'to', 'add']);
  assert.deepEqual(plan.pours.map((p) => p.water), ['30', '150', '75']);
  assert.equal(plan.pours[0].pattern, '1');
  assert.equal(plan.pours[1].pattern, '2');
  assert.equal(plan.pours[2].pattern, '3');
  assert.equal(plan.pours[0].temperature, '92');
  assert.equal(plan.grindMode, 'c40');
  assert.equal(plan.grind, '20');
  assert.equal(plan.ratio, 15);
});

test('模型输出能直接过校验并算出正确的水量', () => {
  const { plan } = modelOutputToPlan(modelOutput);
  const { errors, preview } = normalizePlan(plan);
  assert.deepEqual(errors, []);
  assert.deepEqual(preview.pours.map((p) => p.volume), [30, 120, 75]);
  assert.equal(preview.totalWater, 225);
  assert.equal(preview.grinderSize, 40);
});

test('没写粉水比时按总注水量换算', () => {
  const { plan, notes } = modelOutputToPlan({ ...modelOutput, ratio: undefined });
  assert.equal(plan.ratio, 15);
  assert.match(notes.join(), /粉水比/);
});

test('刻度单位是 xbloom 时不换算', () => {
  const { plan } = modelOutputToPlan({ ...modelOutput, grind: { unit: 'xbloom', value: 40 } });
  assert.equal(plan.grindMode, 'xbloom');
  assert.equal(plan.grind, '40');
});

test('刻度只写了「中细研磨」时按 C40 估并提示', () => {
  const { plan, notes } = modelOutputToPlan({ ...modelOutput, grind: { unit: 'unknown', value: 20 } });
  assert.equal(plan.grindMode, 'c40');
  assert.match(notes.join(), /刻度是按 C40 估的/);
});

test('没给注水段时按一次性注完兜底', () => {
  const { plan, notes } = modelOutputToPlan({ ...modelOutput, pours: [] });
  assert.equal(plan.pours.length, 1);
  assert.equal(plan.pours[0].mode, 'to');
  assert.equal(plan.pours[0].water, '225');
  assert.match(notes.join(), /一次性注完/);
});

test('中文注水方式也能识别', () => {
  const { plan } = modelOutputToPlan({
    ...modelOutput,
    pours: [{ name: '闷蒸', water: 30, pattern: '中心' }],
  });
  assert.equal(plan.pours[0].pattern, '1');
});

test('旁路水只有水量大于 0 才算开启', () => {
  const off = modelOutputToPlan({ ...modelOutput, bypass: { enabled: true, volume: 0 } });
  assert.equal(off.plan.bypass.enabled, false);
  const on = modelOutputToPlan({ ...modelOutput, bypass: { enabled: true, volume: 100, temperature: 20 } });
  assert.equal(on.plan.bypass.enabled, true);
  assert.equal(on.plan.bypass.volume, '100');
});

test('注水段最多取 9 段', () => {
  const pours = Array.from({ length: 12 }, (_, i) => ({ name: `段${i}`, water: 10 }));
  const { plan } = modelOutputToPlan({ ...modelOutput, pours });
  assert.equal(plan.pours.length, 9);
});

test('完全空的模型输出不会抛异常', () => {
  const { plan } = modelOutputToPlan({});
  assert.equal(plan.dose, '');
  assert.equal(plan.grind, '');
  assert.deepEqual(plan.pours, []);
});

test('模型同时给了本段水量和累计水量时，核对两者自不自洽', () => {
  // 第二段：累计 150，前面累计 30，本段应该是 120；模型却写 150
  const { plan, notes } = modelOutputToPlan({
    ...modelOutput,
    pours: [
      { name: '闷蒸', water: 30, cumulative: 30, wait: 30 },
      { name: '第二段', water: 150, cumulative: 150, wait: 30 },
      { name: '第三段', water: 75, cumulative: 225, wait: 0 },
    ],
  });
  assert.equal(plan.pours[1].mode, 'to');
  assert.equal(plan.pours[1].water, '150');
  assert.match(notes.join(), /第 2 段.*对不上/);
});

test('本段水量和累计水量自洽时不多嘴', () => {
  const { notes } = modelOutputToPlan({
    ...modelOutput,
    pours: [
      { name: '闷蒸', water: 30, cumulative: 30, wait: 30 },
      { name: '第二段', water: 120, cumulative: 150, wait: 30 },
      { name: '第三段', water: 75, cumulative: 225, wait: 0 },
    ],
  });
  assert.deepEqual(notes, []);
});

test('只给本段水量时按本段累加', () => {
  const { plan, notes } = modelOutputToPlan({
    ...modelOutput,
    pours: [
      { name: '闷蒸', water: 30, wait: 30 },
      { name: '第二段', water: 120, wait: 30 },
    ],
  });
  assert.deepEqual(plan.pours.map((p) => p.mode), ['add', 'add']);
  assert.deepEqual(notes, []);
});

/* ---------------- MCP 搜索结果解析 ---------------- */

test('MCP 返回的「JSON 字符串套数组」能解两层', () => {
  const inner = JSON.stringify([
    { title: '一刀流教程', link: 'https://example.com/a', content: '15g 粉 1:15' },
    { title: '三段式', link: 'https://example.com/b', content: '闷蒸 30g' },
  ]);
  const sources = parseMcpResults(JSON.stringify(inner));
  assert.equal(sources.length, 2);
  assert.equal(sources[0].title, '一刀流教程');
  assert.equal(sources[0].url, 'https://example.com/a');
  assert.equal(sources[0].snippet, '15g 粉 1:15');
});

test('解不出 JSON 时用正则捞标题和链接', () => {
  const messy = '搜索结果如下：{"title":"手冲参数","link":"https://example.com/x","content":"..."} 其余略';
  const sources = parseMcpResults(messy);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, 'https://example.com/x');
});

test('没有链接的结果会被丢掉', () => {
  assert.deepEqual(parseMcpResults(JSON.stringify([{ title: '没有链接' }])), []);
  assert.deepEqual(parseMcpResults('完全不是 JSON'), []);
});

/* ---------------- 内置方案库 ---------------- */

test('一刀流：15g 1:15 → 30g 闷蒸 + 195g 主注水', () => {
  const template = TEMPLATES.find((t) => t.id === 'yidaoliu');
  const plan = applyTemplate(template);
  assert.deepEqual(plan.pours.map((p) => p.water), ['30', '195']);
  assert.equal(plan.grindMode, 'c40');
  assert.equal(plan.grind, '20');
});

test('四六法：20g 1:15 → 50 + 70 + 60×3', () => {
  const template = TEMPLATES.find((t) => t.id === 'siliufa');
  const plan = applyTemplate(template);
  assert.deepEqual(plan.pours.map((p) => p.water), ['50', '70', '60', '60', '60']);
  assert.deepEqual(plan.pours.map((p) => p.pausing), ['45', '45', '45', '45', '0']);
});

test('每个模板各段的份额加起来正好是 1', () => {
  for (const template of TEMPLATES) {
    const sum = template.pours.reduce((total, pour) => total + pour.share, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${template.id} 的份额之和是 ${sum}`);
  }
});

test('换粉量时各段等比缩放，合计始终等于粉量×粉水比', () => {
  for (const template of TEMPLATES) {
    for (const dose of [10, 12, 15, 18, 20, 25]) {
      const plan = applyTemplate(template, { dose });
      const total = plan.pours.reduce((sum, p) => sum + Number(p.water), 0);
      assert.equal(total, Math.round(dose * template.ratio), `${template.id} @ ${dose}g`);
      assert.ok(plan.pours.every((p) => Number(p.water) > 0), `${template.id} @ ${dose}g 每段都要大于 0`);
    }
  }
});

test('取整的余数补给最大的一段', () => {
  const template = { dose: 10, ratio: 16, temperature: 92, grindC40: 20, pours: [{ share: 1 / 3 }, { share: 1 / 3 }, { share: 1 / 3 }] };
  const plan = applyTemplate(template);
  const volumes = plan.pours.map((p) => Number(p.water));
  assert.equal(volumes.reduce((a, b) => a + b, 0), 160);
  assert.deepEqual(volumes, [54, 53, 53]);
});

test('冰手冲模板带常温旁路水', () => {
  const plan = applyTemplate(TEMPLATES.find((t) => t.id === 'iced'));
  assert.equal(plan.bypass.enabled, true);
  assert.equal(plan.bypass.volume, '100');
  assert.equal(plan.bypass.temperature, '20');
});

test('搅拌法模板把搅拌映射成注水后振动', () => {
  const plan = applyTemplate(TEMPLATES.find((t) => t.id === 'stir'));
  assert.equal(plan.pours[0].vibrateAfter, true);
  assert.equal(plan.pours[2].vibrateAfter, false);
});

test('每个内置方案套用后都能通过校验', () => {
  for (const template of TEMPLATES) {
    const { errors, preview } = normalizePlan(applyTemplate(template));
    assert.deepEqual(errors, [], `${template.id} 不该有错误`);
    assert.ok(preview.totalWater > 0);
    assert.ok(preview.grinderSize >= 1 && preview.grinderSize <= 80, `${template.id} 刻度要在范围内`);
  }
});
