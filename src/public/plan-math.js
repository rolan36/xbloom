/**
 * 表单里的水量换算。浏览器和测试共用这一份，所以这里不能碰 DOM。
 *
 * 注水段有两种写法：
 * - mode = 'add'：本段注入的水量
 * - mode = 'to' ：注水后的累计水量
 * 两种混着用时，累计水量按顺序推算，和服务端 normalizePlan 的算法一致。
 */

/** 各段推算下来的总注水量 */
export function cumulativeTotal(pours) {
  let cumulative = 0;
  for (const pour of pours) {
    const water = Number(pour.water);
    if (!Number.isFinite(water)) continue;
    cumulative = pour.mode === 'to' ? water : cumulative + water;
  }
  return cumulative;
}

/** 第 index 段之前那些段推算出来的累计水量 */
export function cumulativeBefore(pours, index) {
  return cumulativeTotal(pours.slice(0, index));
}

/**
 * 切换某一段的写法（add 本段 / to 累计到），但保持这一段实际注入的水量不变。
 * 直接改 mode 会让同一个数字换含义，合计就变了。
 */
export function convertPourMode(pours, index, mode) {
  const pour = pours[index];
  if (!pour || pour.mode === mode) return false;

  const water = Number(pour.water);
  if (Number.isFinite(water)) {
    const before = cumulativeBefore(pours, index);
    const converted = mode === 'to' ? before + water : water - before;
    pour.water = String(Math.max(1, Math.round(converted)));
  }
  pour.mode = mode;
  return true;
}

/** 把各段等比缩放到总注水量 targetTotal，取整误差补给最后一段；改不动就返回 false */
export function scalePours(pours, targetTotal) {
  const current = cumulativeTotal(pours);
  if (!(current > 0) || !(targetTotal > 0)) return false;

  const factor = targetTotal / current;
  for (const pour of pours) {
    const water = Number(pour.water);
    if (!Number.isFinite(water)) continue;
    pour.water = String(Math.max(1, Math.round(water * factor)));
  }

  // 累计写法取整后可能不再递增，服务端会直接报错，这里补回来
  let cumulative = 0;
  for (const pour of pours) {
    const water = Number(pour.water);
    if (!Number.isFinite(water)) continue;
    if (pour.mode === 'to') {
      if (water <= cumulative) pour.water = String(cumulative + 1);
      cumulative = Number(pour.water);
    } else {
      cumulative += water;
    }
  }

  const diff = Math.round(targetTotal) - cumulativeTotal(pours);
  if (diff !== 0) {
    for (let index = pours.length - 1; index >= 0; index -= 1) {
      const pour = pours[index];
      const water = Number(pour.water);
      if (!Number.isFinite(water) || water + diff <= 0) continue;
      pour.water = String(water + diff);
      break;
    }
  }
  return true;
}

/** 粉量夹到滤杯允许的范围里；没填或没超范围就原样返回 */
export function clampDose(dose, [min, max]) {
  if (dose === null || dose === undefined || String(dose).trim() === '') return dose;
  const value = Number(dose);
  if (!Number.isFinite(value)) return dose;
  if (value >= min && value <= max) return dose;
  return String(Math.min(max, Math.max(min, value)));
}
