import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizePlan, toCreateForm } from '../src/xbloom/plan.js';
import { pruneNulls } from '../src/xbloom/crypto.js';

const basePlan = () => ({
  name: '测试配方',
  color: '#C9D5B8',
  cupType: 'other',
  dose: 15,
  grindMode: 'c40',
  grind: 20,
  bypass: { enabled: false, volume: 5, temperature: 85 },
  pours: [
    { name: 'Bloom', mode: 'add', water: 30, flowRate: 3.5, temperature: 92, pattern: 2, pausing: 30 },
    { name: 'Pour 2', mode: 'to', water: 150, flowRate: 3.5, temperature: 92, pattern: 2, pausing: 10 },
    { name: 'Pour 3', mode: 'to', water: 225, flowRate: 3.5, temperature: 92, pattern: 2, pausing: 0 },
  ],
});

test('三段式 1:15 的例子能干净通过', () => {
  const { errors, warnings, recipe, preview } = normalizePlan(basePlan());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.equal(recipe.dose, 15);
  assert.equal(recipe.grandWater, 15);
  assert.equal(recipe.grinderSize, 40);
  assert.equal(recipe.cupType, 3);
  assert.equal(recipe.adaptedModel, 1);
  assert.equal(preview.totalWater, 225);
  assert.deepEqual(preview.pours.map((p) => p.volume), [30, 120, 75]);
  assert.deepEqual(preview.pours.map((p) => p.cumulative), [30, 150, 225]);
});

test('C40 刻度 × 2，并夹到 1–80', () => {
  assert.equal(normalizePlan({ ...basePlan(), grind: 20 }).recipe.grinderSize, 40);
  assert.equal(normalizePlan({ ...basePlan(), grind: 60 }).recipe.grinderSize, 80);
  assert.match(normalizePlan({ ...basePlan(), grind: 60 }).warnings.join(), /超出/);
  assert.equal(normalizePlan({ ...basePlan(), grindMode: 'xbloom', grind: 55 }).recipe.grinderSize, 55);
});

test('粉量越界会夹紧并提示', () => {
  const { recipe, warnings } = normalizePlan({ ...basePlan(), dose: 40 });
  assert.equal(recipe.dose, 25);
  assert.match(warnings.join(), /粉量/);
});

test('Omni 滤杯的粉量上限是 18g', () => {
  const { recipe } = normalizePlan({ ...basePlan(), cupType: 'omni', dose: 20 });
  assert.equal(recipe.cupType, 2);
  assert.equal(recipe.dose, 18);
});

test('水温只接受常温 / 沸水 / 41–97℃', () => {
  const plan = basePlan();
  plan.pours[0].temperature = 20;
  plan.pours[1].temperature = 100;
  plan.pours[2].temperature = 30;
  const { preview, warnings } = normalizePlan(plan);
  assert.equal(preview.pours[0].temperature, 20);
  assert.equal(preview.pours[0].temperatureLabel, '常温');
  assert.equal(preview.pours[1].temperature, 98);
  assert.equal(preview.pours[1].temperatureLabel, '沸水');
  assert.equal(preview.pours[2].temperature, 41);
  assert.equal(warnings.length, 2);
});

test('流速和等待时间会夹到 App 的范围', () => {
  const plan = basePlan();
  plan.pours[0].flowRate = 5;
  plan.pours[0].pausing = 120;
  const { preview, warnings } = normalizePlan(plan);
  assert.equal(preview.pours[0].flowRate, 3.5);
  assert.equal(preview.pours[0].pausing, 59);
  assert.equal(warnings.length, 2);
});

test('超过 9 段只保留前 9 段', () => {
  const plan = basePlan();
  plan.pours = Array.from({ length: 12 }, () => ({ mode: 'add', water: 20, flowRate: 3.5, temperature: 92, pattern: 2, pausing: 0 }));
  const { preview, warnings } = normalizePlan(plan);
  assert.equal(preview.pours.length, 9);
  assert.match(warnings.join(), /最多 9 段/);
});

test('累计目标必须递增', () => {
  const plan = basePlan();
  plan.pours[1].water = 20;
  const { errors } = normalizePlan(plan);
  assert.match(errors.join(), /必须大于上一段/);
});

test('缺粉量 / 缺水量 / 没有注水段都会拦下来', () => {
  assert.match(normalizePlan({ ...basePlan(), dose: '' }).errors.join(), /粉量/);
  assert.match(normalizePlan({ ...basePlan(), grind: '' }).errors.join(), /刻度/);
  assert.match(normalizePlan({ ...basePlan(), pours: [] }).errors.join(), /至少需要一段/);
  const noWater = basePlan();
  noWater.pours[0].water = '';
  assert.match(normalizePlan(noWater).errors.join(), /水量/);
});

test('给的粉水比和实际注水量对不上时会提示', () => {
  const { warnings } = normalizePlan({ ...basePlan(), ratio: 16 });
  assert.match(warnings.join(), /对不上/);
});

test('旁路水', () => {
  const { recipe, preview } = normalizePlan({
    ...basePlan(),
    bypass: { enabled: true, volume: 300, temperature: 85 },
  });
  assert.equal(recipe.isEnableBypassWater, 1);
  assert.equal(recipe.bypassVolume, 100);
  assert.equal(preview.bypass.enabled, true);
});

test('生成创建表单：负数占位 id、注水 JSON、默认分组', () => {
  const normalized = normalizePlan(basePlan());
  const form = toCreateForm(normalized, { subsetId: 12345 });
  assert.ok(form.tableId < 0);
  assert.equal(form.theSubsetId, 12345);

  const pours = JSON.parse(form.pourDataJSONStr);
  assert.equal(pours.length, 3);
  assert.equal(pours[0].recipeId, form.tableId);
  assert.ok(pours.every((p) => p.tableId < 0));
  assert.deepEqual(pours.map((p) => p.volume), [30, 120, 75]);
  assert.equal(pours[0].isEnableVibrationBefore, 2);
});

test('没给分组时 theSubsetId 会在序列化时被省略（和 App 的 Gson 行为一致）', () => {
  const form = toCreateForm(normalizePlan(basePlan()));
  assert.equal(form.theSubsetId, null);
  assert.equal('theSubsetId' in pruneNulls(form), false);
});
