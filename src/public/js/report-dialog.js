import { api } from './api.js';
import { h, toast } from './dom.js';

/** 举报一份配方或一条评论 */
export function openReportDialog(ctx, { targetType, targetId, label }) {
  if (!ctx.user) {
    ctx.goLogin();
    return;
  }

  const dialog = document.querySelector('#report-dialog');
  if (!dialog) return;

  const close = () => dialog.close();
  const reasons = ctx.filters?.reasons ?? ['其他'];
  const select = h('select', { name: 'reason' },
    ...reasons.map((reason) => h('option', { value: reason, text: reason })),
  );
  const detail = h('textarea', { name: 'detail', rows: 3, maxlength: 500, placeholder: '补充说明（可选）' });
  const errorLine = h('p', { class: 'dialog-error', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn primary', text: '提交举报' });

  const form = h('form', { class: 'stack' },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'report-dialog-title', text: `举报${label}` }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '关闭', onclick: close, text: '×' }),
    ),
    h('label', { class: 'field' }, h('span', { text: '原因' }), select),
    h('label', { class: 'field' }, h('span', { text: '说明' }), detail),
    errorLine,
    h('p', { class: 'hint', text: `同一份内容被 ${ctx.moderation?.autoHideThreshold ?? 3} 个人举报会先自动隐藏，管理员之后会复核。` }),
    submit,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = '提交中…';
    try {
      const result = await api('/api/reports', {
        method: 'POST',
        body: { targetType, targetId, reason: select.value, detail: detail.value },
      });
      close();
      toast(result.autoHidden ? '已提交，这份内容已被多人举报，暂时隐藏' : '已提交，管理员会处理的');
    } catch (error) {
      if (error.requiresLogin) {
        close();
        ctx.goLogin();
        return;
      }
      errorLine.textContent = error.message;
      errorLine.hidden = false;
      submit.disabled = false;
      submit.textContent = '提交举报';
    }
  });

  dialog.replaceChildren(form);
  dialog.onclick = (event) => {
    if (event.target === dialog) close();
  };
  if (!dialog.open) dialog.showModal();
}
