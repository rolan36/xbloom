import { api } from '../api.js';
import { h, navigate, toast } from '../dom.js';

/** 邮箱验证码登录；第一次登录自动注册 */
export async function renderLogin(ctx, { query }) {
  const next = query.get('next') || '/';
  if (ctx.user) {
    navigate(next, { replace: true });
    return;
  }

  let email = '';

  const emailInput = h('input', {
    type: 'email',
    name: 'email',
    inputmode: 'email',
    autocomplete: 'email',
    placeholder: 'you@example.com',
    required: true,
  });
  const sendButton = h('button', { type: 'submit', class: 'btn primary', text: '发送验证码' });
  const errorLine = h('p', { class: 'dialog-error', hidden: true });

  const codeInput = h('input', {
    type: 'text',
    name: 'code',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    maxlength: 6,
    placeholder: '6 位数字',
    required: true,
  });
  const nameInput = h('input', {
    type: 'text',
    name: 'displayName',
    maxlength: 20,
    placeholder: '别人看到的名字（可留空）',
  });
  const verifyButton = h('button', { type: 'submit', class: 'btn primary', text: '登录' });
  const devBox = h('p', { class: 'dev-code', hidden: true });
  const changeEmail = h('button', { type: 'button', class: 'link-btn', text: '换个邮箱' });

  const emailForm = h('form', { class: 'stack' },
    h('label', { class: 'field' }, h('span', { text: '邮箱' }), emailInput),
    sendButton,
  );
  const codeForm = h('form', { class: 'stack', hidden: true },
    h('p', { class: 'hint', text: '验证码已发到 ' }, h('strong', { id: 'login-email' })),
    devBox,
    h('label', { class: 'field' }, h('span', { text: '验证码' }), codeInput),
    h('label', { class: 'field' }, h('span', { text: '昵称（第一次登录时生效）' }), nameInput),
    verifyButton,
    changeEmail,
  );

  const showError = (message) => {
    errorLine.textContent = message;
    errorLine.hidden = !message;
  };

  function showStep(step) {
    emailForm.hidden = step !== 'email';
    codeForm.hidden = step !== 'code';
    showError('');
    if (step === 'code') codeInput.focus();
    else emailInput.focus();
  }

  changeEmail.addEventListener('click', () => showStep('email'));

  emailForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    email = emailInput.value.trim();
    sendButton.disabled = true;
    sendButton.textContent = '发送中…';
    showError('');
    try {
      const data = await api('/api/auth/code', { method: 'POST', body: { email } });
      codeForm.querySelector('#login-email').textContent = email;
      if (data.devCode) {
        devBox.textContent = `本机模式：验证码 ${data.devCode}（已自动填入）。正式环境配了 SMTP 之后不会显示。`;
        devBox.hidden = false;
        codeInput.value = data.devCode;
      } else {
        devBox.hidden = true;
      }
      showStep('code');
    } catch (error) {
      showError(error.message);
    } finally {
      sendButton.disabled = false;
      sendButton.textContent = '发送验证码';
    }
  });

  codeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    verifyButton.disabled = true;
    verifyButton.textContent = '登录中…';
    showError('');
    try {
      const data = await api('/api/auth/verify', {
        method: 'POST',
        body: { email, code: codeInput.value.trim(), displayName: nameInput.value },
      });
      await ctx.refreshSession();
      toast(data.isNew ? '欢迎加入 xbloom 冲煮社区' : '登录成功');
      navigate(next, { replace: true });
    } catch (error) {
      showError(error.message);
      verifyButton.disabled = false;
      verifyButton.textContent = '登录';
    }
  });

  ctx.view.append(
    h('div', { class: 'card narrow' },
      h('div', { class: 'card-head' }, h('h2', { text: '登录 / 注册' })),
      h('div', { class: 'stack' },
        h('p', { class: 'hint', text: '输入邮箱，我们发一个 6 位验证码。第一次登录会自动创建账号，不用记密码。' }),
        errorLine,
        emailForm,
        codeForm,
      ),
    ),
  );

  emailInput.focus();
}
