/**
 * Pure logic, no Google services: validation, insights and chart suggestions for a
 * brand-tracking survey export. Runs in Apps Script (global functions) and in Node
 * for unit tests (module.exports at the bottom).
 *
 * Input rows: { wave: 'YYYY-MM', brand, metric, pct, base, [effective_base] }
 *   metric in awareness | consideration | preference ; pct in 0-100 ; base = respondents
 *   effective_base (optional) = weighted effective sample size, n / design effect.
 *   When present it replaces base in significance tests, because weighting makes
 *   a sample of 400 behave like a smaller one.
 */

var CONFIG = {
  metrics: ['awareness', 'consideration', 'preference'],
  minBase: 100,          // below this, results are flagged as low sample
  maxJumpPts: 15,        // wave-over-wave jump that needs a human check
  significanceZ: 1.96,   // 95% two-sided
};

/**
 * Turns raw sheet records into typed rows.
 *
 * Google Sheets auto-converts text like "2026-08" into a date when an export is
 * pasted or imported, so getValues() returns a Date for the wave column. Dates are
 * turned back into 'YYYY-MM' with formatDate (Apps Script passes a formatter that
 * uses the spreadsheet time zone; the default uses the runtime's local time).
 * pct also accepts "62.3%" strings.
 */
function normalizeRows(raw, formatDate) {
  formatDate = formatDate || defaultFormatMonth;
  return raw.map(function (r, i) {
    return {
      row: i + 2, // sheet row (header is row 1)
      wave: normalizeWave(r.wave, formatDate),
      brand: String(r.brand || '').trim(),
      metric: String(r.metric || '').trim().toLowerCase(),
      pct: toNumber(r.pct),
      base: toNumber(r.base),
      effectiveBase: toNumber(r.effective_base),
    };
  });
}

function isDate(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

function defaultFormatMonth(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
}

function normalizeWave(v, formatDate) {
  if (isDate(v)) return formatDate(v);
  return String(v === null || v === undefined ? '' : v).trim();
}

function toNumber(v) {
  if (v === '' || v === null || v === undefined) return null;
  if (typeof v === 'string') {
    v = v.replace(/%\s*$/, '').trim();
    if (v === '') return null;
  }
  return Number(v);
}

/** Returns a list of issues: {row, severity: 'error'|'warning', field, message}. */
function validateRows(rows, cfg) {
  cfg = cfg || CONFIG;
  var issues = [];
  var seen = {};
  rows.forEach(function (r) {
    var add = function (sev, field, msg) { issues.push({ row: r.row, severity: sev, field: field, message: msg }); };
    if (!/^\d{4}-\d{2}$/.test(r.wave)) add('error', 'wave', 'wave must be YYYY-MM');
    if (!r.brand) add('error', 'brand', 'missing brand');
    if (cfg.metrics.indexOf(r.metric) === -1) add('error', 'metric', 'unknown metric "' + r.metric + '"');
    if (r.pct === null || isNaN(r.pct)) add('error', 'pct', 'missing value');
    else if (r.pct < 0 || r.pct > 100) add('error', 'pct', 'percentage out of 0-100: ' + r.pct);
    if (r.base === null || isNaN(r.base)) add('error', 'base', 'missing base size');
    else if (r.base < cfg.minBase) add('warning', 'base', 'low sample (n=' + r.base + ')');
    if (r.effectiveBase !== null) {
      if (isNaN(r.effectiveBase) || r.effectiveBase <= 0) add('error', 'effective_base', 'effective base must be a positive number');
      else if (r.base !== null && r.effectiveBase > r.base) add('warning', 'effective_base', 'effective base above base (' + r.effectiveBase + ' > ' + r.base + ')');
      else if (r.effectiveBase < cfg.minBase && !(r.base < cfg.minBase)) add('warning', 'effective_base', 'low effective base (n_eff=' + r.effectiveBase + ')');
    }
    var key = [r.wave, r.brand, r.metric].join('|');
    if (seen[key]) add('error', 'row', 'duplicate of row ' + seen[key]);
    else seen[key] = r.row;
  });
  // funnel logic: consideration cannot exceed awareness for the same brand and wave
  var idx = indexRows(rows);
  Object.keys(idx).forEach(function (k) {
    var a = idx[k].awareness, c = idx[k].consideration, p = idx[k].preference;
    if (a && c && a.pct !== null && c.pct !== null && c.pct > a.pct) issues.push({ row: c.row, severity: 'error', field: 'pct', message: 'consideration above awareness' });
    if (c && p && c.pct !== null && p.pct !== null && c.pct <= 100 && p.pct <= 100 && p.pct > c.pct) issues.push({ row: p.row, severity: 'warning', field: 'pct', message: 'preference above consideration' });
  });
  // jumps between consecutive waves
  var waves = uniqueSorted(rows.map(function (r) { return r.wave; }));
  for (var w = 1; w < waves.length; w++) {
    rows.filter(function (r) { return r.wave === waves[w]; }).forEach(function (r) {
      var prev = idx[[waves[w - 1], r.brand].join('|')];
      var pr = prev && prev[r.metric];
      if (pr && pr.pct !== null && pr.pct >= 0 && pr.pct <= 100 && r.pct !== null && r.pct <= 100 && Math.abs(r.pct - pr.pct) > cfg.maxJumpPts) {
        issues.push({ row: r.row, severity: 'warning', field: 'pct',
          message: 'jump of ' + (r.pct - pr.pct).toFixed(1) + ' pts vs ' + waves[w - 1] + ', check before reporting' });
      }
    });
  }
  return issues.sort(function (x, y) { return x.row - y.row; });
}

function indexRows(rows) {
  var idx = {};
  rows.forEach(function (r) {
    var k = [r.wave, r.brand].join('|');
    idx[k] = idx[k] || {};
    idx[k][r.metric] = r;
  });
  return idx;
}

function uniqueSorted(arr) {
  return arr.filter(function (v, i) { return v && arr.indexOf(v) === i; }).sort();
}

/**
 * Two-proportion z-test between two waves (pct in 0-100, n = respondents).
 * Assumes independent samples (a fresh sample each wave, as in most trackers).
 * Returns false when a base is missing or not positive: no base, no claim.
 */
function isSignificant(p1, n1, p2, n2, z) {
  if (!(n1 > 0) || !(n2 > 0) || isNaN(p1) || isNaN(p2) || p1 === null || p2 === null) return false;
  var a = p1 / 100, b = p2 / 100;
  var pooled = (a * n1 + b * n2) / (n1 + n2);
  var se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (!se) return false;
  return Math.abs(a - b) / se >= (z || CONFIG.significanceZ);
}

/** Base used for significance: the weighted effective base when given, else n. */
function testBase(r) {
  return r.effectiveBase > 0 ? r.effectiveBase : r.base;
}

/**
 * Insights for a focus brand in the latest wave: change vs previous wave (with
 * significance) and gap vs the average of the other brands. Only clean rows are used.
 */
function buildInsights(rows, focusBrand, cfg) {
  cfg = cfg || CONFIG;
  var bad = {};
  validateRows(rows, cfg).forEach(function (i) { if (i.severity === 'error') bad[i.row] = true; });
  var clean = rows.filter(function (r) { return !bad[r.row]; });
  var waves = uniqueSorted(clean.map(function (r) { return r.wave; }));
  var last = waves[waves.length - 1], prev = waves[waves.length - 2];
  var idx = indexRows(clean);
  var out = [];
  cfg.metrics.forEach(function (m) {
    var cur = (idx[last + '|' + focusBrand] || {})[m];
    if (!cur) return;
    var before = prev && (idx[prev + '|' + focusBrand] || {})[m];
    var others = clean.filter(function (r) { return r.wave === last && r.metric === m && r.brand !== focusBrand; });
    var avg = others.length ? others.reduce(function (s, r) { return s + r.pct; }, 0) / others.length : null;
    var rank = 1 + others.filter(function (r) { return r.pct > cur.pct; }).length;
    var item = { metric: m, wave: last, value: cur.pct, rank: rank, of: others.length + 1,
      testBase: cur.effectiveBase > 0 ? 'effective' : 'raw' };
    if (before) {
      item.change = +(cur.pct - before.pct).toFixed(1);
      item.significant = isSignificant(cur.pct, testBase(cur), before.pct, testBase(before));
    }
    var first = waves.length > 2 && (idx[waves[0] + '|' + focusBrand] || {})[m];
    if (first) {
      item.since = waves[0];
      item.changeSinceFirst = +(cur.pct - first.pct).toFixed(1);
      item.trendSignificant = isSignificant(cur.pct, testBase(cur), first.pct, testBase(first));
    }
    if (avg !== null) item.gapVsCompetitors = +(cur.pct - avg).toFixed(1);
    item.text = describe(focusBrand, item);
    out.push(item);
  });
  return out;
}

function describe(brand, i) {
  var s = brand + ' ' + i.metric + ' is ' + i.value + '% in ' + i.wave + ' (#' + i.rank + ' of ' + i.of + ')';
  if (i.change !== undefined) {
    s += i.significant
      ? ', a significant ' + (i.change > 0 ? 'increase' : 'decrease') + ' of ' + Math.abs(i.change) + ' pts'
      : ', stable vs last wave (' + (i.change >= 0 ? '+' : '') + i.change + ' pts, not significant)';
  }
  if (i.changeSinceFirst !== undefined && i.trendSignificant) {
    s += '; ' + (i.changeSinceFirst > 0 ? 'up ' : 'down ') + Math.abs(i.changeSinceFirst) + ' pts since ' + i.since + ' (significant trend)';
  }
  if (i.gapVsCompetitors !== undefined) {
    s += '; ' + Math.abs(i.gapVsCompetitors) + ' pts ' + (i.gapVsCompetitors >= 0 ? 'above' : 'below') + ' the competitor average';
  }
  return s + '.';
}

/** Chart suggestions for the deck, one per story. */
function suggestCharts(rows, focusBrand) {
  var waves = uniqueSorted(rows.map(function (r) { return r.wave; }));
  var s = [
    { title: focusBrand + ' funnel vs competitors, ' + waves[waves.length - 1], type: 'clustered bar',
      why: 'compares awareness → consideration → preference across brands in one view' },
    { title: 'Conversion awareness → consideration by brand', type: 'bar (sorted)',
      why: 'shows which brand turns awareness into consideration best, independent of size' },
  ];
  if (waves.length >= 3) {
    s.unshift({ title: focusBrand + ' trend by metric', type: 'line', why: waves.length + ' waves available; a trend line shows direction better than two bars' });
  }
  return s;
}

if (typeof module !== 'undefined') {
  module.exports = { CONFIG: CONFIG, normalizeRows: normalizeRows, validateRows: validateRows,
    buildInsights: buildInsights, isSignificant: isSignificant, suggestCharts: suggestCharts };
}
