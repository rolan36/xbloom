import { api } from '../api.js';
import { emptyState, formatTime, h, messageCard, toast } from '../dom.js';

const RESOLUTION_LABEL = {
  hide: '已隐藏',
  delete: '已删除',
  'auto-hide': '多人举报，自动隐藏',
  dismissed: '已忽略',
  'deleted-by-author': '作者已删除',
};

/** 审核队列：处理举报 */
export async function renderAdmin(ctx) {
  if (!ctx.user?.isAdmin) {
    ctx.view.append(messageCard({ title: '没有权限', text: '只有管理员能看审核队列。', actionLabel: '回广场', actionHref: '/' }));
    return;
  }

  const openBox = h('div', { class: 'report-list' }, emptyState('加载中…'));
  const closedBox = h('div', { class: 'report-list' });

  function reportItem(report, { open }) {
    const target = report.contentGone
      ? h('span', { class: 'report-target', text: report.snapshot || '（内容已删除）' })
      : h('a', {
          class: 'report-target',
          href: `/recipes/${report.contextId}${report.targetType === 'comment' ? '#comments' : ''}`,
          text: report.snapshot,
        });

    const resolve = (action, confirmText) => async () => {
      if (confirmText && !window.confirm(confirmText)) return;
      try {
        await api(`/api/admin/reports/${report.id}/resolve`, { method: 'POST', body: { action } });
        toast('已处理');
        load();
      } catch (error) {
        toast(error.message, true);
      }
    };

    return h('div', { class: 'report' },
      h('div', { class: 'report-head' },
        h('span', { class: 'badge', text: report.targetType === 'recipe' ? '配方' : '评论' }),
        report.contentGone
          ? h('span', { class: 'badge mid', text: '内容已删除' })
          : report.contentStatus === 'hidden'
            ? h('span', { class: 'badge low', text: '已隐藏' })
            : null,
        target,
      ),
      h('p', { class: 'report-reason', text: `原因：${report.reason}${report.detail ? ` — ${report.detail}` : ''}` }),
      h('p', { class: 'hint', text: `${report.reporter.name} 举报于 ${formatTime(report.createdAt)}` }),
      open
        ? h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn tiny', text: '隐藏内容', onclick: resolve('hide') }),
            h('button', { type: 'button', class: 'btn tiny danger', text: '删除内容', onclick: resolve('delete', '彻底删除这份内容？') }),
            h('button', { type: 'button', class: 'btn tiny ghost', text: '忽略', onclick: resolve('dismiss') }),
          )
        : h('p', { class: 'hint', text: `${RESOLUTION_LABEL[report.resolution] ?? report.resolution} · ${formatTime(report.resolvedAt)}` }),
    );
  }

  async function load() {
    try {
      const [open, closed] = await Promise.all([
        api('/api/admin/reports?status=open'),
        api('/api/admin/reports?status=closed'),
      ]);
      openBox.replaceChildren(
        ...(open.reports.length > 0
          ? open.reports.map((report) => reportItem(report, { open: true }))
          : [emptyState('没有待处理的举报')]),
      );
      closedBox.replaceChildren(
        ...(closed.reports.length > 0
          ? closed.reports.map((report) => reportItem(report, { open: false }))
          : [emptyState('还没有处理记录')]),
      );
    } catch (error) {
      openBox.replaceChildren(messageCard({ title: '读取失败', text: error.message }));
    }
  }

  ctx.view.append(
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: '待处理的举报' })),
      openBox,
    ),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: '最近处理过的' })),
      closedBox,
    ),
  );

  load();
}
