import http from 'node:http';

import { createApp } from '../src/app.js';

/** 验证码不真发，留在内存里；echo = true 让接口把验证码一起回给调用方 */
export class FakeMailer {
  echo = true;
  codes = [];

  async sendCode({ email, code }) {
    this.codes.push({ email, code });
  }

  lastCode(email) {
    return this.codes.filter((item) => item.email === email).at(-1)?.code;
  }
}

export class MemoryStore {
  settings = {};

  async getSettings() {
    return this.settings;
  }

  async saveSettings(settings) {
    this.settings = settings;
  }
}

/** 需要批量造数据的测试用：不限流 */
export const noLimit = {
  hit: () => ({ ok: true, retryAfter: 0 }),
  reset() {},
};

/** 假 xbloom：记录每次调用，密码只在 login 的参数里出现 */
export function fakeXbloom() {
  const calls = [];
  return {
    calls,
    factory: ({ region, clientSecret }) => ({
      async login(email, password) {
        calls.push({ op: 'login', email, password, region, clientSecret });
        if (password !== 'correct-horse') {
          const { XbloomError } = await import('../src/xbloom/client.js');
          throw new XbloomError('邮箱或密码不对', { status: 401, requiresLogin: true });
        }
        return { token: `token-${email}`, memberId: 42, email, showName: '测试用户' };
      },
      async listSubsets() {
        return [{ tableId: 7, theType: 2 }];
      },
      async addRecipe(session, form) {
        calls.push({ op: 'addRecipe', form });
        return 1234;
      },
      async getRecipe() {
        return { shareLink: 'https://share-h5.xbloomcoffee.cn/?id=abc' };
      },
    }),
  };
}

function createClient(base) {
  let cookie = null;

  async function request(method, path, body, extraHeaders = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await response.json().catch(() => null);
    return { status: response.status, data, cookie };
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body, headers) => request('POST', path, body, headers),
    put: (path, body) => request('PUT', path, body),
    patch: (path, body) => request('PATCH', path, body),
    del: (path) => request('DELETE', path),
    async loginAs(email, displayName) {
      const requested = await request('POST', '/api/auth/code', { email });
      if (requested.status !== 200) throw new Error(`发验证码失败：${JSON.stringify(requested.data)}`);
      return request('POST', '/api/auth/verify', { email, code: requested.data.devCode, displayName });
    },
  };
}

/** 起一个用内存数据库的论坛服务，返回带 Cookie 的测试客户端 */
export async function startTestApp(options = {}) {
  const mailer = options.mailer ?? new FakeMailer();
  const app = await createApp({
    dbPath: ':memory:',
    mailer,
    store: new MemoryStore(),
    adminEmails: [],
    cookie: { name: 'test_sid', secure: false, ttlMs: 60 * 60 * 1000 },
    ...options,
  });

  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    app,
    db: app.db,
    limiter: app.limiter,
    mailer,
    base,
    ...createClient(base),
    /** 另开一个不带 Cookie 的客户端，模拟另一个用户 */
    newClient: () => createClient(base),
    async close() {
      await new Promise((resolve) => server.close(resolve));
      app.close();
    },
  };
}

export function samplePlan(overrides = {}) {
  return {
    name: '埃塞水洗 · 三段式',
    color: '#C9D5B8',
    cupType: 'other',
    dose: '15',
    grindMode: 'c40',
    grind: '20',
    bypass: { enabled: false, volume: '5', temperature: '85' },
    pours: [
      { name: 'Bloom', mode: 'add', water: '30', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '30' },
      { name: 'Pour 2', mode: 'to', water: '150', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '10' },
      { name: 'Pour 3', mode: 'to', water: '225', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '0' },
    ],
    ...overrides,
  };
}

export function sampleRecipe(overrides = {}) {
  return {
    plan: samplePlan(),
    bean: { name: '耶加雪菲', roaster: '某烘焙商', origin: '埃塞俄比亚', process: '水洗', roast: '浅烘' },
    method: '三刀流',
    tags: ['浅烘', '高温'],
    notes: '闷蒸 30 秒，第二段慢一点。',
    ...overrides,
  };
}
