/* ============================================================================================
 * SHOP KPI DASHBOARD — EDITABLE CONFIG
 * Status rules, KPI directions and labels live here. Edit and republish; app.js reads this.
 * ============================================================================================
 *
 * Status rule (applied per KPI):
 *   unfavourable change  = change vs the comparison period, in the KPI's bad direction, as % of
 *                          the comparison value
 *   unfavourable gap     = gap vs the trailing 12-month average (the 12 months ending with the
 *                          period's last month), in the bad direction, as % of that average.
 *                          For sum KPIs (revenue, new customers) the period is compared per month.
 *   Off track : either one  >  offTrackPct
 *   Watch     : either one  >= watchPct (and neither above offTrackPct)
 *   On track  : everything else
 */
(function (root) {
  'use strict';
  root.SHOP_KPI_CONFIG = {
    status: {
      offTrackPct: 10,   // > 10% unfavourable  -> Off track
      watchPct: 3        // 3%..10% unfavourable -> Watch
    },

    // Paid channels used by CAC and ROAS.
    paidChannels: ['paid_search', 'paid_social', 'influencer', 'referral'],

    // Order of the 9 cards (row-major in the 3x3 grid). direction: 'higher' | 'lower' is better.
    kpis: [
      { id: 'revenue', name: 'Net revenue',            unit: 'money', direction: 'higher' },
      { id: 'aov',     name: 'Average order value',    unit: 'money', direction: 'higher' },
      { id: 'gm',      name: 'Gross margin',           unit: 'pct',   direction: 'higher' },
      { id: 'newc',    name: 'New customers',          unit: 'count', direction: 'higher' },
      { id: 'repeat',  name: 'Repeat-customer rate',   unit: 'pct',   direction: 'higher' },
      { id: 'ret',     name: 'Return rate',            unit: 'pct',   direction: 'lower'  },
      { id: 'ontime',  name: 'On-time delivery',       unit: 'pct',   direction: 'higher' },
      { id: 'cac',     name: 'CAC (paid channels)',    unit: 'money', direction: 'lower'  },
      { id: 'roas',    name: 'ROAS (paid channels)',   unit: 'mult',  direction: 'higher' }
    ],

    // Data window. Orders end Dec 2025: the app never anchors to today's date.
    defaultPeriod: { endMonth: 202512, length: 1, comparison: 'prev' },
    dataThroughLabel: 'Data through Dec 2025'
  };
})(typeof window !== 'undefined' ? window : globalThis);
