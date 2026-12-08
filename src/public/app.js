import { clampDose, convertPourMode, cumulativeTotal, scalePours } from './plan-math.js';

const $ = (selector, root = document) => root.querySelector(selector);

const HISTORY_KEY = 'xbloom-recipe-history';
const MAX_HISTORY = 20;

function examplePlan() {
  return {
    name: '',
    color: '#C9D5B8',
    cupType: 'other',
    dose: '15',
    grindMode: 'c40',
    grind: '20',
    bypass: { enabled: false, volume: '5', temperature: '85' },
    pours: [
      { name: 'Bloom', mode: 'add', water: '30', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '30', vibrateBefore: false, vibrateAfter: false },
      { name: 'Pour 2', mode: 'to', water: '150', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '10', vibrateBefore: false, vibrateAfter: false },
      { name: 'Pour 3', mode: 'to', water: '225', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '0', vibrateBefore: false, vibrateAfter: false },
    ],
  };
}

function emptyPlan() {
  return {
    name: '',
    color: '#C9D5B8',
    cupType: 'other',
    dose: '',
    grindMode: 'c40',
    grind: '',
    bypass: { enabled: false, volume: '5', temperature: '85' },
    pours: [
      { name: '', mode: 'add', water: '', flowRate: '3.5', temperature: '92', pattern: '2', pausing: '0', vibrateBefore: false, vibrateAfter: false },
    ],
  };
}

const state = {
  options: null,
  session: { loggedIn: false },
  plan: examplePlan(),
  preview: null,
  errors: [],
  warnings: [],
  busy: false,
  templates: [],
  providers: [],
  providerKey: 'coding',
  /** 粉水比锚点：解析结果 / 模板 / 你亲手填的那个值。改各段水量不会改它 */
  anchorRatio: null,
  /** 各段合计和锚点对不上的差额；有值时拦住生成 */
  mismatch: null,
};

/* ---------------- 水量联动 ---------------- */

/** 实际会生效的粉量：超出当前滤杯范围时按服务端同样的规则夹紧 */
function effectiveDose(value = state.plan.dose) {
  const range = state.options?.CUP_TYPES?.[state.plan.cupType]?.dose;
  return range ? clampDose(value, range) : value;
}

const fmtRatio = (value) => String(Math.round(value * 100) / 100);

/**
 * 各段合计和「粉量 × 粉水比」对不上时返回差额。
 * 粉水比是锚点（解析结果、模板或你亲手填的那个值），改各段水量不会改它，
 * 免得按自己的理解改一段就把原来的比例弄丢了。
 */
function ratioMismatch() {
  const dose = Number(effectiveDose());
  const total = cumulativeTotal(state.plan.pours);
  const anchor = state.anchorRatio;
  if (!(anchor > 0) || !(dose > 0) || !(total > 0)) return null;

  const expected = dose * anchor;
  if (Math.abs(expected - total) <= 1) return null;
  return {
    dose: Math.round(dose * 10) / 10,
    total: Math.round(total),
    expected: Math.round(expected),
    anchor,
    derived: Math.round((total / dose) * 100) / 100,
  };
}

/** 刷新粉水比输入框、总注水量提示和对不上的警告 */
function refreshRatioUI() {
  const total = cumulativeTotal(state.plan.pours);
  const mismatch = ratioMismatch();
  state.mismatch = mismatch;

  // 传给服务端的粉水比始终是锚点，让它的校验和这里的警告口径一致
  if (state.anchorRatio > 0) state.plan.ratio = state.anchorRatio;
  else delete state.plan.ratio;

  const input = $('#f-ratio');
  if (document.activeElement !== input) {
    input.value = state.anchorRatio > 0 ? fmtRatio(state.anchorRatio) : '';
  }
  $('#water-hint').textContent = total > 0 ? `总注水量 ${Math.round(total)} ml` : '';

  const box = $('#ratio-warning');
  box.hidden = !mismatch;
  if (mismatch) {
    $('#ratio-warning-text').textContent =
      `各段合计 ${mismatch.total} ml，但 ${mismatch.dose}g × 1:${fmtRatio(mismatch.anchor)} = ${mismatch.expected} ml。` +
      `照现在生成，粉水比会变成 1:${mismatch.derived}，和原来的 1:${fmtRatio(mismatch.anchor)} 不一致。`;
    $('#fix-rescale').textContent = `按 1:${fmtRatio(mismatch.anchor)} 重新分配各段`;
    $('#fix-adopt').textContent = `把粉水比改成 1:${mismatch.derived}`;
  }
}

/** 载入一份新方案时定锚点：各段自洽就用实际比例；原文另给了比例且对不上，就以原文为准并警告 */
function anchorFromPlan(plan) {
  state.plan = { ...plan };
  const dose = Number(effectiveDose());
  const total = cumulativeTotal(state.plan.pours ?? []);
  const stated = Number(plan.ratio);

  if (stated > 0 && dose > 0 && total > 0 && Math.abs(dose * stated - total) > 1) {
    state.anchorRatio = stated;
  } else {
    state.anchorRatio = dose > 0 && total > 0 ? total / dose : null;
  }
}

/** 把各段缩放到「粉量 × 粉水比」，返回是否真的改了 */
function scaleToRatio(dose, ratio) {
  const scaled = scalePours(state.plan.pours, dose * ratio);
  if (scaled) renderPours();
  return scaled;
}

/* ---------------- 工具 ---------------- */

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.requiresLogin = Boolean(data.requiresLogin);
    error.errors = data.errors ?? [];
    throw error;
  }
  return data;
}

let toastTimer;
function showToast(message, isError = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5000);
}

function h(tag, attrs = {}, ...children) {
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

/* ---------------- 账号 ---------------- */

function renderAccount() {
  const loggedIn = state.session.loggedIn;
  $('#login-form').hidden = loggedIn;
  $('#account-view').hidden = !loggedIn;
  $('#account-chip').hidden = !loggedIn;
  if (loggedIn) {
    const label = state.session.email || state.session.showName || '已登录';
    $('#account-email').textContent = label;
    $('#account-chip').textContent = label;
  }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('#login-btn');
  button.disabled = true;
  button.textContent = '登录中…';
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: { email: form.email.value.trim(), password: form.password.value },
    });
    state.session = data.session;
    form.reset();
    renderAccount();
    showToast('登录成功');
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = '登录';
  }
});

$('#logout-btn').addEventListener('click', async () => {
  try {
    const data = await api('/api/logout', { method: 'POST' });
    state.session = data.session;
    renderAccount();
  } catch (error) {
    showToast(error.message, true);
  }
});

/* ---------------- 表单：静态部分 ---------------- */

function renderStaticControls() {
  const { COLORS, CUP_TYPES, FLOW_RATES } = state.options;

  const colorBox = $('#f-colors');
  colorBox.replaceChildren(
    ...COLORS.map((color) =>
      h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(state.plan.color === color),
        'aria-label': `配色 ${color}`,
        style: `background:${color}`,
        'data-color': color,
      }),
    ),
  );

  const cupBox = $('#f-cup');
  cupBox.replaceChildren(
    ...Object.entries(CUP_TYPES).map(([key, cup]) =>
      h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(state.plan.cupType === key),
        'data-cup': key,
        text: `${cup.label}（${cup.dose[0]}–${cup.dose[1]}g）`,
      }),
    ),
  );

  const grindBox = $('#f-grind-mode');
  grindBox.replaceChildren(
    ...[
      ['c40', 'C40'],
      ['xbloom', 'xbloom'],
    ].map(([key, label]) =>
      h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(state.plan.grindMode === key),
        'data-grind-mode': key,
        text: label,
      }),
    ),
  );

  state.flowRates = FLOW_RATES;
  syncStaticInputs();
}

function syncStaticInputs() {
  const plan = state.plan;
  $('#f-name').value = plan.name;
  $('#f-dose').value = plan.dose;
  $('#f-grind').value = plan.grind;
  $('#f-bypass-enabled').checked = plan.bypass.enabled;
  $('#f-bypass-volume').value = plan.bypass.volume;
  $('#f-bypass-temp').value = plan.bypass.temperature;
  $('#bypass-fields').hidden = !plan.bypass.enabled;

  for (const button of $('#f-colors').children) {
    button.setAttribute('aria-checked', String(button.dataset.color === plan.color));
  }
  for (const button of $('#f-cup').children) {
    button.setAttribute('aria-checked', String(button.dataset.cup === plan.cupType));
  }
  for (const button of $('#f-grind-mode').children) {
    button.setAttribute('aria-checked', String(button.dataset.grindMode === plan.grindMode));
  }
  updateGrindHint();
  refreshRatioUI();
}

function updateGrindHint() {
  const { grindMode, grind } = state.plan;
  const value = Number.parseFloat(grind);
  const hint = $('#grind-hint');
  if (!Number.isFinite(value)) {
    hint.textContent = grindMode === 'c40' ? 'C40 刻度 × 2 = xbloom 刻度' : '直接填 xbloom 刻度';
    return;
  }
  hint.textContent =
    grindMode === 'c40'
      ? `C40 ${value} → xbloom 刻度 ${Math.round(value * 2)}`
      : `xbloom 刻度 ${Math.round(value)}（相当于 C40 ${(value / 2).toFixed(1)}）`;
}

function bindStaticInputs() {
  $('#f-name').addEventListener('input', (e) => { state.plan.name = e.target.value; schedulePreview(); });

  // 改粉量：保持粉水比，各段等比缩放。超出滤杯范围时按夹紧后的粉量缩放，
  // 这样表单里的注水量和实际会生成的配方一致。
  // 各段已经和粉水比对不上时不动各段，免得把你手工调的水量冲掉。
  $('#f-dose').addEventListener('input', (e) => {
    const dose = Number(effectiveDose(e.target.value));
    if (!state.mismatch && state.anchorRatio && dose > 0) scaleToRatio(dose, state.anchorRatio);
    state.plan.dose = e.target.value;
    refreshRatioUI();
    schedulePreview();
  });
  // 失焦时把超范围的粉量写回夹紧后的值
  $('#f-dose').addEventListener('change', () => {
    const clamped = effectiveDose();
    if (clamped === state.plan.dose) return;
    state.plan.dose = clamped;
    $('#f-dose').value = clamped;
    refreshRatioUI();
    schedulePreview();
  });

  // 改粉水比：这是显式意图，各段缩放到新的总注水量
  $('#f-ratio').addEventListener('input', (e) => {
    const ratio = Number(e.target.value);
    const dose = Number(effectiveDose());
    if (ratio > 0 && dose > 0) {
      state.anchorRatio = ratio;
      scaleToRatio(dose, ratio);
    }
    refreshRatioUI();
    schedulePreview();
  });

  // 对不上时的两个一键修复
  $('#fix-rescale').addEventListener('click', () => {
    const dose = Number(effectiveDose());
    if (state.anchorRatio && dose > 0) scaleToRatio(dose, state.anchorRatio);
    refreshRatioUI();
    schedulePreview();
  });
  $('#fix-adopt').addEventListener('click', () => {
    const dose = Number(effectiveDose());
    const total = cumulativeTotal(state.plan.pours);
    if (dose > 0 && total > 0) state.anchorRatio = total / dose;
    refreshRatioUI();
    schedulePreview();
  });

  $('#f-grind').addEventListener('input', (e) => { state.plan.grind = e.target.value; updateGrindHint(); schedulePreview(); });
  $('#f-bypass-enabled').addEventListener('change', (e) => {
    state.plan.bypass.enabled = e.target.checked;
    $('#bypass-fields').hidden = !e.target.checked;
    schedulePreview();
  });
  $('#f-bypass-volume').addEventListener('input', (e) => { state.plan.bypass.volume = e.target.value; schedulePreview(); });
  $('#f-bypass-temp').addEventListener('input', (e) => { state.plan.bypass.temperature = e.target.value; schedulePreview(); });

  $('#f-colors').addEventListener('click', (e) => {
    const button = e.target.closest('[data-color]');
    if (!button) return;
    state.plan.color = button.dataset.color;
    syncStaticInputs();
    schedulePreview();
  });

  // 换滤杯：粉量超出新滤杯范围就夹回来，并按粉水比缩放各段
  $('#f-cup').addEventListener('click', (e) => {
    const button = e.target.closest('[data-cup]');
    if (!button) return;
    state.plan.cupType = button.dataset.cup;
    const clamped = effectiveDose();
    if (clamped !== state.plan.dose) {
      const dose = Number(clamped);
      if (!state.mismatch && state.anchorRatio && dose > 0) scaleToRatio(dose, state.anchorRatio);
      state.plan.dose = clamped;
    }
    syncStaticInputs();
    schedulePreview();
  });

  $('#f-grind-mode').addEventListener('click', (e) => {
    const button = e.target.closest('[data-grind-mode]');
    if (!button) return;
    state.plan.grindMode = button.dataset.grindMode;
    syncStaticInputs();
    schedulePreview();
  });

  $('#example-btn').addEventListener('click', () => {
    anchorFromPlan(examplePlan());
    syncStaticInputs();
    renderPours();
    schedulePreview();
  });
  $('#reset-btn').addEventListener('click', () => {
    anchorFromPlan(emptyPlan());
    syncStaticInputs();
    renderPours();
    schedulePreview();
  });
}

/* ---------------- 注水段 ---------------- */

function renderPours() {
  const { PATTERNS, LIMITS, FLOW_RATES } = state.options;
  const container = $('#pours');

  container.replaceChildren(
    ...state.plan.pours.map((pour, index) =>
      h('div', { class: 'pour' },
        h('div', { class: 'pour-head' },
          h('span', { class: 'pour-index', text: `${index + 1}` }),
          h('input', {
            type: 'text',
            maxlength: '20',
            placeholder: index === 0 ? 'Bloom' : `Pour ${index + 1}`,
            value: pour.name,
            'data-index': index,
            'data-key': 'name',
            'aria-label': `第 ${index + 1} 段名称`,
          }),
          h('button', {
            type: 'button',
            class: 'icon-btn',
            'data-action': 'remove',
            'data-index': index,
            'aria-label': `删除第 ${index + 1} 段`,
            text: '×',
          }),
        ),
        h('div', { class: 'pour-grid' },
          h('label', { class: 'field' },
            h('span', { text: pour.mode === 'to' ? '注水至累计 (ml)' : '本段水量 (ml)' }),
            h('input', {
              type: 'number',
              inputmode: 'decimal',
              step: '1',
              min: '0',
              value: pour.water,
              'data-index': index,
              'data-key': 'water',
            }),
          ),
          h('div', { class: 'field' },
            h('span', { text: '水量写法' }),
            h('div', { class: 'segmented' },
              ...[
                ['add', '本段'],
                ['to', '累计到'],
              ].map(([mode, label]) =>
                h('button', {
                  type: 'button',
                  role: 'radio',
                  'aria-checked': String(pour.mode === mode),
                  'data-action': 'mode',
                  'data-mode': mode,
                  'data-index': index,
                  text: label,
                }),
              ),
            ),
          ),
          h('label', { class: 'field' },
            h('span', { text: '水温 (℃)' }),
            h('input', {
              type: 'number',
              inputmode: 'decimal',
              step: '1',
              min: '0',
              value: pour.temperature,
              'data-index': index,
              'data-key': 'temperature',
            }),
          ),
          h('label', { class: 'field' },
            h('span', { text: '流速' }),
            h('select', { 'data-index': index, 'data-key': 'flowRate' },
              ...FLOW_RATES.map((rate) =>
                h('option', { value: String(rate), selected: Number(pour.flowRate) === rate, text: `${rate.toFixed(1)} ml/s` }),
              ),
            ),
          ),
          h('label', { class: 'field' },
            h('span', { text: '注水方式' }),
            h('select', { 'data-index': index, 'data-key': 'pattern' },
              ...PATTERNS.map((pattern) =>
                h('option', { value: String(pattern.id), selected: Number(pour.pattern) === pattern.id, text: pattern.label }),
              ),
            ),
          ),
          h('label', { class: 'field' },
            h('span', { text: '注后等待 (秒)' }),
            h('input', {
              type: 'number',
              inputmode: 'numeric',
              step: '1',
              min: '0',
              max: String(LIMITS.pausing[1]),
              value: pour.pausing,
              'data-index': index,
              'data-key': 'pausing',
            }),
          ),
        ),
        h('div', { class: 'pour-flags' },
          h('label', {},
            h('input', {
              type: 'checkbox',
              checked: pour.vibrateBefore,
              'data-index': index,
              'data-key': 'vibrateBefore',
            }),
            '注水前振动',
          ),
          h('label', {},
            h('input', {
              type: 'checkbox',
              checked: pour.vibrateAfter,
              'data-index': index,
              'data-key': 'vibrateAfter',
            }),
            '注水后振动',
          ),
        ),
      ),
    ),
  );

  $('#pour-count').textContent = `${state.plan.pours.length} / ${LIMITS.maxPours} 段`;
  $('#add-pour-btn').disabled = state.plan.pours.length >= LIMITS.maxPours;
}

function bindPours() {
  const container = $('#pours');

  const onInput = (event) => {
    const target = event.target;
    const key = target.dataset.key;
    if (!key) return;
    const pour = state.plan.pours[Number(target.dataset.index)];
    if (!pour) return;
    pour[key] = target.type === 'checkbox' ? target.checked : target.value;
    // 手动改水量不改粉水比锚点，只刷新「对不上」的警告
    if (key === 'water') refreshRatioUI();
    schedulePreview();
  };
  container.addEventListener('input', onInput);
  container.addEventListener('change', onInput);

  container.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const index = Number(button.dataset.index);
    if (button.dataset.action === 'remove') {
      if (state.plan.pours.length === 1) {
        showToast('至少要保留一段注水', true);
        return;
      }
      state.plan.pours.splice(index, 1);
    } else if (button.dataset.action === 'mode') {
      // 换写法时保持这一段实际注入的水量不变
      convertPourMode(state.plan.pours, index, button.dataset.mode);
    }
    renderPours();
    refreshRatioUI();
    schedulePreview();
  });

  $('#add-pour-btn').addEventListener('click', () => {
    const { LIMITS, FLOW_RATES } = state.options;
    if (state.plan.pours.length >= LIMITS.maxPours) return;
    state.plan.pours.push({
      name: '',
      mode: 'add',
      water: '50',
      flowRate: String(FLOW_RATES[FLOW_RATES.length - 1]),
      temperature: '92',
      pattern: '2',
      pausing: '0',
      vibrateBefore: false,
      vibrateAfter: false,
    });
    renderPours();
    refreshRatioUI();
    schedulePreview();
  });
}

/* ---------------- 预览 ---------------- */

let previewTimer;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, 250);
}

async function runPreview() {
  try {
    const data = await api('/api/preview', { method: 'POST', body: { plan: state.plan } });
    state.preview = data.preview;
    state.errors = data.errors;
    state.warnings = data.warnings;
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  renderPreview();
}

function renderPreview() {
  const box = $('#preview');
  const issues = $('#issues');
  const preview = state.preview;

  if (!preview) {
    box.replaceChildren(h('div', { class: 'empty', text: '填好上面的方案，这里会显示 xbloom 里的样子' }));
    issues.replaceChildren();
    return;
  }

  const maxVolume = Math.max(...preview.pours.map((p) => p.volume), 1);
  const card = h('div', { class: 'recipe-card', style: `background:${preview.color}` },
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

  box.replaceChildren(card);

  issues.replaceChildren(
    ...state.errors.map((message) => h('li', { class: 'error', text: message })),
    ...state.warnings.map((message) => h('li', { text: message })),
  );

  $('#create-btn').disabled = state.busy || state.errors.length > 0 || Boolean(state.mismatch);
}

/* ---------------- 生成 ---------------- */

$('#create-btn').addEventListener('click', async () => {
  if (state.mismatch) {
    showToast('各段合计和粉水比对不上，先在上面选一种修复方式', true);
    $('#ratio-warning').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  if (!state.session.loggedIn) {
    showToast('先登录 xbloom 账号，配方才能建到你的 App 里', true);
    $('#account-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const button = $('#create-btn');
  state.busy = true;
  button.disabled = true;
  button.textContent = '正在生成…';

  try {
    const data = await api('/api/create', { method: 'POST', body: { plan: state.plan } });
    showResult(data);
    if (data.shareLink) {
      pushHistory({ name: data.preview.name, link: data.shareLink, at: Date.now() });
    }
  } catch (error) {
    if (error.requiresLogin) {
      state.session = { loggedIn: false };
      renderAccount();
    }
    const detail = error.errors?.length ? `：${error.errors.join('；')}` : '';
    showToast(`${error.message}${detail}`, true);
  } finally {
    state.busy = false;
    button.textContent = '生成 xbloom 配方并拿分享链接';
    renderPreview();
  }
});

function showResult(data) {
  const card = $('#result-card');
  card.hidden = false;

  $('#result-note').textContent = data.shareLink
    ? `已经建到你的 xbloom 账号（配方 ID ${data.tableId}），下面是服务端生成的分享链接。`
    : `已经建到你的 xbloom 账号（配方 ID ${data.tableId}），但服务端这次没返回分享链接。`;

  const hasLink = Boolean(data.shareLink);
  $('#result-link').value = data.shareLink || '';
  $('#result-link').parentElement.hidden = !hasLink;
  $('.qr-row').hidden = !hasLink;
  if (hasLink) {
    $('#open-link').href = data.shareLink;
    $('#result-qr').src = `/api/qr?text=${encodeURIComponent(data.shareLink)}`;
  }

  $('#result-warnings').replaceChildren(...data.warnings.map((message) => h('li', { text: message })));
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast('配方已生成');
}

$('#copy-btn').addEventListener('click', async () => {
  const input = $('#result-link');
  try {
    await navigator.clipboard.writeText(input.value);
    showToast('链接已复制');
  } catch {
    input.select();
    showToast('已选中链接，长按或 Ctrl/Cmd+C 复制');
  }
});

/* ---------------- 历史 ---------------- */

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pushHistory(entry) {
  const list = [entry, ...loadHistory().filter((item) => item.link !== entry.link)].slice(0, MAX_HISTORY);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  renderHistory();
}

function renderHistory() {
  const list = loadHistory();
  $('#history-card').hidden = list.length === 0;
  $('#history').replaceChildren(
    ...list.map((item) =>
      h('li', {},
        h('div', { class: 'h-main' },
          h('div', { class: 'h-name', text: item.name }),
          h('div', { class: 'h-time', text: new Date(item.at).toLocaleString('zh-CN') }),
        ),
        h('a', { class: 'btn tiny', href: item.link, target: '_blank', rel: 'noopener', text: '打开' }),
      ),
    ),
  );
}

$('#clear-history-btn').addEventListener('click', () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
});

/* ---------------- 自动转换 ---------------- */

const CONFIDENCE_LABEL = { high: '置信度高', medium: '置信度中', low: '置信度低' };

function bindTabs() {
  const tabs = document.querySelectorAll('#auto-card [role="tab"]');
  const panels = document.querySelectorAll('#auto-card .tab-panel');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      for (const other of tabs) other.setAttribute('aria-selected', String(other === tab));
      for (const panel of panels) panel.hidden = panel.dataset.panel !== tab.dataset.tab;
    });
  }
}

function openSettings() {
  $('#settings-box').hidden = false;
  $('#settings-toggle').setAttribute('aria-expanded', 'true');
}

/** 智谱的 API Key 是 id.secret 两段式，没有点号多半是复制不全 */
function keyFormatWarning(key) {
  if (!key) return '';
  return key.includes('.') ? '' : '这个 Key 中间没有点号，智谱的 API Key 是 id.secret 两段式，可能没复制全';
}

function bindSettings() {
  $('#settings-toggle').addEventListener('click', () => {
    const box = $('#settings-box');
    box.hidden = !box.hidden;
    $('#settings-toggle').setAttribute('aria-expanded', String(!box.hidden));
  });

  $('#s-provider').addEventListener('click', (event) => {
    const button = event.target.closest('[data-provider]');
    if (!button) return;
    state.providerKey = button.dataset.provider;
    renderProviderButtons();
    const provider = state.providers.find((item) => item.key === state.providerKey);
    if (provider) {
      // 换接入方式时把模型名换成该端点的推荐值
      $('#s-vision').value = provider.models.parse;
      $('#s-search').value = provider.models.search;
    }
  });

  $('#s-save').addEventListener('click', async () => {
    const body = {
      provider: state.providerKey,
      visionModel: $('#s-vision').value.trim(),
      searchModel: $('#s-search').value.trim(),
    };
    const key = $('#s-key').value.trim();
    if (key) body.zhipuApiKey = key;
    try {
      const data = await api('/api/settings', { method: 'POST', body });
      applySettingsView(data);
      $('#s-key').value = '';
      showToast(keyFormatWarning(key) || (data.hasKey ? '设置已保存' : '设置已保存（还没填 API Key）'), Boolean(keyFormatWarning(key)));
      if (data.hasKey) $('#settings-box').hidden = true;
    } catch (error) {
      showToast(error.message, true);
    }
  });

  $('#s-test').addEventListener('click', async () => {
    const button = $('#s-test');
    const key = $('#s-key').value.trim();
    button.disabled = true;
    button.textContent = '测试中…';
    try {
      if (key) {
        // 先把当前填的 Key 存下来再测，不然测的是旧 Key
        await api('/api/settings', { method: 'POST', body: { zhipuApiKey: key } });
        $('#s-key').value = '';
      }
      const data = await api('/api/settings/test', { method: 'POST', body: { model: $('#s-vision').value.trim() } });
      renderTestResult(data);
    } catch (error) {
      renderTestResult({ ok: false, error: error.message });
    } finally {
      button.disabled = false;
      button.textContent = '测试连接';
    }
  });
}

function renderProviderButtons() {
  $('#s-provider').replaceChildren(
    ...state.providers.map((provider) =>
      h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(provider.key === state.providerKey),
        'data-provider': provider.key,
        text: provider.label,
      }),
    ),
  );
  const current = state.providers.find((item) => item.key === state.providerKey);
  $('#s-endpoint').textContent = current ? `端点：${current.baseUrl}` : '';
}

function renderTestResult(data) {
  const box = $('#s-result');
  box.hidden = false;
  box.className = `test-result ${data.ok ? 'ok' : 'bad'}`;

  const probes = data.probes ?? [];
  if (probes.length === 0) {
    box.replaceChildren(h('strong', { text: '连不上' }), h('p', { text: data.error || '未知错误' }));
    return;
  }

  const working = probes.filter((probe) => probe.ok);
  box.replaceChildren(
    h('strong', { text: data.ok ? '连接正常' : working.length ? '当前接入方式不通，但换一种能用' : '三种接入方式都不通' }),
    ...probes.map((probe) =>
      h('p', {},
        h('span', { text: probe.ok ? '✓ ' : '✗ ' }),
        h('span', { text: `${probe.label}（${probe.model}）：` }),
        h('span', { text: probe.ok ? `模型回了「${probe.reply || 'OK'}」` : probe.error }),
        probe.ok && probe.key !== data.provider
          ? h('button', {
              type: 'button',
              class: 'btn tiny',
              'data-switch': probe.key,
              text: '改用这个',
            })
          : null,
      ),
    ),
  );

  for (const button of box.querySelectorAll('[data-switch]')) {
    button.addEventListener('click', async () => {
      state.providerKey = button.dataset.switch;
      renderProviderButtons();
      const provider = state.providers.find((item) => item.key === state.providerKey);
      if (provider) {
        $('#s-vision').value = provider.models.parse;
        $('#s-search').value = provider.models.search;
      }
      try {
        applySettingsView(await api('/api/settings', { method: 'POST', body: { provider: state.providerKey } }));
        showToast(`已改用「${provider?.label ?? ''}」，再点一次测试连接确认`);
      } catch (error) {
        showToast(error.message, true);
      }
    });
  }
}

function applySettingsView(data) {
  state.providers = data.providers ?? [];
  state.providerKey = data.provider;
  renderProviderButtons();
  $('#s-vision').value = data.visionModel;
  $('#s-search').value = data.searchModel;
  $('#s-key').placeholder = data.hasKey
    ? `已保存 ${data.keyHint}，留空表示不改`
    : 'Coding Plan 的 Key 在 bigmodel.cn/apikey/coding-plan-per 新建';
}

async function loadSettings() {
  try {
    const data = await api('/api/settings');
    applySettingsView(data);
    if (!data.hasKey) openSettings();
  } catch {
    // 设置读不到不影响手动填表
  }
}

/** 把解析/套用得到的方案灌进表单，并展示模型的推断和来源 */
function fillPlan(plan, { title, notes = [], missing = [], confidence = null, sources = [] } = {}) {
  anchorFromPlan(plan);
  syncStaticInputs();
  renderPours();
  runPreview();

  $('#parse-result').hidden = false;
  $('#parse-title').textContent = title || '已填入下面的表单';

  const badge = $('#parse-confidence');
  badge.hidden = !confidence;
  if (confidence) {
    badge.textContent = CONFIDENCE_LABEL[confidence] ?? '';
    badge.className = `badge ${confidence === 'high' ? '' : confidence === 'medium' ? 'mid' : 'low'}`;
  }

  $('#parse-notes').replaceChildren(
    ...notes.map((message) => h('li', { text: `推断：${message}` })),
    ...missing.map((message) => h('li', { text: `原文没给：${message}` })),
  );

  const sourceList = $('#parse-sources');
  sourceList.hidden = sources.length === 0;
  sourceList.replaceChildren(
    ...sources.map((source) =>
      h('li', {},
        h('a', { href: source.url, target: '_blank', rel: 'noopener', text: source.title }),
        source.snippet ? h('span', { class: 'src-snippet', text: source.snippet }) : null,
      ),
    ),
  );

  $('#plan-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast('已填入表单，确认无误后点生成');
}

async function loadTemplates() {
  try {
    const { templates } = await api('/api/library');
    state.templates = templates;
  } catch (error) {
    showToast(`方案库加载失败：${error.message}`, true);
    return;
  }

  $('#templates').replaceChildren(
    ...state.templates.map((template) =>
      h('div', { class: 'template' },
        h('div', { class: 'template-head' },
          h('h3', { text: template.name }),
          h('span', { class: 'badge', text: template.roast }),
        ),
        h('p', { class: 'template-tag', text: template.tagline }),
        h('div', { class: 'template-foot' },
          h('div', { class: 'template-meta' },
            h('span', {}, h('b', { text: `${template.dose}g` })),
            h('span', {}, '1:', h('b', { text: String(template.ratio) })),
            h('span', {}, h('b', { text: `${template.temperature}℃` })),
            h('span', {}, 'C40 ', h('b', { text: String(template.grindC40) })),
            h('span', {}, h('b', { text: String(template.pours.length) }), ' 段'),
            template.source
              ? h('a', { href: template.source.url, target: '_blank', rel: 'noopener', text: '来源' })
              : null,
          ),
          h('button', {
            type: 'button',
            class: 'btn tiny primary',
            'data-template': template.id,
            text: '套用',
          }),
        ),
      ),
    ),
  );
}

$('#templates').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-template]');
  if (!button) return;
  const template = state.templates?.find((item) => item.id === button.dataset.template);
  button.disabled = true;
  try {
    const { plan } = await api('/api/library/apply', { method: 'POST', body: { id: button.dataset.template } });
    fillPlan(plan, {
      title: `已套用「${template?.name ?? ''}」，可以改粉量或刻度`,
      notes: template?.notes ? [template.notes] : [],
    });
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
});

async function runParse(button, { path, body, title }, busyLabel) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    const data = await api(path, { method: 'POST', body });
    fillPlan(data.plan, {
      title,
      notes: data.notes,
      missing: data.missing,
      confidence: data.confidence,
      sources: data.sources,
    });
  } catch (error) {
    showToast(error.message, true);
    if (/API Key/.test(error.message)) openSettings();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

/** 手机拍照动辄 3-8MB，先在浏览器里缩到长边 1600 再上传 */
function shrinkImage(file, maxSide = 1600, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('这个图片格式读不了'));
    };
    image.src = url;
  });
}

let photoBase64 = null;

function bindParseInputs() {
  $('#photo-input').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await shrinkImage(file);
      photoBase64 = dataUrl.split(',')[1];
      $('#photo-preview').src = dataUrl;
      $('#photo-preview').hidden = false;
      $('#photo-btn').disabled = false;
    } catch (error) {
      photoBase64 = null;
      $('#photo-btn').disabled = true;
      showToast(`读图失败：${error.message}`, true);
    }
  });

  $('#photo-btn').addEventListener('click', () => {
    if (!photoBase64) {
      showToast('先拍照或选一张图', true);
      return;
    }
    runParse(
      $('#photo-btn'),
      {
        path: '/api/parse/image',
        body: { image: photoBase64, hint: $('#photo-hint').value.trim() },
        title: '已从图片识别并填入',
      },
      '识别中…',
    ).finally(() => { $('#photo-btn').disabled = !photoBase64; });
  });

  $('#text-btn').addEventListener('click', () => {
    const text = $('#text-input').value.trim();
    if (!text) {
      showToast('先把冲煮方案文字贴进来', true);
      return;
    }
    runParse($('#text-btn'), { path: '/api/parse/text', body: { text }, title: '已从文字解析并填入' }, '解析中…');
  });

  $('#search-btn').addEventListener('click', () => {
    const query = $('#search-input').value.trim();
    if (!query) {
      showToast('先输入要搜的豆子或冲煮方法', true);
      return;
    }
    runParse(
      $('#search-btn'),
      { path: '/api/parse/search', body: { query }, title: `已按「${query}」的搜索结果填入` },
      '搜索中，可能要 20–40 秒…',
    );
  });

  $('#search-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('#search-btn').click();
    }
  });
}

/* ---------------- 启动 ---------------- */

async function init() {
  try {
    const data = await api('/api/config');
    state.options = data.options;
    state.session = data.session;
  } catch (error) {
    showToast(`初始化失败：${error.message}`, true);
    return;
  }
  renderAccount();
  anchorFromPlan(state.plan);
  renderStaticControls();
  bindStaticInputs();
  bindPours();
  bindTabs();
  bindSettings();
  bindParseInputs();
  renderPours();
  renderHistory();
  runPreview();
  loadSettings();
  loadTemplates();
}

init();
