import { api } from '../api.js';
import { emptyState, h, messageCard, navigate, toast } from '../dom.js';
import { renderRecipeItem } from '../recipe-card.js';

/** 账号：改昵称、xbloom 连接状态、自己发过的配方 */
export async function renderAccount(ctx) {
  if (!ctx.user) {
    ctx.goLogin();
    return;
  }

  const user = ctx.user;

  const nameInput = h('input', { type: 'text', maxlength: 20, value: user.displayName, 'aria-label': '昵称' });
  const saveName = h('button', { type: 'submit', class: 'btn', text: '保存昵称' });
  const nameForm = h('form', { class: 'row tight' }, nameInput, saveName);
  nameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    saveName.disabled = true;
    try {
      await api('/api/account', { method: 'PATCH', body: { displayName: nameInput.value } });
      await ctx.refreshSession();
      toast('昵称已更新');
    } catch (error) {
      toast(error.message, true);
    } finally {
      saveName.disabled = false;
    }
  });

  const logout = h('button', { type: 'button', class: 'btn ghost', text: '退出登录' });
  logout.addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
      await ctx.refreshSession();
      toast('已退出登录');
      navigate('/');
    } catch (error) {
      toast(error.message, true);
    }
  });

  const connection = ctx.import?.connected
    ? h('div', { class: 'stack small' },
        h('p', { class: 'account-line' }, '已连接 xbloom 账号 ', h('strong', { text: ctx.import.email || ctx.import.showName })),
        h('p', { class: 'hint', text: '导入配方时不用再输密码；退出登录会自动断开。' }),
      )
    : h('p', { class: 'hint', text: '还没连接 xbloom 账号。在配方页点「导入到我的 xbloom」时填一次邮箱和密码就行，这里不保存密码。' });

  const mineBox = h('div', { class: 'recipe-list' }, emptyState('加载中…'));

  async function remove(recipe) {
    if (!window.confirm(`删掉「${recipe.title}」？评论也会一起删掉。`)) return;
    try {
      await api(`/api/recipes/${recipe.id}`, { method: 'DELETE' });
      toast('已删除');
      loadMine();
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function loadMine() {
    try {
      const data = await api('/api/recipes?mine=1');
      if (data.items.length === 0) {
        mineBox.replaceChildren(
          h('div', { class: 'empty' },
            h('p', { text: '你还没发过配方。' }),
            h('a', { class: 'btn primary', href: '/new', text: '发布第一份' }),
          ),
        );
        return;
      }
      mineBox.replaceChildren(
        ...data.items.map((recipe) =>
          h('div', { class: 'mine-item' },
            renderRecipeItem(recipe),
            h('div', { class: 'tools' },
              h('a', { class: 'link-btn', href: `/recipes/${recipe.id}/edit`, text: '编辑' }),
              h('button', { type: 'button', class: 'link-btn danger', text: '删除', onclick: () => remove(recipe) }),
            ),
          ),
        ),
      );
    } catch (error) {
      mineBox.replaceChildren(messageCard({ title: '读取失败', text: error.message }));
    }
  }

  ctx.view.append(
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: '我的账号' })),
      h('div', { class: 'stack' },
        h('p', { class: 'account-line' }, '邮箱 ', h('strong', { text: user.email }), user.isAdmin ? h('span', { class: 'badge', text: '管理员' }) : null),
        h('div', { class: 'field' }, h('span', { text: '昵称' }), nameForm),
        logout,
      ),
    ),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: 'xbloom 连接' })),
      connection,
    ),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { text: '我发布的配方' })),
      mineBox,
    ),
  );

  loadMine();
}
