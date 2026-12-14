import { HttpError } from './errors.js';
import { normalizePlan, sanitizePlan, toCreateForm } from '../xbloom/plan.js';
import { cleanText } from './validate.js';

/** xbloom 登录令牌只在内存里放这么久，过期或退出登录就清掉 */
const SESSION_TTL_MS = 30 * 60 * 1000;
const SUBSET_TTL_MS = 10 * 60 * 1000;

export class XbloomSessionCache {
  constructor(ttlMs = SESSION_TTL_MS) {
    this.ttlMs = ttlMs;
    this.items = new Map();
  }

  get(userId) {
    const item = this.items.get(userId);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) {
      this.items.delete(userId);
      return null;
    }
    return item;
  }

  set(userId, item) {
    this.items.set(userId, { ...item, expiresAt: Date.now() + this.ttlMs });
  }

  delete(userId) {
    this.items.delete(userId);
  }

  describe(userId) {
    const item = this.get(userId);
    if (!item) return { connected: false };
    return {
      connected: true,
      email: item.session.email,
      showName: item.session.showName,
      region: item.region,
      expiresInSeconds: Math.round((item.expiresAt - Date.now()) / 1000),
    };
  }
}

/** 默认分组缓存 10 分钟，避免每次建配方都多打一次接口 */
async function pickDefaultSubsetId(client, session, region, subsets) {
  const key = `${region}:${session.memberId}`;
  const cached = subsets.get(key);
  if (cached && Date.now() - cached.at < SUBSET_TTL_MS) return cached.subsetId;

  const list = await client.listSubsets(session);
  // theType: 1 系统 / 2 默认 / 3 自建
  const preferred = list.find((s) => s.theType === 2) ?? list.find((s) => s.theType === 3) ?? list[0] ?? null;
  const subsetId = preferred?.tableId ?? null;
  subsets.set(key, { subsetId, at: Date.now() });
  return subsetId;
}

/**
 * 把一份方案（论坛里的配方，或还没发布的表单）建到用户的 xbloom 账号里。
 *
 * 密码只在这一次调用里出现：验证通过后只把 xbloom 返回的令牌放进内存缓存，
 * 不写数据库、不写文件。
 */
export async function importToXbloom({ db, user, input, clientFactory, sessions, subsets }) {
  let recipe = null;
  let planInput = input?.plan;

  if (input?.recipeId !== undefined && input?.recipeId !== null && input?.recipeId !== '') {
    recipe = db.prepare('SELECT * FROM recipes WHERE id = ?').get(Number(input.recipeId));
    if (!recipe || (recipe.status !== 'published' && recipe.author_id !== user.id && !user.isAdmin)) {
      throw new HttpError('没有这个配方', { status: 404 });
    }
    planInput = JSON.parse(recipe.plan_json);
  }

  const plan = sanitizePlan(planInput);
  const normalized = normalizePlan(plan);
  if (normalized.errors.length > 0) {
    throw new HttpError(normalized.errors[0], { status: 400, errors: normalized.errors });
  }

  const region = input?.region === 'global' ? 'global' : 'cn';
  const email = cleanText(input?.email, 120).toLowerCase();
  const password = String(input?.password ?? '');

  let connection = sessions.get(user.id);
  if (email && password) {
    const client = clientFactory({ region, clientSecret: user.xbloomClientSecret });
    const session = await client.login(email, password);
    connection = { session, region };
    sessions.set(user.id, connection);
    if (user.xbloomRegion !== region) {
      db.prepare('UPDATE users SET xbloom_region = ? WHERE id = ?').run(region, user.id);
    }
  } else if (!connection) {
    throw new HttpError('请填写 xbloom 账号的邮箱和密码', { status: 401, requiresXbloomLogin: true });
  }

  const client = clientFactory({ region: connection.region, clientSecret: user.xbloomClientSecret });
  const warnings = [...normalized.warnings];

  let subsetId = null;
  try {
    subsetId = await pickDefaultSubsetId(client, connection.session, connection.region, subsets);
  } catch (error) {
    warnings.push(`没拿到配方分组（${error.message}），已尝试用默认分组创建`);
  }

  let tableId;
  let detail;
  try {
    tableId = await client.addRecipe(connection.session, toCreateForm(normalized, { subsetId }));
    detail = await client.getRecipe(tableId, connection.session);
  } catch (error) {
    if (error?.requiresLogin) sessions.delete(user.id);
    throw error;
  }
  if (!detail.shareLink) {
    warnings.push('配方已创建，但服务端暂时没返回分享链接；可以在 App 里打开这个配方点「分享」生成');
  }

  if (recipe) {
    db.prepare('UPDATE recipes SET import_count = import_count + 1 WHERE id = ?').run(recipe.id);
    // 作者自己导入时顺手把官方分享链接挂到帖子上，别人点进来就能直接扫码
    if (detail.shareLink && !recipe.share_link && recipe.author_id === user.id) {
      db.prepare('UPDATE recipes SET share_link = ? WHERE id = ?').run(detail.shareLink, recipe.id);
    }
  }

  return {
    tableId,
    shareLink: detail.shareLink,
    preview: normalized.preview,
    warnings,
    recipeId: recipe?.id ?? null,
    connected: sessions.describe(user.id),
  };
}
