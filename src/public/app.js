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
};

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
  $('#f-dose').addEventListener('input', (e) => { state.plan.dose = e.target.value; schedulePreview(); });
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
  $('#f-cup').addEventListener('click', (e) => {
    const button = e.target.closest('[data-cup]');
    if (!button) return;
    state.plan.cupType = button.dataset.cup;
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
    state.plan = examplePlan();
    syncStaticInputs();
    renderPours();
    schedulePreview();
  });
  $('#reset-btn').addEventListener('click', () => {
    state.plan = emptyPlan();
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
      state.plan.pours[index].mode = button.dataset.mode;
    }
    renderPours();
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

  $('#create-btn').disabled = state.busy || state.errors.length > 0;
}

/* ---------------- 生成 ---------------- */

$('#create-btn').addEventListener('click', async () => {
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
  renderStaticControls();
  bindStaticInputs();
  bindPours();
  renderPours();
  renderHistory();
  runPreview();
}

init();
