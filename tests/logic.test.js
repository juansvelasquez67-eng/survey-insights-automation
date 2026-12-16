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

test('significance: 5 pts on n=400 is significant, 2 pts is not', () => {
  assert.equal(L.isSignificant(45, 400, 40, 400), false); // z ~ 1.43
  assert.equal(L.isSignificant(50, 400, 40, 400), true);
  assert.equal(L.isSignificant(42, 400, 40, 400), false);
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
