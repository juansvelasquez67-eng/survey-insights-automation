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

/**
 * Data table for the first chart suggestion, built from clean rows only:
 * 3+ waves -> line chart of the focus brand by metric over time;
 * otherwise -> column chart of the funnel by brand in the latest wave.
 * Returns {type: 'line'|'column', title, table: [[header...], [row...]...]}.
 */
function firstChartData(rows, focusBrand, cfg) {
  cfg = cfg || CONFIG;
  var bad = {};
  validateRows(rows, cfg).forEach(function (i) { if (i.severity === 'error') bad[i.row] = true; });
  var clean = rows.filter(function (r) { return !bad[r.row]; });
  var idx = indexRows(clean);
  var waves = uniqueSorted(clean.map(function (r) { return r.wave; }));
  var cell = function (k, m) { var r = (idx[k] || {})[m]; return r ? r.pct : ''; };
  var header = ['wave'].concat(cfg.metrics);
  if (waves.length >= 3) {
    return { type: 'line', title: focusBrand + ' trend by metric (%)', table: [header].concat(waves.map(function (w) {
      return [w].concat(cfg.metrics.map(function (m) { return cell(w + '|' + focusBrand, m); }));
    })) };
  }
  var last = waves[waves.length - 1];
  var brands = uniqueSorted(clean.filter(function (r) { return r.wave === last; }).map(function (r) { return r.brand; }));
  header[0] = 'brand';
  return { type: 'column', title: focusBrand + ' funnel vs competitors, ' + last + ' (%)', table: [header].concat(brands.map(function (b) {
    return [b].concat(cfg.metrics.map(function (m) { return cell(last + '|' + b, m); }));
  })) };
}

/**
 * Groups issues by sheet cell so a cell with two problems keeps both messages
 * (a sheet note holds one text) and is colored by its worst severity.
 * Returns [{row, field, severity, note}] in row order.
 */
function cellNotes(issues) {
  var byCell = {}, order = [];
  issues.forEach(function (i) {
    var k = i.row + '|' + i.field;
    if (!byCell[k]) { byCell[k] = { row: i.row, field: i.field, severity: i.severity, messages: [] }; order.push(k); }
    var c = byCell[k];
    if (i.severity === 'error') c.severity = 'error';
    c.messages.push(i.severity + ': ' + i.message);
  });
  return order.map(function (k) {
    var c = byCell[k];
    return { row: c.row, field: c.field, severity: c.severity, note: c.messages.join('\n') };
  });
}

/** Prompt for the optional AI summary. Only computed insights go in, never raw rows. */
function buildNarrativePrompt(insights, brand) {
  return 'You write for a client presentation. Turn these computed survey insights about ' + brand +
    ' into 3 short bullets for an executive. Use only the numbers given; do not add new numbers or causes.' +
    ' Mark non-significant changes as stable.\n\n' + JSON.stringify(insights);
}

/**
 * Reads a Gemini generateContent response defensively. Returns {ok: true, text}
 * or {ok: false, error} for: HTTP errors, non-JSON bodies, prompts blocked by
 * safety filters (promptFeedback.blockReason), no candidates, a finishReason
 * other than STOP (SAFETY, MAX_TOKENS, RECITATION...) and empty text.
 */
function parseGeminiResponse(status, body) {
  var json;
  try { json = JSON.parse(body); } catch { json = null; }
  if (status !== 200) {
    var detail = json && json.error && json.error.message ? ': ' + json.error.message : '';
    return { ok: false, error: 'HTTP ' + status + detail };
  }
  if (!json) return { ok: false, error: 'response is not JSON' };
  if (json.promptFeedback && json.promptFeedback.blockReason) {
    return { ok: false, error: 'prompt blocked (' + json.promptFeedback.blockReason + ')' };
  }
  var c = json.candidates && json.candidates[0];
  if (!c) return { ok: false, error: 'no candidates in response' };
  if (c.finishReason && c.finishReason !== 'STOP') {
    return { ok: false, error: 'generation stopped early (finishReason ' + c.finishReason + ')' };
  }
  var parts = (c.content && c.content.parts) || [];
  var text = parts.filter(function (p) { return typeof p.text === 'string' && !p.thought; })
    .map(function (p) { return p.text; }).join('').trim();
  if (!text) return { ok: false, error: 'empty text in response' };
  return { ok: true, text: text };
}

// Node (tests) only. The cast keeps TypeScript's checker from treating this
// file as a CommonJS module: in Apps Script it is a global script.
if (typeof module !== 'undefined') {
  /** @type {any} */ (module).exports = { CONFIG: CONFIG, normalizeRows: normalizeRows, validateRows: validateRows,
    buildInsights: buildInsights, isSignificant: isSignificant, suggestCharts: suggestCharts, firstChartData: firstChartData,
    cellNotes: cellNotes, buildNarrativePrompt: buildNarrativePrompt, parseGeminiResponse: parseGeminiResponse };
}
