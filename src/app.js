import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';

import { config } from './config.js';
import { FileStore } from './store.js';
import { XbloomClient, XbloomError } from './xbloom/client.js';
import { COLORS, CUP_TYPES, FLOW_RATES, LIMITS, PATTERNS } from './xbloom/limits.js';
import { normalizePlan } from './xbloom/plan.js';
import { DEFAULT_PROVIDER, PROVIDERS, ZhipuError, ping } from './ai/zhipu.js';
import { parseFromImage, parseFromSearch, parseFromText } from './ai/parse.js';
import { TEMPLATES, applyTemplate } from './library.js';
import { openDatabase } from './forum/db.js';
import { HttpError } from './forum/errors.js';
import { RateLimiter } from './forum/rate-limit.js';
import { createMailer } from './forum/mailer.js';
import {
  clearSessionCookie,
  destroySession,
  getSessionUser,
  parseCookies,
  requestLoginCode,
  setSessionCookie,
  updateDisplayName,
  userView,
  verifyLoginCode,
} from './forum/auth.js';
import { METHODS, PROCESSES, REPORT_REASONS, ROAST_LEVELS, toPositiveInt } from './forum/validate.js';
import {
  addComment,
  createRecipe,
  deleteComment,
  deleteRecipe,
  getRecipe,
  listComments,
  listRecipes,
  updateRecipe,
} from './forum/recipes.js';
import { AUTO_HIDE_THRESHOLD, createReport, listReports, moderate, resolveReport } from './forum/moderation.js';
import { XbloomSessionCache, importToXbloom } from './forum/import.js';

const HOUR = 60 * 60 * 1000;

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

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

async function readJsonBody(req, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError('请求体过大', { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError('请求体不是合法 JSON', { status: 400 });
  }
}

/** 只接受 JPG / PNG 的 base64，智谱单图上限 5MB */
function decodeImage(data) {
  const cleaned = String(data ?? '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new HttpError('图片数据不合法', { status: 400 });
  }
  const buffer = Buffer.from(cleaned, 'base64');
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (!isJpeg && !isPng) throw new HttpError('只支持 JPG / PNG 图片', { status: 400 });
  if (buffer.length > 5 * 1024 * 1024) {
    throw new HttpError('图片超过 5MB，请先裁剪或压缩', { status: 413 });
  }
  return cleaned;
}

function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const names = [];
    const source = pattern.replace(/:([A-Za-z]+)/g, (_, name) => {
      names.push(name);
      return '([^/]+)';
    });
    routes.push({ method, regex: new RegExp(`^${source}$`), names, handler });
  };

  return {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    put: (pattern, handler) => add('PUT', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    match(method, pathname) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const found = route.regex.exec(pathname);
        if (!found) continue;
        const params = {};
        route.names.forEach((name, index) => {
          params[name] = decodeURIComponent(found[index + 1]);
        });
        return { handler: route.handler, params };
      }
      return null;
    },
  };
}

/**
 * Cookie 是 SameSite=Lax，本来就挡掉了大部分跨站提交；这里再核一下来源，
 * 防止老浏览器或者被绕过的场景。
 */
function assertSameOrigin(req) {
  const reject = () => new HttpError('跨站请求被拒绝', { status: 403 });
  if (req.headers['sec-fetch-site'] === 'cross-site') throw reject();
  const origin = req.headers.origin;
  if (!origin) return;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    throw reject();
  }
  if (host !== req.headers.host) throw reject();
}

function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress ?? null;
}

/**
 * 搭一个论坛服务。测试里可以换掉 dbPath / mailer / clientFactory / ai，
 * 不传就用真实配置。
 */
export async function createApp(options = {}) {
  const {
    dbPath = config.dbPath,
    publicDir = config.publicDir,
    store = new FileStore(config.dataDir),
    limiter = new RateLimiter(),
    sessions = new XbloomSessionCache(),
    adminEmails = config.adminEmails,
    cookie = { name: config.sessionCookie, secure: config.cookieSecure, ttlMs: config.sessionTtlMs },
    clientFactory = ({ region, clientSecret }) =>
      new XbloomClient({ baseUrl: config.apiBases[region] ?? config.apiBases.cn, clientSecret }),
    ai = { ping, parseFromText, parseFromImage, parseFromSearch },
  } = options;

  const db = await openDatabase(dbPath);
  const mailer =
    options.mailer ??
    (await createMailer({
      smtp: config.smtp,
      allowConsoleMail: config.allowConsoleMail,
      logFile: path.join(config.dataDir, 'dev-mailbox.log'),
    }));

  const router = createRouter();
  const subsets = new Map();

  const requireUser = (ctx) => {
    if (!ctx.user) throw new HttpError('请先登录', { status: 401, requiresLogin: true });
    return ctx.user;
  };
  const requireAdmin = (ctx) => {
    const user = requireUser(ctx);
    if (!user.isAdmin) throw new HttpError('只有管理员能操作', { status: 403 });
    return user;
  };
  const limit = (ctx, key, max, windowMs, message) => {
    const result = limiter.hit(key, max, windowMs);
    if (!result.ok) {
      throw new HttpError(message ?? `操作太频繁，${Math.ceil(result.retryAfter / 1000)} 秒后再试`, { status: 429 });
    }
  };
  const idParam = (ctx) => {
    const id = toPositiveInt(ctx.params.id);
    if (!id) throw new HttpError('没有这个内容', { status: 404 });
    return id;
  };

  /* ---------------- 模型设置（管理员） ---------------- */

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
      throw new HttpError('站长还没配置模型，自动转换暂时用不了；可以先用方案库或手动填表', { status: 503 });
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

  /* ---------------- 接口 ---------------- */

  router.get('/api/config', async (ctx) => {
    const settings = await store.getSettings();
    return {
      user: ctx.user,
      options: { CUP_TYPES, LIMITS, PATTERNS, COLORS, FLOW_RATES },
      filters: { methods: METHODS, roasts: ROAST_LEVELS, processes: PROCESSES, reasons: REPORT_REASONS },
      ai: { available: Boolean(settings.zhipuApiKey) },
      auth: { devEcho: mailer.echo },
      moderation: { autoHideThreshold: AUTO_HIDE_THRESHOLD },
      import: ctx.user ? sessions.describe(ctx.user.id) : { connected: false },
    };
  });

  router.post('/api/auth/code', async (ctx) => {
    const body = await ctx.body();
    const result = await requestLoginCode({ db, mailer, limiter, email: body.email, ip: ctx.ip });
    return { ok: true, email: result.email, devCode: result.devCode };
  });

  router.post('/api/auth/verify', async (ctx) => {
    const body = await ctx.body();
    const result = verifyLoginCode({
      db,
      limiter,
      email: body.email,
      code: body.code,
      displayName: body.displayName,
      adminEmails,
    });
    setSessionCookie(ctx.res, result.token, cookie);
    return { user: result.user, isNew: result.isNew };
  });

  router.post('/api/auth/logout', (ctx) => {
    destroySession(db, ctx.token);
    if (ctx.user) sessions.delete(ctx.user.id);
    clearSessionCookie(ctx.res, cookie);
    return { ok: true };
  });

  router.patch('/api/account', async (ctx) => {
    const user = requireUser(ctx);
    const body = await ctx.body();
    return { user: updateDisplayName(db, user.id, body.displayName) };
  });

  /* ---------------- 配方 ---------------- */

  router.get('/api/recipes', (ctx) => listRecipes(db, ctx.url.searchParams, ctx.user));

  router.post('/api/recipes', async (ctx) => {
    const user = requireUser(ctx);
    limit(ctx, `recipe:${user.id}`, 10, HOUR, '发布太频繁了，过一会儿再试');
    const body = await ctx.body();
    return createRecipe(db, user.id, body);
  });

  router.get('/api/recipes/:id', (ctx) => {
    const id = idParam(ctx);
    return { recipe: getRecipe(db, id, ctx.user), comments: listComments(db, id, ctx.user) };
  });

  router.put('/api/recipes/:id', async (ctx) => {
    const user = requireUser(ctx);
    limit(ctx, `recipe:${user.id}`, 30, HOUR, '改得太频繁了，过一会儿再试');
    const body = await ctx.body();
    return updateRecipe(db, idParam(ctx), user, body);
  });

  router.delete('/api/recipes/:id', (ctx) => {
    const user = requireUser(ctx);
    deleteRecipe(db, idParam(ctx), user);
    return { ok: true };
  });

  router.post('/api/recipes/:id/comments', async (ctx) => {
    const user = requireUser(ctx);
    limit(ctx, `comment:${user.id}`, 30, HOUR, '评论太频繁了，过一会儿再试');
    const body = await ctx.body();
    return { comment: addComment(db, idParam(ctx), user, body.body) };
  });

  router.delete('/api/comments/:id', (ctx) => {
    const user = requireUser(ctx);
    deleteComment(db, idParam(ctx), user);
    return { ok: true };
  });

  router.post('/api/reports', async (ctx) => {
    const user = requireUser(ctx);
    limit(ctx, `report:${user.id}`, 20, 24 * HOUR, '今天举报太多次了');
    const body = await ctx.body();
    return createReport(db, user.id, body);
  });

  /* ---------------- 导入到 xbloom ---------------- */

  router.get('/api/import/session', (ctx) => sessions.describe(requireUser(ctx).id));

  router.post('/api/import/disconnect', (ctx) => {
    sessions.delete(requireUser(ctx).id);
    return { ok: true };
  });

  router.post('/api/import', async (ctx) => {
    const user = requireUser(ctx);
    limit(ctx, `import:${user.id}`, 20, HOUR, '导入太频繁了，过一会儿再试');
    if (ctx.ip) limit(ctx, `import-ip:${ctx.ip}`, 30, HOUR, '导入太频繁了，过一会儿再试');

    const body = await ctx.body();
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return importToXbloom({
      db,
      user: { ...userView(row), xbloomClientSecret: row.xbloom_client_secret },
      input: body,
      clientFactory,
      sessions,
      subsets,
    });
  });

  /* ---------------- 审核 ---------------- */

  router.get('/api/admin/reports', (ctx) => {
    requireAdmin(ctx);
    const status = ctx.url.searchParams.get('status') === 'closed' ? 'closed' : 'open';
    return { reports: listReports(db, status) };
  });

  router.post('/api/admin/reports/:id/resolve', async (ctx) => {
    const admin = requireAdmin(ctx);
    const body = await ctx.body();
    return resolveReport(db, idParam(ctx), admin, body.action);
  });

  router.post('/api/admin/moderate', async (ctx) => {
    const admin = requireAdmin(ctx);
    const body = await ctx.body();
    return moderate(db, admin, body);
  });

  /* ---------------- 模型设置 ---------------- */

  router.get('/api/settings', (ctx) => {
    requireAdmin(ctx);
    return settingsView();
  });

  router.post('/api/settings', async (ctx) => {
    requireAdmin(ctx);
    const body = await ctx.body();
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
    return settingsView();
  });

  /** 真发一次请求验证 Key + 端点 + 模型；三种接入方式都试一遍，把原始报错带回来 */
  router.post('/api/settings/test', async (ctx) => {
    requireAdmin(ctx);
    const settings = await requireAi();
    const body = await ctx.body();
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : settings.visionModel;

    const probes = [];
    for (const [key, item] of Object.entries(PROVIDERS)) {
      const isCurrent = key === settings.provider;
      const probeModel = isCurrent ? model : item.models.parse;
      try {
        const result = await ai.ping({ apiKey: settings.apiKey, baseUrl: item.baseUrl, model: probeModel });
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

    const current = probes.find((probe) => probe.key === settings.provider);
    return {
      ok: Boolean(current?.ok),
      provider: settings.provider,
      baseUrl: settings.baseUrl,
      model,
      error: current?.ok ? null : current?.error,
      probes,
    };
  });

  /* ---------------- 方案库 / 自动转换 / 预览 ---------------- */

  router.get('/api/library', () => ({ templates: TEMPLATES }));

  router.post('/api/library/apply', async (ctx) => {
    const body = await ctx.body();
    const template = TEMPLATES.find((item) => item.id === body.id);
    if (!template) throw new HttpError('没有这个内置方案', { status: 404 });
    return { plan: applyTemplate(template, { dose: body.dose, ratio: body.ratio }) };
  });

  const limitAi = (ctx, user) =>
    limit(ctx, `ai:${user.id}`, 30, HOUR, '自动转换用得太多了，过一会儿再试');

  router.post('/api/parse/text', async (ctx) => {
    const user = requireUser(ctx);
    limitAi(ctx, user);
    const settings = await requireAi();
    const body = await ctx.body();
    const text = String(body.text ?? '').trim();
    if (!text) throw new HttpError('请先粘贴冲煮方案文字', { status: 400 });
    if (text.length > 8000) throw new HttpError('文字太长，只贴冲煮参数那部分就行', { status: 400 });
    return ai.parseFromText({ apiKey: settings.apiKey, baseUrl: settings.baseUrl, model: settings.visionModel, text });
  });

  router.post('/api/parse/image', async (ctx) => {
    const user = requireUser(ctx);
    limitAi(ctx, user);
    const settings = await requireAi();
    const body = await ctx.body(8 * 1024 * 1024);
    const imageBase64 = decodeImage(body.image);
    const hint = String(body.hint ?? '').trim().slice(0, 200);
    return ai.parseFromImage({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.visionModel,
      imageBase64,
      hint,
    });
  });

  router.post('/api/parse/search', async (ctx) => {
    const user = requireUser(ctx);
    limitAi(ctx, user);
    const settings = await requireAi();
    const body = await ctx.body();
    const query = String(body.query ?? '').trim();
    if (!query) throw new HttpError('请输入要搜的豆子或冲煮方法', { status: 400 });
    if (query.length > 100) throw new HttpError('搜索词太长', { status: 400 });
    return ai.parseFromSearch({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.searchModel,
      query,
      searchMcpUrl: settings.searchMcp,
    });
  });

  router.post('/api/preview', async (ctx) => {
    const body = await ctx.body();
    const normalized = normalizePlan(body.plan);
    return { errors: normalized.errors, warnings: normalized.warnings, preview: normalized.preview };
  });

  router.get('/api/qr', async (ctx) => {
    const text = ctx.url.searchParams.get('text') ?? '';
    if (!text || text.length > 1024) throw new HttpError('缺少要生成二维码的内容', { status: 400 });
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 220 });
    ctx.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    ctx.res.end(svg);
  });

  /* ---------------- 请求入口 ---------------- */

  async function handleApi(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') assertSameOrigin(req);

    const match = router.match(req.method, url.pathname);
    if (!match) throw new HttpError('接口不存在', { status: 404 });

    const token = parseCookies(req.headers.cookie)[cookie.name] ?? null;
    const ctx = {
      req,
      res,
      url,
      params: match.params,
      token,
      user: getSessionUser(db, token),
      ip: clientIp(req),
      body: (maxBytes) => readJsonBody(req, maxBytes),
    };

    const result = await match.handler(ctx);
    // 返回 undefined 表示 handler 已经自己写过响应（比如二维码 SVG）
    if (result !== undefined) sendJson(res, 200, result);
  }

  async function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed');

    let requested;
    try {
      requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }

    const filePath = path.join(publicDir, requested);
    if (!filePath.startsWith(publicDir + path.sep)) return sendText(res, 403, 'Forbidden');

    const headers = (type) => ({
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });

    try {
      const data = await fs.readFile(filePath);
      res.writeHead(200, { ...headers(MIME[path.extname(filePath)] ?? 'application/octet-stream'), 'Content-Length': data.length });
      return res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      // 没有扩展名的路径（/recipes/12、/login…）交给前端路由
      if (path.extname(requested)) return sendText(res, 404, 'Not found');
      const html = await fs.readFile(path.join(publicDir, 'index.html'));
      res.writeHead(200, { ...headers(MIME['.html']), 'Content-Length': html.length });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        await handleStatic(req, res, url);
      }
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error instanceof HttpError) {
        return sendJson(res, error.status, { error: error.message, ...error.extra });
      }
      if (error instanceof XbloomError) {
        return sendJson(res, error.status, {
          error: error.message,
          requiresXbloomLogin: error.requiresLogin,
        });
      }
      if (error instanceof ZhipuError) {
        return sendJson(res, error.status, { error: error.message, detail: error.detail });
      }
      console.error('[server]', error);
      return sendJson(res, 500, { error: '服务端内部错误' });
    }
  };

  return {
    handler,
    db,
    limiter,
    sessions,
    close() {
      db.close();
    },
  };
}
