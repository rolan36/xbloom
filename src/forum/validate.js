/** 论坛里用到的枚举和文本清洗。前端通过 /api/config 拿到同一份枚举。 */

export const METHODS = ['一刀流', '三刀流', '四六法', 'V60 经典', '冰手冲', '搅拌法', '其他'];
export const ROAST_LEVELS = ['浅烘', '中浅烘', '中烘', '中深烘', '深烘', '不适用'];
export const PROCESSES = ['水洗', '日晒', '蜜处理', '厌氧', '酒桶发酵', '湿刨', '其他'];
export const REPORT_REASONS = ['灌水 / 广告', '参数明显不对', '冒用他人方案', '侵权 / 不当内容', '其他'];

/**
 * 去掉控制字符、规整空白并截断。
 * multiline = true 时保留换行（冲煮笔记），否则压成一行（标题、豆子名等）。
 */
export function cleanText(value, max, { multiline = false } = {}) {
  let text = String(value ?? '').replace(/\r\n?/g, '\n');
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = multiline ? text.replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n') : text.replace(/\s+/g, ' ');
  return text.trim().slice(0, max);
}

/** 枚举值不在列表里就当没填，不报错 */
export function pickEnum(value, list) {
  const text = cleanText(value, 40);
  return list.includes(text) ? text : '';
}

/** 标签：数组或逗号 / 空格分隔的字符串，最多 5 个，每个不超过 12 字 */
export function cleanTags(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,，\s]+/);
  const tags = [];
  for (const item of list) {
    const tag = cleanText(item, 12);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length === 5) break;
  }
  return tags;
}

/** 只认 xbloom 官方分享页的链接，免得有人挂钓鱼链接 */
export function isXbloomShareLink(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return (
    host === 'xbloom.com' ||
    host.endsWith('.xbloom.com') ||
    host === 'xbloomcoffee.cn' ||
    host.endsWith('.xbloomcoffee.cn')
  );
}

export function toPositiveInt(value, fallback = null) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
