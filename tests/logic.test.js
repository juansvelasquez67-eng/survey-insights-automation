const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/Logic.js');

function loadCsv() {
  const [head, ...lines] = fs.readFileSync(path.join(__dirname, '..', 'sample-data', 'brand_tracker_export.csv'), 'utf8').trim().split('\n');
  const keys = head.split(',');
  return L.normalizeRows(lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v]))));
}

test('finds every planted problem in the sample export', () => {
  const msgs = L.validateRows(loadCsv()).map(i => i.message).join('\n');
  for (const expected of ['duplicate', 'out of 0-100', 'low sample', 'unknown metric', 'missing value', 'jump of'])
    assert.match(msgs, new RegExp(expected));
});

test('funnel rule: consideration above awareness is an error', () => {
  const rows = L.normalizeRows([
    { wave: '2026-11', brand: 'X', metric: 'awareness', pct: 40, base: 400 },
    { wave: '2026-11', brand: 'X', metric: 'consideration', pct: 45, base: 400 },
  ]);
  const issues = L.validateRows(rows);
  assert.ok(issues.some(i => i.severity === 'error' && /consideration above awareness/.test(i.message)));
});

test('significance: 5 pts on n=400 is NOT significant (z~1.43); 10 pts is (z~2.84)', () => {
  assert.equal(L.isSignificant(45, 400, 40, 400), false); // z ~ 1.43
  assert.equal(L.isSignificant(50, 400, 40, 400), true);  // z ~ 2.84
  assert.equal(L.isSignificant(42, 400, 40, 400), false); // z ~ 0.58
});

test('significance: the same 5 pts become significant with a large base', () => {
  assert.equal(L.isSignificant(45, 2000, 40, 2000), true); // z ~ 3.2
});

test('significance: small bases need big gaps', () => {
  assert.equal(L.isSignificant(60, 30, 40, 30), false); // z ~ 1.55
  assert.equal(L.isSignificant(80, 30, 40, 30), true);  // z ~ 3.2
});

test('significance: unequal bases are limited by the smaller one', () => {
  assert.equal(L.isSignificant(45, 2000, 40, 100), false); // z ~ 0.98
});

test('significance: 0% and 100% edges do not divide by zero', () => {
  assert.equal(L.isSignificant(0, 400, 0, 400), false);
  assert.equal(L.isSignificant(100, 400, 100, 400), false);
  assert.equal(L.isSignificant(100, 400, 0, 400), true);
  assert.equal(L.isSignificant(3, 400, 0, 400), true); // z ~ 3.5
});

test('significance: missing or zero base never claims a change', () => {
  assert.equal(L.isSignificant(60, 0, 40, 400), false);
  assert.equal(L.isSignificant(60, null, 40, 400), false);
  assert.equal(L.isSignificant(NaN, 400, 40, 400), false);
});

test('insights for the focus brand skip rows with errors and explain the change', () => {
  const ins = L.buildInsights(loadCsv(), 'Nimbus');
  assert.equal(ins.length, 3);
  const aw = ins.find(i => i.metric === 'awareness');
  assert.equal(aw.wave, '2026-11');
  assert.ok(typeof aw.gapVsCompetitors === 'number');
  assert.match(aw.text, /Nimbus awareness is/);
});

test('chart suggestions include a trend line when there are 3+ waves', () => {
  const s = L.suggestCharts(loadCsv(), 'Nimbus');
  assert.equal(s[0].type, 'line');
});

test('normalizeRows: a wave that Sheets turned into a Date becomes YYYY-MM again', () => {
  // What getValues() returns after pasting "2026-08" into a cell
  const rows = L.normalizeRows([
    { wave: new Date(2026, 7, 1), brand: 'X', metric: 'awareness', pct: 40, base: 400 },
    { wave: new Date(2026, 10, 1), brand: 'X', metric: 'Awareness ', pct: '41.5%', base: '400' },
  ]);
  assert.equal(rows[0].wave, '2026-08');
  assert.equal(rows[1].wave, '2026-11');
  assert.equal(rows[1].metric, 'awareness');
  assert.equal(rows[1].pct, 41.5);
  assert.equal(rows[1].base, 400);
  assert.deepEqual(L.validateRows(rows), []);
});

test('normalizeRows: uses the formatter passed by Apps Script (spreadsheet time zone)', () => {
  const rows = L.normalizeRows([{ wave: new Date(Date.UTC(2026, 8, 1)), brand: 'X', metric: 'awareness', pct: 1, base: 400 }],
    d => d.toISOString().slice(0, 7));
  assert.equal(rows[0].wave, '2026-09');
});

function twoWaves(extra) {
  // +5 pts on n=1000 per wave: significant on raw bases (z ~ 2.3)
  return L.normalizeRows([
    { wave: '2026-10', brand: 'X', metric: 'awareness', pct: 40, base: 1000, ...extra },
    { wave: '2026-11', brand: 'X', metric: 'awareness', pct: 45, base: 1000, ...extra },
    { wave: '2026-11', brand: 'Y', metric: 'awareness', pct: 50, base: 1000 },
  ]);
}

test('weighting: without effective_base the raw base is used', () => {
  const [aw] = L.buildInsights(twoWaves({}), 'X');
  assert.equal(aw.testBase, 'raw');
  assert.equal(aw.significant, true);
});

test('weighting: a design effect of 2 (effective_base 500) turns the same change into noise', () => {
  const [aw] = L.buildInsights(twoWaves({ effective_base: 500 }), 'X');
  assert.equal(aw.testBase, 'effective');
  assert.equal(aw.significant, false); // z ~ 1.6
  assert.match(aw.text, /stable vs last wave \(\+5 pts, not significant\)/);
});

test('weighting: effective_base is validated', () => {
  const rows = L.normalizeRows([
    { wave: '2026-11', brand: 'X', metric: 'awareness', pct: 40, base: 400, effective_base: 450 },
    { wave: '2026-11', brand: 'Y', metric: 'awareness', pct: 40, base: 400, effective_base: 80 },
    { wave: '2026-11', brand: 'Z', metric: 'awareness', pct: 40, base: 400, effective_base: 'n/a' },
  ]);
  const msgs = L.validateRows(rows).map(i => i.severity + ' ' + i.message);
  assert.deepEqual(msgs, [
    'warning effective base above base (450 > 400)',
    'warning low effective base (n_eff=80)',
    'error effective base must be a positive number',
  ]);
});

test('cellNotes: two problems on one cell keep both messages, worst severity wins', () => {
  const notes = L.cellNotes([
    { row: 46, severity: 'warning', field: 'pct', message: 'preference above consideration' },
    { row: 46, severity: 'warning', field: 'pct', message: 'jump of 18.1 pts' },
    { row: 7, severity: 'warning', field: 'pct', message: 'a' },
    { row: 7, severity: 'error', field: 'pct', message: 'b' },
  ]);
  assert.deepEqual(notes, [
    { row: 46, field: 'pct', severity: 'warning', note: 'warning: preference above consideration\nwarning: jump of 18.1 pts' },
    { row: 7, field: 'pct', severity: 'error', note: 'warning: a\nerror: b' },
  ]);
});

const ok = text => JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });

test('parseGeminiResponse: joins text parts and skips thought parts', () => {
  const body = JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [
    { text: 'thinking...', thought: true }, { text: '- a\n' }, { text: '- b' }] } }] });
  assert.deepEqual(L.parseGeminiResponse(200, body), { ok: true, text: '- a\n- b' });
  assert.deepEqual(L.parseGeminiResponse(200, ok(' - x ')), { ok: true, text: '- x' });
});

test('parseGeminiResponse: every failure mode becomes {ok:false, error}', () => {
  const cases = [
    [400, JSON.stringify({ error: { code: 400, message: 'API key not valid' } }), 'HTTP 400: API key not valid'],
    [503, 'Service Unavailable', 'HTTP 503'],
    [200, '<html>', 'response is not JSON'],
    [200, JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), 'prompt blocked (SAFETY)'],
    [200, JSON.stringify({ candidates: [] }), 'no candidates in response'],
    [200, JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] }), 'generation stopped early (finishReason SAFETY)'],
    [200, JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '- half' }] } }] }), 'generation stopped early (finishReason MAX_TOKENS)'],
    [200, JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }), 'empty text in response'],
    [200, JSON.stringify({ candidates: [{ finishReason: 'STOP' }] }), 'empty text in response'],
  ];
  for (const [status, body, error] of cases) assert.deepEqual(L.parseGeminiResponse(status, body), { ok: false, error });
});

test('buildNarrativePrompt sends computed insights only', () => {
  const p = L.buildNarrativePrompt([{ metric: 'awareness', text: 'Nimbus awareness is 69.8%' }], 'Nimbus');
  assert.match(p, /Use only the numbers given/);
  assert.match(p, /Nimbus awareness is 69.8%/);
});

test('firstChartData: 3+ waves give a trend table for the focus brand, error rows left blank', () => {
  const c = L.firstChartData(loadCsv(), 'Nimbus');
  assert.equal(c.type, 'line');
  assert.deepEqual(c.table[0], ['wave', 'awareness', 'consideration', 'preference']);
  assert.deepEqual(c.table.map(r => r[0]), ['wave', '2026-08', '2026-09', '2026-10', '2026-11']);
  assert.deepEqual(c.table[1], ['2026-08', 62.3, 38.7, 21.8]);
  assert.equal(c.table[4][1], 69.8);
});

test('firstChartData: with 2 waves it falls back to the funnel by brand', () => {
  const rows = L.normalizeRows([
    { wave: '2026-10', brand: 'X', metric: 'awareness', pct: 40, base: 400 },
    { wave: '2026-11', brand: 'X', metric: 'awareness', pct: 45, base: 400 },
    { wave: '2026-11', brand: 'Y', metric: 'awareness', pct: 50, base: 400 },
    { wave: '2026-11', brand: 'Y', metric: 'consideration', pct: 20, base: 400 },
  ]);
  const c = L.firstChartData(rows, 'X');
  assert.equal(c.type, 'column');
  assert.deepEqual(c.table, [['brand', 'awareness', 'consideration', 'preference'], ['X', 45, '', ''], ['Y', 50, 20, '']]);
});
