import { HttpError } from './errors.js';
import { nowIso, transaction } from './db.js';
import { normalizePlan, sanitizePlan } from '../xbloom/plan.js';
import { METHODS, PROCESSES, ROAST_LEVELS, cleanTags, cleanText, isXbloomShareLink, pickEnum, toPositiveInt } from './validate.js';

export const PAGE_SIZE = 12;

const SELECT_BASE = `
  SELECT r.*, u.display_name AS author_name,
    (SELECT COUNT(*) FROM comments c WHERE c.recipe_id = r.id AND c.status = 'published') AS comment_count
  FROM recipes r JOIN users u ON u.id = r.author_id`;

const SELECT_COMMENTS = `
  SELECT c.*, u.display_name AS author_name
  FROM comments c JOIN users u ON u.id = c.author_id`;

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function summary(row) {
  return {
    id: row.id,
    title: row.title,
    color: row.color,
    bean: {
      name: row.bean_name,
      roaster: row.roaster,
      origin: row.origin,
      process: row.process,
      roast: row.roast_level,
    },
    method: row.method,
    tags: parseJson(row.tags, []),
    cupType: row.cup_type,
    dose: row.dose,
    ratio: row.ratio,
    totalWater: row.total_water,
    grinderSize: row.grinder_size,
    pourCount: row.pour_count,
    temperature: row.temperature,
    author: { id: row.author_id, name: row.author_name },
    commentCount: row.comment_count ?? 0,
    importCount: row.import_count,
    shareLink: row.share_link,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function detail(row) {
  return {
    ...summary(row),
    notes: row.notes,
    plan: parseJson(row.plan_json, null),
    preview: parseJson(row.preview_json, null),
  };
}

function commentView(row) {
  return {
    id: row.id,
    recipeId: row.recipe_id,
    body: row.body,
    status: row.status,
    author: { id: row.author_id, name: row.author_name },
    createdAt: row.created_at,
  };
}

export function canSee(status, authorId, user) {
  return status === 'published' || (Boolean(user) && (user.id === authorId || user.isAdmin));
}

/** 把提交的表单变成可以入库的字段；方案本身走 normalizePlan 校验 */
function build(input) {
  const plan = sanitizePlan(input?.plan);
  const normalized = normalizePlan(plan);
  if (normalized.errors.length > 0) {
    throw new HttpError(normalized.errors[0], { status: 400, errors: normalized.errors, warnings: normalized.warnings });
  }
  if (!plan.name) throw new HttpError('给配方起个名字', { status: 400 });

  const bean = input?.bean && typeof input.bean === 'object' ? input.bean : {};
  const shareLink = cleanText(input?.shareLink, 300);
  if (shareLink && !isXbloomShareLink(shareLink)) {
    throw new HttpError('分享链接只能填 xbloom 官方分享页的链接', { status: 400 });
  }

  const { preview } = normalized;
  return {
    plan,
    preview,
    warnings: normalized.warnings,
    fields: {
      title: preview.name,
      notes: cleanText(input?.notes, 2000, { multiline: true }),
      bean_name: cleanText(bean.name, 40),
      roaster: cleanText(bean.roaster, 40),
      origin: cleanText(bean.origin, 40),
      process: pickEnum(bean.process, PROCESSES),
      roast_level: pickEnum(bean.roast, ROAST_LEVELS),
      method: pickEnum(input?.method, METHODS),
      tags: JSON.stringify(cleanTags(input?.tags)),
      cup_type: plan.cupType,
      dose: preview.dose,
      ratio: preview.ratio,
      total_water: preview.totalWater,
      grinder_size: preview.grinderSize,
      pour_count: preview.pours.length,
      temperature: preview.pours[0]?.temperature ?? null,
      color: preview.color,
      plan_json: JSON.stringify(plan),
      preview_json: JSON.stringify(preview),
      share_link: shareLink,
    },
  };
}

export function createRecipe(db, authorId, input) {
  const { fields, warnings } = build(input);
  const now = nowIso();
  const columns = Object.keys(fields);
  const info = db
    .prepare(
      `INSERT INTO recipes (author_id, ${columns.join(', ')}, created_at, updated_at)
       VALUES (?, ${columns.map(() => '?').join(', ')}, ?, ?)`,
    )
    .run(authorId, ...columns.map((key) => fields[key]), now, now);
  return { recipe: getRecipe(db, info.lastInsertRowid, null), warnings };
}

export function getRecipe(db, recipeId, user) {
  const row = db.prepare(`${SELECT_BASE} WHERE r.id = ?`).get(recipeId);
  if (!row || !canSee(row.status, row.author_id, user)) throw new HttpError('没有这个配方', { status: 404 });
  return detail(row);
}

export function updateRecipe(db, recipeId, user, input) {
  const row = db.prepare('SELECT * FROM recipes WHERE id = ?').get(recipeId);
  if (!row) throw new HttpError('没有这个配方', { status: 404 });
  if (row.author_id !== user.id) throw new HttpError('只能改自己发的配方', { status: 403 });

  const { fields, warnings } = build(input);
  const columns = Object.keys(fields);
  db.prepare(
    `UPDATE recipes SET ${columns.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
  ).run(...columns.map((key) => fields[key]), nowIso(), recipeId);
  return { recipe: getRecipe(db, recipeId, user), warnings };
}

/**
 * 列表 + 筛选。query 是 URLSearchParams：
 * q 关键词 / method / roast / process / cup / ratio / sort / page / mine=1（看自己的，含被隐藏的）
 */
export function listRecipes(db, query, user) {
  const conditions = [];
  const params = [];

  if (query.get('mine') === '1') {
    if (!user) throw new HttpError('请先登录', { status: 401 });
    conditions.push('r.author_id = ?');
    params.push(user.id);
  } else {
    conditions.push("r.status = 'published'");
  }

  const keyword = cleanText(query.get('q'), 50);
  if (keyword) {
    const like = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
    conditions.push(`(
      r.title LIKE ? ESCAPE '\\' OR r.bean_name LIKE ? ESCAPE '\\' OR r.roaster LIKE ? ESCAPE '\\' OR
      r.origin LIKE ? ESCAPE '\\' OR r.notes LIKE ? ESCAPE '\\' OR r.tags LIKE ? ESCAPE '\\' OR
      r.method LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'
    )`);
    params.push(like, like, like, like, like, like, like, like);
  }

  for (const [param, column, allowed] of [
    ['method', 'r.method', METHODS],
    ['roast', 'r.roast_level', ROAST_LEVELS],
    ['process', 'r.process', PROCESSES],
  ]) {
    const value = query.get(param);
    if (value && allowed.includes(value)) {
      conditions.push(`${column} = ?`);
      params.push(value);
    }
  }

  const cup = query.get('cup');
  if (cup === 'omni' || cup === 'other') {
    conditions.push('r.cup_type = ?');
    params.push(cup);
  }

  const ratio = query.get('ratio');
  if (ratio === 'lt12') conditions.push('r.ratio < 12');
  else if (ratio === '12to16') conditions.push('r.ratio >= 12 AND r.ratio <= 16');
  else if (ratio === 'gt16') conditions.push('r.ratio > 16');

  const authorId = toPositiveInt(query.get('author'));
  if (authorId) {
    conditions.push('r.author_id = ?');
    params.push(authorId);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const sort = query.get('sort');
  const orderBy =
    sort === 'popular'
      ? 'r.import_count DESC, r.id DESC'
      : sort === 'discussed'
        ? 'comment_count DESC, r.id DESC'
        : 'r.created_at DESC, r.id DESC';

  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM recipes r JOIN users u ON u.id = r.author_id ${where}`)
    .get(...params).count;

  const page = toPositiveInt(query.get('page'), 1);
  const rows = db
    .prepare(`${SELECT_BASE} ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
    .all(...params, PAGE_SIZE, (page - 1) * PAGE_SIZE);

  return {
    items: rows.map(summary),
    total,
    page,
    pageSize: PAGE_SIZE,
    hasMore: page * PAGE_SIZE < total,
  };
}

export function listComments(db, recipeId, user) {
  const rows = db
    .prepare(
      `${SELECT_COMMENTS}
       WHERE c.recipe_id = ? AND (c.status = 'published' OR c.author_id = ? OR ? = 1)
       ORDER BY c.id ASC`,
    )
    .all(recipeId, user?.id ?? -1, user?.isAdmin ? 1 : 0);
  return rows.map(commentView);
}

export function addComment(db, recipeId, user, body) {
  const recipe = db.prepare('SELECT * FROM recipes WHERE id = ?').get(recipeId);
  if (!recipe || !canSee(recipe.status, recipe.author_id, user)) {
    throw new HttpError('没有这个配方', { status: 404 });
  }
  const text = cleanText(body, 1000, { multiline: true });
  if (!text) throw new HttpError('评论不能为空', { status: 400 });

  const info = db
    .prepare('INSERT INTO comments (recipe_id, author_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(recipeId, user.id, text, nowIso());
  const row = db.prepare(`${SELECT_COMMENTS} WHERE c.id = ?`).get(info.lastInsertRowid);
  return commentView(row);
}

/* ---------------- 举报记录 ---------------- */

/**
 * 内容被删或被隐藏时，把它名下还开着的举报一并结案，并留一段文字快照，
 * 这样审核页在内容消失后仍然看得到当初被举报的是什么。
 */
export function closeReports(db, targetType, targetId, resolution, { adminId = null, snapshot = '' } = {}) {
  db.prepare(
    `UPDATE reports
     SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ?,
         snapshot = CASE WHEN snapshot = '' THEN ? ELSE snapshot END
     WHERE target_type = ? AND target_id = ? AND status = 'open'`,
  ).run(resolution, adminId, nowIso(), snapshot.slice(0, 200), targetType, targetId);
}

export function countOpenReports(db, targetType, targetId) {
  return db
    .prepare("SELECT COUNT(*) AS count FROM reports WHERE target_type = ? AND target_id = ? AND status = 'open'")
    .get(targetType, targetId).count;
}

/* ---------------- 隐藏 / 恢复 / 删除 ---------------- */

export function hideContent(db, targetType, targetId) {
  const table = targetType === 'recipe' ? 'recipes' : 'comments';
  db.prepare(`UPDATE ${table} SET status = 'hidden' WHERE id = ?`).run(targetId);
}

export function restoreContent(db, targetType, targetId) {
  const table = targetType === 'recipe' ? 'recipes' : 'comments';
  db.prepare(`UPDATE ${table} SET status = 'published' WHERE id = ?`).run(targetId);
}

/** 下面两个是底层操作，调用方负责包事务（它们自己不能再开事务） */
export function removeRecipe(db, recipeId, options = {}) {
  const row = db.prepare('SELECT * FROM recipes WHERE id = ?').get(recipeId);
  if (!row) return null;
  closeReports(db, 'recipe', recipeId, options.resolution ?? 'delete', { ...options, snapshot: row.title });
  for (const comment of db.prepare('SELECT id, body FROM comments WHERE recipe_id = ?').all(recipeId)) {
    closeReports(db, 'comment', comment.id, options.resolution ?? 'delete', { ...options, snapshot: comment.body });
  }
  db.prepare('DELETE FROM recipes WHERE id = ?').run(recipeId); // 评论随外键级联删除
  return row;
}

export function removeComment(db, commentId, options = {}) {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
  if (!row) return null;
  closeReports(db, 'comment', commentId, options.resolution ?? 'delete', { ...options, snapshot: row.body });
  db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
  return row;
}

/** 只能删自己发的配方（管理员可以删任何人的） */
export function deleteRecipe(db, recipeId, user) {
  const row = db.prepare('SELECT * FROM recipes WHERE id = ?').get(recipeId);
  if (!row) throw new HttpError('没有这个配方', { status: 404 });
  if (row.author_id !== user.id && !user.isAdmin) throw new HttpError('只能删自己发的配方', { status: 403 });
  return transaction(db, () => removeRecipe(db, recipeId, { resolution: 'deleted-by-author' }));
}

/** 评论作者、配方作者、管理员都能删 */
export function deleteComment(db, commentId, user) {
  const row = db
    .prepare(
      `SELECT c.*, r.author_id AS recipe_author_id FROM comments c
       JOIN recipes r ON r.id = c.recipe_id WHERE c.id = ?`,
    )
    .get(commentId);
  if (!row) throw new HttpError('没有这条评论', { status: 404 });
  if (row.author_id !== user.id && row.recipe_author_id !== user.id && !user.isAdmin) {
    throw new HttpError('只能删自己的评论', { status: 403 });
  }
  return transaction(db, () => removeComment(db, commentId, { resolution: 'deleted-by-author' }));
}
