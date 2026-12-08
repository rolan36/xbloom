/**
 * 智谱 GLM 客户端（OpenAI 兼容的 chat/completions）。
 *
 * 三种接入方式，端点和可用模型都不一样：
 * - GLM Coding Plan（国内 / 海外）：端点带 /coding/，模型只有 GLM-5.4 / 5.3 / 5.3-Flash
 * - 标准 API：按量计费，有免费的 glm-4.6v-flash 等模型
 *
 * 注意：Coding Plan 的额度官方只允许在指定编程工具里用，自建应用调用可能不消耗套餐额度。
 */

import crypto from 'node:crypto';

export const PROVIDERS = {
  coding: {
    label: 'GLM Coding Plan（国内）',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    // Coding Plan 的联网搜索是远程 MCP，不走 chat 的 web_search 工具
    searchMcp: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
    models: { parse: 'glm-5.3-flash', search: 'glm-5.3-flash' },
  },
  'coding-zai': {
    label: 'GLM Coding Plan（海外 z.ai）',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    searchMcp: 'https://api.z.ai/api/mcp/web_search_prime/mcp',
    models: { parse: 'glm-5.3-flash', search: 'glm-5.3-flash' },
  },
  standard: {
    label: '标准 API（按量计费）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    searchMcp: null,
    models: { parse: 'glm-4.6v-flash', search: 'glm-4.6' },
  },
};

export const DEFAULT_PROVIDER = 'coding';

export class ZhipuError extends Error {
  constructor(message, { status = 502, detail = null } = {}) {
    super(message);
    this.name = 'ZhipuError';
    this.status = status;
    this.detail = detail;
  }
}

/** 端点不接受 web_search 工具时抛这个，调用方可以退回「不联网」 */
export class SearchUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SearchUnsupportedError';
  }
}

/** 智谱返回的 content 可能是字符串，也可能是 [{type:'text',text}] */
function readContent(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  }
  return '';
}

async function callOnce(url, token, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  return { status: response.status, ok: response.ok, text: await response.text() };
}

/**
 * 智谱的 API Key 是 id.secret 两段式。有些端点只认用它签出来的 JWT，
 * 所以直接用 Key 被 401 拒绝时，再试一次 JWT。
 */
export function buildJwt(apiKey, expSeconds = 3600) {
  const [id, secret] = apiKey.split('.');
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Date.now();
  const header = encode({ alg: 'HS256', sign_type: 'SIGN' });
  const payload = encode({ api_key: id, exp: now + expSeconds * 1000, timestamp: now });
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function request(baseUrl, apiKey, body) {
  const url = `${baseUrl}/chat/completions`;
  let result;
  try {
    result = await callOnce(url, apiKey, body);
    if (result.status === 401 && apiKey.includes('.')) {
      result = await callOnce(url, buildJwt(apiKey), body);
    } else if (result.status === 400 && body.thinking) {
      // 老模型不认 thinking 参数，去掉再试
      const { thinking, ...rest } = body;
      result = await callOnce(url, apiKey, rest);
    }
  } catch (error) {
    throw new ZhipuError(`连不上智谱服务（${error.message}）`, { status: 504 });
  }

  let payload;
  try {
    payload = JSON.parse(result.text);
  } catch {
    if (!result.ok) {
      throw new ZhipuError(`智谱返回了无法解析的响应（HTTP ${result.status}）`, { status: 502, detail: result.text.slice(0, 200) });
    }
    throw new ZhipuError('智谱返回了无法解析的响应', { status: 502, detail: result.text.slice(0, 200) });
  }

  if (!result.ok) {
    const upstream = payload?.error?.message || payload?.message || `HTTP ${result.status}`;
    if (result.status === 401) {
      const hint = apiKey.includes('.')
        ? ''
        : '。另外这个 Key 中间没有点号，智谱的 API Key 是 id.secret 两段式，可能没复制全';
      throw new ZhipuError(`智谱拒绝了这次请求（HTTP 401：${upstream}）${hint}`, { status: 401, detail: upstream });
    }
    if (result.status === 404 || /model.*not.*(found|exist)|模型不存在/i.test(upstream)) {
      throw new ZhipuError(`当前接入方式下没有这个模型：${body.model}（${upstream}）`, { status: 400, detail: upstream });
    }
    throw new ZhipuError(`智谱返回错误（HTTP ${result.status}：${upstream}）`, {
      status: result.status >= 500 ? 502 : 400,
      detail: upstream,
    });
  }

  const choice = payload?.choices?.[0];
  return {
    content: readContent(choice?.message),
    reasoning: choice?.message?.reasoning_content ?? '',
    finishReason: choice?.finish_reason ?? null,
    webSearch: Array.isArray(payload?.web_search) ? payload.web_search : [],
    usage: payload?.usage ?? null,
    model: payload?.model ?? body.model,
  };
}

/** GLM-4.5 及以上支持 thinking 参数；更老的模型传了可能报错 */
const supportsThinking = (model) => /^glm-(4\.[5-9]|5)/.test(model);

function buildBody({ model, system, content, temperature, maxTokens }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content });

  const body = { model, messages, temperature, stream: false, max_tokens: maxTokens };
  // 这些模型默认会「思考」。我们要的是结构化 JSON，思考会把输出额度吃光、JSON 被截断，所以关掉。
  if (supportsThinking(model)) body.thinking = { type: 'disabled' };
  return body;
}

/**
 * 纯文本或多模态对话。
 * @param {{ apiKey: string, baseUrl: string, model: string, system?: string, content: string | Array, temperature?: number, maxTokens?: number }} options
 */
export function chat({ apiKey, baseUrl, model, system, content, temperature = 0.2, maxTokens = 4096 }) {
  return request(baseUrl, apiKey, buildBody({ model, system, content, temperature, maxTokens }));
}

/**
 * 带联网搜索的对话。智谱的 web_search 工具会自己检索并把结果喂给模型，
 * 响应里的 web_search 数组是引用来源。端点不支持这个工具时抛 SearchUnsupportedError。
 */
export async function chatWithSearch({ apiKey, baseUrl, model, system, content, count = 8 }) {
  const base = buildBody({ model, system, content, temperature: 0.2, maxTokens: 4096 });
  const webSearch = { search_engine: 'search_std', search_result: true, count };
  const unsupported = (error) =>
    error instanceof ZhipuError && [400, 403, 404].includes(error.status)
      ? new SearchUnsupportedError(error.message)
      : error;

  try {
    return await request(baseUrl, apiKey, {
      ...base,
      tools: [{ type: 'web_search', web_search: { ...webSearch, content_size: 'high' } }],
    });
  } catch (error) {
    // 个别模型/版本不接受 content_size，去掉再试一次
    if (!(error instanceof ZhipuError) || error.status !== 400) throw unsupported(error);
    try {
      return await request(baseUrl, apiKey, { ...base, tools: [{ type: 'web_search', web_search: webSearch }] });
    } catch (second) {
      throw unsupported(second);
    }
  }
}

/** 设置页的「测试连接」：发一句最短的请求，确认 Key + 端点 + 模型这套组合能通 */
export function ping({ apiKey, baseUrl, model }) {
  return chat({ apiKey, baseUrl, model, content: '回复 OK 两个字符即可', temperature: 0, maxTokens: 64 });
}

/** 图片内容块：智谱文档里 image_url.url 直接传 base64（不带 data: 前缀） */
export function imagePart(base64) {
  return { type: 'image_url', image_url: { url: base64 } };
}

export function textPart(text) {
  return { type: 'text', text };
}
