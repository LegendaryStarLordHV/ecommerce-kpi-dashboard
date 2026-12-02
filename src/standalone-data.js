/* Standalone data adapter: provides the small part of the Tableau Extensions API that app.js
 * uses (initializeAsync, getAllDataSourcesAsync, queryAsync with dimensions + SUM measures and
 * numeric range filters), answered from the bundled snapshot in data.js. */
(function () {
  'use strict';
  var snap = window.SHOP_KPI_DATA || {};
  function rowsOf(t) {
    if (t._rows) return t._rows;
    var out = new Array(t.rows), cols = t.columns;
    for (var i = 0; i < t.rows; i++) {
      var o = {};
      for (var c = 0; c < cols.length; c++) {
        var v = t.data[c][i], d = t.dicts[cols[c]];
        o[cols[c]] = d ? d[v] : v;
      }
      out[i] = o;
    }
    t._rows = out; return out;
  }
  function query(t, q) {
    var rows = rowsOf(t);
    (q.filters || []).forEach(function (f) {
      var k = f.field.fieldCaption;
      rows = rows.filter(function (r) { return r[k] >= f.min && r[k] <= f.max; });
    });
    var dims = q.fields.filter(function (f) { return !f['function']; });
    var meas = q.fields.filter(function (f) { return f['function']; });
    if (dims.length && !meas.length) {
      var seen = new Set(), outD = [];
      rows.forEach(function (r) {
        var key = dims.map(function (f) { return r[f.fieldCaption]; }).join('\u0001');
        if (seen.has(key)) return; seen.add(key);
        var o = {}; dims.forEach(function (f) { o[f.fieldCaption] = r[f.fieldCaption]; }); outD.push(o);
      });
      return outD;
    }
    var map = new Map();
    rows.forEach(function (r) {
      var key = dims.map(function (f) { return r[f.fieldCaption]; }).join('\u0001');
      var o = map.get(key);
      if (!o) {
        o = {}; dims.forEach(function (f) { o[f.fieldCaption] = r[f.fieldCaption]; });
        meas.forEach(function (f) { o[f.fieldCaption] = 0; }); map.set(key, o);
      }
      meas.forEach(function (f) { o[f.fieldCaption] += Number(r[f.fieldCaption]) || 0; });
    });
    return Array.from(map.values());
  }
  window.tableau = { extensions: {
    initializeAsync: function () { return Promise.resolve(); },
    workbook: { getAllDataSourcesAsync: function () {
      return Promise.resolve(Object.keys(snap).map(function (name) {
        return { name: name, queryAsync: function (q) {
          return new Promise(function (resolve) { setTimeout(function () { resolve({ data: query(snap[name], q) }); }, 0); });
        } };
      }));
    } }
  } };
})();
