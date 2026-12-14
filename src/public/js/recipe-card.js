import { formatTime, h } from './dom.js';

/** 水温只有三种形态：常温(20)、沸水(98)、具体温度 */
export function tempLabel(value) {
  if (value === 20) return '常温';
  if (value === 98) return '沸水';
  return value === null || value === undefined ? '—' : `${value}℃`;
}

/** 配方在 xbloom App 里长什么样：发布页的预览和详情页共用这一份 */
export function renderRecipeCard(preview) {
  const maxVolume = Math.max(...preview.pours.map((p) => p.volume), 1);
  return h('div', { class: 'recipe-card', style: `background:${preview.color}` },
    h('h3', { text: preview.name }),
    h('div', { class: 'recipe-meta' },
      h('span', {}, h('b', { text: `${preview.dose ?? '—'}g` }), ' 粉'),
      h('span', {}, '1:', h('b', { text: preview.ratio ?? '—' })),
      h('span', {}, h('b', { text: `${preview.totalWater}ml` }), ' 水'),
      h('span', {}, '刻度 ', h('b', { text: preview.grinderSize ?? '—' })),
      h('span', { text: preview.cupLabel }),
    ),
    ...preview.pours.map((pour) =>
      h('div', { class: 'pour-line' },
        h('div', { class: 'pour-line-top' },
          h('span', { class: 'name', text: pour.name }),
          h('span', {
            class: 'spec',
            text: `${pour.volume}ml · ${pour.temperatureLabel} · ${pour.flowRate.toFixed(1)}ml/s · ${pour.patternLabel}`,
          }),
        ),
        h('div', { class: 'pour-bar' }, h('i', { style: `width:${Math.max(4, (pour.volume / maxVolume) * 100)}%` })),
        h('div', {
          class: 'pour-cum',
          text: `累计 ${pour.cumulative}ml${pour.pausing ? ` · 等待 ${pour.pausing}s` : ''}${pour.vibrateBefore === 1 ? ' · 注前振动' : ''}${pour.vibrateAfter === 1 ? ' · 注后振动' : ''}`,
        }),
      ),
    ),
    preview.bypass.enabled
      ? h('div', { class: 'bypass-line', text: `旁路水 ${preview.bypass.volume}ml · ${preview.bypass.temp}℃` })
      : null,
  );
}

/** 列表里的一张配方卡片 */
export function renderRecipeItem(recipe) {
  const bean = [recipe.bean.name, recipe.bean.roaster, recipe.bean.origin, recipe.bean.process, recipe.bean.roast]
    .filter(Boolean)
    .join(' · ');

  return h('article', { class: 'recipe-item', style: `--tint:${recipe.color}` },
    h('a', { class: 'recipe-item-link', href: `/recipes/${recipe.id}` },
      h('div', { class: 'ri-head' },
        h('h3', { text: recipe.title }),
        recipe.method ? h('span', { class: 'badge', text: recipe.method }) : null,
        recipe.status === 'hidden' ? h('span', { class: 'badge low', text: '已隐藏' }) : null,
      ),
      bean ? h('p', { class: 'ri-bean', text: bean }) : null,
      h('div', { class: 'ri-params' },
        h('span', {}, h('b', { text: `${recipe.dose}g` }), ' 粉'),
        h('span', {}, '1:', h('b', { text: String(recipe.ratio) })),
        h('span', {}, h('b', { text: `${recipe.totalWater}ml` }), ' 水'),
        h('span', {}, h('b', { text: tempLabel(recipe.temperature) })),
        h('span', {}, '刻度 ', h('b', { text: String(recipe.grinderSize) })),
        h('span', {}, h('b', { text: String(recipe.pourCount) }), ' 段'),
      ),
      h('div', { class: 'ri-foot' },
        h('span', { text: recipe.author.name }),
        h('span', { text: formatTime(recipe.createdAt) }),
        h('span', { text: `${recipe.commentCount} 条评论` }),
        h('span', { text: `${recipe.importCount} 次导入` }),
      ),
    ),
  );
}
