import assert from 'node:assert/strict';
import test from 'node:test';

import { clampDose, convertPourMode, cumulativeBefore, cumulativeTotal, scalePours } from '../src/public/plan-math.js';

const pours = (list) => list.map(([mode, water]) => ({ mode, water: String(water) }));

test('累计写法混着本段写法也能算出总注水量', () => {
  assert.equal(cumulativeTotal(pours([['to', 30], ['to', 150], ['to', 225]])), 225);
  assert.equal(cumulativeTotal(pours([['add', 30], ['add', 120], ['add', 75]])), 225);
  assert.equal(cumulativeTotal(pours([['to', 30], ['add', 120], ['to', 225]])), 225);
  assert.equal(cumulativeTotal(pours([['add', 30], ['to', 150]])), 150);
});

test('没填水量的段不参与计算', () => {
  assert.equal(cumulativeTotal(pours([['add', 30], ['add', ''], ['add', 75]])), 105);
});

test('改粉量时按粉水比等比缩放各段', () => {
  // 15g 1:15（225ml）→ 20g 1:15（300ml）
  const list = pours([['to', 30], ['to', 150], ['to', 225]]);
  assert.equal(scalePours(list, 20 * 15), true);
  assert.deepEqual(list.map((p) => p.water), ['40', '200', '300']);
  assert.equal(cumulativeTotal(list), 300);
});

test('本段写法缩放后合计等于目标', () => {
  const list = pours([['add', 30], ['add', 120], ['add', 75]]);
  scalePours(list, 256);
  assert.equal(cumulativeTotal(list), 256);
});

test('取整误差补给最后一段，合计精确等于目标', () => {
  const list = pours([['add', 30], ['add', 120], ['add', 75]]);
  scalePours(list, 250);
  assert.equal(cumulativeTotal(list), 250);
  assert.deepEqual(list.map((p) => Number(p.water)), [33, 133, 84]);
});

test('累计写法缩放后仍然严格递增', () => {
  const list = pours([['to', 30], ['to', 31], ['to', 225]]);
  scalePours(list, 240);
  const values = list.map((p) => Number(p.water));
  assert.ok(values[0] < values[1] && values[1] < values[2], `应该递增，实际 ${values}`);
  assert.equal(cumulativeTotal(list), 240);
});

test('缩放不会把任何一段压到 0', () => {
  const list = pours([['add', 1], ['add', 200]]);
  scalePours(list, 20);
  assert.ok(list.every((p) => Number(p.water) >= 1));
});

test('总注水量为 0 或目标非法时不动数据', () => {
  const empty = pours([['add', ''], ['add', '']]);
  assert.equal(scalePours(empty, 200), false);
  assert.deepEqual(empty.map((p) => p.water), ['', '']);

  const list = pours([['add', 30]]);
  assert.equal(scalePours(list, 0), false);
  assert.equal(scalePours(list, Number.NaN), false);
  assert.equal(list[0].water, '30');
});

test('粉量夹到滤杯范围里，没超范围就原样返回', () => {
  assert.equal(clampDose('20', [5, 18]), '18');
  assert.equal(clampDose('3', [5, 25]), '5');
  assert.equal(clampDose('15', [5, 25]), '15');
  assert.equal(clampDose('', [5, 25]), '');
});

test('cumulativeBefore 给出某一段之前的累计水量', () => {
  const list = pours([['add', 30], ['to', 150], ['add', 75]]);
  assert.equal(cumulativeBefore(list, 0), 0);
  assert.equal(cumulativeBefore(list, 1), 30);
  assert.equal(cumulativeBefore(list, 2), 150);
});

test('切换写法时实际水量不变', () => {
  // 本段 120 → 累计写法：前面已有 30，所以累计是 150
  const toCumulative = pours([['add', 30], ['add', 120], ['add', 75]]);
  assert.equal(convertPourMode(toCumulative, 1, 'to'), true);
  assert.deepEqual(toCumulative.map((p) => p.water), ['30', '150', '75']);
  assert.equal(cumulativeTotal(toCumulative), 225);

  // 累计 150 → 本段写法：扣掉前面的 30，剩 120
  const toAdd = pours([['add', 30], ['to', 150], ['add', 75]]);
  assert.equal(convertPourMode(toAdd, 1, 'add'), true);
  assert.deepEqual(toAdd.map((p) => p.water), ['30', '120', '75']);
  assert.equal(cumulativeTotal(toAdd), 225);
});

test('切换写法不会把水量压到 0 以下', () => {
  // 数据本身不自洽（累计 150 反而小于前面的 200），换算后是负数，要兜住
  const list = pours([['add', 200], ['to', 150]]);
  convertPourMode(list, 1, 'add');
  assert.equal(list[1].water, '1');
});

test('写法没变或下标越界时什么都不做', () => {
  const list = pours([['add', 30]]);
  assert.equal(convertPourMode(list, 0, 'add'), false);
  assert.equal(convertPourMode(list, 5, 'to'), false);
  assert.deepEqual(list.map((p) => p.water), ['30']);
});
