/**
 * 内置的主流冲煮方案。
 * 每段用 share（占总注水量的比例）描述，这样任何粉量都能等比缩放。
 * 刻度统一按 C40 填，页面会 ×2 换成 xbloom 刻度。
 */

export const TEMPLATES = [
  {
    id: 'yidaoliu',
    name: '一刀流',
    tagline: '闷蒸后一口气注完，干净明亮',
    roast: '中烘 / 中深烘',
    dose: 15,
    ratio: 15,
    temperature: 90,
    grindC40: 20,
    pours: [
      { name: '闷蒸', share: 30 / 225, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '主注水', share: 195 / 225, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '闷蒸 30g 停 30 秒，剩下的水一次注完，总时长约 2 分钟。',
    source: { label: '知乎 · 常见的几种手冲手法', url: 'https://zhuanlan.zhihu.com/p/108968308' },
  },
  {
    id: 'sandaoliu',
    name: '三刀流（三段式）',
    tagline: '闷蒸 + 两段注水，层次最稳的入门手法',
    roast: '浅烘 / 中烘',
    dose: 15,
    ratio: 15,
    temperature: 91,
    grindC40: 20,
    pours: [
      { name: '闷蒸', share: 30 / 225, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '第二段', share: 120 / 225, wait: 30, pattern: 2, flowRate: 3.5 },
      { name: '第三段', share: 75 / 225, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '闷蒸 30g → 注到 150g → 注到 225g，段与段之间停 30 秒。',
    source: { label: 'Quality Life · 4 种注水手法', url: 'https://www.qualitylife.coffee/blogs/coffee-gear-brew/' },
  },
  {
    id: 'siliufa',
    name: '四六法（粕谷哲）',
    tagline: '前 40% 定酸甜、后 60% 定浓度，五段等间隔',
    roast: '浅烘 / 中烘',
    dose: 20,
    ratio: 15,
    temperature: 92,
    grindC40: 20,
    pours: [
      { name: '闷蒸', share: 50 / 300, wait: 45, pattern: 1, flowRate: 3.0 },
      { name: '第二段', share: 70 / 300, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第三段', share: 60 / 300, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第四段', share: 60 / 300, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第五段', share: 60 / 300, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '前 40%（50g + 70g）定酸甜，后 60%（60g × 3 段）定浓度，注水间隔 45 秒。xbloom 的「注后等待」从注完开始算，实际间隔会比 45 秒略长。',
    source: { label: 'Sumia Apron · 四六冲法', url: 'https://www.sumiaproncoffee.com.tw/en/blog/posts/46coffee' },
  },
  {
    id: 'siliufa-new',
    name: '四六法 · 新版',
    tagline: '1:14、93℃，更短的粉水比和更高水温',
    roast: '浅烘',
    dose: 20,
    ratio: 14,
    temperature: 93,
    grindC40: 20,
    pours: [
      { name: '闷蒸', share: 50 / 280, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '第二段', share: 70 / 280, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第三段', share: 160 / 3 / 280, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第四段', share: 160 / 3 / 280, wait: 45, pattern: 2, flowRate: 3.5 },
      { name: '第五段', share: 160 / 3 / 280, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '闷蒸 50g 停 30 秒，之后每段间隔 45 秒。原版还用了 70℃ 的第二段水温和 Hario Switch 滤杯，xbloom 上按 93℃ 一档处理。',
    source: { label: '粕谷哲新版四六法（Instagram）', url: 'https://www.instagram.com/reel/DaXaF9fRfpE/' },
  },
  {
    id: 'v60-classic',
    name: 'V60 经典三段',
    tagline: '1:16.7 的经典基准，容错率高',
    roast: '浅烘 / 中烘',
    dose: 20,
    ratio: 16.7,
    temperature: 95,
    grindC40: 21,
    pours: [
      { name: '闷蒸', share: 0.12, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '第二段', share: 0.48, wait: 0, pattern: 2, flowRate: 3.5 },
      { name: '第三段', share: 0.4, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '闷蒸后注到 60%，再注到 100%，两段之间不停。',
    source: null,
  },
  {
    id: 'iced',
    name: '冰手冲（浓萃 + 常温旁路）',
    tagline: '热水做浓萃，旁路补常温水，杯子先放冰',
    roast: '浅烘 / 中烘',
    dose: 20,
    ratio: 10,
    temperature: 92,
    grindC40: 22,
    pours: [
      { name: '闷蒸', share: 0.2, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '主注水', share: 0.8, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    bypass: { enabled: true, volume: 100, temperature: 20 },
    notes: '旁路水用常温（20℃），加上 100ml 后总液量 300ml，约 1:15。杯子先放冰块。',
    source: null,
  },
  {
    id: 'stir',
    name: '搅拌法（振动替代）',
    tagline: '闷蒸后搅拌促进均匀萃取，xbloom 用振动代替',
    roast: '浅烘',
    dose: 15,
    ratio: 15,
    temperature: 92,
    grindC40: 18,
    pours: [
      { name: '闷蒸', share: 30 / 225, wait: 30, pattern: 1, flowRate: 3.0, vibrateAfter: true },
      { name: '第二段', share: 120 / 225, wait: 20, pattern: 2, flowRate: 3.5, vibrateAfter: true },
      { name: '第三段', share: 75 / 225, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: 'xbloom 没有搅拌棒，这里用「注水后振动」代替搅拌。',
    source: { label: 'Quality Life · 4 种注水手法', url: 'https://www.qualitylife.coffee/blogs/coffee-gear-brew/' },
  },
  {
    id: 'light-roast',
    name: '浅烘高温',
    tagline: '高温 + 长粉水比，把花果香拉出来',
    roast: '浅烘',
    dose: 15,
    ratio: 16,
    temperature: 94,
    grindC40: 22,
    pours: [
      { name: '闷蒸', share: 0.125, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '第二段', share: 0.5, wait: 20, pattern: 2, flowRate: 3.5 },
      { name: '第三段', share: 0.375, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '浅烘豆子硬、萃取慢，用 94℃ 和 1:16 补足萃取。',
    source: { label: 'Treeman · 手冲参数总整理', url: 'https://treeman.tw/hand-drip-coffee/' },
  },
  {
    id: 'dark-roast',
    name: '深烘低温',
    tagline: '低温 + 粗磨 + 短比例，避免苦涩',
    roast: '中深烘 / 深烘',
    dose: 15,
    ratio: 13,
    temperature: 86,
    grindC40: 24,
    pours: [
      { name: '闷蒸', share: 0.15, wait: 30, pattern: 1, flowRate: 3.0 },
      { name: '主注水', share: 0.85, wait: 0, pattern: 2, flowRate: 3.5 },
    ],
    notes: '深烘容易过萃，水温降到 86℃、刻度调粗、粉水比收到 1:13。',
    source: { label: 'Treeman · 手冲参数总整理', url: 'https://treeman.tw/hand-drip-coffee/' },
  },
];

/**
 * 把模板套成具体粉量的冲煮方案。
 * 各段水量按比例取整，余数补给最大的一段，保证合计等于粉量×粉水比。
 */
export function applyTemplate(template, { dose, ratio } = {}) {
  const finalDose = Number.isFinite(Number(dose)) && Number(dose) > 0 ? Number(dose) : template.dose;
  const finalRatio = Number.isFinite(Number(ratio)) && Number(ratio) > 0 ? Number(ratio) : template.ratio;
  const total = Math.round(finalDose * finalRatio);

  const volumes = template.pours.map((pour) => Math.round(total * pour.share));
  const diff = total - volumes.reduce((sum, v) => sum + v, 0);
  if (diff !== 0 && volumes.length > 0) {
    const largest = volumes.indexOf(Math.max(...volumes));
    volumes[largest] += diff;
  }

  return {
    name: template.name,
    color: '#C9D5B8',
    cupType: 'other',
    dose: String(finalDose),
    grindMode: 'c40',
    grind: String(template.grindC40),
    bypass: template.bypass
      ? {
          enabled: true,
          volume: String(template.bypass.volume),
          temperature: String(template.bypass.temperature),
        }
      : { enabled: false, volume: '5', temperature: '85' },
    pours: template.pours.map((pour, index) => ({
      name: pour.name,
      mode: 'add',
      water: String(volumes[index]),
      flowRate: String(pour.flowRate ?? 3.5),
      temperature: String(pour.temperature ?? template.temperature),
      pattern: String(pour.pattern ?? 2),
      pausing: String(pour.wait ?? 0),
      vibrateBefore: Boolean(pour.vibrateBefore),
      vibrateAfter: Boolean(pour.vibrateAfter),
    })),
  };
}
