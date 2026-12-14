/** 极简的 DOM 工具：所有用户内容都走 textContent，不会被当成 HTML 执行 */

export const $ = (selector, root = document) => root.querySelector(selector);

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

let toastTimer;
export function toast(message, isError = false) {
  const node = document.querySelector('#toast');
  if (!node) return;
  node.textContent = message;
  node.classList.toggle('error', isError);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, isError ? 7000 : 4000);
}

/** 相对时间：刚刚 / 5 分钟前 / 昨天 / 2026-12-09 */
export function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 2) return '昨天';
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)} 天前`;
  return date.toLocaleDateString('zh-CN');
}

export function emptyState(text) {
  return h('div', { class: 'empty', text });
}

/** 整页的提示：标题 + 说明 + 一个跳转按钮 */
export function messageCard({ title, text, actionLabel, actionHref }) {
  return h('div', { class: 'card message-card' },
    h('h2', { text: title }),
    text ? h('p', { class: 'hint', text }) : null,
    actionLabel
      ? h('a', {
          class: 'btn primary',
          href: actionHref,
          onclick: (event) => {
            if (navigateTo) {
              event.preventDefault();
              navigateTo(actionHref);
            }
          },
          text: actionLabel,
        })
      : null,
  );
}

/** 由 main.js 注入，避免 dom.js 反向依赖路由 */
let navigateTo = null;
export function setNavigator(fn) {
  navigateTo = fn;
}

/** 往历史里推一条并渲染；模块内部链接都用它 */
export function navigate(path, { replace = false } = {}) {
  if (navigateTo) navigateTo(path, { replace });
  else location.href = path;
}
