import { api } from '../api.js';
import { h, messageCard, navigate, toast } from '../dom.js';
import { openImportDialog } from '../import-dialog.js';
import { createPlanEditor } from '../plan-editor.js';

/** 发布新配方 / 编辑自己的配方 / 基于别人的配方改一版 */
export async function renderCompose(ctx, { match, query }) {
  if (!ctx.user) {
    ctx.goLogin();
    return;
  }

  const editId = match[1] ? Number(match[1]) : null;
  const fromId = !editId && query.get('from') ? Number(query.get('from')) : null;

  let initial = null;
  let title = '发布配方';
  let hint = '填好方案和豆子信息就能发出来；别人一键就能导入到自己的 xbloom。';
  let buttonLabel = '发布到社区';

  if (editId) {
    try {
      ({ recipe: initial } = await api(`/api/recipes/${editId}`));
    } catch (error) {
      ctx.view.append(messageCard({ title: '打不开这份配方', text: error.message, actionLabel: '回广场', actionHref: '/' }));
      return;
    }
    if (initial.author.id !== ctx.user.id) {
      ctx.view.append(messageCard({ title: '不能编辑别人的配方', actionLabel: '回广场', actionHref: '/' }));
      return;
    }
    title = '编辑配方';
    hint = '改完保存，原来的评论和导入次数都保留。';
    buttonLabel = '保存修改';
  } else if (fromId) {
    try {
      ({ recipe: initial } = await api(`/api/recipes/${fromId}`));
    } catch {
      initial = null; // 找不到就当空白发布
    }
    if (initial) {
      title = `基于「${initial.title}」改一版`;
      hint = '改完发布的是一份新配方，原来的不受影响。';
    }
  }

  ctx.view.append(ctx.composeTemplate.content.cloneNode(true));
  const root = ctx.view.querySelector('.compose');
  const $ = (selector) => root.querySelector(selector);

  $('#compose-title').textContent = title;
  $('#compose-hint').textContent = hint;

  const filters = ctx.filters ?? { methods: [], roasts: [], processes: [] };
  const fillSelect = (selector, list, value) => {
    $(selector).replaceChildren(
      h('option', { value: '', text: '（不填）' }),
      ...list.map((item) => h('option', { value: item, text: item, selected: item === value })),
    );
  };
  fillSelect('#b-process', filters.processes, initial?.bean.process);
  fillSelect('#b-roast', filters.roasts, initial?.bean.roast);
  fillSelect('#b-method', filters.methods, initial?.method);

  const setValue = (selector, value) => {
    $(selector).value = value ?? '';
  };
  setValue('#b-name', initial?.bean.name);
  setValue('#b-roaster', initial?.bean.roaster);
  setValue('#b-origin', initial?.bean.origin);
  setValue('#b-tags', initial?.tags.join(' '));
  setValue('#b-notes', initial?.notes);
  setValue('#b-share', initial?.shareLink);

  const publishButton = $('#publish-btn');
  const importOnlyButton = $('#import-only-btn');
  publishButton.textContent = buttonLabel;

  const editor = createPlanEditor(root, {
    options: ctx.options,
    aiAvailable: ctx.ai.available,
    isAdmin: ctx.user.isAdmin,
    onState: ({ errors, mismatch }) => {
      const blocked = errors.length > 0 || Boolean(mismatch);
      publishButton.disabled = blocked;
      importOnlyButton.disabled = blocked;
    },
  });
  if (initial?.plan) editor.setPlan(initial.plan);

  const payload = () => ({
    plan: editor.getPlan(),
    bean: {
      name: $('#b-name').value,
      roaster: $('#b-roaster').value,
      origin: $('#b-origin').value,
      process: $('#b-process').value,
      roast: $('#b-roast').value,
    },
    method: $('#b-method').value,
    tags: $('#b-tags').value,
    notes: $('#b-notes').value,
    shareLink: $('#b-share').value,
  });

  /** 表单里拦不住的（没起名字、粉水比对不上）在这里统一提示 */
  function checkBeforeSend() {
    if (!editor.getPlan().name.trim()) {
      toast('给配方起个名字', true);
      $('#f-name').focus();
      return false;
    }
    const { errors, mismatch } = editor.getState();
    if (mismatch) {
      toast('各段合计和粉水比对不上，先在上面选一种修复方式', true);
      $('#ratio-warning').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    if (errors.length > 0) {
      toast(errors[0], true);
      return false;
    }
    return true;
  }

  publishButton.addEventListener('click', async () => {
    if (!checkBeforeSend()) return;
    publishButton.disabled = true;
    publishButton.textContent = editId ? '保存中…' : '发布中…';
    try {
      const body = payload();
      const data = editId
        ? await api(`/api/recipes/${editId}`, { method: 'PUT', body })
        : await api('/api/recipes', { method: 'POST', body });
      toast(editId ? '已保存' : '已发布');
      navigate(`/recipes/${data.recipe.id}`);
    } catch (error) {
      if (error.requiresLogin) {
        ctx.goLogin();
        return;
      }
      const detail = error.errors?.length ? `：${error.errors.join('；')}` : '';
      toast(`${error.message}${detail}`, true);
      publishButton.disabled = false;
      publishButton.textContent = buttonLabel;
    }
  });

  importOnlyButton.addEventListener('click', () => {
    if (!checkBeforeSend()) return;
    openImportDialog(
      ctx,
      { plan: editor.getPlan() },
      { onSuccess: () => toast('已导入到你的 xbloom') },
    );
  });

  return () => editor.destroy();
}
