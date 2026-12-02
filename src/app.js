/* Shop KPI Dashboard — Tableau data app (viz extension).
 * Loads three embedded datasources live through the Extensions API (queryAsync), then renders a
 * filter sidebar, a 3x3 KPI grid and a drill-down modal. KPI logic lives in engine.js; editable
 * status rules and KPI directions live in config.js.
 * Sandbox rules: errors are rendered on screen; no CDN; DOM built with createElement/textContent.
 */
(function () {
  'use strict';

  var root = document.getElementById('app');
  var CFG = window.SHOP_KPI_CONFIG, KE = window.KPIEngine;
  var DS = { facts: 'KPI Facts', customers: 'Customers', spend: 'Marketing Spend' };
  var FACT_DIMS = ['customer_id', 'month_key', 'category'];
  var FACT_MEAS = ['orders', 'orders_dedup', 'net_revenue', 'cost', 'units', 'returned_units', 'delivered', 'on_time', 'delivered_dedup', 'on_time_dedup'];

  var eng, state, defaults, openIdx = -1, lastFocus = null, cardsCache = [], activeTab = {}, pickerOpen = false, pickerYear = 0, showTable = false;
  var STAGE_W = 1200, STAGE_H = 800;
  var ui = {};

  // ------------------------------------------------------------------ helpers
  function extractData(result) { return result && Array.isArray(result.data) ? result.data : []; }
  function renderError(msg) {
    root.textContent = '';
    var p = document.createElement('p'); p.className = 'error';
    p.textContent = 'Live query unavailable: ' + msg; root.appendChild(p);
  }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k]; if (v === null || v === undefined || v === false) return;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, kids) {
    var e = document.createElementNS(SVGNS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }
  var ICONS = {
    check: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M8.5 12.3l2.4 2.4 4.8-5' }]],
    eye: [['path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
    alert: [['path', { d: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' }], ['path', { d: 'M12 9v4M12 17h.01' }]],
    minus: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M8 12h8' }]],
    info: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 16v-4M12 8h.01' }]],
    calendar: [['rect', { x: 3, y: 5, width: 18, height: 16, rx: 2 }], ['path', { d: 'M16 3v4M8 3v4M3 10h18' }]],
    reset: [['path', { d: 'M3 12a9 9 0 1 0 2.8-6.5' }], ['path', { d: 'M3 4v5h5' }]],
    chevDown: [['path', { d: 'M6 9l6 6 6-6' }]],
    chevLeft: [['path', { d: 'M15 18l-6-6 6-6' }]],
    chevRight: [['path', { d: 'M9 18l6-6-6-6' }]],
    up: [['path', { d: 'M12 19V5M5.5 11.5L12 5l6.5 6.5' }]],
    down: [['path', { d: 'M12 5v14M18.5 12.5L12 19l-6.5-6.5' }]],
    left: [['path', { d: 'M19 12H5M11.5 5.5L5 12l6.5 6.5' }]],
    right: [['path', { d: 'M5 12h14M12.5 5.5L19 12l-6.5 6.5' }]],
    x: [['path', { d: 'M18 6L6 18M6 6l12 12' }]]
  };
  function icon(name, cls) {
    return sv('svg', { 'class': 'ico' + (cls ? ' ' + cls : ''), viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
      ICONS[name].map(function (p) { return sv(p[0], p[1]); }));
  }
  var STATUS = {
    on: { label: 'On track', icon: 'check', cls: 'chip-on', line: '#457b9d', fill: '#ecf2f5' },
    watch: { label: 'Watch', icon: 'eye', cls: 'chip-watch', line: '#c97420', fill: '#fdeee2' },
    off: { label: 'Off track', icon: 'alert', cls: 'chip-off', line: '#e63946', fill: '#fcebec' },
    na: { label: 'No status', icon: 'minus', cls: 'chip-na', line: '#a8b4c4', fill: '#f0f3f6' }
  };
  function chip(status) { var s = STATUS[status]; return el('span', { 'class': 'chip ' + s.cls }, [icon(s.icon), el('span', { text: s.label })]); }
  function valueEl(unit, v, na) {
    if (na) return el('div', { 'class': 'value na' }, [el('span', { 'class': 'num', text: 'n/a' })]);
    var p = KE.valueParts(unit, v);
    return el('div', { 'class': 'value' }, [p.pre ? el('span', { 'class': 'pre', text: p.pre }) : null,
      el('span', { 'class': 'num', text: p.num }), p.suf ? el('span', { 'class': 'suf', text: p.suf }) : null]);
  }
  var FILTERS = [
    { key: 'region', label: 'Region', all: 'All regions' },
    { key: 'category', label: 'Product category', short: 'Category', all: 'All categories' },
    { key: 'platform', label: 'Platform', all: 'All platforms' },
    { key: 'custType', label: 'Customer type', all: 'All customers' },
    { key: 'channel', label: 'Acquisition channel', short: 'Channel', all: 'All channels' }
  ];
  function optLabel(key, v) {
    if (key === 'custType') return v === 'new' ? 'New' : 'Returning';
    if (key === 'platform' || key === 'channel') return eng.prettyKey(key, v);
    return v;
  }
  var IGNORED_BY_MARKETING = ['region', 'category', 'platform', 'custType'];
  var SCOPE_TEXT = 'Only Period and Acquisition channel apply. Marketing spend is recorded per month and channel, so ';
  function ignoredFilters(c) {
    if (!eng.rules[c.id].marketing) return [];
    return FILTERS.filter(function (f) { return IGNORED_BY_MARKETING.indexOf(f.key) >= 0 && state.filters[f.key] !== null; });
  }
  function ignoredSentence(list) {
    var names = list.map(function (f) { return f.short || f.label; });
    var joined = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    return joined + (names.length > 1 ? ' filters are' : ' filter is') + ' ignored.';
  }
  function activeFilters() { return FILTERS.filter(function (f) { return state.filters[f.key] !== null; }); }

  // ------------------------------------------------------------------ data loading
  function normalize(rows) {
    return rows.map(function (r) {
      var o = {}; Object.keys(r).forEach(function (k) { o[k.replace(/^(SUM|AGG|ATTR)\((.*)\)$/, '$2')] = r[k]; }); return o;
    });
  }
  function query(ds, dims, meas, filters) {
    var q = { fields: dims.map(function (f) { return { fieldCaption: f }; }).concat(meas.map(function (f) { return { fieldCaption: f, 'function': 'SUM' }; })) };
    if (filters) q.filters = filters;
    return ds.queryAsync(q).then(function (r) { return normalize(extractData(r)); });
  }
  function loadFacts(ds, years) {
    return query(ds, [], ['orders_dedup', 'net_revenue']).then(function (tot) {
      var expect = tot[0] || {};
      function check(rows) {
        var o = 0, r = 0; rows.forEach(function (x) { o += Number(x.orders_dedup) || 0; r += Number(x.net_revenue) || 0; });
        return Math.abs(o - Number(expect.orders_dedup)) < 0.5 && Math.abs(r - Number(expect.net_revenue)) < 1;
      }
      return query(ds, FACT_DIMS, FACT_MEAS).catch(function () { return null; }).then(function (rows) {
        if (rows && check(rows)) return rows;
        setLoading('Loading order facts by year…');
        return Promise.all(years.map(function (y) {
          return query(ds, FACT_DIMS, FACT_MEAS, [{ field: { fieldCaption: 'month_key' }, filterType: 'QUANTITATIVE_NUMERICAL',
            quantitativeFilterType: 'RANGE', min: y * 100 + 1, max: y * 100 + 12 }]);
        })).then(function (parts) {
          var all = [].concat.apply([], parts);
          if (!check(all)) throw new Error('KPI Facts returned incomplete rows (' + all.length + '); totals do not reconcile.');
          return all;
        });
      });
    });
  }
  function setLoading(msg) { root.textContent = ''; root.appendChild(el('div', { 'class': 'loading', role: 'status', text: msg })); }

  function boot() {
    if (!window.tableau || !tableau.extensions) { renderError('Extensions API not loaded'); return; }
    setLoading('Loading KPI data…');
    var dsMap = {};
    tableau.extensions.initializeAsync().then(function () {
      return tableau.extensions.workbook.getAllDataSourcesAsync();
    }).then(function (list) {
      Object.keys(DS).forEach(function (k) {
        dsMap[k] = (list || []).filter(function (d) { return d && d.name === DS[k]; })[0];
        if (!dsMap[k]) throw new Error('datasource "' + DS[k] + '" not found in the workbook');
      });
      return Promise.all([query(dsMap.customers, ['customer_id', 'oblast', 'platform', 'channel', 'first_order_month'], []),
        query(dsMap.spend, ['month_key', 'channel'], ['spend_uah'])]);
    }).then(function (res) {
      var years = Array.from(new Set(res[1].map(function (r) { return Math.floor(Number(r.month_key) / 100); }))).sort();
      return loadFacts(dsMap.facts, years).then(function (facts) { return { facts: facts, customers: res[0], spend: res[1] }; });
    }).then(function (raw) {
      eng = KE.create(raw, CFG);
      var lastKey = eng.months[eng.NM - 1];
      defaults = { endMonth: Math.min(CFG.defaultPeriod.endMonth, lastKey), length: CFG.defaultPeriod.length, comparison: CFG.defaultPeriod.comparison };
      state = { endMonth: defaults.endMonth, length: defaults.length, comparison: defaults.comparison,
        filters: { region: null, category: null, platform: null, custType: null, channel: null } };
      build();
      render();
    }).catch(function (err) { renderError((err && (err.message || err.errorCode)) || String(err)); });
  }

  // ------------------------------------------------------------------ layout
  function build() {
    root.textContent = '';
    ui.badge = el('span', { 'class': 'badge', 'aria-label': 'active filters' });
    var head = el('div', { 'class': 'sb-head' }, [
      el('h2', { 'class': 'sb-title' }, ['Filters', ui.badge]),
      el('button', { 'class': 'reset', type: 'button', onclick: resetAll }, [icon('reset'), 'Reset'])
    ]);
    // period
    ui.presets = el('div', { 'class': 'seg', role: 'radiogroup', 'aria-label': 'Period length' },
      [1, 3, 6, 12].map(function (n) {
        return el('button', { type: 'button', role: 'radio', 'data-n': n, text: n + 'M', onclick: function () { setLength(n); } });
      }));
    ui.dateText = el('span');
    ui.dateBtn = el('button', { 'class': 'datebtn', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
      onclick: togglePicker }, [icon('calendar'), ui.dateText]);
    ui.picker = el('div', { 'class': 'picker', role: 'dialog', 'aria-label': 'Choose the last month of the period', hidden: true });
    ui.vsNote = el('div', { 'class': 'vs-note' });
    var period = el('div', { 'class': 'field' }, [el('span', { 'class': 'field-label', text: 'Period' }), ui.presets,
      el('div', { 'class': 'picker-wrap' }, [ui.dateBtn, ui.picker]), ui.vsNote]);
    ui.cmp = el('div', { 'class': 'seg vertical', role: 'radiogroup', 'aria-label': 'Comparison' }, [
      el('button', { type: 'button', role: 'radio', 'data-c': 'prev', text: 'vs previous period', onclick: function () { setCmp('prev'); } }),
      el('button', { type: 'button', role: 'radio', 'data-c': 'yoy', text: 'vs same period last year', onclick: function () { setCmp('yoy'); } })
    ]);
    var cmp = el('div', { 'class': 'field' }, [el('span', { 'class': 'field-label', text: 'Comparison' }), ui.cmp]);
    ui.selects = {};
    var opts = { region: eng.regions, category: eng.categories, platform: ['web', 'android', 'ios'].filter(function (p) { return eng.platforms.indexOf(p) >= 0; }),
      custType: ['new', 'returning'], channel: eng.channels };
    var selFields = FILTERS.map(function (f) {
      var id = 'f-' + f.key;
      var s = el('select', { id: id, onchange: function (e) { state.filters[f.key] = e.target.value || null; render(); } },
        [el('option', { value: '', text: f.all })].concat(opts[f.key].map(function (v) { return el('option', { value: v, text: optLabel(f.key, v) }); })));
      ui.selects[f.key] = s;
      return el('div', { 'class': 'field' }, [el('label', { 'class': 'field-label', 'for': id, text: f.label }),
        el('div', { 'class': 'selwrap' }, [s, icon('chevDown')])]);
    });
    ui.chips = el('div', { 'class': 'chips', 'aria-live': 'polite' });
    ui.scopeHint = el('div', { 'class': 'sb-hint', hidden: true, title: 'CAC and ROAS use only Period and Acquisition channel: marketing spend is recorded per month and channel.' },
      [icon('info'), 'CAC/ROAS: period & channel only']);
    var applied = el('div', { 'class': 'sb-applied' }, [el('span', { 'class': 'field-label', text: 'Applied' }), ui.scopeHint, ui.chips]);
    var lastIdx = eng.NM - 1;
    var foot = el('div', { 'class': 'sb-foot', text: 'Data through ' + eng.monthLabel(lastIdx) });
    var sidebar = el('aside', { 'class': 'sidebar', 'aria-label': 'Filters' },
      [head, period, cmp].concat(selFields).concat([el('div', { 'class': 'divider' }), applied, foot]));

    ui.grid = el('div', { 'class': 'grid', role: 'list', 'aria-label': 'KPI cards' });
    ui.modal = el('div', { 'class': 'modal', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'm-title' });
    ui.overlay = el('div', { 'class': 'overlay', hidden: true, onclick: function (e) { if (e.target === ui.overlay) closeModal(); } }, [ui.modal]);
    var main = el('main', { 'class': 'main' }, [ui.grid]);
    ui.stage = el('div', { 'class': 'stage' }, [el('div', { 'class': 'layout' }, [sidebar, main]), ui.overlay]);
    root.appendChild(ui.stage);
    fit();

    document.addEventListener('keydown', onKey);
    document.addEventListener('click', function (e) {
      if (pickerOpen && !ui.picker.contains(e.target) && !ui.dateBtn.contains(e.target)) closePicker();
    });
    window.addEventListener('resize', fit);
  }

  // Fixed 1200 x 800 design, scaled down (never up) and centred so nothing ever scrolls.
  function fit() {
    if (!ui.stage) return;
    var w = window.innerWidth, h = window.innerHeight;
    var k = Math.min(1, w / STAGE_W, h / STAGE_H);
    // At full size: no transform at all (crisp, whole-pixel rendering). Smaller windows: CSS zoom
    // (re-lays out text on the pixel grid) where supported, otherwise a transform.
    var useZoom = 'zoom' in document.body.style;
    ui.stage.style.transform = (k < 1 && !useZoom) ? 'scale(' + k + ')' : 'none';
    ui.stage.style.zoom = (k < 1 && useZoom) ? String(k) : '';
    var z = (k < 1 && useZoom) ? k : 1;
    ui.stage.style.left = Math.round(Math.max(0, (w - STAGE_W * k) / 2) / z) + 'px';
    ui.stage.style.top = Math.round(Math.max(0, (h - STAGE_H * k) / 2) / z) + 'px';
  }

  // ------------------------------------------------------------------ state changes
  function clampEnd() {
    var e = eng.idxOf(state.endMonth);
    if (e - state.length + 1 < 0) e = state.length - 1;
    if (e > eng.NM - 1) e = eng.NM - 1;
    state.endMonth = eng.keyOf(e);
  }
  function setLength(n) { state.length = n; clampEnd(); render(); }
  function setCmp(c) { state.comparison = c; render(); }
  function resetAll() {
    state.endMonth = defaults.endMonth; state.length = defaults.length; state.comparison = defaults.comparison;
    Object.keys(state.filters).forEach(function (k) { state.filters[k] = null; });
    closePicker(); render();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      if (pickerOpen) { closePicker(); ui.dateBtn.focus(); e.preventDefault(); return; }
      if (openIdx >= 0) { closeModal(); e.preventDefault(); }
      return;
    }
    if (openIdx >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      var t = e.target; if (t && (t.tagName === 'SELECT' || t.closest('[role=radiogroup]') || t.closest('.trend-svg') || t.closest('.sidebar'))) return;
      step(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }

  // ------------------------------------------------------------------ month picker
  function togglePicker() { if (pickerOpen) closePicker(); else openPicker(); }
  function openPicker() {
    pickerOpen = true; pickerYear = Math.floor(state.endMonth / 100);
    ui.picker.hidden = false; ui.dateBtn.setAttribute('aria-expanded', 'true'); drawPicker();
    var sel = ui.picker.querySelector('[aria-pressed=true]') || ui.picker.querySelector('button:not(:disabled)');
    if (sel) sel.focus();
  }
  function closePicker() { pickerOpen = false; ui.picker.hidden = true; ui.dateBtn.setAttribute('aria-expanded', 'false'); }
  function drawPicker() {
    ui.picker.textContent = '';
    var firstY = Math.floor(eng.months[0] / 100), lastY = Math.floor(eng.months[eng.NM - 1] / 100);
    var r = eng.periodRanges(state);
    var prev = el('button', { type: 'button', 'aria-label': 'Previous year', onclick: function () { pickerYear--; drawPicker(); } }, [icon('chevLeft')]);
    var next = el('button', { type: 'button', 'aria-label': 'Next year', onclick: function () { pickerYear++; drawPicker(); } }, [icon('chevRight')]);
    if (pickerYear <= firstY) prev.disabled = true;
    if (pickerYear >= lastY) next.disabled = true;
    ui.picker.appendChild(el('div', { 'class': 'picker-head' }, [prev, el('span', { text: String(pickerYear) }), next]));
    var grid = el('div', { 'class': 'picker-grid' });
    for (var m = 1; m <= 12; m++) (function (key) {
      var i = eng.idxOf(key);
      var ok = i >= state.length - 1 && i <= eng.NM - 1;
      var b = el('button', { type: 'button', text: eng.monthLabel(i, false), 'aria-pressed': key === state.endMonth ? 'true' : 'false',
        'aria-label': eng.monthLabel(i) + (ok ? '' : ' (unavailable)'),
        'class': i >= r.a && i <= r.b && key !== state.endMonth ? 'in-range' : null,
        onclick: function () { state.endMonth = key; closePicker(); render(); ui.dateBtn.focus(); } });
      if (!ok) b.disabled = true;
      grid.appendChild(b);
    })(pickerYear * 100 + m);
    ui.picker.appendChild(grid);
  }

  // ------------------------------------------------------------------ render
  function render() {
    renderSidebar();
    cardsCache = eng.cards(state);
    renderCards();
    if (openIdx >= 0) renderModal();
  }
  function renderSidebar() {
    var n = activeFilters().length;
    ui.badge.textContent = String(n); ui.badge.setAttribute('data-zero', n ? 'false' : 'true');
    ui.badge.setAttribute('aria-label', n + ' active filter' + (n === 1 ? '' : 's'));
    Array.prototype.forEach.call(ui.presets.children, function (b) { b.setAttribute('aria-checked', Number(b.getAttribute('data-n')) === state.length ? 'true' : 'false'); });
    Array.prototype.forEach.call(ui.cmp.children, function (b) { b.setAttribute('aria-checked', b.getAttribute('data-c') === state.comparison ? 'true' : 'false'); });
    var r = eng.periodRanges(state);
    ui.dateText.textContent = eng.rangeLabel(r.a, r.b);
    ui.vsNote.textContent = 'vs ' + eng.rangeLabel(r.ca, r.cb) + (r.ca < 0 ? ' (no data)' : '');
    FILTERS.forEach(function (f) { var s = ui.selects[f.key]; s.value = state.filters[f.key] || ''; s.classList.toggle('active', state.filters[f.key] !== null); });
    ui.chips.textContent = '';
    var act = activeFilters();
    if (!act.length) ui.chips.appendChild(el('span', { 'class': 'none-note', text: 'No filters applied' }));
    act.forEach(function (f) {
      ui.chips.appendChild(el('button', { 'class': 'fchip', type: 'button', 'aria-label': 'Remove filter ' + (f.short || f.label) + ': ' + optLabel(f.key, state.filters[f.key]),
        onclick: function () { state.filters[f.key] = null; render(); } },
        [el('span', { text: (f.short || f.label) + ': ' + optLabel(f.key, state.filters[f.key]) }), icon('x')]));
    });
    ui.scopeHint.hidden = !act.some(function (f) { return IGNORED_BY_MARKETING.indexOf(f.key) >= 0; });
    if (pickerOpen) drawPicker();
  }

  function deltaRow(c, big) {
    var kids = [];
    if (c.na) return el('div', { 'class': big ? 'm-delta' : 'delta-row' }, [el('span', { 'class': 'muted', text: c.na })]);
    if (c.delta === null) {
      kids.push(el('span', { 'class': 'muted', text: c.hasCmp ? 'No comparison value' : 'No comparison data' }));
    } else {
      kids.push(el('span', { 'class': 'delta-abs' }, [c.delta === 0 ? null : icon(c.delta > 0 ? 'up' : 'down'), KE.fmtDelta(c.unit, c.delta)]));
      if (c.deltaPct !== null) kids.push(el('span', { 'class': 'pill st-' + c.status, text: KE.fmtPct(c.deltaPct) }));
      kids.push(el('span', { 'class': 'muted', text: big ? c.cmpLabel + ' (' + KE.fmtValue(c.unit, c.cmpValue) + ')' : c.cmpShort }));
    }
    if (big && c.avg12 !== null) kids.push(el('span', { 'class': 'muted avg-note', text: '12-mo avg ' + KE.fmtValue(c.unit, c.avg12) + (eng.rules[c.id].kind === 'sum' ? '/mo' : '') }));
    return el('div', { 'class': big ? 'm-delta' : 'delta-row' }, kids);
  }

  // Interactive sparkline: drawn at the real pixel size of its box; hover shows a marker + tooltip.
  // Card sparkline with y-axis labels and month initials; hover shows a marker + tooltip.
  function drawSpark(wrap, c) {
    wrap.textContent = '';
    var W = wrap.clientWidth, H = wrap.clientHeight, st = STATUS[c.status], values = c.spark, n = values.length;
    if (W < 10 || H < 10) return;
    var svg = sv('svg', { 'class': 'spark', viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, 'aria-hidden': 'true' });
    wrap.appendChild(svg);
    var vals = values.filter(function (v) { return v !== null; });
    if (vals.length < 1) return;
    var fit = fittedTicks(vals, c.unit, 3), ticks = fit.ticks;
    var lo = fit.lo, hi = fit.hi;
    var labels = ticks.map(function (t) { return axisFmt(c.unit, t); });
    var ml = 6 + Math.max.apply(null, labels.map(function (l) { return l.length; })) * 6.2, mr = 4, mt = 6, mb = 16;
    var X = function (i) { return n === 1 ? ml + (W - ml - mr) / 2 : ml + (i / (n - 1)) * (W - ml - mr); };
    var Y = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * (H - mt - mb); };
    ticks.forEach(function (t, k) {
      svg.appendChild(sv('line', { x1: ml, x2: W - mr, y1: Y(t), y2: Y(t), stroke: '#edf1f5', 'stroke-width': 1 }));
      svg.appendChild(sv('text', { x: ml - 6, y: Y(t) + 3.5, 'text-anchor': 'end', fill: '#7a8799', 'font-size': 10 }, [document.createTextNode(labels[k])]));
    });
    c.sparkLabels.forEach(function (lab, i) {
      svg.appendChild(sv('text', { x: X(i), y: H - 3, 'text-anchor': 'middle', fill: '#7a8799', 'font-size': 10 }, [document.createTextNode(lab.charAt(0))]));
    });
    var pts = []; values.forEach(function (v, i) { if (v !== null) pts.push([X(i), Y(v)]); });
    var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join('');
    // one neutral steel-blue line (status lives on the chip and % pill), thin, with a dot per month
    svg.appendChild(sv('path', { d: line, fill: 'none', stroke: '#457b9d', 'stroke-width': 1.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    pts.forEach(function (p) { svg.appendChild(sv('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 2.2, fill: '#457b9d' })); });
    var hv = sv('g', { 'pointer-events': 'none' }); svg.appendChild(hv);
    var tip = el('div', { 'class': 'spark-tip', hidden: true }); wrap.appendChild(tip);
    function show(i) {
      hv.textContent = '';
      var v = values[i]; if (v === null) { tip.hidden = true; return; }
      hv.appendChild(sv('line', { x1: X(i), x2: X(i), y1: mt, y2: H - mb, stroke: '#a8dadc', 'stroke-width': 1.5, 'stroke-dasharray': '3 3' }));
      hv.appendChild(sv('circle', { cx: X(i), cy: Y(v), r: 4.5, fill: '#fff', stroke: '#457b9d', 'stroke-width': 2 }));
      tip.textContent = '';
      tip.appendChild(el('span', { text: c.sparkLabels[i] })); tip.appendChild(el('b', { text: KE.fmtValue(c.unit, v) }));
      tip.hidden = false;
      var tw = tip.offsetWidth, th = tip.offsetHeight;
      var left = Math.min(Math.max(0, X(i) - tw / 2), W - tw), y = Y(v) - th - 10;
      if (y < -th - 4) y = -th - 4;
      tip.style.left = left + 'px'; tip.style.top = y + 'px';
    }
    svg.style.pointerEvents = 'all';
    svg.addEventListener('mousemove', function (e) {
      var r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / (r.width / W);
      var i = n === 1 ? 0 : Math.round((x - ml) / ((W - ml - mr) / (n - 1)));
      show(Math.max(0, Math.min(n - 1, i)));
    });
    svg.addEventListener('mouseleave', function () { hv.textContent = ''; tip.hidden = true; });
  }

  function renderCards() {
    ui.grid.textContent = '';
    cardsCache.forEach(function (c, i) {
      var label = c.name + ': ' + (c.na ? c.na : KE.fmtValue(c.unit, c.value)) + ', ' + STATUS[c.status].label +
        (c.delta !== null && c.deltaPct !== null ? ', ' + KE.fmtPct(c.deltaPct) + ' ' + c.cmpLabel : '') + (ignoredFilters(c).length ? '. Period and channel only; ' + ignoredSentence(ignoredFilters(c)) : '') + '. Open details.';
      var card = el('div', { 'class': 'card', role: 'button', tabindex: '0', 'aria-label': label, 'data-idx': i,
        onclick: function () { openModal(i, card); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openModal(i, card); } } }, [
        el('div', { 'class': 'card-head' }, [el('div', { 'class': 'card-title', text: c.name }), chip(c.status)]),
        el('div', { 'class': 'value-row' }, [valueEl(c.unit, c.value, !!c.na), el('span', { 'class': 'details', 'aria-hidden': 'true' }, ['Details', icon('right')])]),
        deltaRow(c, false),
        ignoredFilters(c).length ? el('span', { 'class': 'scope-tag', tabindex: '-1',
          title: SCOPE_TEXT + ignoredSentence(ignoredFilters(c)) }, [icon('info'), 'Period & channel only']) : null,
        el('div', { 'class': 'spark-wrap' })
      ]);
      ui.grid.appendChild(el('div', { role: 'listitem', style: 'display:contents' }, [card]));
    });
    Array.prototype.forEach.call(ui.grid.querySelectorAll('.card'), function (card, i) { drawSpark(card.querySelector('.spark-wrap'), cardsCache[i]); });
  }

  // ------------------------------------------------------------------ modal
  function openModal(i, from) {
    lastFocus = from || document.activeElement; openIdx = i; closePicker();
    ui.overlay.hidden = false; ui.grid.setAttribute('inert', ''); ui.grid.setAttribute('aria-hidden', 'true');
    renderModal();
    var t = ui.modal.querySelector('#m-title'); if (t) t.focus();
  }
  function closeModal() {
    openIdx = -1; ui.overlay.hidden = true; ui.grid.removeAttribute('inert'); ui.grid.removeAttribute('aria-hidden');
    var target = ui.grid.querySelector('[data-idx="' + (lastFocus && lastFocus.getAttribute ? lastFocus.getAttribute('data-idx') : -1) + '"]');
    var back = target || lastFocus; if (back && back.focus) back.focus();
  }
  function step(d) {
    openIdx = (openIdx + d + cardsCache.length) % cardsCache.length;
    lastFocus = ui.grid.querySelector('[data-idx="' + openIdx + '"]');
    renderModal();
  }

  function renderModal() {
    var c = cardsCache[openIdx], m = ui.modal, r = eng.periodRanges(state);
    var keepFocus = document.activeElement && m.contains(document.activeElement) ? document.activeElement.getAttribute('data-focus') : null;
    m.textContent = '';
    var top = el('div', { 'class': 'm-top' }, [
      el('button', { 'class': 'back', type: 'button', 'data-focus': 'back', onclick: closeModal }, [icon('left'), 'All KPIs']),
      el('div', { 'class': 'm-nav' }, [
        el('span', { 'class': 'm-count', text: 'KPI ' + (openIdx + 1) + ' of ' + cardsCache.length }),
        el('button', { 'class': 'iconbtn', type: 'button', 'aria-label': 'Previous KPI', 'data-focus': 'prev', onclick: function () { step(-1); } }, [icon('chevLeft')]),
        el('button', { 'class': 'iconbtn', type: 'button', 'aria-label': 'Next KPI', 'data-focus': 'next', onclick: function () { step(1); } }, [icon('chevRight')]),
        el('span', { 'class': 'vsep', 'aria-hidden': 'true' }),
        el('button', { 'class': 'iconbtn plain', type: 'button', 'aria-label': 'Close details', 'data-focus': 'close', onclick: closeModal }, [icon('x')])
      ])
    ]);
    // header
    var chips = [el('span', { 'class': 'mchip' }, [icon('calendar'), eng.rangeLabel(r.a, r.b)])];
    FILTERS.forEach(function (f) {
      var v = state.filters[f.key];
      var ign = v !== null && eng.rules[c.id].marketing && IGNORED_BY_MARKETING.indexOf(f.key) >= 0;
      chips.push(el('span', { 'class': 'mchip' + (v !== null ? ' on' : '') + (ign ? ' ignored' : ''), title: ign ? 'Ignored by ' + c.name : null,
        text: v !== null ? (f.short || f.label) + ': ' + optLabel(f.key, v) : f.all }));
    });
    var head = el('div', { 'class': 'm-head' }, [
      el('div', { 'class': 'm-left' }, [
        el('h2', { 'class': 'm-title', id: 'm-title', tabindex: '-1', text: c.name }),
        el('div', { 'class': 'm-valrow' }, [valueEl(c.unit, c.value, !!c.na), chip(c.status)]),
        deltaRow(c, true)
      ]),
      el('div', { 'class': 'm-chips', 'aria-label': 'Applied filters' }, chips)
    ]);
    var b = eng.banner(state, c);
    var banner = el('div', { 'class': 'banner banner-' + b.level, role: 'status' }, [
      icon(b.level === 'off' ? 'alert' : b.level === 'watch' ? 'eye' : b.level === 'on' ? 'check' : 'info'),
      el('div', {}, [el('b', { text: b.bold }), b.text ? ' ' + b.text : ''])
    ]);
    // trend panel
    var tr = eng.trend(state, c.id);
    var cmpName = state.comparison === 'yoy' ? 'Same period last year' : 'Previous period';
    ui.trendPanel = el('section', { 'class': 'panel trend-panel', 'aria-label': 'Trend over time' }, [
      el('div', { 'class': 'panel-head' }, [el('h3', { text: 'Trend over time' }),
        el('div', { 'class': 'legend' }, [el('span', {}, [el('i', { 'class': 'lg-line' }), 'This period']),
          el('span', {}, [el('i', { 'class': 'lg-dash' }), cmpName]), el('span', {}, [el('i', { 'class': 'lg-dot' }), '12-mo avg'])])])
    ]);
    ui.trendData = { tr: tr, c: c };
    // breakdown
    var bd = buildBreakdown(c);
    var grid = el('div', { 'class': 'm-grid' }, [ui.trendPanel, bd]);
    // what changed
    var wc = eng.whatChanged(state, c.id);
    var p = el('p', {}, wc.parts.map(function (x) { return x.b ? el('strong', { text: x.t }) : document.createTextNode(x.t); }));
    var what = el('section', { 'class': 'whatchanged' }, [el('h3', { text: 'What changed' }), p]);
    // monthly table (shown in place of the charts so the modal never scrolls)
    var unit = c.unit;
    var rows = tr.points.map(function (pt) {
      var ch = (pt.cur !== null && pt.cmp !== null && pt.cmp !== 0) ? (pt.cur - pt.cmp) / Math.abs(pt.cmp) : null;
      return el('tr', { 'class': pt.inPeriod ? 'inp' : null }, [el('td', { text: pt.label }), el('td', { text: KE.fmtValue(unit, pt.cur) }),
        el('td', { text: pt.cmpLabel || '\u2014' }), el('td', { text: KE.fmtValue(unit, pt.cmp) }), el('td', { text: KE.fmtPct(ch) })]);
    });
    var tablePanel = el('section', { 'class': 'panel monthly-panel', id: 'm-table', 'aria-label': 'Monthly data' }, [
      el('table', {}, [el('thead', {}, [el('tr', {}, ['Month', c.name, 'Compared month', 'Comparison', 'Change'].map(function (h) { return el('th', { scope: 'col', text: h }); }))]),
        el('tbody', {}, rows)])]);
    if (showTable) { grid.textContent = ''; grid.appendChild(tablePanel); }
    var toggle = el('button', { 'class': 'mdata-toggle', type: 'button', 'aria-expanded': showTable ? 'true' : 'false', 'aria-controls': 'm-table', 'data-focus': 'mdata',
      onclick: function () { showTable = !showTable; renderModal(); } }, [icon('chevRight'), showTable ? 'Monthly data (hide table, show charts)' : 'Monthly data']);
    var ign = ignoredFilters(c);
    var scope = ign.length ? el('div', { 'class': 'scope-strip', role: 'note' }, [icon('info'),
      el('span', {}, [el('b', { text: 'Only Period and Acquisition channel apply to ' + c.name.replace(/ \(paid channels\)$/, '') + '. ' }),
        ignoredSentence(ign).replace(' ignored.', ' ignored') + ', because marketing spend is tracked per month and channel.'])]) : null;
    [top, head, scope, banner, grid, what, toggle].forEach(function (x) { if (x) m.appendChild(x); });
    if (!showTable) drawTrendInto();
    if (keepFocus) { var f = m.querySelector('[data-focus="' + keepFocus + '"]'); if (f) f.focus(); }
  }

  function buildBreakdown(c) {
    var tabs = eng.rules[c.id].tabs;
    if (tabs.indexOf(activeTab[c.id]) < 0) activeTab[c.id] = tabs[0];
    var dim = activeTab[c.id];
    var short = { category: 'Category', region: 'Region', platform: 'Platform', channel: 'Channel' };
    var tablist = el('div', { 'class': 'seg tabs', role: 'tablist', 'aria-label': 'Breakdown dimension' }, tabs.map(function (d) {
      return el('button', { type: 'button', role: 'tab', 'aria-selected': d === dim ? 'true' : 'false', 'aria-checked': d === dim ? 'true' : 'false',
        'data-focus': 'tab-' + d, text: short[d], onclick: function () { activeTab[c.id] = d; renderModal(); } });
    }));
    var headEl = el('div', { 'class': 'panel-head' }, [el('h3', { text: 'Breakdown' })]);
    var panel = el('section', { 'class': 'panel', 'aria-label': 'Breakdown' }, [headEl, tablist]);
    if (c.na) { panel.appendChild(el('p', { 'class': 'empty-note', text: c.na })); return panel; }
    var b = eng.breakdown(state, c.id, dim);
    if (!b.rows.length) { panel.appendChild(el('p', { 'class': 'empty-note', text: 'No data for this selection.' })); return panel; }
    var max = 0; b.rows.forEach(function (x) { max = Math.max(max, x.cur || 0, x.prev || 0); }); if (b.reference) max = Math.max(max, b.reference);
    max = max * 1.04 || 1;
    var bars = el('div', { 'class': 'bars' });
    var rr = eng.periodRanges(state);
    var curLbl = eng.rangeLabel(rr.a, rr.b), prevLbl = rr.ca >= 0 ? eng.rangeLabel(rr.ca, rr.cb) : null;
    var tip = el('div', { 'class': 'tip bar-tip', hidden: true });
    function showRow(row, x) {
      Array.prototype.forEach.call(bars.children, function (r) { r.classList.toggle('active', r === row); });
      bars.classList.add('hovering');
      tip.textContent = '';
      tip.appendChild(el('div', {}, [el('b', { text: x.label })]));
      tip.appendChild(el('div', { 'class': 'row' }, [el('span', { text: curLbl }), el('b', { text: KE.fmtValue(c.unit, x.cur) })]));
      tip.appendChild(el('div', { 'class': 'row prev' }, [el('span', { text: prevLbl ? prevLbl : 'Previous' }), el('b', { text: KE.fmtValue(c.unit, x.prev) })]));
      if (x.cur !== null && x.prev !== null) {
        var d = x.cur - x.prev, pc = x.prev !== 0 ? d / Math.abs(x.prev) : null;
        tip.appendChild(el('div', { 'class': 'row' }, [el('span', { text: 'Change' }), el('b', { text: KE.fmtDelta(c.unit, d) + (pc !== null ? '  (' + KE.fmtPct(pc) + ')' : '') })]));
      }
      if (b.reference !== null && x.cur !== null) {
        tip.appendChild(el('div', { 'class': 'row prev' }, [el('span', { text: 'vs overall' }), el('b', { text: KE.fmtDelta(c.unit, x.cur - b.reference) })]));
      }
      tip.hidden = false;
      // place above the row (or below if there is no room), next to the end of the longer bar
      var track = row.querySelector('.bar-track');
      var endX = bars.offsetLeft + track.offsetLeft + track.clientWidth * Math.max(x.cur || 0, x.prev || 0) / max;
      var tw = tip.offsetWidth, th = tip.offsetHeight;
      var left = Math.min(Math.max(8, endX - tw / 2), panel.clientWidth - tw - 8);
      var top = bars.offsetTop + row.offsetTop - th - 6;
      if (top < 4) top = bars.offsetTop + row.offsetTop + row.offsetHeight + 6;
      tip.style.left = left + 'px'; tip.style.top = top + 'px';
    }
    function hideRows() {
      bars.classList.remove('hovering'); tip.hidden = true;
      Array.prototype.forEach.call(bars.children, function (r) { r.classList.remove('active'); });
    }
    b.rows.forEach(function (x) {
      var lab = dim === 'region' ? x.label.replace(/ Oblast$/, '') : x.label;
      var aria = x.label + ': ' + curLbl + ' ' + KE.fmtValue(c.unit, x.cur) + ', ' + (prevLbl || 'previous') + ' ' + KE.fmtValue(c.unit, x.prev);
      var track = el('div', { 'class': 'bar-track' }, [
        el('div', { 'class': 'bar-cur', style: 'width:' + Math.max(0, (x.cur || 0) / max * 100).toFixed(2) + '%' }),
        x.prev !== null ? el('div', { 'class': 'bar-prev', style: 'width:' + Math.max(0, x.prev / max * 100).toFixed(2) + '%' }) : null,
        b.reference !== null ? el('div', { 'class': 'bar-ref', style: 'left:' + (b.reference / max * 100).toFixed(2) + '%' }) : null
      ]);
      var row = el('div', { 'class': 'bar-row', tabindex: '0', role: 'img', 'aria-label': aria }, [
        el('span', { 'class': 'bar-label', text: lab }), track, el('span', { 'class': 'bar-val', text: KE.fmtValue(c.unit, x.cur) })]);
      row.addEventListener('mouseenter', function () { showRow(row, x); });
      row.addEventListener('focus', function () { showRow(row, x); });
      row.addEventListener('mouseleave', hideRows);
      row.addEventListener('blur', hideRows);
      bars.appendChild(row);
    });
    panel.appendChild(tip);
    panel.appendChild(bars);
    var lg = [el('span', {}, [el('i', { 'class': 'lg-sq' }), 'This period']), el('span', {}, [el('i', { 'class': 'lg-sq prev' }), 'Previous'])];
    if (b.reference !== null) lg.push(el('span', {}, [el('i', { 'class': 'lg-ref' }), 'Overall ' + KE.fmtValue(c.unit, b.reference)]));
    panel.appendChild(el('div', { 'class': 'legend bars-legend' }, lg));
    if (b.limited) headEl.appendChild(el('span', { 'class': 'top8', text: 'Top 8 of ' + eng.regions.length + ' by volume' }));
    return panel;
  }

  // ------------------------------------------------------------------ trend chart
  // Fitted axis for LINE charts (bars keep a zero baseline):
  //  1) fit to the data with ~15% padding, 2) enforce a minimum visible range so tiny moves stay
  //  small (+-5% of the mean, or +-2 pp for percentages), 3) fall back to zero when the data comes
  //  close to it. Returns ticks plus `cut` = true when the axis does not start at 0.
  function fittedTicks(vals, unit, maxTicks) {
    var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals);
    var mean = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    var minSpan = unit === 'pct' ? 0.04 : Math.abs(mean) * 0.10;
    if (!(minSpan > 0)) minSpan = 1;
    var lo = vmin, hi = vmax;
    if (hi - lo < minSpan) { var mid = (lo + hi) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
    var pad = (hi - lo) * 0.15; lo -= pad; hi += pad;
    if (vmin >= 0 && lo < 0) lo = 0;
    if (vmin >= 0 && lo <= hi * 0.2) lo = 0;            // data close to zero: just use zero
    if (unit === 'pct' && vmax <= 1 && hi > 1) hi = 1;   // never above 100%
    var ticks;
    for (var tn = maxTicks; tn >= 2; tn--) { ticks = niceTicks(lo, hi, tn); if (ticks.length <= maxTicks + 1) break; }
    if (ticks.length > maxTicks + 1) ticks = [ticks[0], ticks[Math.floor((ticks.length - 1) / 2)], ticks[ticks.length - 1]];
    if (vmin >= 0 && ticks[0] < 0) ticks = ticks.filter(function (t) { return t >= 0; });
    return { ticks: ticks, lo: ticks[0], hi: ticks[ticks.length - 1], cut: ticks[0] > 0 };
  }
  // small zig-zag on the y-axis that marks "axis does not start at 0"
  function axisBreak(svg, x, y, size) {
    var s = size || 4;
    svg.appendChild(sv('path', { d: 'M' + (x - s) + ' ' + (y + 1) + 'l' + s + ' ' + (-s) + 'l' + s + ' ' + s + 'l' + s + ' ' + (-s),
      fill: 'none', stroke: '#7a8799', 'stroke-width': 1.3, 'stroke-linejoin': 'round' }));
  }
  function niceTicks(lo, hi, n) {
    if (lo === hi) { lo -= Math.abs(lo) * 0.1 || 1; hi += Math.abs(hi) * 0.1 || 1; }
    var span = hi - lo, step = Math.pow(10, Math.floor(Math.log10(span / n)));
    var err = span / n / step; step *= err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
    var a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, t = [];
    for (var v = a; v <= b + step / 2; v += step) t.push(Number(v.toFixed(10)));
    return t;
  }
  function trimNum(x, dec) { return Number(x.toFixed(dec)).toString(); }
  function axisFmt(unit, v) {
    var a = Math.abs(v), sg = v < 0 ? '−' : '';
    if (unit === 'pct') return sg + trimNum(a * 100, 1) + '%';
    if (unit === 'mult') return sg + trimNum(a, 1) + '×';
    var pre = unit === 'money' ? '₴' : '';
    if (a >= 1e6) return sg + pre + trimNum(a / 1e6, 2) + 'M';
    if (a >= 1e3) return sg + pre + trimNum(a / 1e3, 1) + 'K';
    return sg + pre + trimNum(a, 0);
  }
  function drawTrendInto() {
    var panel = ui.trendPanel; if (!panel || !ui.trendData) return;
    var old = panel.querySelector('.trend-svg'); if (old) old.remove();
    var oldTip = panel.querySelector('.tip'); if (oldTip) oldTip.remove();
    var tr = ui.trendData.tr, c = ui.trendData.c, unit = c.unit, pts = tr.points;
    var head = panel.querySelector('.panel-head');
    var W = Math.max(240, panel.clientWidth - 32), H = Math.max(160, panel.clientHeight - 24 - head.offsetHeight - 8), ml = 58, mr = 10, mt = 10, mb = 24;
    var svg = sv('svg', { 'class': 'trend-svg', viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, tabindex: '0', role: 'img',
      'aria-label': c.name + ' by month, ' + pts[0].label + ' to ' + pts[pts.length - 1].label + '. Use left and right arrow keys to read values; full values are in the Monthly data table.' });
    panel.appendChild(svg);
    if (c.na) { svg.appendChild(sv('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#5b6b82', 'font-size': 14 }, [document.createTextNode(c.na)])); return; }
    var vals = [];
    pts.forEach(function (p) { if (p.cur !== null) vals.push(p.cur); if (p.cmp !== null) vals.push(p.cmp); });
    if (tr.avg !== null) vals.push(tr.avg);
    if (!vals.length) return;
    var fit = fittedTicks(vals, unit, 4), ticks = fit.ticks;
    var lo = fit.lo, hi = fit.hi, n = pts.length;
    var X = function (i) { return n === 1 ? ml + (W - ml - mr) / 2 : ml + i * (W - ml - mr) / (n - 1); };
    var Y = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * (H - mt - mb); };
    // period band
    var first = -1, last = -1; pts.forEach(function (p, i) { if (p.inPeriod) { if (first < 0) first = i; last = i; } });
    var half = n > 1 ? (W - ml - mr) / (n - 1) / 2 : 20;
    if (first >= 0 && !(first === 0 && last === n - 1)) {
      svg.appendChild(sv('rect', { x: Math.max(ml, X(first) - half), y: mt, width: Math.min(W - mr, X(last) + half) - Math.max(ml, X(first) - half),
        height: H - mt - mb, fill: '#a8dadc', 'fill-opacity': 0.18, rx: 6 }));
    }
    ticks.forEach(function (t) {
      svg.appendChild(sv('line', { x1: ml, x2: W - mr, y1: Y(t), y2: Y(t), stroke: '#e9eef3', 'stroke-width': 1 }));
      svg.appendChild(sv('text', { x: ml - 8, y: Y(t) + 4, 'text-anchor': 'end', fill: '#5b6b82', 'font-size': 11.5 }, [document.createTextNode(axisFmt(unit, t))]));
    });
    if (fit.cut) {
      axisBreak(svg, ml + 4, Y(lo) - 5, 4);
      svg.setAttribute('aria-label', svg.getAttribute('aria-label') + ' The value axis does not start at zero.');
    }
    pts.forEach(function (p, i) {
      var lab = p.short + ((i === 0 || p.short === 'Jan') ? ' ’' + String(p.year).slice(2) : '');
      if (n > 8 && W < 460 && i % 2 === 1 && i !== n - 1) return;
      svg.appendChild(sv('text', { x: X(i), y: H - 6, 'text-anchor': 'middle', fill: '#5b6b82', 'font-size': 11.5 }, [document.createTextNode(lab)]));
    });
    function path(key) {
      var d = '', pen = false;
      pts.forEach(function (p, i) { if (p[key] === null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[key]).toFixed(1); pen = true; });
      return d;
    }
    var curD = path('cur');
    var firstCur = -1, lastCur = -1; pts.forEach(function (p, i) { if (p.cur !== null) { if (firstCur < 0) firstCur = i; lastCur = i; } });

    if (tr.avg !== null) {
      svg.appendChild(sv('line', { x1: ml, x2: W - mr, y1: Y(tr.avg), y2: Y(tr.avg), stroke: '#1d3557', 'stroke-width': 1.4, 'stroke-dasharray': '2 4' }));
    }
    var cmpD = path('cmp');
    if (cmpD) svg.appendChild(sv('path', { d: cmpD, fill: 'none', stroke: '#4f9a9e', 'stroke-width': 1.6, 'stroke-dasharray': '6 4', 'stroke-linejoin': 'round' }));
    svg.appendChild(sv('path', { d: curD, fill: 'none', stroke: '#457b9d', 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    pts.forEach(function (p, i) { if (p.cur !== null) svg.appendChild(sv('circle', { cx: X(i), cy: Y(p.cur), r: 2.6, fill: '#457b9d' })); });
    if (n === 1 && pts[0].cur !== null) svg.appendChild(sv('circle', { cx: X(0), cy: Y(pts[0].cur), r: 5, fill: '#457b9d' }));
    if (tr.avg !== null) {
      var lbl = '12-mo avg ' + KE.fmtValue(unit, tr.avg);
      svg.appendChild(sv('text', { x: ml + 8, y: Y(tr.avg) - 6, fill: '#1d3557', 'font-size': 11.5, 'font-weight': 600, stroke: '#fff', 'stroke-width': 4, 'paint-order': 'stroke' }, [document.createTextNode(lbl)]));
    }
    // hover layer
    var hv = sv('g', { 'pointer-events': 'none' });
    svg.appendChild(hv);
    var tip = el('div', { 'class': 'tip', hidden: true });
    panel.appendChild(tip);
    var cmpName = state.comparison === 'yoy' ? 'Last year' : 'Previous';
    function show(i) {
      hv.textContent = ''; var p = pts[i];
      hv.appendChild(sv('line', { x1: X(i), x2: X(i), y1: mt, y2: H - mb, stroke: '#a8dadc', 'stroke-width': 2 }));
      if (p.cmp !== null) hv.appendChild(sv('circle', { cx: X(i), cy: Y(p.cmp), r: 6, fill: '#fff', stroke: '#4f9a9e', 'stroke-width': 2.5 }));
      if (p.cur !== null) hv.appendChild(sv('circle', { cx: X(i), cy: Y(p.cur), r: 6, fill: '#fff', stroke: '#457b9d', 'stroke-width': 2.5 }));
      tip.textContent = ''; tip.classList.remove('tip-note');
      tip.appendChild(el('div', {}, [el('b', { text: p.label })]));
      tip.appendChild(el('div', { 'class': 'row' }, [el('span', { text: p.inPeriod ? 'This period' : 'Value' }), el('b', { text: KE.fmtValue(unit, p.cur) })]));
      tip.appendChild(el('div', { 'class': 'row prev' }, [el('span', { text: cmpName + (p.cmpLabel ? ' (' + p.cmpLabel + ')' : '') }), el('b', { text: KE.fmtValue(unit, p.cmp) })]));
      tip.hidden = false;
      // layout (unscaled) coordinates relative to the panel
      var tx = svg.getBoundingClientRect ? X(i) : 0, ty = Y(p.cur !== null ? p.cur : (p.cmp !== null ? p.cmp : lo));
      var ox = 16, oy = head.offsetTop + head.offsetHeight + 6; tx += ox; ty += oy;
      var tw = tip.offsetWidth, left = tx + 12; if (left + tw > panel.clientWidth - 6) left = tx - tw - 12;
      tip.style.left = Math.max(8, left) + 'px'; tip.style.top = Math.max(8, ty - tip.offsetHeight - 12) + 'px';
      svg.setAttribute('data-i', i);
    }
    function hide() { hv.textContent = ''; tip.hidden = true; }
    if (fit.cut) {
      var startLbl = axisFmt(unit, lo);
      var hit = sv('rect', { x: ml - 6, y: Y(lo) - 17, width: 26, height: 20, fill: 'transparent', 'pointer-events': 'all',
        'class': 'axis-break-hit' });
      svg.appendChild(hit);
      var showBreak = function (e) {
        if (e) e.stopPropagation();
        hv.textContent = ''; tip.textContent = ''; tip.classList.add('tip-note');
        tip.appendChild(el('div', {}, [el('b', { text: 'Axis starts at ' + startLbl + ', not 0' })]));
        tip.appendChild(el('div', { text: 'The scale is zoomed in to show the trend, so differences between months look bigger than they would on a zero-based axis. Check the axis labels for the real values.' }));
        tip.hidden = false;
        var ox = 16, oy = head.offsetTop + head.offsetHeight + 6;
        tip.style.left = (ox + ml + 18) + 'px';
        tip.style.top = Math.max(8, oy + Y(lo) - tip.offsetHeight - 6) + 'px';
      };
      hit.addEventListener('mousemove', showBreak);
      hit.addEventListener('mouseenter', showBreak);
    }
    svg.addEventListener('mousemove', function (e) {
      var sx = svg.getBoundingClientRect(), x = (e.clientX - sx.left) / (sx.width / W);
      var i = n === 1 ? 0 : Math.round((x - ml) / ((W - ml - mr) / (n - 1)));
      show(Math.max(0, Math.min(n - 1, i)));
    });
    svg.addEventListener('mouseleave', hide);
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      var cur = Number(svg.getAttribute('data-i')); if (isNaN(cur) || tip.hidden) cur = e.key === 'ArrowLeft' ? n : -1;
      show(Math.max(0, Math.min(n - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1))));
    });
  }

  boot();
})();
