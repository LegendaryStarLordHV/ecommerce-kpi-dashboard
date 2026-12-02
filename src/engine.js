/* Shop KPI engine: pure data logic (no DOM). Loaded in the browser before app.js, and also
 * runnable in Node for verification (module.exports).
 *
 * Inputs (rows as returned by the three embedded datasources):
 *   facts     customer x month x category, qualifying orders (completed/shipped) only
 *   customers customer_id, oblast, platform, channel, first_order_month
 *   spend     month_key, channel, spend_uah
 * Distinct customer counts are always computed here from customer_id (never summed across cells).
 */
(function (root) {
  'use strict';

  var DIM_LABEL = { category: 'Category', region: 'Region', platform: 'Platform', channel: 'Acquisition channel' };

  // kind: 'sum' (additive) or 'ratio' (num/den). tabs: breakdown dims. part: dims that partition
  // the KPI exactly, used for the "What changed" decomposition.
  var KPI_RULES = {
    revenue: { kind: 'sum',   tabs: ['category', 'region', 'platform', 'channel'], part: ['category', 'region', 'platform', 'channel'] },
    aov:     { kind: 'ratio', tabs: ['category', 'region', 'platform', 'channel'], part: ['region', 'platform', 'channel'] },
    gm:      { kind: 'ratio', tabs: ['category', 'region', 'platform', 'channel'], part: ['category', 'region', 'platform', 'channel'] },
    newc:    { kind: 'sum',   tabs: ['region', 'platform', 'channel'],             part: ['region', 'platform', 'channel'] },
    repeat:  { kind: 'ratio', tabs: ['category', 'region', 'platform', 'channel'], part: ['region', 'platform', 'channel'] },
    ret:     { kind: 'ratio', tabs: ['category', 'region', 'platform', 'channel'], part: ['category', 'region', 'platform', 'channel'] },
    ontime:  { kind: 'ratio', tabs: ['category', 'region', 'platform', 'channel'], part: ['region', 'platform', 'channel'] },
    cac:     { kind: 'ratio', tabs: ['channel'], part: ['channel'], marketing: true },
    roas:    { kind: 'ratio', tabs: ['channel'], part: ['channel'], marketing: true }
  };

  // ---------- formatting ----------
  var MINUS = '−';
  function grp(n, dec) {
    return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function moneyParts(v) {
    var a = Math.abs(v);
    if (a >= 1e6) return { num: (a / 1e6).toFixed(2), suf: 'M' };
    if (a >= 1e5) return { num: String(Math.round(a / 1e3)), suf: 'K' };
    if (a >= 1e4) return { num: (a / 1e3).toFixed(1), suf: 'K' };
    if (a >= 100) return { num: grp(a, 0), suf: '' };
    if (a >= 10) return { num: a.toFixed(1), suf: '' };
    return { num: a.toFixed(2), suf: '' };
  }
  // Big value split into prefix / number / suffix (card + modal hero number).
  function valueParts(unit, v) {
    if (v === null || v === undefined || !isFinite(v)) return { pre: '', num: '—', suf: '' };
    if (unit === 'money') { var p = moneyParts(v); return { pre: '₴', num: (v < 0 ? MINUS : '') + p.num, suf: p.suf }; }
    if (unit === 'pct') return { pre: '', num: (v * 100).toFixed(1), suf: '%' };
    if (unit === 'mult') return { pre: '', num: v.toFixed(2), suf: '×' };
    return { pre: '', num: grp(Math.round(v), 0), suf: '' };
  }
  function fmtValue(unit, v) { var p = valueParts(unit, v); return p.pre + p.num + p.suf; }
  function sign(v) { return v > 0 ? '+' : (v < 0 ? MINUS : '±'); }
  function fmtDelta(unit, d) {
    if (d === null || !isFinite(d)) return '—';
    var s = sign(d), a = Math.abs(d);
    if (unit === 'money') { var p = moneyParts(a); return s + '₴' + p.num + p.suf; }
    if (unit === 'pct') return s + (a * 100).toFixed(a * 100 < 0.05 && a > 0 ? 2 : 1) + ' pp';
    if (unit === 'mult') return s + a.toFixed(2) + '×';
    return s + grp(Math.round(a), 0);
  }
  function fmtPct(r, dec) {
    if (r === null || !isFinite(r)) return '—';
    var a = Math.abs(r * 100);
    var d = dec !== undefined ? dec : (a >= 100 ? 0 : 1);
    return sign(r) + a.toFixed(d) + '%';
  }

  // ---------- month helpers ----------
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function create(raw, config) {
    var paidList = config.paidChannels;
    var num = function (x) { var n = Number(x); return isFinite(n) ? n : 0; };

    // Month axis: contiguous from the first to last month seen in facts/spend.
    var mk = [];
    raw.facts.forEach(function (r) { mk.push(num(r.month_key)); });
    raw.spend.forEach(function (r) { mk.push(num(r.month_key)); });
    var minK = Math.min.apply(null, mk.length ? [mk.reduce(function (a, b) { return Math.min(a, b); })] : [0]);
    var maxK = mk.reduce(function (a, b) { return Math.max(a, b); }, 0);
    var y0 = Math.floor(minK / 100), m0 = minK % 100;
    function idxOf(key) { return (Math.floor(key / 100) - y0) * 12 + (key % 100 - m0); }
    function keyOf(i) { var t = (m0 - 1) + i; var y = y0 + Math.floor(t / 12); var m = ((t % 12) + 12) % 12 + 1; return y * 100 + m; }
    var NM = idxOf(maxK) + 1;
    function monthLabel(i, withYear) { var k = keyOf(i); return MON[k % 100 - 1] + (withYear === false ? '' : ' ' + Math.floor(k / 100)); }
    function rangeLabel(a, b) {
      if (a === b) return monthLabel(a);
      var ka = keyOf(a), kb = keyOf(b);
      if (Math.floor(ka / 100) === Math.floor(kb / 100)) return monthLabel(a, false) + ' – ' + monthLabel(b);
      return monthLabel(a) + ' – ' + monthLabel(b);
    }

    // Dictionaries
    function dict(values) {
      var list = Array.from(new Set(values)).sort();
      var map = new Map(); list.forEach(function (v, i) { map.set(v, i); });
      return { list: list, map: map };
    }
    var regions = dict(raw.customers.map(function (r) { return String(r.oblast); }));
    var platforms = dict(raw.customers.map(function (r) { return String(r.platform); }));
    var channels = dict(raw.customers.map(function (r) { return String(r.channel); }).concat(raw.spend.map(function (r) { return String(r.channel); })));
    var categories = dict(raw.facts.map(function (r) { return String(r.category); }));
    var NR = regions.list.length, NP = platforms.list.length, NCH = channels.list.length, NK = categories.list.length;
    var isPaid = new Uint8Array(NCH);
    paidList.forEach(function (c) { if (channels.map.has(c)) isPaid[channels.map.get(c)] = 1; });

    // Customers
    var NC = raw.customers.length;
    var cIdx = new Map();
    var cReg = new Int16Array(NC), cPlat = new Int16Array(NC), cChan = new Int16Array(NC), cFom = new Int32Array(NC);
    raw.customers.forEach(function (r, i) {
      cIdx.set(num(r.customer_id), i);
      cReg[i] = regions.map.get(String(r.oblast));
      cPlat[i] = platforms.map.get(String(r.platform));
      cChan[i] = channels.map.get(String(r.channel));
      cFom[i] = idxOf(num(r.first_order_month));
    });
    var byFom = []; for (var m = 0; m < NM; m++) byFom.push([]);
    for (var ci = 0; ci < NC; ci++) if (cFom[ci] >= 0 && cFom[ci] < NM) byFom[cFom[ci]].push(ci);

    // Facts, sorted by month, columnar
    var rows = raw.facts.slice().sort(function (a, b) { return num(a.month_key) - num(b.month_key); });
    var NF = rows.length, missing = 0;
    var fC = new Int32Array(NF), fM = new Int16Array(NF), fK = new Int8Array(NF);
    var fOrd = new Float64Array(NF), fOrdD = new Float64Array(NF), fRev = new Float64Array(NF), fCost = new Float64Array(NF),
        fUn = new Float64Array(NF), fRet = new Float64Array(NF), fDel = new Float64Array(NF), fOnt = new Float64Array(NF),
        fDelD = new Float64Array(NF), fOntD = new Float64Array(NF);
    var mStart = new Int32Array(NM + 1).fill(-1);
    rows.forEach(function (r, i) {
      var c = cIdx.get(num(r.customer_id));
      if (c === undefined) { missing++; c = -1; }
      fC[i] = c; fM[i] = idxOf(num(r.month_key)); fK[i] = categories.map.get(String(r.category));
      fOrd[i] = num(r.orders); fOrdD[i] = num(r.orders_dedup); fRev[i] = num(r.net_revenue); fCost[i] = num(r.cost);
      fUn[i] = num(r.units); fRet[i] = num(r.returned_units); fDel[i] = num(r.delivered); fOnt[i] = num(r.on_time);
      fDelD[i] = num(r.delivered_dedup); fOntD[i] = num(r.on_time_dedup);
    });
    // month offsets
    var p = 0;
    for (m = 0; m < NM; m++) { while (p < NF && fM[p] < m) p++; mStart[m] = p; }
    mStart[NM] = NF;
    function rowEnd(m) { var e = mStart[m]; while (e < NF && fM[e] === m) e++; return e; }
    var mEnd = new Int32Array(NM); for (m = 0; m < NM; m++) mEnd[m] = rowEnd(m);

    // Spend and filter-independent marketing aggregates per month x channel
    var spend = new Float64Array(NM * NCH), revByCh = new Float64Array(NM * NCH), newByCh = new Float64Array(NM * NCH);
    raw.spend.forEach(function (r) {
      var i = idxOf(num(r.month_key)), ch = channels.map.get(String(r.channel));
      if (i >= 0 && i < NM) spend[i * NCH + ch] += num(r.spend_uah);
    });
    for (var i = 0; i < NF; i++) if (fC[i] >= 0) revByCh[fM[i] * NCH + cChan[fC[i]]] += fRev[i];
    for (ci = 0; ci < NC; ci++) if (cFom[ci] >= 0 && cFom[ci] < NM) newByCh[cFom[ci] * NCH + cChan[ci]] += 1;

    var stamp = new Int32Array(NC * NK), stampId = 0;

    function dimOfCustomer(dim, c) { return dim === 'region' ? cReg[c] : dim === 'platform' ? cPlat[c] : cChan[c]; }
    function dimSize(dim) { return dim === 'region' ? NR : dim === 'platform' ? NP : dim === 'channel' ? NCH : dim === 'category' ? NK : 1; }
    function dimList(dim) { return dim === 'region' ? regions.list : dim === 'platform' ? platforms.list : dim === 'channel' ? channels.list : categories.list; }

    // Filters -> customer mask (region / platform / channel), cached.
    var maskCache = {};
    function custMask(f) {
      var key = [f.region, f.platform, f.channel].join('|');
      if (maskCache[key]) return maskCache[key];
      var r = f.region === null ? -1 : regions.map.get(f.region);
      var pl = f.platform === null ? -1 : platforms.map.get(f.platform);
      var ch = f.channel === null ? -1 : channels.map.get(f.channel);
      var ok = new Uint8Array(NC);
      for (var c = 0; c < NC; c++) ok[c] = (r < 0 || cReg[c] === r) && (pl < 0 || cPlat[c] === pl) && (ch < 0 || cChan[c] === ch) ? 1 : 0;
      maskCache[key] = ok; return ok;
    }

    function emptyAcc() { return { rev: 0, cost: 0, ord: 0, units: 0, ret: 0, del: 0, ont: 0, active: 0, retActive: 0, newc: 0 }; }

    // Core aggregation over months [a,b] with filters f, optional grouping dim.
    // Customer type: 'new' = first order month inside [a,b]; 'returning' = before a.
    function bundle(a, b, f, dim) {
      a = Math.max(a, 0); b = Math.min(b, NM - 1);
      var G = dim ? dimSize(dim) : 1, accs = []; for (var g = 0; g < G; g++) accs.push(emptyAcc());
      if (a > b) { accs.total = accs[0]; accs.empty = true; return accs; }
      var ok = custMask(f);
      var k = f.category === null ? -1 : categories.map.get(f.category);
      // Orders/deliveries: when a category is in play use per-category counts (orders containing
      // that category); otherwise the de-duplicated counts so multi-category orders count once.
      var useCatCols = k >= 0 || dim === 'category';
      var ct = f.custType;
      stampId++; var sg = stampId;
      for (var i = mStart[a]; i < mEnd[b]; i++) {
        var c = fC[i]; if (c < 0 || !ok[c]) continue;
        if (k >= 0 && fK[i] !== k) continue;
        var fo = cFom[c];
        if (ct === 'new' && !(fo >= a && fo <= b)) continue;
        if (ct === 'returning' && !(fo < a)) continue;
        var gi = !dim ? 0 : dim === 'category' ? fK[i] : dimOfCustomer(dim, c);
        var ac = accs[gi];
        ac.rev += fRev[i]; ac.cost += fCost[i]; ac.units += fUn[i]; ac.ret += fRet[i];
        ac.ord += useCatCols ? fOrd[i] : fOrdD[i];
        ac.del += useCatCols ? fDel[i] : fDelD[i];
        ac.ont += useCatCols ? fOnt[i] : fOntD[i];
        // distinct active customers: key = customer (or customer x category when grouping by category)
        var sk = dim === 'category' ? c * NK + fK[i] : c * NK;
        if (stamp[sk] !== sg) { stamp[sk] = sg; ac.active++; if (fo < a) ac.retActive++; }
      }
      // New customers: first order month inside [a,b] (never under Customer type = Returning).
      if (ct !== 'returning' && dim !== 'category') {
        if (k < 0) {
          for (var m = a; m <= b; m++) {
            var Lst = byFom[m];
            for (var j = 0; j < Lst.length; j++) { c = Lst[j]; if (ok[c]) accs[dim ? dimOfCustomer(dim, c) : 0].newc++; }
          }
        } else {
          // with a category filter: new customers who bought that category in the period
          stampId++; var s4 = stampId;
          for (i = mStart[a]; i < mEnd[b]; i++) {
            c = fC[i]; if (c < 0 || !ok[c] || fK[i] !== k) continue;
            fo = cFom[c]; if (!(fo >= a && fo <= b)) continue;
            if (stamp[c * NK] === s4) continue; stamp[c * NK] = s4;
            accs[dim ? dimOfCustomer(dim, c) : 0].newc++;
          }
        }
      }
      accs.total = dim ? bundle(a, b, f, null)[0] : accs[0];
      return accs;
    }

    // Marketing (CAC / ROAS): respond only to period and channel filter.
    function marketing(a, b, chFilter, byChannel) {
      a = Math.max(a, 0); b = Math.min(b, NM - 1);
      var fch = chFilter === null ? -1 : channels.map.get(chFilter);
      var out = { spend: 0, newPaid: 0, revPaid: 0, groups: [] };
      for (var c = 0; c < NCH; c++) out.groups.push({ spend: 0, newPaid: 0, revPaid: 0 });
      if (a > b) { out.empty = true; return out; }
      for (var m = a; m <= b; m++) for (c = 0; c < NCH; c++) {
        if (!isPaid[c] || (fch >= 0 && c !== fch)) continue;
        var s = spend[m * NCH + c], n = newByCh[m * NCH + c], r = revByCh[m * NCH + c];
        out.spend += s; out.newPaid += n; out.revPaid += r;
        out.groups[c].spend += s; out.groups[c].newPaid += n; out.groups[c].revPaid += r;
      }
      return out;
    }

    function nd(kpi, acc) {
      switch (kpi) {
        case 'revenue': return { num: acc.rev, den: null };
        case 'aov': return { num: acc.rev, den: acc.ord };
        case 'gm': return { num: acc.rev - acc.cost, den: acc.rev };
        case 'newc': return { num: acc.newc, den: null };
        case 'repeat': return { num: acc.retActive, den: acc.active };
        case 'ret': return { num: acc.ret, den: acc.units };
        case 'ontime': return { num: acc.ont, den: acc.del };
        case 'cac': return { num: acc.spend, den: acc.newPaid };
        case 'roas': return { num: acc.revPaid, den: acc.spend };
      }
    }
    function val(x) { if (!x) return null; if (x.den === null) return x.num; return x.den > 0 ? x.num / x.den : null; }

    function naReason(kpi, f) {
      if ((kpi === 'cac' || kpi === 'roas') && f.channel !== null && !isPaid[channels.map.get(f.channel)]) return 'n/a – no paid spend';
      if (kpi === 'newc' && f.custType === 'returning') return 'n/a – Returning customers are never new';
      if (kpi === 'repeat' && f.custType) return 'n/a – fixed at ' + (f.custType === 'new' ? '0%' : '100%') + ' by Customer type';
      return null;
    }

    // Value of every KPI for a range; returns map kpi -> {num,den,value}
    function kpiSet(a, b, f) {
      var acc = bundle(a, b, f, null).total, mkt = marketing(a, b, f.channel, false), out = {};
      config.kpis.forEach(function (k) {
        var x = KPI_RULES[k.id].marketing ? nd(k.id, mkt) : nd(k.id, acc);
        if (naReason(k.id, f)) x = { num: 0, den: 0, na: true };
        out[k.id] = { num: x.num, den: x.den, value: x.na ? null : val(x), na: !!x.na, empty: a > Math.min(b, NM - 1) || b < 0 };
      });
      return out;
    }

    // Monthly series cache per filter set.
    var seriesCache = {};
    function filterKey(f) { return [f.region, f.category, f.platform, f.custType, f.channel].join('|'); }
    function monthly(f) {
      var key = filterKey(f);
      if (seriesCache[key]) return seriesCache[key];
      var s = {}; config.kpis.forEach(function (k) { s[k.id] = new Array(NM).fill(null); });
      for (var m = 0; m < NM; m++) {
        var ks = kpiSet(m, m, f);
        config.kpis.forEach(function (k) { s[k.id][m] = ks[k.id].value; });
      }
      seriesCache[key] = s; return s;
    }

    function periodRanges(state) {
      var e = idxOf(state.endMonth), L = state.length;
      var a = e - L + 1, off = state.comparison === 'yoy' ? 12 : L;
      return { a: a, b: e, ca: a - off, cb: e - off, off: off, L: L };
    }
    function cmpLabel(state) {
      if (state.comparison === 'yoy') return 'vs same period last year';
      return state.length === 1 ? 'vs prev. month' : 'vs prev. ' + state.length + ' months';
    }

    function cmpShort(state) {
      if (state.comparison === 'yoy') return 'vs last year';
      return state.length === 1 ? 'vs prev. month' : 'vs prev. ' + state.length + ' mo';
    }

    function avg12(series, e) {
      var s = 0, n = 0;
      for (var m = Math.max(0, e - 11); m <= e; m++) if (series[m] !== null) { s += series[m]; n++; }
      return n ? { value: s / n, months: n } : { value: null, months: 0 };
    }

    // periodMean: average of the KPI's monthly values inside the period (like-for-like with the
    // trailing 12-month average of monthly values). For a 1-month period it equals the value.
    function periodMean(series, a, b) {
      var s = 0, n = 0;
      for (var m = Math.max(0, a); m <= b; m++) if (series[m] !== null) { s += series[m]; n++; }
      return n ? s / n : null;
    }

    function statusOf(kpi, cur, cmp, avg, L, pMean) {
      var meta = config.kpis.filter(function (k) { return k.id === kpi; })[0];
      var dir = meta.direction === 'lower' ? -1 : 1, rule = KPI_RULES[kpi];
      var res = { change: null, gap: null, unfavChange: 0, unfavGap: 0 };
      if (cur === null) return Object.assign(res, { status: 'na' });
      if (cmp !== null && cmp !== 0) res.change = (cur - cmp) / Math.abs(cmp);
      var norm = pMean !== undefined && pMean !== null ? pMean : (rule.kind === 'sum' ? cur / L : cur);
      if (avg !== null && avg !== 0) res.gap = (norm - avg) / Math.abs(avg);
      res.unfavChange = res.change === null ? 0 : Math.max(0, -dir * res.change);
      res.unfavGap = res.gap === null ? 0 : Math.max(0, -dir * res.gap);
      var worst = Math.max(res.unfavChange, res.unfavGap) * 100, cfg = config.status;
      res.status = worst > cfg.offTrackPct ? 'off' : worst >= cfg.watchPct ? 'watch' : 'on';
      res.norm = norm;
      return res;
    }

    function notAffected(kpi, f) {
      if (!KPI_RULES[kpi].marketing) return null;
      var names = [];
      if (f.region !== null) names.push('Region');
      if (f.category !== null) names.push('Category');
      if (f.platform !== null) names.push('Platform');
      if (f.custType !== null) names.push('Customer type');
      return names.length ? 'Not affected by ' + names.join(', ') : null;
    }

    function cards(state) {
      var f = state.filters, r = periodRanges(state), ser = monthly(f);
      var cur = kpiSet(r.a, r.b, f), hasCmp = r.ca >= 0;
      var cmp = hasCmp ? kpiSet(r.ca, r.cb, f) : null;
      return config.kpis.map(function (k, idx) {
        var c = cur[k.id], p = cmp ? cmp[k.id] : null, na = naReason(k.id, f);
        var av = avg12(ser[k.id], r.b);
        var st = na ? { status: 'na' } : statusOf(k.id, c.value, p ? p.value : null, av.value, r.L, periodMean(ser[k.id], r.a, r.b));
        var spark = [], sparkLabels = []; for (var m = Math.max(0, r.b - 11); m <= r.b; m++) { spark.push(ser[k.id][m]); sparkLabels.push(monthLabel(m)); }
        return {
          id: k.id, index: idx, name: k.name, unit: k.unit, direction: k.direction,
          value: na ? null : c.value, cmpValue: p && !na ? p.value : null,
          delta: (!na && p && p.value !== null && c.value !== null) ? c.value - p.value : null,
          deltaPct: st.change === undefined ? null : st.change,
          status: st.status, rule: st, avg12: av.value, avgMonths: av.months,
          spark: spark, sparkLabels: sparkLabels, cmpShort: cmpShort(state), na: na, note: notAffected(k.id, f), hasCmp: hasCmp,
          cmpLabel: cmpLabel(state), num: c.num, den: c.den
        };
      });
    }

    // Grouped values for a KPI over a range.
    function grouped(kpi, a, b, f, dim) {
      var out = [];
      if (KPI_RULES[kpi].marketing) {
        var mm = marketing(a, b, f.channel, true);
        mm.groups.forEach(function (g, i) { if (isPaid[i] && (f.channel === null || channels.list[i] === f.channel)) out.push({ key: channels.list[i], nd: nd(kpi, g) }); });
        return { rows: out, total: nd(kpi, mm) };
      }
      var acc = bundle(a, b, f, dim), list = dimList(dim);
      for (var i = 0; i < list.length; i++) {
        if (dim === 'category' && f.category !== null && list[i] !== f.category) continue;
        if (dim === 'region' && f.region !== null && list[i] !== f.region) continue;
        if (dim === 'platform' && f.platform !== null && list[i] !== f.platform) continue;
        if (dim === 'channel' && f.channel !== null && list[i] !== f.channel) continue;
        out.push({ key: list[i], nd: nd(kpi, acc[i]) });
      }
      return { rows: out, total: nd(kpi, acc.total) };
    }

    function breakdown(state, kpi, dim) {
      var f = state.filters, r = periodRanges(state), hasCmp = r.ca >= 0;
      var cur = grouped(kpi, r.a, r.b, f, dim), prev = hasCmp ? grouped(kpi, r.ca, r.cb, f, dim) : null;
      var pmap = {}; if (prev) prev.rows.forEach(function (x) { pmap[x.key] = x; });
      var rows = cur.rows.map(function (x) {
        var w = x.nd.den === null ? x.nd.num : x.nd.den;
        return { key: x.key, label: prettyKey(dim, x.key), cur: val(x.nd), prev: pmap[x.key] ? val(pmap[x.key].nd) : null, weight: w };
      }).filter(function (x) { return x.weight > 0 || (x.prev !== null && x.prev !== 0); });
      var limited = false;
      if (dim === 'region' && rows.length > 8) { rows.sort(function (p, q) { return q.weight - p.weight; }); rows = rows.slice(0, 8); limited = true; }
      rows.sort(function (p, q) { return (q.cur === null ? -Infinity : q.cur) - (p.cur === null ? -Infinity : p.cur); });
      var ref = KPI_RULES[kpi].kind === 'ratio' ? val(cur.total) : null;
      return { dim: dim, rows: rows, reference: ref, limited: limited };
    }

    function prettyKey(dim, key) {
      if (dim === 'channel' || dim === 'platform') {
        var map = { paid_search: 'Paid search', paid_social: 'Paid social', organic_search: 'Organic search', direct: 'Direct',
          referral: 'Referral', influencer: 'Influencer', unknown: 'Unknown', web: 'Web', android: 'Android', ios: 'iOS' };
        return map[key] || key;
      }
      return key;
    }

    // "What changed": exact additive decomposition of the KPI change across segments of a
    // partitioning dimension. For ratios R = sum(num_i)/D: contribution_i = num_i/D - num_i'/D'.
    function whatChanged(state, kpi) {
      var f = state.filters, r = periodRanges(state), unit = metaOf(kpi).unit;
      if (naReason(kpi, f)) return { parts: [{ t: 'Not available for the current filters.' }] };
      if (r.ca < 0) return { parts: [{ t: 'No comparison data: ' + rangeLabel(r.ca, r.cb) + ' is before the data starts (' + monthLabel(0) + ').' }] };
      var dims = KPI_RULES[kpi].part.filter(function (d) {
        return !((d === 'category' && f.category) || (d === 'region' && f.region) || (d === 'platform' && f.platform) || (d === 'channel' && f.channel));
      });
      var curT = null, prevT = null, best = null;
      dims.forEach(function (dim) {
        var cur = grouped(kpi, r.a, r.b, f, dim), prev = grouped(kpi, r.ca, r.cb, f, dim);
        var Dc = cur.total.den, Dp = prev.total.den;
        curT = val(cur.total); prevT = val(prev.total);
        if (curT === null || prevT === null) return;
        var pmap = {}; prev.rows.forEach(function (x) { pmap[x.key] = x.nd; });
        var keys = new Set(cur.rows.map(function (x) { return x.key; }).concat(prev.rows.map(function (x) { return x.key; })));
        var cmap = {}; cur.rows.forEach(function (x) { cmap[x.key] = x.nd; });
        var contribs = [];
        keys.forEach(function (key) {
          var c = cmap[key], p = pmap[key];
          var cv = c ? (Dc === null ? c.num : (Dc > 0 ? c.num / Dc : 0)) : 0;
          var pv = p ? (Dp === null ? p.num : (Dp > 0 ? p.num / Dp : 0)) : 0;
          contribs.push({ key: key, label: prettyKey(dim, key), c: cv - pv });
        });
        var delta = curT - prevT;
        if (delta === 0) return;
        var same = contribs.filter(function (x) { return x.c * delta > 0; }).sort(function (p, q) { return Math.abs(q.c) - Math.abs(p.c); });
        var opp = contribs.filter(function (x) { return x.c * delta < 0; }).sort(function (p, q) { return Math.abs(q.c) - Math.abs(p.c); });
        var drivers = same.slice(0, (same.length && same[0].c / delta >= 0.8) ? 1 : 2);
        var share = drivers.reduce(function (s, x) { return s + x.c; }, 0) / delta;
        var score = share - drivers.length / Math.max(contribs.length, 1);
        if (!best || score > best.score) best = { dim: dim, drivers: drivers, opp: opp.slice(0, 2), share: share, delta: delta, score: score };
      });
      if (curT === null || prevT === null) return { parts: [{ t: 'Not enough data to explain the change.' }] };
      if (!best) return { parts: [{ t: 'No change ' + cmpLabel(state) + '.' }] };
      var dirWord = best.delta > 0 ? 'increase' : 'decline';
      var parts = [];
      best.drivers.forEach(function (d, i) {
        if (i > 0) parts.push({ t: ' and ' });
        parts.push({ t: d.label + ' (' + fmtDelta(unit, d.c) + ')', b: true });
      });
      var pctShare = Math.round(best.share * 100);
      var verb = best.share > 1.005
        ? (best.drivers.length > 1 ? ' more than account for the ' : ' more than accounts for the ')
        : ' drove ' + pctShare + '% of the ';
      parts.push({ t: verb + dirWord + ' (' + fmtDelta(unit, best.delta) + ' ' + cmpLabel(state) +
        ', by ' + DIM_LABEL[best.dim].toLowerCase() + ').' });
      var offSum = best.opp.reduce(function (s, x) { return s + x.c; }, 0);
      if (best.opp.length && Math.abs(offSum) >= 0.05 * Math.abs(best.delta)) {
        parts.push({ t: ' ' + best.opp.map(function (x) { return x.label; }).join(' and ') + ' partly offset it (' +
          fmtDelta(unit, offSum) + (best.opp.length > 1 ? ' combined' : '') + ').' });
      }
      return { parts: parts, dim: best.dim };
    }

    function metaOf(kpi) { return config.kpis.filter(function (k) { return k.id === kpi; })[0]; }

    function streak(series, e, avg, dir) {
      if (avg === null || series[e] === null) return null;
      var above = series[e] > avg, n = 0;
      for (var m = e; m >= Math.max(0, e - 11); m--) {
        if (series[m] === null || (series[m] > avg) !== above || series[m] === avg) break;
        n++;
      }
      return { above: above, n: n, favourable: (above ? 1 : -1) * dir > 0 };
    }

    function banner(state, card) {
      var f = state.filters, r = periodRanges(state), ser = monthly(f)[card.id];
      if (card.na) return { level: 'na', bold: card.na.replace(/^n\/a – /, 'Not available: ') + '.', text: '' };
      if (card.value === null) return { level: 'na', bold: 'No data for this period.', text: '' };
      var dir = card.direction === 'lower' ? -1 : 1, st = card.rule, rule = KPI_RULES[card.id];
      var s = streak(ser, r.b, card.avg12, dir), bits = [], cfg = config.status;
      var streakTxt = s && s.n >= 2 ? (s.above ? 'Above' : 'Below') + ' its 12-month average for ' + s.n + ' consecutive months.' : null;
      var chTxt = st.change !== null ? (st.change >= 0 ? 'Up ' : 'Down ') + Math.abs(st.change * 100).toFixed(1) + '% ' + cmpLabel(state) + ' (' + fmtValue(card.unit, card.cmpValue) + ').' : null;
      var gapOk = st.gap !== null && r.L < 12;
      var gapTxt = gapOk ? (r.L > 1 ? 'Its average month is ' : '') + Math.abs(st.gap * 100).toFixed(1) + '% ' + (st.gap >= 0 ? 'above' : 'below') + ' its 12-month average of ' + fmtValue(card.unit, card.avg12) + (rule.kind === 'sum' ? ' per month' : '') + '.' : null;
      if (gapTxt && r.L === 1) gapTxt = gapTxt.charAt(0).toUpperCase() + gapTxt.slice(1);
      if (st.change === null) chTxt = 'No comparison data for ' + rangeLabel(r.ca, r.cb) + '.';
      var bold, rest = [], why;
      if (st.status === 'off' || st.status === 'watch') {
        var byChange = st.unfavChange >= st.unfavGap;
        var unfavStreak = s && s.n >= 2 && !s.favourable;
        if (byChange) { bold = chTxt; rest.push(unfavStreak ? streakTxt : gapTxt); }
        else { bold = unfavStreak ? streakTxt : gapTxt; rest.push(unfavStreak ? gapTxt : null); rest.push(chTxt); }
        why = (st.status === 'off' ? 'Off track' : 'Watch') + ': unfavourable ' + (byChange ? 'change' : 'gap vs the 12-month average') + ' of ' +
          (Math.max(st.unfavChange, st.unfavGap) * 100).toFixed(1) + '% (' + (st.status === 'off' ? 'over ' + cfg.offTrackPct + '%' : cfg.watchPct + '\u2013' + cfg.offTrackPct + '% band') + ').';
      } else {
        bold = streakTxt || 'On track.';
        rest.push(chTxt); rest.push(gapTxt);
        why = 'No unfavourable move of ' + cfg.watchPct + '% or more.';
      }
      var text = rest.filter(Boolean).concat([why]).join(' ');
      return { level: st.status, bold: bold, text: text };
    }

    function trend(state, kpi) {
      var f = state.filters, r = periodRanges(state), ser = monthly(f)[kpi];
      var start = Math.max(0, r.b - 11), pts = [];
      for (var m = start; m <= r.b; m++) {
        var cm = m - r.off;
        pts.push({ m: m, label: monthLabel(m), short: monthLabel(m, false), year: Math.floor(keyOf(m) / 100),
          cur: ser[m], cmp: cm >= 0 ? ser[cm] : null, cmpLabel: cm >= 0 ? monthLabel(cm) : null, inPeriod: m >= r.a });
      }
      return { points: pts, avg: avg12(ser, r.b).value };
    }

    return {
      NM: NM, months: Array.from({ length: NM }, function (_, i) { return keyOf(i); }),
      monthLabel: monthLabel, rangeLabel: rangeLabel, idxOf: idxOf, keyOf: keyOf,
      regions: regions.list, categories: categories.list, platforms: platforms.list, channels: channels.list,
      prettyKey: prettyKey, rules: KPI_RULES, dimLabel: DIM_LABEL, missingCustomers: missing,
      periodRanges: periodRanges, cmpLabel: cmpLabel, cards: cards, breakdown: breakdown,
      whatChanged: whatChanged, banner: banner, trend: trend, kpiSet: kpiSet, monthly: monthly,
      isPaidChannel: function (ch) { return !!isPaid[channels.map.get(ch)]; }
    };
  }

  var api = { create: create, valueParts: valueParts, fmtValue: fmtValue, fmtDelta: fmtDelta, fmtPct: fmtPct };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KPIEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
