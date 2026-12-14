import { HttpError } from './errors.js';
import { nowIso, transaction } from './db.js';
import { REPORT_REASONS, cleanText, pickEnum, toPositiveInt } from './validate.js';
import { closeReports, countOpenReports, hideContent, removeComment, removeRecipe, restoreContent } from './recipes.js';

/** 同一份内容被这么多不同的人举报过，就先自动藏起来等管理员看 */
export const AUTO_HIDE_THRESHOLD = 3;

const TARGETS = {
  recipe: {
    select: 'SELECT id, title AS text, author_id, status, id AS context_id FROM recipes WHERE id = ?',
  },
  comment: {
    select: 'SELECT id, body AS text, author_id, status, recipe_id AS context_id FROM comments WHERE id = ?',
  },
};

function parseTarget(input) {
  const targetType = input?.targetType;
  const targetId = toPositiveInt(input?.targetId);
  if (!TARGETS[targetType] || !targetId) throw new HttpError('举报对象不对', { status: 400 });
  return { targetType, targetId };
}

function loadTarget(db, targetType, targetId) {
  return db.prepare(TARGETS[targetType].select).get(targetId) ?? null;
}

export function createReport(db, reporterId, input) {
  const { targetType, targetId } = parseTarget(input);
  const reason = pickEnum(input?.reason, REPORT_REASONS);
  if (!reason) throw new HttpError('选一个举报原因', { status: 400 });
  const detail = cleanText(input?.detail, 500, { multiline: true });

  return transaction(db, () => {
    const target = loadTarget(db, targetType, targetId);
    if (!target || target.status !== 'published') {
      throw new HttpError('要举报的内容不存在或已经被处理', { status: 404 });
    }
    if (target.author_id === reporterId) throw new HttpError('不能举报自己发的内容', { status: 400 });

    const info = db
      .prepare(
        `INSERT OR IGNORE INTO reports (target_type, target_id, context_id, reporter_id, reason, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(targetType, targetId, target.context_id, reporterId, reason, detail, nowIso());
    if (info.changes === 0) throw new HttpError('你已经举报过了，管理员会处理的', { status: 409 });

    const autoHidden = countOpenReports(db, targetType, targetId) >= AUTO_HIDE_THRESHOLD;
    if (autoHidden) {
      hideContent(db, targetType, targetId);
      closeReports(db, targetType, targetId, 'auto-hide', { snapshot: target.text });
    }
    return { reported: true, autoHidden };
  });
}

/** 管理员直接处理内容：hide 隐藏 / restore 恢复 / delete 删除 */
export function moderate(db, admin, input) {
  const { targetType, targetId } = parseTarget(input);
  const action = input?.action;
  if (!['hide', 'restore', 'delete'].includes(action)) throw new HttpError('不认识这个操作', { status: 400 });

  const target = loadTarget(db, targetType, targetId);
  if (!target) throw new HttpError('要处理的内容不存在', { status: 404 });

  return transaction(db, () => {
    if (action === 'hide') {
      hideContent(db, targetType, targetId);
      closeReports(db, targetType, targetId, 'hide', { adminId: admin.id, snapshot: target.text });
    } else if (action === 'restore') {
      restoreContent(db, targetType, targetId);
    } else if (targetType === 'recipe') {
      removeRecipe(db, targetId, { adminId: admin.id, resolution: 'delete' });
    } else {
      removeComment(db, targetId, { adminId: admin.id, resolution: 'delete' });
    }
    return { targetType, targetId, action };
  });
}

/** 在审核队列里处理一条举报：hide / delete 处理内容，dismiss 忽略 */
export function resolveReport(db, reportId, admin, action) {
  if (!['hide', 'delete', 'dismiss'].includes(action)) throw new HttpError('不认识这个操作', { status: 400 });
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId);
  if (!report) throw new HttpError('没有这条举报', { status: 404 });
  if (report.status !== 'open') throw new HttpError('这条举报已经处理过了', { status: 409 });

  if (action === 'dismiss') {
    db.prepare(
      "UPDATE reports SET status = 'dismissed', resolution = 'dismissed', resolved_by = ?, resolved_at = ? WHERE id = ?",
    ).run(admin.id, nowIso(), reportId);
    return { id: reportId, action };
  }

  const target = loadTarget(db, report.target_type, report.target_id);
  if (!target) {
    // 内容已经不在了（比如作者自己删了），只把这条举报结案
    closeReports(db, report.target_type, report.target_id, action, { adminId: admin.id, snapshot: report.snapshot });
    return { id: reportId, action };
  }
  return { id: reportId, ...moderate(db, admin, { targetType: report.target_type, targetId: report.target_id, action }) };
}

export function listReports(db, status, limit = 50) {
  const where = status === 'closed' ? "r.status IN ('resolved', 'dismissed')" : 'r.status = ?';
  const params = status === 'closed' ? [limit] : [status, limit];
  const rows = db
    .prepare(
      `SELECT r.*, u.display_name AS reporter_name,
         CASE WHEN r.target_type = 'recipe'
           THEN (SELECT title FROM recipes WHERE id = r.target_id)
           ELSE (SELECT body FROM comments WHERE id = r.target_id)
         END AS live_text,
         CASE WHEN r.target_type = 'recipe'
           THEN (SELECT status FROM recipes WHERE id = r.target_id)
           ELSE (SELECT status FROM comments WHERE id = r.target_id)
         END AS live_status
       FROM reports r JOIN users u ON u.id = r.reporter_id
       WHERE ${where} ORDER BY r.id DESC LIMIT ?`,
    )
    .all(...params);

  return rows.map((row) => ({
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    contextId: row.context_id,
    reason: row.reason,
    detail: row.detail,
    status: row.status,
    resolution: row.resolution,
    snapshot: row.live_text ?? row.snapshot ?? '',
    // 内容还在（可能只是被隐藏了）还是已经删掉了
    contentGone: row.live_text === null || row.live_text === undefined,
    contentStatus: row.live_status ?? null,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    reporter: { id: row.reporter_id, name: row.reporter_name },
  }));
}
