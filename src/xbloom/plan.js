import { COLORS, CUP_TYPES, LIMITS, PATTERNS } from './limits.js';

const clamp = (n, [min, max]) => Math.min(max, Math.max(min, n));
const round = (n, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

function toNumber(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

function toInt(value) {
  const n = toNumber(value);
  return n === null ? null : Math.round(n);
}

/** App 里水温只有三种合法形态：常温(20)、沸水(98)、41–97℃ 之间的具体温度 */
function normalizeTemperature(value) {
  const { min, max, roomTemp, boiling } = LIMITS.temperature;
  if (value === null) return { value: 92, label: '92℃', adjusted: true };
  if (value === roomTemp) return { value: roomTemp, label: '常温', adjusted: false };
  if (value === boiling) return { value: boiling, label: '沸水', adjusted: false };
  if (value <= 25) return { value: roomTemp, label: '常温', adjusted: true };
  if (value < min) return { value: min, label: `${min}℃`, adjusted: true };
  if (value > max) return { value: boiling, label: '沸水', adjusted: true };
  return { value: round(value, 1), label: `${round(value, 1)}℃`, adjusted: false };
}

const patternLabel = (id) => PATTERNS.find((p) => p.id === id)?.label ?? '螺旋注水';

/**
 * 只保留已知的字段、限制长度，数值统一转成字符串（和表单里的值一样）。
 * 存进论坛数据库、或者转发给 xbloom 之前都先过这一遍。
 */
export function sanitizePlan(input) {
  const plan = input && typeof input === 'object' ? input : {};
  const bypass = plan.bypass && typeof plan.bypass === 'object' ? plan.bypass : {};
  const text = (value, max) => String(value ?? '').slice(0, max);
  const numeric = (value) => {
    const n = toNumber(value);
    return n === null ? '' : String(n);
  };

  return {
    name: text(plan.name, 40).trim(),
    color: text(plan.color, 16),
    cupType: plan.cupType === 'omni' || plan.cupType === 2 ? 'omni' : 'other',
    dose: numeric(plan.dose),
    ratio: numeric(plan.ratio),
    grindMode: plan.grindMode === 'xbloom' ? 'xbloom' : 'c40',
    grind: numeric(plan.grind),
    bypass: {
      enabled: Boolean(bypass.enabled),
      volume: numeric(bypass.volume),
      temperature: numeric(bypass.temperature),
    },
    pours: (Array.isArray(plan.pours) ? plan.pours : []).slice(0, LIMITS.maxPours).map((raw) => {
      const pour = raw && typeof raw === 'object' ? raw : {};
      return {
        name: text(pour.name, 20),
        mode: pour.mode === 'to' ? 'to' : 'add',
        water: numeric(pour.water),
        flowRate: numeric(pour.flowRate),
        temperature: numeric(pour.temperature),
        pattern: text(pour.pattern, 4),
        pausing: numeric(pour.pausing),
        vibrateBefore: Boolean(pour.vibrateBefore),
        vibrateAfter: Boolean(pour.vibrateAfter),
      };
    }),
  };
}

/**
 * 把「冲煮方案」规范化成 xbloom 配方。
 * 返回 { errors, warnings, recipe, preview }：errors 非空时不能提交。
 */
export function normalizePlan(input) {
  const errors = [];
  const warnings = [];
  const plan = input && typeof input === 'object' ? input : {};

  const cup = plan.cupType === 'omni' || plan.cupType === 2 ? CUP_TYPES.omni : CUP_TYPES.other;

  let name = String(plan.name ?? '').trim();
  if (!name) {
    name = '未命名配方';
  } else if (name.length > 40) {
    name = name.slice(0, 40);
    warnings.push('配方名称超过 40 字，已截断');
  }

  const color = COLORS.includes(plan.color) ? plan.color : COLORS[1];

  let dose = toNumber(plan.dose);
  if (dose === null) {
    errors.push('请填写粉量');
  } else if (dose < cup.dose[0] || dose > cup.dose[1]) {
    const clamped = round(clamp(dose, cup.dose), 1);
    warnings.push(`粉量 ${dose}g 超出${cup.label}的 ${cup.dose[0]}–${cup.dose[1]}g 范围，已调整为 ${clamped}g`);
    dose = clamped;
  } else {
    dose = round(dose, 1);
  }

  // 刻度：C40 刻度 × 2 = xbloom 刻度
  const grindMode = plan.grindMode === 'xbloom' ? 'xbloom' : 'c40';
  const grindInput = toNumber(plan.grind);
  let grinderSize = null;
  if (grindInput === null) {
    errors.push('请填写磨豆机刻度');
  } else {
    grinderSize = Math.round(grindMode === 'c40' ? grindInput * 2 : grindInput);
    if (grinderSize < LIMITS.grind[0] || grinderSize > LIMITS.grind[1]) {
      const clamped = clamp(grinderSize, LIMITS.grind);
      warnings.push(`换算后的 xbloom 刻度 ${grinderSize} 超出 ${LIMITS.grind[0]}–${LIMITS.grind[1]}，已调整为 ${clamped}`);
      grinderSize = clamped;
    }
  }

  // 注水段
  const rawPours = Array.isArray(plan.pours) ? plan.pours : [];
  if (rawPours.length === 0) errors.push('至少需要一段注水');
  if (rawPours.length > LIMITS.maxPours) {
    warnings.push(`注水最多 ${LIMITS.maxPours} 段，已只保留前 ${LIMITS.maxPours} 段`);
  }

  const pours = [];
  let cumulative = 0;
  rawPours.slice(0, LIMITS.maxPours).forEach((raw, index) => {
    const label = `第 ${index + 1} 段`;
    const pour = raw && typeof raw === 'object' ? raw : {};
    const mode = pour.mode === 'to' ? 'to' : 'add';
    const water = toNumber(pour.water);

    if (water === null) {
      errors.push(`${label}：请填写水量`);
      return;
    }

    let volume = mode === 'to' ? water - cumulative : water;
    if (mode === 'to' && volume <= 0) {
      errors.push(`${label}：累计目标 ${water}ml 必须大于上一段累计的 ${round(cumulative, 1)}ml`);
      return;
    }
    if (volume <= 0) {
      errors.push(`${label}：水量必须大于 0`);
      return;
    }
    if (volume > LIMITS.pourVolume[1]) {
      warnings.push(`${label}：本段 ${round(volume, 1)}ml 超过单段上限 ${LIMITS.pourVolume[1]}ml，已调整`);
      volume = LIMITS.pourVolume[1];
    }
    volume = round(volume, 1);
    cumulative = round(cumulative + volume, 1);

    let flowRate = toNumber(pour.flowRate) ?? LIMITS.flowRate.max;
    if (flowRate < LIMITS.flowRate.min || flowRate > LIMITS.flowRate.max) {
      const clamped = clamp(flowRate, [LIMITS.flowRate.min, LIMITS.flowRate.max]);
      warnings.push(`${label}：流速 ${flowRate} 超出 ${LIMITS.flowRate.min}–${LIMITS.flowRate.max}，已调整为 ${clamped}`);
      flowRate = clamped;
    }
    flowRate = round(Math.round(flowRate * 10) / 10, 1);

    const temperatureInput = toNumber(pour.temperature);
    const temperature = normalizeTemperature(temperatureInput);
    if (temperatureInput !== null && temperature.adjusted) {
      warnings.push(`${label}：水温 ${temperatureInput}℃ 不是 App 支持的档位，已调整为${temperature.label}`);
    }

    let pausing = toInt(pour.pausing) ?? 0;
    if (pausing < LIMITS.pausing[0] || pausing > LIMITS.pausing[1]) {
      const clamped = clamp(pausing, LIMITS.pausing);
      warnings.push(`${label}：等待 ${pausing}s 超出 ${LIMITS.pausing[0]}–${LIMITS.pausing[1]}s，已调整为 ${clamped}s`);
      pausing = clamped;
    }

    const patternId = [1, 2, 3].includes(toInt(pour.pattern)) ? toInt(pour.pattern) : 2;

    const pourName = String(pour.name ?? '').trim().slice(0, 20) || (index === 0 ? 'Bloom' : `Pour ${index + 1}`);

    pours.push({
      name: pourName,
      volume,
      cumulative,
      flowRate,
      temperature: temperature.value,
      temperatureLabel: temperature.label,
      pattern: patternId,
      patternLabel: patternLabel(patternId),
      pausing,
      vibrateBefore: pour.vibrateBefore ? 1 : 2,
      vibrateAfter: pour.vibrateAfter ? 1 : 2,
    });
  });

  // 总水量与粉水比：以各段实际注水量为准
  const totalWater = round(cumulative, 1);
  const ratio = dose ? round(totalWater / dose, 2) : null;
  const ratioInput = toNumber(plan.ratio);
  if (ratioInput !== null && dose) {
    const expected = round(ratioInput * dose, 1);
    if (Math.abs(expected - totalWater) > 1) {
      warnings.push(
        `各段合计 ${totalWater}ml，和 1:${ratioInput} 算出来的 ${expected}ml 对不上；App 会按实际注水量显示成 1:${ratio}`,
      );
    }
  }
  if (ratio !== null && (ratio < LIMITS.ratio[0] || ratio > LIMITS.ratio[1])) {
    warnings.push(`粉水比 1:${ratio} 超出 App 常规的 1:${LIMITS.ratio[0]}–1:${LIMITS.ratio[1]}，冲煮时留意一下`);
  }

  // 旁路水 (bypass)
  const bypassInput = plan.bypass && typeof plan.bypass === 'object' ? plan.bypass : {};
  const bypassEnabled = Boolean(bypassInput.enabled);
  let bypassVolume = 5;
  let bypassTemp = 85;
  if (bypassEnabled) {
    const v = toNumber(bypassInput.volume);
    if (v === null) {
      errors.push('已开启旁路水，请填写旁路水量');
    } else if (v < LIMITS.bypassVolume[0] || v > LIMITS.bypassVolume[1]) {
      bypassVolume = clamp(v, LIMITS.bypassVolume);
      warnings.push(`旁路水 ${v}ml 超出 ${LIMITS.bypassVolume[0]}–${LIMITS.bypassVolume[1]}ml，已调整为 ${bypassVolume}ml`);
    } else {
      bypassVolume = round(v, 1);
    }
    const t = normalizeTemperature(toNumber(bypassInput.temperature) ?? 85);
    bypassTemp = t.value;
  }

  const recipe = {
    theName: name,
    theColor: color,
    dose,
    grandWater: ratio,
    grinderSize,
    isSetGrinderSize: 1,
    isEnableBypassWater: bypassEnabled ? 1 : 2,
    bypassVolume,
    bypassTemp,
    cupType: cup.id,
    adaptedModel: 1, // 原版 xbloom (J15)
    rpm: 60,
  };

  const preview = {
    name,
    color,
    cupLabel: cup.label,
    dose,
    ratio,
    totalWater,
    grindMode,
    grindInput,
    grinderSize,
    bypass: { enabled: bypassEnabled, volume: bypassVolume, temp: bypassTemp },
    pours,
  };

  return { errors, warnings, recipe, preview };
}

/**
 * 生成 tuRecipeAdd.tuhtml 的表单。
 * App 会先在本地生成负数 id 占位，服务端保存后返回真实 tableId。
 */
export function toCreateForm(normalized, { subsetId = null } = {}) {
  const base = Date.now();
  const recipeLocalId = -base;
  const pourPayload = normalized.preview.pours.map((pour, index) => ({
    tableId: recipeLocalId - index - 1,
    recipeId: recipeLocalId,
    theName: pour.name,
    volume: pour.volume,
    flowRate: pour.flowRate,
    temperature: pour.temperature,
    pattern: pour.pattern,
    pausing: pour.pausing,
    isEnableVibrationBefore: pour.vibrateBefore,
    isEnableVibrationAfter: pour.vibrateAfter,
  }));

  return {
    ...normalized.recipe,
    tableId: recipeLocalId,
    theSubsetId: subsetId,
    pourDataJSONStr: JSON.stringify(pourPayload),
  };
}
