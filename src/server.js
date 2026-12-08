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
