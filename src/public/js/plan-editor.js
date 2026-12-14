import { clampDose, convertPourMode, cumulativeTotal, scalePours } from '../plan-math.js';
import { api } from './api.js';
import { h, toast } from './dom.js';
import { renderRecipeCard } from './recipe-card.js';

/**
 * 冲煮方案编辑器（自动转换 + 方案表单 + 预览），发布页和编辑页共用。
 * 用法：createPlanEditor(root, { options, aiAvailable, isAdmin, onState })
 *   getPlan()   取当前表单里的方案
 *   setPlan()   换一份方案（套用模板、解析结果、编辑已有配方时用）
 *   getState()  { preview, errors, warnings, mismatch }
 *   destroy()   离开页面时调用，停掉预览的定时器
 */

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

const CONFIDENCE_LABEL = { high: '置信度高', medium: '置信度中', low: '置信度低' };

export function createPlanEditor(root, { options, aiAvailable = false, isAdmin = false, onState = () => {} }) {
  const $ = (selector) => root.querySelector(selector);

  const state = {
    plan: examplePlan(),
    preview: null,
    errors: [],
    warnings: [],
    templates: [],
    providers: [],
    providerKey: 'coding',
    /** 粉水比锚点：解析结果 / 模板 / 你亲手填的那个值。改各段水量不会改它 */
    anchorRatio: null,
    /** 各段合计和锚点对不上的差额；有值时拦住发布 */
    mismatch: null,
  };

  let aiReady = aiAvailable;
  let previewTimer = null;
  let destroyed = false;
  let photoBase64 = null;

  const notify = () =>
    onState({ preview: state.preview, errors: state.errors, warnings: state.warnings, mismatch: state.mismatch });

  /* ---------------- 水量联动 ---------------- */

  /** 实际会生效的粉量：超出当前滤杯范围时按服务端同样的规则夹紧 */
  function effectiveDose(value = state.plan.dose) {
    const range = options?.CUP_TYPES?.[state.plan.cupType]?.dose;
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
        `照现在发布，粉水比会变成 1:${mismatch.derived}，和原来的 1:${fmtRatio(mismatch.anchor)} 不一致。`;
      $('#fix-rescale').textContent = `按 1:${fmtRatio(mismatch.anchor)} 重新分配各段`;
      $('#fix-adopt').textContent = `把粉水比改成 1:${mismatch.derived}`;
    }
    notify();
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

  /* ---------------- 表单：静态部分 ---------------- */

  function renderStaticControls() {
    const { COLORS, CUP_TYPES, FLOW_RATES } = options;

    $('#f-colors').replaceChildren(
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

    $('#f-cup').replaceChildren(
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

    $('#f-grind-mode').replaceChildren(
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

    options.FLOW_RATES = FLOW_RATES;
    syncStaticInputs();  }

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
    $('#f-name').addEventListener('input', (e) => {
      state.plan.name = e.target.value;
      schedulePreview();
    });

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

    $('#f-grind').addEventListener('input', (e) => {
      state.plan.grind = e.target.value;
      updateGrindHint();
      schedulePreview();
    });
    $('#f-bypass-enabled').addEventListener('change', (e) => {
      state.plan.bypass.enabled = e.target.checked;
      $('#bypass-fields').hidden = !e.target.checked;
      schedulePreview();
    });
    $('#f-bypass-volume').addEventListener('input', (e) => {
      state.plan.bypass.volume = e.target.value;
      schedulePreview();
    });
    $('#f-bypass-temp').addEventListener('input', (e) => {
      state.plan.bypass.temperature = e.target.value;
      schedulePreview();
    });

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
      setPlan(examplePlan());
    });
    $('#reset-btn').addEventListener('click', () => {
      setPlan(emptyPlan());
    });
  }

  /* ---------------- 注水段 ---------------- */

  function renderPours() {
    const { PATTERNS, LIMITS, FLOW_RATES } = options;

    $('#pours').replaceChildren(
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
          toast('至少要保留一段注水', true);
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
      const { LIMITS, FLOW_RATES } = options;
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

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, 250);
  }

  async function runPreview() {
    let data;
    try {
      data = await api('/api/preview', { method: 'POST', body: { plan: state.plan } });
    } catch (error) {
      if (!destroyed) toast(error.message, true);
      return;
    }
    if (destroyed) return;
    state.preview = data.preview;
    state.errors = data.errors;
    state.warnings = data.warnings;
    renderPreview();
  }

  function renderPreview() {
    const box = $('#preview');
    const issues = $('#issues');

    if (!state.preview) {
      box.replaceChildren(h('div', { class: 'empty', text: '填好上面的方案，这里会显示 xbloom 里的样子' }));
      issues.replaceChildren();
    } else {
      box.replaceChildren(renderRecipeCard(state.preview));
      issues.replaceChildren(
        ...state.errors.map((message) => h('li', { class: 'error', text: message })),
        ...state.warnings.map((message) => h('li', { text: message })),
      );
    }
    notify();
  }

  /* ---------------- 自动转换 ---------------- */

  function bindTabs() {
    const tabs = root.querySelectorAll('#auto-card [role="tab"]');
    const panels = root.querySelectorAll('#auto-card .tab-panel');
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        for (const other of tabs) other.setAttribute('aria-selected', String(other === tab));
        for (const panel of panels) panel.hidden = panel.dataset.panel !== tab.dataset.tab;
      });
    }
  }

  function syncAiAvailability() {
    $('#ai-off').hidden = aiReady;
    $('#text-btn').disabled = !aiReady;
    $('#search-btn').disabled = !aiReady;
    $('#photo-btn').disabled = !aiReady || !photoBase64;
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
    const toggle = $('#settings-toggle');
    toggle.hidden = !isAdmin;
    if (!isAdmin) return;

    toggle.addEventListener('click', () => {
      const box = $('#settings-box');
      box.hidden = !box.hidden;
      toggle.setAttribute('aria-expanded', String(!box.hidden));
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
        aiReady = data.hasKey;
        syncAiAvailability();
        toast(keyFormatWarning(key) || (data.hasKey ? '设置已保存' : '设置已保存（还没填 API Key）'), Boolean(keyFormatWarning(key)));
        if (data.hasKey) $('#settings-box').hidden = true;
      } catch (error) {
        toast(error.message, true);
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
          toast(`已改用「${provider?.label ?? ''}」，再点一次测试连接确认`);
        } catch (error) {
          toast(error.message, true);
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
    if (!isAdmin) return;
    try {
      const data = await api('/api/settings');
      if (destroyed) return;
      applySettingsView(data);
      if (!data.hasKey) openSettings();
    } catch {
      // 设置读不到不影响手动填表
    }
  }

  /** 把解析/套用得到的方案灌进表单，并展示模型的推断和来源 */
  function fillPlan(plan, { title, notes = [], missing = [], confidence = null, sources = [] } = {}) {
    setPlan(plan);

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
    toast('已填入表单，确认无误后再发布');
  }

  async function loadTemplates() {
    try {
      const { templates } = await api('/api/library');
      if (destroyed) return;
      state.templates = templates;
    } catch (error) {
      toast(`方案库加载失败：${error.message}`, true);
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
      if (destroyed) return;
      fillPlan(plan, {
        title: `已套用「${template?.name ?? ''}」，可以改粉量或刻度`,
        notes: template?.notes ? [template.notes] : [],
      });
    } catch (error) {
      toast(error.message, true);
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
      if (destroyed) return;
      fillPlan(data.plan, {
        title,
        notes: data.notes,
        missing: data.missing,
        confidence: data.confidence,
        sources: data.sources,
      });
    } catch (error) {
      toast(error.message, true);
      if (isAdmin && /API Key|模型/.test(error.message)) openSettings();
    } finally {
      button.disabled = false;
      button.textContent = original;
      syncAiAvailability();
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

  function bindParseInputs() {
    $('#photo-input').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await shrinkImage(file);
        photoBase64 = dataUrl.split(',')[1];
        $('#photo-preview').src = dataUrl;
        $('#photo-preview').hidden = false;
      } catch (error) {
        photoBase64 = null;
        toast(`读图失败：${error.message}`, true);
      }
      syncAiAvailability();
    });

    $('#photo-btn').addEventListener('click', () => {
      if (!photoBase64) {
        toast('先拍照或选一张图', true);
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
      );
    });

    $('#text-btn').addEventListener('click', () => {
      const text = $('#text-input').value.trim();
      if (!text) {
        toast('先把冲煮方案文字贴进来', true);
        return;
      }
      runParse($('#text-btn'), { path: '/api/parse/text', body: { text }, title: '已从文字解析并填入' }, '解析中…');
    });

    $('#search-btn').addEventListener('click', () => {
      const query = $('#search-input').value.trim();
      if (!query) {
        toast('先输入要搜的豆子或冲煮方法', true);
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

  /* ---------------- 对外接口 ---------------- */

  function setPlan(plan) {
    anchorFromPlan(plan);
    syncStaticInputs();
    renderPours();
    runPreview();
  }

  anchorFromPlan(state.plan);
  renderStaticControls();
  bindStaticInputs();
  bindPours();
  bindTabs();
  bindSettings();
  bindParseInputs();
  renderPours();
  syncAiAvailability();
  runPreview();
  loadTemplates();
  loadSettings();

  return {
    getPlan: () => structuredClone(state.plan),
    setPlan,
    getState: () => ({ preview: state.preview, errors: state.errors, warnings: state.warnings, mismatch: state.mismatch }),
    destroy() {
      destroyed = true;
      clearTimeout(previewTimer);
    },
  };
}
