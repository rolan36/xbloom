/**
 * 原版 xbloom (J15) 的取值范围，来自 App 内的 CoffeeConstantUtil / TemperatureConstant。
 * App 的滑块范围只是 UI 约束，服务端是否严格校验未知，所以这里统一做夹紧 + 提示。
 */

export const CUP_TYPES = {
  other: { id: 3, label: '其他滤杯', dose: [5, 25] },
  omni: { id: 2, label: 'Omni 滤杯', dose: [5, 18] },
};

export const LIMITS = {
  ratio: [5, 25],
  grind: [1, 80],
  pourVolume: [0, 240],
  flowRate: { min: 3, max: 3.5, step: 0.1 },
  // 常温 / 沸水是 App 里的两个特殊档位，分别存成 20 和 98
  temperature: { min: 41, max: 97, roomTemp: 20, boiling: 98 },
  pausing: [0, 59],
  rpm: [60, 120],
  bypassVolume: [5, 100],
  maxPours: 9,
};

/** 注水方式：1 中心 / 2 螺旋 / 3 环形 */
export const PATTERNS = [
  { id: 1, label: '中心注水' },
  { id: 2, label: '螺旋注水' },
  { id: 3, label: '环形注水' },
];

/** App 配方卡片的 16 个配色 */
export const COLORS = [
  '#ADBDDB', '#C9D5B8', '#A2C0C2', '#DED9AF',
  '#DEC3AF', '#DEAFAF', '#C78E8E', '#B58EC7',
  '#B27AAD', '#9CC6B7', '#B8C9A2', '#ABACD1',
  '#D9A3A3', '#BEAFAF', '#C9BFB0', '#BCB590',
];

export const FLOW_RATES = [3.0, 3.1, 3.2, 3.3, 3.4, 3.5];
