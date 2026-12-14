import { api } from './api.js';
import { $, h, messageCard, setNavigator, toast } from './dom.js';
import { renderAccount } from './pages/account.js';
import { renderAdmin } from './pages/admin.js';
import { renderCompose } from './pages/compose.js';
import { renderDetail } from './pages/detail.js';
import { renderList } from './pages/list.js';
import { renderLogin } from './pages/login.js';

/**
 * 论坛外壳：拉一次全局配置、渲染顶栏、按地址栏切页面。
 * 没有构建步骤，浏览器直接加载这些模块。
 */

const ctx = {
  view: $('#view'),
  composeTemplate: $('#tpl-compose'),
  user: null,
  options: null,
  filters: null,
  ai: { available: false },
  auth: { devEcho: false },
  moderation: { autoHideThreshold: 3 },
  import: { connected: false },
};

const routes = [
  { pattern: /^\/$/, page: renderList },
  { pattern: /^\/recipes\/(\d+)$/, page: renderDetail },
  { pattern: /^\/recipes\/(\d+)\/edit$/, page: renderCompose },
  { pattern: /^\/new$/, page: renderCompose },
  { pattern: /^\/login$/, page: renderLogin },
  { pattern: /^\/account$/, page: renderAccount },
  { pattern: /^\/admin$/, page: renderAdmin },
];

async function loadSession() {
  const data = await api('/api/config');
  ctx.user = data.user;
  ctx.options = data.options;
  ctx.filters = data.filters;
  ctx.ai = data.ai;
  ctx.auth = data.auth;
  ctx.moderation = data.moderation;
  ctx.import = data.import;
  renderNav();
}

ctx.refreshSession = loadSession;
ctx.goLogin = () => navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);

function renderNav() {
  const path = location.pathname;
  for (const link of document.querySelectorAll('.nav a[data-nav]')) {
    const target = link.dataset.nav;
    const active = target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('#nav-admin').hidden = !ctx.user?.isAdmin;

  const account = $('#nav-account');
  account.textContent = ctx.user ? ctx.user.displayName : '登录';
  account.href = ctx.user ? '/account' : '/login';
  account.title = ctx.user ? ctx.user.email : '';
}

let cleanup = null;
let renderToken = 0;

async function render() {
  const token = ++renderToken;
  cleanup?.();
  cleanup = null;
  renderNav();
  ctx.view.replaceChildren();
  window.scrollTo(0, 0);

  const route = routes.find((item) => item.pattern.test(location.pathname));
  if (!route) {
    ctx.view.append(messageCard({ title: '没有这个页面', actionLabel: '回广场', actionHref: '/' }));
    return;
  }

  try {
    const match = route.pattern.exec(location.pathname);
    const result = await route.page(ctx, { match, query: new URLSearchParams(location.search) });
    if (token !== renderToken) return; // 期间又切了别的页面
    cleanup = typeof result === 'function' ? result : null;
    if (location.hash) $(location.hash)?.scrollIntoView();
  } catch (error) {
    if (token !== renderToken) return;
    console.error(error);
    ctx.view.replaceChildren(
      messageCard({
        title: '页面出错了',
        text: error.message,
        actionLabel: '重新加载',
        actionHref: location.pathname + location.search,
      }),
    );
  }
}

function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  render();
}
setNavigator(navigate);

// 站内链接走前端路由，外链和新窗口照常打开
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link || event.defaultPrevented) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target === '_blank' || link.hasAttribute('download')) return;

  const url = new URL(link.href, location.origin);
  if (url.origin !== location.origin) return;
  event.preventDefault();
  if (url.pathname === location.pathname && url.search === location.search) return;
  navigate(url.pathname + url.search);
});

window.addEventListener('popstate', render);

try {
  await loadSession();
} catch (error) {
  ctx.view.append(messageCard({ title: '连不上服务器', text: error.message }));
  toast(error.message, true);
}
render();
