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
