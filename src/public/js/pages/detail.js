import { api } from '../api.js';
import { formatTime, h, messageCard, navigate, toast } from '../dom.js';
import { openImportDialog } from '../import-dialog.js';
import { openReportDialog } from '../report-dialog.js';
import { renderRecipeCard } from '../recipe-card.js';

/** 配方详情：参数、注水段、笔记、一键导入、评论、举报 */
export async function renderDetail(ctx, { match }) {
  const id = Number(match[1]);

  let data;
  try {
    data = await api(`/api/recipes/${id}`);
  } catch (error) {
    ctx.view.append(messageCard({ title: '打不开这份配方', text: error.message, actionLabel: '回广场', actionHref: '/' }));
    return;
  }

  let recipe = data.recipe;
  const user = ctx.user;
  const isAuthor = Boolean(user) && user.id === recipe.author.id;

  const metaLine = h('p', { class: 'detail-meta' });
  const shareArea = h('span');

  function drawMeta() {
    metaLine.replaceChildren(
      h('strong', { text: recipe.author.name }),
      ` · ${formatTime(recipe.createdAt)} · 被导入 ${recipe.importCount} 次`,
    );
    // replaceChildren 会把 null 变成 "null" 文字，所以没有链接时传空数组
    shareArea.replaceChildren(
      ...(recipe.shareLink
        ? [h('a', { class: 'btn', href: recipe.shareLink, target: '_blank', rel: 'noopener', text: 'xbloom 官方分享页 ↗' })]
        : []),
    );
  }

  const importButton = h('button', { type: 'button', class: 'btn primary', text: '导入到我的 xbloom' });
  importButton.addEventListener('click', () => {
    openImportDialog(
      ctx,
      { recipeId: recipe.id },
      {
        onSuccess: async () => {
          toast('已导入到你的 xbloom');
          // 导入次数变了；作者自己导入时分享链接会自动挂上
          try {
            const fresh = await api(`/api/recipes/${id}`);
            recipe = fresh.recipe;
            drawMeta();
          } catch {
            // 刷新失败不影响导入结果
          }
        },
      },
    );
  });

  const tools = h('div', { class: 'tools' });
  if (isAuthor) {
    tools.append(
      h('a', { class: 'link-btn', href: `/recipes/${recipe.id}/edit`, text: '编辑' }),
      h('button', { type: 'button', class: 'link-btn danger', text: '删除', onclick: removeRecipe }),
    );
  } else if (user) {
    tools.append(
      h('button', {
        type: 'button',
        class: 'link-btn',
        text: '举报',
        onclick: () => openReportDialog(ctx, { targetType: 'recipe', targetId: recipe.id, label: '这份配方' }),
      }),
    );
  }
  if (user?.isAdmin) {
    tools.append(
      h('button', {
        type: 'button',
        class: 'link-btn',
        text: recipe.status === 'hidden' ? '恢复显示' : '隐藏',
        onclick: () => moderate(recipe.status === 'hidden' ? 'restore' : 'hide'),
      }),
    );
    if (!isAuthor) {
      tools.append(h('button', { type: 'button', class: 'link-btn danger', text: '删除', onclick: removeRecipe }));
    }
  }

  async function removeRecipe() {
    if (!window.confirm('删掉这份配方？评论也会一起删掉，删了找不回来。')) return;
    try {
      await api(`/api/recipes/${recipe.id}`, { method: 'DELETE' });
      toast('已删除');
      navigate('/');
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function moderate(action) {
    if (action === 'delete' && !window.confirm('彻底删除这份配方？')) return;
    try {
      await api('/api/admin/moderate', { method: 'POST', body: { targetType: 'recipe', targetId: recipe.id, action } });
      const fresh = await api(`/api/recipes/${id}`);
      recipe = fresh.recipe;
      drawMeta();
      toast(action === 'hide' ? '已隐藏' : '已恢复显示');
      navigate(`/recipes/${id}`, { replace: true });
    } catch (error) {
      toast(error.message, true);
    }
  }

  /* ---------------- 评论 ---------------- */

  const comments = [...data.comments];
  const commentList = h('ul', { class: 'comment-list' });
  const commentCount = h('span', { class: 'count' });

  function commentItem(comment) {
    const canDelete = Boolean(user) && (comment.author.id === user.id || isAuthor || user.isAdmin);
    const canReport = Boolean(user) && comment.author.id !== user.id;

    return h('li', { class: `comment${comment.status === 'hidden' ? ' is-hidden' : ''}` },
      h('div', { class: 'comment-head' },
        h('strong', { text: comment.author.name }),
        h('span', { text: formatTime(comment.createdAt) }),
        comment.status === 'hidden' ? h('span', { class: 'badge low', text: '已隐藏' }) : null,
      ),
      h('p', { class: 'comment-body', text: comment.body }),
      canDelete || canReport
        ? h('div', { class: 'tools' },
            canDelete
              ? h('button', { type: 'button', class: 'link-btn danger', text: '删除', onclick: () => removeComment(comment.id) })
              : null,
            canReport
              ? h('button', {
                  type: 'button',
                  class: 'link-btn',
                  text: '举报',
                  onclick: () => openReportDialog(ctx, { targetType: 'comment', targetId: comment.id, label: '这条评论' }),
                })
              : null,
          )
        : null,
    );
  }

  function drawComments() {
    const visible = comments.filter((comment) => comment.status === 'published').length;
    commentCount.textContent = `${visible} 条`;
    commentList.replaceChildren(
      ...(comments.length > 0 ? comments.map(commentItem) : [h('li', {}, h('div', { class: 'empty', text: '还没有评论，来说第一句。' }))]),
    );
  }

  async function removeComment(commentId) {
    if (!window.confirm('删掉这条评论？')) return;
    try {
      await api(`/api/comments/${commentId}`, { method: 'DELETE' });
      const index = comments.findIndex((comment) => comment.id === commentId);
      if (index >= 0) comments.splice(index, 1);
      drawComments();
      toast('评论已删除');
    } catch (error) {
      toast(error.message, true);
    }
  }

  let commentForm = null;
  if (user) {
    const textarea = h('textarea', {
      rows: 3,
      maxlength: 1000,
      placeholder: '问参数、聊豆子，或者说说照这个方案冲出来怎么样…',
      'aria-label': '写评论',
    });
    const submit = h('button', { type: 'submit', class: 'btn primary', text: '发评论' });
    commentForm = h('form', { class: 'stack comment-form' }, textarea, h('div', { class: 'comment-form-foot' }, submit));
    commentForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = textarea.value.trim();
      if (!body) {
        toast('评论不能为空', true);
        return;
      }
      submit.disabled = true;
      submit.textContent = '发送中…';
      try {
        const result = await api(`/api/recipes/${recipe.id}/comments`, { method: 'POST', body: { body } });
        comments.push(result.comment);
        textarea.value = '';
        drawComments();
        toast('评论已发布');
      } catch (error) {
        if (error.requiresLogin) {
          ctx.goLogin();
          return;
        }
        toast(error.message, true);
      } finally {
        submit.disabled = false;
        submit.textContent = '发评论';
      }
    });
  }

  /* ---------------- 组装 ---------------- */

  const bean = [recipe.bean.name, recipe.bean.roaster, recipe.bean.origin, recipe.bean.process, recipe.bean.roast]
    .filter(Boolean)
    .join(' · ');

  drawMeta();
  drawComments();

  ctx.view.append(
    h('article', { class: 'card detail' },
      recipe.status === 'hidden' ? h('p', { class: 'hidden-note', text: '这份配方已被隐藏，只有你和管理员能看到。' }) : null,
      h('div', { class: 'detail-head' },
        h('h2', { text: recipe.title }),
        recipe.method ? h('span', { class: 'badge', text: recipe.method }) : null,
      ),
      metaLine,
      bean ? h('p', { class: 'detail-bean', text: bean }) : null,
      recipe.tags.length > 0
        ? h('div', { class: 'tag-row' }, ...recipe.tags.map((tag) => h('span', { class: 'tag', text: `#${tag}` })))
        : null,
      h('div', { class: 'detail-card' }, recipe.preview ? renderRecipeCard(recipe.preview) : null),
      recipe.notes
        ? h('section', { class: 'notes' }, h('h3', { text: '冲煮笔记' }), h('p', { text: recipe.notes }))
        : null,
      h('div', { class: 'actions' },
        importButton,
        h('a', { class: 'btn', href: `/new?from=${recipe.id}`, text: '基于这份方案改一版' }),
        shareArea,
      ),
      tools.children.length > 0 ? tools : null,
    ),
    h('section', { class: 'card', id: 'comments' },
      h('div', { class: 'card-head' }, h('h2', { text: '评论' }), commentCount),
      commentForm ??
        h('p', { class: 'hint' },
          h('a', { href: `/login?next=${encodeURIComponent(location.pathname)}`, text: '登录' }),
          ' 后可以参与讨论。',
        ),
      commentList,
    ),
  );
}
