// Integration tests: run the real src/Code.js + src/Logic.js against in-memory
// fakes of SpreadsheetApp / UrlFetchApp (tools/fake-apps-script.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createAppsScript, table } = require('../tools/fake-apps-script.js');
const L = require('../src/Logic.js');

const CSV = fs.readFileSync(path.join(__dirname, '..', 'sample-data', 'brand_tracker_export.csv'), 'utf8');
const geminiOk = text => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] } });

test('Export pasted into Sheets (waves auto-converted to Dates) validates like the CSV', () => {
  const app = createAppsScript({ csv: CSV });
  const exportSheet = app.ss.getSheetByName('Export');
  assert.ok(exportSheet.get(2, 1) instanceof Date, 'fake reproduces the Sheets date conversion');
  const issues = app.run('runValidation');
  assert.equal(issues.length, 7);
  assert.equal(issues.filter(i => i.field === 'wave').length, 0, 'no row rejected for its wave');
  assert.deepEqual(table(app.ss.getSheetByName('Issues'))[1], [7, 'error', 'pct', 'percentage out of 0-100: 112']);
});

test('Date waves keep their month in time zones east and west of UTC', () => {
  for (const timeZone of ['America/Bogota', 'Asia/Tokyo', 'Pacific/Auckland', 'America/Los_Angeles']) {
    const app = createAppsScript({ csv: CSV, timeZone });
    app.run('runAll');
    const ins = table(app.ss.getSheetByName('Insights'));
    assert.equal(ins[1][1], '2026-11', timeZone);
  }
});

test('runAll writes Issues, Insights, Charts and a skipped Summary without an API key', () => {
  const app = createAppsScript({ csv: CSV, properties: { FOCUS_BRAND: 'Nimbus' } });
  app.run('runAll');
  const ins = table(app.ss.getSheetByName('Insights'));
  assert.deepEqual(ins[0], ['metric', 'wave', 'value', 'rank', 'change_pts', 'significant', 'test_base', 'gap_vs_competitors', 'insight']);
  assert.equal(ins.length, 4);
  assert.deepEqual(ins[1].slice(0, 4), ['awareness', '2026-11', 69.8, '2/4'], 'wave and rank stay text, not dates');
  assert.match(ins[1][8], /stable vs last wave \(\+3\.3 pts, not significant\); up 7\.5 pts since 2026-08 \(significant trend\)/);
  assert.equal(table(app.ss.getSheetByName('Charts'))[1][1], 'line');
  assert.deepEqual(table(app.ss.getSheetByName('Summary'))[1][0], 'skipped');
  assert.equal(app.fetchCalls.length, 0);
  assert.match(app.ss.toasts[0], /^4 errors, 3 warnings, 3 insights in/);
});

test('a cell with two problems gets both notes; colors follow severity', () => {
  const app = createAppsScript({ csv: CSV });
  app.run('runValidation');
  const sh = app.ss.getSheetByName('Export');
  const pctCol = 4;
  assert.equal(sh.style(46, pctCol).note, 'warning: preference above consideration\nwarning: jump of 18.1 pts vs 2026-10, check before reporting');
  assert.equal(sh.style(46, pctCol).background, '#fce8b2');
  assert.equal(sh.style(7, pctCol).background, '#f4c7c3');
});

test('re-running clears colors and notes of problems that were fixed', () => {
  const app = createAppsScript({ csv: CSV });
  app.run('runValidation');
  const sh = app.ss.getSheetByName('Export');
  sh.set(7, 4, 24.1); // analyst fixes the 112%
  app.run('runValidation');
  assert.equal(sh.style(7, 4).background, null);
  assert.equal(sh.style(7, 4).note, '');
});

test('AI summary: only computed insights are sent, result lands in Summary', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'test-key', FOCUS_BRAND: 'Nimbus' },
    fetch: () => geminiOk('- Awareness stable month on month\n- Up 7.5 pts since August') });
  app.run('runAll');
  assert.equal(app.fetchCalls.length, 1);
  const { url, options } = app.fetchCalls[0];
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(options.headers['x-goog-api-key'], 'test-key');
  assert.equal(options.muteHttpExceptions, true);
  const prompt = JSON.parse(options.payload).contents[0].parts[0].text;
  assert.match(prompt, /Nimbus awareness is 69\.8%/);
  assert.doesNotMatch(prompt, /Orion|Vega|Lumen|112/, 'no raw rows or competitor names leak into the prompt');
  assert.deepEqual(table(app.ss.getSheetByName('Summary'))[1], ['ok', '- Awareness stable month on month\n- Up 7.5 pts since August']);
});

test('AI summary: GEMINI_MODEL script property overrides the default model', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-x-test' }, fetch: () => geminiOk('- ok') });
  app.run('runAll');
  assert.match(app.fetchCalls[0].url, /models\/gemini-x-test:generateContent$/);
});

test('AI summary: a safety block is reported in Summary and the toast, the run still completes', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'k' },
    fetch: () => ({ status: 200, body: { candidates: [{ finishReason: 'SAFETY' }] } }) });
  app.run('runAll');
  const [status, text] = table(app.ss.getSheetByName('Summary'))[1];
  assert.equal(status, 'error');
  assert.match(text, /finishReason SAFETY/);
  assert.match(app.ss.toasts[0], /AI summary failed/);
  assert.ok(app.ss.getSheetByName('Insights'));
});

test('AI summary: retries 503/429 with backoff, then succeeds', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'k' },
    fetch: (url, o, n) => (n === 1 ? { status: 503, body: 'busy' } : n === 2 ? { status: 429, body: '{}' } : geminiOk('- fine')) });
  app.run('runAll');
  assert.equal(app.fetchCalls.length, 3);
  assert.deepEqual(app.sleeps, [2000, 4000]);
  assert.equal(table(app.ss.getSheetByName('Summary'))[1][0], 'ok');
});

test('AI summary: does not retry a 400 and shows the API message', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'bad' },
    fetch: () => ({ status: 400, body: { error: { message: 'API key not valid' } } }) });
  app.run('runAll');
  assert.equal(app.fetchCalls.length, 1);
  assert.match(table(app.ss.getSheetByName('Summary'))[1][1], /HTTP 400: API key not valid/);
});

test('AI summary: a thrown UrlFetch error (timeout, quota) does not abort the run', () => {
  const app = createAppsScript({ csv: CSV, properties: { GEMINI_API_KEY: 'k' },
    fetch: () => { throw new Error('Timeout: https://generativelanguage.googleapis.com'); } });
  app.run('runAll');
  assert.equal(app.fetchCalls.length, 3);
  assert.match(table(app.ss.getSheetByName('Summary'))[1][1], /request failed: Timeout/);
});

test('missing Export tab or empty export give a clear error', () => {
  assert.throws(() => createAppsScript({}).run('runAll'), /Create a tab named "Export"/);
  assert.throws(() => createAppsScript({ csv: 'wave,brand,metric,pct,base' }).run('runAll'), /no data rows/);
});

test('integration output matches the pure logic on the same data', () => {
  const app = createAppsScript({ csv: CSV });
  const issues = app.run('runValidation');
  const [head, ...lines] = CSV.trim().split('\n');
  const keys = head.split(',');
  const pure = L.validateRows(L.normalizeRows(lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v])))));
  assert.deepEqual(JSON.parse(JSON.stringify(issues)), pure);
});

test('Charts tab gets the trend data and one real line chart, also after re-runs', () => {
  const app = createAppsScript({ csv: CSV, properties: { FOCUS_BRAND: 'Nimbus' } });
  app.run('runAll');
  app.run('runAll');
  const sh = app.ss.getSheetByName('Charts');
  assert.equal(sh.getCharts().length, 1);
  const { spec } = sh.getCharts()[0];
  assert.equal(spec.type, 'LINE');
  assert.equal(spec.numHeaders, 1);
  assert.deepEqual(spec.ranges, [{ sheet: 'Charts', row: 6, col: 1, nRows: 5, nCols: 4 }]);
  assert.deepEqual(sh.getRange(6, 1, 2, 4).getValues(), [['wave', 'awareness', 'consideration', 'preference'], ['2026-08', 62.3, 38.7, 21.8]]);
});
