import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';

import { config } from './config.js';
import { FileStore } from './store.js';
import { XbloomClient, XbloomError } from './xbloom/client.js';
import { COLORS, CUP_TYPES, FLOW_RATES, LIMITS, PATTERNS } from './xbloom/limits.js';
import { normalizePlan, toCreateForm } from './xbloom/plan.js';
import { DEFAULT_PROVIDER, PROVIDERS, ZhipuError, ping } from './ai/zhipu.js';
import { parseFromImage, parseFromSearch, parseFromText } from './ai/parse.js';
import { TEMPLATES, applyTemplate } from './library.js';

const store = new FileStore(config.dataDir);
const client = new XbloomClient({ baseUrl: config.apiBase, clientSecret: await store.getClientSecret() });

/** 默认分组缓存 10 分钟，避免每次建配方都多打一次接口 */
const subsetCache = new Map();
const SUBSET_TTL_MS = 10 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new XbloomError('请求体过大', { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new XbloomError('请求体不是合法 JSON', { status: 400 });
  }
}

async function sessionView() {
  const session = await store.getSession();
  if (!session) return { loggedIn: false };
  return {
    loggedIn: true,
    email: session.email,
    showName: session.showName,
    memberId: session.memberId,
  };
}

async function requireSession() {
  const session = await store.getSession();
  if (!session) throw new XbloomError('请先登录 xbloom 账号', { status: 401, requiresLogin: true });
  return session;
}

async function pickDefaultSubsetId(session) {
  const cached = subsetCache.get(session.memberId);
  if (cached && Date.now() - cached.at < SUBSET_TTL_MS) return cached.subsetId;

  const subsets = await client.listSubsets(session);
  // theType: 1 系统 / 2 默认 / 3 自建
  const preferred =
    subsets.find((s) => s.theType === 2) ?? subsets.find((s) => s.theType === 3) ?? subsets[0] ?? null;
  const subsetId = preferred?.tableId ?? null;
  subsetCache.set(session.memberId, { subsetId, at: Date.now() });
  return subsetId;
}

/* ---------------- 模型设置 ---------------- */

async function aiSettings() {
  const settings = await store.getSettings();
  const providerKey = PROVIDERS[settings.provider] ? settings.provider : DEFAULT_PROVIDER;
  const provider = PROVIDERS[providerKey];
  return {
    apiKey: settings.zhipuApiKey ?? '',
    provider: providerKey,
    baseUrl: provider.baseUrl,
    searchMcp: provider.searchMcp ?? null,
    visionModel: settings.visionModel || provider.models.parse,
    searchModel: settings.searchModel || provider.models.search,
  };
}

async function requireAi() {
  const settings = await aiSettings();
  if (!settings.apiKey) {
    throw new XbloomError('还没填智谱 API Key，先在「模型设置」里填上', { status: 400 });
  }
  return settings;
}

/** 给页面的设置视图：永远不把完整 Key 回给浏览器 */
async function settingsView() {
  const { apiKey, provider, visionModel, searchModel } = await aiSettings();
  return {
    hasKey: Boolean(apiKey),
    keyHint: apiKey ? `••••${apiKey.slice(-4)}` : '',
    provider,
    visionModel,
    searchModel,
    providers: Object.entries(PROVIDERS).map(([key, item]) => ({
      key,
      label: item.label,
      baseUrl: item.baseUrl,
      models: item.models,
    })),
  };
}

/** 只接受 JPG / PNG 的 base64，智谱单图上限 5MB */
function decodeImage(data) {
  const cleaned = String(data ?? '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new XbloomError('图片数据不合法', { status: 400 });
  }
  const buffer = Buffer.from(cleaned, 'base64');
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (!isJpeg && !isPng) throw new XbloomError('只支持 JPG / PNG 图片', { status: 400 });
  if (buffer.length > 5 * 1024 * 1024) {
    throw new XbloomError('图片超过 5MB，请先裁剪或压缩', { status: 413 });
  }
  return cleaned;
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, {
      session: await sessionView(),
      shareBase: config.shareBase,
      options: { CUP_TYPES, LIMITS, PATTERNS, COLORS, FLOW_RATES },
    });
  }

  if (req.method === 'POST' && pathname === '/api/login') {
    const body = await readJsonBody(req);
    const email = String(body.email ?? '').trim();
    const password = String(body.password ?? '');
    if (!email || !password) throw new XbloomError('请填写邮箱和密码', { status: 400 });

    const session = await client.login(email, password);
    await store.saveSession(session);
    return sendJson(res, 200, { session: await sessionView() });
  }

  if (req.method === 'POST' && pathname === '/api/logout') {
    await store.clearSession();
    return sendJson(res, 200, { session: await sessionView() });
  }

  if (req.method === 'GET' && pathname === '/api/settings') {
    return sendJson(res, 200, await settingsView());
  }

  if (req.method === 'POST' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const settings = await store.getSettings();
    if (typeof body.provider === 'string' && PROVIDERS[body.provider] && body.provider !== settings.provider) {
      settings.provider = body.provider;
      // 换接入方式后旧模型名多半不存在，清掉让页面填推荐值
      delete settings.visionModel;
      delete settings.searchModel;
    }
    for (const field of ['zhipuApiKey', 'visionModel', 'searchModel']) {
      if (typeof body[field] !== 'string') continue;
      const value = body[field].trim();
      if (value) settings[field] = value;
      else delete settings[field];
    }
    await store.saveSettings(settings);
    return sendJson(res, 200, await settingsView());
  }

  /** 真发一次请求验证 Key + 端点 + 模型；三种接入方式都试一遍，把原始报错带回来 */
  if (req.method === 'POST' && pathname === '/api/settings/test') {
    const ai = await requireAi();
    const body = await readJsonBody(req);
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : ai.visionModel;

    const probes = [];
    for (const [key, item] of Object.entries(PROVIDERS)) {
      const isCurrent = key === ai.provider;
      const probeModel = isCurrent ? model : item.models.parse;
      try {
        const result = await ping({ apiKey: ai.apiKey, baseUrl: item.baseUrl, model: probeModel });
        probes.push({
          key,
          label: item.label,
          baseUrl: item.baseUrl,
          model: result.model ?? probeModel,
          ok: true,
          reply: String(result.content).trim().slice(0, 40),
        });
      } catch (error) {
        probes.push({
          key,
          label: item.label,
          baseUrl: item.baseUrl,
          model: probeModel,
          ok: false,
          error: error.message,
          detail: error.detail ?? null,
        });
      }
    }

    const current = probes.find((probe) => probe.key === ai.provider);
    return sendJson(res, 200, {
      ok: Boolean(current?.ok),
      provider: ai.provider,
      baseUrl: ai.baseUrl,
      model,
      error: current?.ok ? null : current?.error,
      probes,
    });
  }

  if (req.method === 'GET' && pathname === '/api/library') {
    return sendJson(res, 200, { templates: TEMPLATES });
  }

  if (req.method === 'POST' && pathname === '/api/library/apply') {
    const body = await readJsonBody(req);
    const template = TEMPLATES.find((item) => item.id === body.id);
    if (!template) throw new XbloomError('没有这个内置方案', { status: 404 });
    return sendJson(res, 200, { plan: applyTemplate(template, { dose: body.dose, ratio: body.ratio }) });
  }

  if (req.method === 'POST' && pathname === '/api/parse/text') {
    const ai = await requireAi();
    const body = await readJsonBody(req);
    const text = String(body.text ?? '').trim();
    if (!text) throw new XbloomError('请先粘贴冲煮方案文字', { status: 400 });
    if (text.length > 8000) throw new XbloomError('文字太长，只贴冲煮参数那部分就行', { status: 400 });
    return sendJson(
      res,
      200,
      await parseFromText({ apiKey: ai.apiKey, baseUrl: ai.baseUrl, model: ai.visionModel, text }),
    );
  }

  if (req.method === 'POST' && pathname === '/api/parse/image') {
    const ai = await requireAi();
    const body = await readJsonBody(req, 8 * 1024 * 1024);
    const imageBase64 = decodeImage(body.image);
    const hint = String(body.hint ?? '').trim().slice(0, 200);
    return sendJson(
      res,
      200,
      await parseFromImage({ apiKey: ai.apiKey, baseUrl: ai.baseUrl, model: ai.visionModel, imageBase64, hint }),
    );
  }

  if (req.method === 'POST' && pathname === '/api/parse/search') {
    const ai = await requireAi();
    const body = await readJsonBody(req);
    const query = String(body.query ?? '').trim();
    if (!query) throw new XbloomError('请输入要搜的豆子或冲煮方法', { status: 400 });
    if (query.length > 100) throw new XbloomError('搜索词太长', { status: 400 });
    return sendJson(
      res,
      200,
      await parseFromSearch({
        apiKey: ai.apiKey,
        baseUrl: ai.baseUrl,
        model: ai.searchModel,
        query,
        searchMcpUrl: ai.searchMcp,
      }),
    );
  }

  if (req.method === 'POST' && pathname === '/api/preview') {
    const body = await readJsonBody(req);
    const normalized = normalizePlan(body.plan);
    return sendJson(res, 200, {
      errors: normalized.errors,
      warnings: normalized.warnings,
      preview: normalized.preview,
    });
  }

  if (req.method === 'POST' && pathname === '/api/create') {
    const session = await requireSession();
    const body = await readJsonBody(req);
    const normalized = normalizePlan(body.plan);
    if (normalized.errors.length > 0) {
      return sendJson(res, 400, { error: normalized.errors[0], errors: normalized.errors, warnings: normalized.warnings });
    }

    const warnings = [...normalized.warnings];
    let subsetId = null;
    try {
      subsetId = await pickDefaultSubsetId(session);
    } catch (error) {
      warnings.push(`没拿到配方分组（${error.message}），已尝试用默认分组创建`);
    }

    const tableId = await client.addRecipe(session, toCreateForm(normalized, { subsetId }));
    const detail = await client.getRecipe(tableId, session);
    if (!detail.shareLink) {
      warnings.push('配方已创建，但服务端暂时没返回分享链接；可以在 App 里打开这个配方点「分享」生成');
    }

    return sendJson(res, 200, {
      tableId,
      shareLink: detail.shareLink,
      preview: normalized.preview,
      warnings,
    });
  }

  if (req.method === 'GET' && pathname === '/api/qr') {
    const text = url.searchParams.get('text') ?? '';
    if (!text || text.length > 1024) throw new XbloomError('缺少要生成二维码的内容', { status: 400 });
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 220 });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    return res.end(svg);
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

async function handleStatic(req, res, url) {
  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const filePath = path.join(config.publicDir, requested);
  if (!filePath.startsWith(config.publicDir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

/** 只打印家用/办公网段的地址，过滤掉 VPN 虚拟网卡（198.18.x 等） */
function isLanAddress(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await handleStatic(req, res, url);
    }
  } catch (error) {
    if (error instanceof XbloomError) {
      return sendJson(res, error.status, {
        error: error.message,
        requiresLogin: error.requiresLogin,
      });
    }
    if (error instanceof ZhipuError) {
      return sendJson(res, error.status, { error: error.message, detail: error.detail });
    }
    console.error('[server]', error);
    return sendJson(res, 500, { error: '服务端内部错误' });
  }
});

server.listen(config.port, config.host, () => {
  console.log('\nxbloom 配方工坊已启动');
  console.log(`  本机:      http://localhost:${config.port}`);
  if (config.host === '0.0.0.0' || config.host === '::') {
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family !== 'IPv4' || net.internal) continue;
        if (!isLanAddress(net.address)) continue;
        console.log(`  局域网:    http://${net.address}:${config.port}   ← 手机连同一 WiFi 后打开（${name}）`);
      }
    }
    console.log('\n  注意：服务监听在局域网可访问的地址上，登录信息以明文经过 WiFi，请只在可信网络使用。');
  }
  console.log(`  数据目录:  ${config.dataDir}\n`);
});
