import { api } from './api.js';
import { h, toast } from './dom.js';

/**
 * 「导入到我的 xbloom」对话框。
 * target 是 { recipeId }（导入论坛里的配方）或 { plan }（导入还没发布的表单）。
 * 密码只在这一刻发给服务器，服务器不保存；成功后的 xbloom 令牌在服务器内存里最多留 30 分钟。
 */
export async function openImportDialog(ctx, target, { onSuccess } = {}) {
  if (!ctx.user) {
    ctx.goLogin();
    return;
  }

  const dialog = document.querySelector('#import-dialog');
  if (!dialog) return;

  let connection = { connected: false };
  try {
    connection = await api('/api/import/session');
  } catch {
    // 读不到连接状态就按「要重新输密码」处理
  }

  const draft = { email: '', password: '', region: ctx.user.xbloomRegion === 'global' ? 'global' : 'cn' };
  let result = null;

  const close = () => dialog.close();
  const head = () =>
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'import-dialog-title', text: '导入到我的 xbloom' }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '关闭', onclick: close, text: '×' }),
    );

  function setBusy(button, busy, label) {
    button.disabled = busy;
    button.textContent = busy ? '正在导入…' : label;
  }

  async function run(credentials, button, label) {
    setBusy(button, true, label);
    const errorLine = dialog.querySelector('.dialog-error');
    if (errorLine) errorLine.hidden = true;

    try {
      result = await api('/api/import', { method: 'POST', body: { ...target, ...credentials } });
      ctx.import = result.connected;
      render();
      onSuccess?.(result);
    } catch (error) {
      if (error.requiresLogin) {
        close();
        ctx.goLogin();
        return;
      }
      const detail = error.errors?.length ? `：${error.errors.join('；')}` : '';
      const message = `${error.message}${detail}`;
      if (error.requiresXbloomLogin && connection.connected) {
        connection = { connected: false };
        ctx.import = { connected: false };
        render();
        const nextError = dialog.querySelector('.dialog-error');
        if (nextError) {
          nextError.textContent = message;
          nextError.hidden = false;
        } else {
          toast(message, true);
        }
        return;
      }
      if (error.requiresXbloomLogin) {
        connection = { connected: false };
        ctx.import = { connected: false };
      }
      if (errorLine) {
        errorLine.textContent = message;
        errorLine.hidden = false;
      } else {
        toast(message, true);
      }
      setBusy(button, false, label);
    }
  }

  function credentialsView() {
    const emailInput = h('input', {
      type: 'email',
      name: 'email',
      inputmode: 'email',
      autocomplete: 'username',
      placeholder: 'you@example.com',
      value: draft.email,
      required: true,
    });
    const passwordInput = h('input', {
      type: 'password',
      name: 'password',
      autocomplete: 'current-password',
      placeholder: '••••••••',
      required: true,
    });
    const regionBox = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': '账号区域' },
      ...[
        ['cn', '国内账号'],
        ['global', '海外账号'],
      ].map(([key, label]) =>
        h('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': String(draft.region === key),
          'data-region': key,
          text: label,
        }),
      ),
    );
    regionBox.addEventListener('click', (event) => {
      const button = event.target.closest('[data-region]');
      if (!button) return;
      draft.region = button.dataset.region;
      for (const item of regionBox.children) {
        item.setAttribute('aria-checked', String(item.dataset.region === draft.region));
      }
    });

    const submit = h('button', { type: 'submit', class: 'btn primary', text: '导入' });
    const form = h('form', { class: 'stack', autocomplete: 'on' },
      h('p', { class: 'hint', text: '用你 xbloom App 的邮箱和密码登录一次，配方会直接建到你的账号里。密码只在这一刻经过服务器，不保存。只用 Apple / Google 登录过、没设过密码的话，先在 App 登录页走一次「忘记密码」。' }),
      h('label', { class: 'field' }, h('span', { text: '邮箱' }), emailInput),
      h('label', { class: 'field' }, h('span', { text: '密码' }), passwordInput),
      h('div', { class: 'field' }, h('span', { text: '账号区域' }), regionBox),
      h('p', { class: 'dialog-error', hidden: true }),
      submit,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      draft.email = emailInput.value.trim();
      draft.password = passwordInput.value;
      run({ email: draft.email, password: draft.password, region: draft.region }, submit, '导入');
    });
    return form;
  }

  function connectedView() {
    const importButton = h('button', { type: 'button', class: 'btn primary', text: '导入' });
    importButton.addEventListener('click', () => run({}, importButton, '导入'));

    const switchAccount = h('button', { type: 'button', class: 'btn ghost', text: '换一个 xbloom 账号' });
    switchAccount.addEventListener('click', async () => {
      try {
        await api('/api/import/disconnect', { method: 'POST' });
      } catch {
        // 断开失败不影响重新登录
      }
      connection = { connected: false };
      ctx.import = { connected: false };
      render();
    });

    const minutes = Math.max(1, Math.round((connection.expiresInSeconds ?? 0) / 60));
    return h('div', { class: 'stack' },
      h('p', { class: 'account-line' }, '已连接 xbloom 账号 ', h('strong', { text: connection.email || connection.showName || '' })),
      h('p', { class: 'hint', text: `大约 ${minutes} 分钟内导入不用再输密码，退出论坛登录会断开。` }),
      h('p', { class: 'dialog-error', hidden: true }),
      importButton,
      switchAccount,
    );
  }

  function resultView() {
    const link = result.shareLink || '';
    const linkInput = h('input', { type: 'text', readonly: true, value: link });
    const copy = h('button', { type: 'button', class: 'btn', text: '复制' });
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(link);
        toast('链接已复制');
      } catch {
        linkInput.select();
        toast('已选中链接，长按或 Ctrl/Cmd+C 复制');
      }
    });

    return h('div', { class: 'stack' },
      h('p', { class: 'account-line' },
        result.shareLink
          ? `已经建到你的 xbloom 账号（配方 ID ${result.tableId}），下面是服务端生成的分享链接。`
          : `已经建到你的 xbloom 账号（配方 ID ${result.tableId}），但服务端这次没返回分享链接。`,
      ),
      result.shareLink
        ? h('div', { class: 'field' },
            h('span', { text: '分享链接' }),
            h('div', { class: 'row tight' }, linkInput, copy),
          )
        : null,
      result.shareLink
        ? h('div', { class: 'qr-row' },
            h('img', { src: `/api/qr?text=${encodeURIComponent(link)}`, alt: '分享链接二维码', width: 160, height: 160 }),
            h('div', { class: 'stack small' },
              h('a', { class: 'btn primary', href: link, target: '_blank', rel: 'noopener', text: '打开分享页' }),
              h('p', { class: 'hint', text: '电脑上打开的话，用手机扫左边的码。配方已经在你的 App 账号里，进去刷新一下就能看到。' }),
            ),
          )
        : null,
      result.warnings?.length
        ? h('ul', { class: 'issues' }, ...result.warnings.map((message) => h('li', { text: message })))
        : null,
      h('button', { type: 'button', class: 'btn', onclick: close, text: '完成' }),
    );
  }

  function render() {
    dialog.replaceChildren(head(), result ? resultView() : connection.connected ? connectedView() : credentialsView());
  }

  // 点对话框外面（遮罩）也能关
  dialog.onclick = (event) => {
    if (event.target === dialog) close();
  };

  render();
  if (!dialog.open) dialog.showModal();
}
