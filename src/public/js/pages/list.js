import { api } from '../api.js';
import { emptyState, h, toast } from '../dom.js';
import { renderRecipeItem } from '../recipe-card.js';

const FILTER_KEYS = ['q', 'method', 'roast', 'process', 'cup', 'ratio'];
const SORTS = [
  ['new', '最新'],
  ['popular', '最多导入'],
  ['discussed', '最多讨论'],
];

/** 配方广场：搜索 + 筛选 + 排序，筛选条件写进地址栏，链接可以分享 */
export async function renderList(ctx) {
  const query = new URLSearchParams(location.search);
  const state = Object.fromEntries([...FILTER_KEYS, 'sort'].map((key) => [key, query.get(key) ?? '']));
  if (!SORTS.some(([key]) => key === state.sort)) state.sort = 'new';

  let page = 1;
  let items = [];
  let total = 0;
  let hasMore = false;
  let loading = false;
  let disposed = false;
  let searchTimer = null;

  const searchInput = h('input', {
    type: 'search',
    class: 'search',
    value: state.q,
    maxlength: 50,
    placeholder: '搜豆子、烘焙商、方法、笔记…',
    'aria-label': '搜索配方',
  });

  const select = (key, label, options) => {
    const node = h('select', { 'data-filter': key, 'aria-label': label },
      h('option', { value: '', text: label }),
      ...options.map(([value, text]) => h('option', { value, text, selected: state[key] === value })),
    );
    node.addEventListener('change', () => {
      state[key] = node.value;
      reload();
    });
    return node;
  };

  const filters = ctx.filters ?? { methods: [], roasts: [], processes: [] };
  const selects = [
    select('method', '冲煮方法', filters.methods.map((item) => [item, item])),
    select('roast', '烘焙度', filters.roasts.map((item) => [item, item])),
    select('process', '处理法', filters.processes.map((item) => [item, item])),
    select('cup', '滤杯', [['omni', 'Omni 滤杯'], ['other', '其他滤杯']]),
    select('ratio', '粉水比', [['lt12', '1:12 以下'], ['12to16', '1:12 – 1:16'], ['gt16', '1:16 以上']]),
  ];

  const sortBox = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': '排序' },
    ...SORTS.map(([key, label]) =>
      h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(state.sort === key),
        'data-sort': key,
        text: label,
      }),
    ),
  );
  sortBox.addEventListener('click', (event) => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    state.sort = button.dataset.sort;
    for (const item of sortBox.children) {
      item.setAttribute('aria-checked', String(item.dataset.sort === state.sort));
    }
    reload();
  });

  const clearButton = h('button', { type: 'button', class: 'link-btn', text: '清除筛选' });
  clearButton.addEventListener('click', () => {
    for (const key of FILTER_KEYS) state[key] = '';
    searchInput.value = '';
    for (const node of selects) node.value = '';
    reload();
  });

  const hasFilters = () => FILTER_KEYS.some((key) => state[key]);
  const details = h('details', { class: 'filter-more', open: hasFilters() },
    h('summary', { text: '筛选' }),
    h('div', { class: 'filter-grid' },
      ...selects,
    ),
  );

  const countLine = h('p', { class: 'hint list-count' });
  const listBox = h('div', { class: 'recipe-list' });
  const emptyBox = h('div');
  const moreButton = h('button', { type: 'button', class: 'btn block', text: '加载更多', hidden: true });

  function syncUrl() {
    const params = new URLSearchParams();
    for (const key of [...FILTER_KEYS, 'sort']) {
      if (state[key] && !(key === 'sort' && state.sort === 'new')) params.set(key, state[key]);
    }
    const search = params.toString();
    history.replaceState(null, '', search ? `/?${search}` : '/');
  }

  function draw() {
    listBox.replaceChildren(...items.map(renderRecipeItem));
    countLine.textContent = total > 0 ? `共 ${total} 份配方` : '';
    moreButton.hidden = !hasMore;
    moreButton.disabled = loading;
    clearButton.hidden = !hasFilters();
    details.open = details.open || hasFilters();

    if (items.length === 0 && !loading) {
      emptyBox.replaceChildren(
        hasFilters()
          ? emptyState('没有符合条件的配方，换个筛选条件试试')
          : h('div', { class: 'empty' },
              h('p', { text: '还没有人发配方，来发第一份吧。' }),
              h('a', { class: 'btn primary', href: '/new', text: '发布配方' }),
            ),
      );
    } else {
      emptyBox.replaceChildren();
    }
  }

  async function load(append) {
    loading = true;
    draw();
    const params = new URLSearchParams({ page: String(page), sort: state.sort });
    for (const key of FILTER_KEYS) {
      if (state[key]) params.set(key, state[key]);
    }
    try {
      const data = await api(`/api/recipes?${params}`);
      if (disposed) return;
      items = append ? [...items, ...data.items] : data.items;
      total = data.total;
      hasMore = data.hasMore;
    } catch (error) {
      if (!disposed) toast(error.message, true);
    } finally {
      loading = false;
      if (!disposed) draw();
    }
  }

  function reload() {
    page = 1;
    syncUrl();
    load(false);
  }

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = searchInput.value.trim();
      reload();
    }, 350);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(searchTimer);
    state.q = searchInput.value.trim();
    reload();
  });

  moreButton.addEventListener('click', () => {
    page += 1;
    load(true);
  });

  ctx.view.append(
    h('section', { class: 'card filters' },
      searchInput,
      details,
      h('div', { class: 'filter-foot' }, sortBox, clearButton),
    ),
    countLine,
    listBox,
    emptyBox,
    moreButton,
  );

  await load(false);

  return () => {
    disposed = true;
    clearTimeout(searchTimer);
  };
}
