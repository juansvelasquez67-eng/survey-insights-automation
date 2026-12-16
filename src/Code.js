/**
 * Google Sheets entry points. Paste the survey export into a tab named "Export"
 * (columns: wave, brand, metric, pct, base) and run  Survey tools → Run full check.
 *
 * Optional AI narrative: set Script Properties GEMINI_API_KEY (and FOCUS_BRAND,
 * GEMINI_MODEL).
 * The model only rewrites the computed insights; it never sees raw rows or
 * calculates numbers.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Survey tools')
    .addItem('Run full check', 'runAll')
    .addItem('Validate only', 'runValidation')
    .addToUi();
}

function readExport_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Export');
  if (!sh) throw new Error('Create a tab named "Export" with the survey export.');
  var values = sh.getDataRange().getValues();
  var header = values.shift().map(function (h) { return String(h).trim().toLowerCase(); });
  var raw = values.map(function (v) {
    var o = {};
    header.forEach(function (h, i) { o[h] = v[i]; });
    return o;
  });
  // Sheets turns "2026-08" into a Date on paste/import: format it back in the
  // spreadsheet's own time zone so the month never shifts.
  var tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  var formatMonth = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM'); };
  return { sheet: sh, header: header, rows: normalizeRows(raw, formatMonth) };
}

/**
 * Rewrites a tab with a header and rows. Columns listed in textCols are set to
 * plain text ('@') first: setValues parses strings like typed input, so
 * "2026-11" would become a date, "2/4" a date and "- bullet" a formula error.
 */
function writeTable_(name, header, rows, textCols) {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) {
    (textCols || []).forEach(function (h) {
      sh.getRange(2, header.indexOf(h) + 1, rows.length, 1).setNumberFormat('@');
    });
    sh.getRange(2, 1, rows.length, header.length).setValues(rows);
  }
  sh.autoResizeColumns(1, header.length);
  return sh;
}

function runValidation() {
  var data = readExport_();
  var issues = validateRows(data.rows);
  // reset colors and notes from a previous run before painting the new ones
  data.sheet.getDataRange().setBackground(null).clearNote();
  cellNotes(issues).forEach(function (c) {
    var col = data.header.indexOf(c.field === 'row' ? 'wave' : c.field) + 1 || 1;
    data.sheet.getRange(c.row, col).setBackground(c.severity === 'error' ? '#f4c7c3' : '#fce8b2')
      .setNote(c.note);
  });
  writeTable_('Issues', ['row', 'severity', 'field', 'message'],
    issues.map(function (i) { return [i.row, i.severity, i.field, i.message]; }));
  return issues;
}

function runAll() {
  var started = Date.now();
  var issues = runValidation();
  var data = readExport_();
  var props = PropertiesService.getScriptProperties();
  if (!data.rows.length) throw new Error('The "Export" tab has a header but no data rows.');
  var brand = props.getProperty('FOCUS_BRAND') || data.rows[0].brand;
  var insights = buildInsights(data.rows, brand);
  writeTable_('Insights', ['metric', 'wave', 'value', 'rank', 'change_pts', 'significant', 'test_base', 'gap_vs_competitors', 'insight'],
    insights.map(function (i) {
      return [i.metric, i.wave, i.value, i.rank + '/' + i.of, i.change === undefined ? '' : i.change,
        i.significant === undefined ? '' : i.significant, i.testBase,
        i.gapVsCompetitors === undefined ? '' : i.gapVsCompetitors, i.text];
    }), ['wave', 'rank', 'insight']);
  var suggestions = suggestCharts(data.rows, brand);
  var chartSheet = writeTable_('Charts', ['title', 'chart type', 'why'],
    suggestions.map(function (c) { return [c.title, c.type, c.why]; }), ['title', 'chart type', 'why']);
  buildFirstChart_(chartSheet, suggestions.length + 3, firstChartData(data.rows, brand));
  var key = props.getProperty('GEMINI_API_KEY');
  var summary = key
    ? narrate_(insights, brand, key, props.getProperty('GEMINI_MODEL') || DEFAULT_GEMINI_MODEL)
    : { ok: false, skipped: true, error: 'skipped: set the GEMINI_API_KEY script property to enable' };
  // always rewrite Summary so an old narrative never sits next to new numbers
  writeTable_('Summary', ['status', 'executive summary'],
    [[summary.ok ? 'ok' : (summary.skipped ? 'skipped' : 'error'), summary.ok ? summary.text : summary.error]], ['status', 'executive summary']);
  var errors = issues.filter(function (i) { return i.severity === 'error'; }).length;
  SpreadsheetApp.getActive().toast(errors + ' errors, ' + (issues.length - errors) + ' warnings, ' +
    insights.length + ' insights' + (summary.ok || summary.skipped ? '' : ', AI summary failed (see Summary)') + ' in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s', 'Survey tools', 8);
}

/**
 * Writes the data for the first suggestion under the suggestions table and
 * inserts a real chart next to it. Old charts are removed first so re-runs
 * do not stack copies.
 */
function buildFirstChart_(sh, startRow, chart) {
  sh.getCharts().forEach(function (c) { sh.removeChart(c); });
  if (chart.table.length < 2) return;
  var width = chart.table[0].length;
  sh.getRange(startRow - 1, 1).setValue('Chart data: ' + chart.title).setFontWeight('bold');
  sh.getRange(startRow + 1, 1, chart.table.length - 1, 1).setNumberFormat('@'); // waves / brands stay labels
  var range = sh.getRange(startRow, 1, chart.table.length, width).setValues(chart.table);
  sh.insertChart(sh.newChart()
    .setChartType(chart.type === 'line' ? Charts.ChartType.LINE : Charts.ChartType.COLUMN)
    .addRange(range)
    .setNumHeaders(1)
    .setOption('title', chart.title)
    .setOption('vAxis', { title: '%', minValue: 0 })
    .setPosition(startRow - 1, width + 2, 0, 0)
    .build());
}

var DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
var GEMINI_RETRIES = 2; // extra attempts on 429 / 5xx, with backoff

/**
 * Asks Gemini for the executive bullets. Never throws: returns {ok, text} or
 * {ok: false, error} so a failed call shows up in the Summary tab instead of
 * aborting the whole run.
 */
function narrate_(insights, brand, key, model) {
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
  /** @type {GoogleAppsScript.URL_Fetch.URLFetchRequestOptions} */
  var options = {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: buildNarrativePrompt(insights, brand) }] }] }),
  };
  var result;
  for (var attempt = 0; attempt <= GEMINI_RETRIES; attempt++) {
    if (attempt) Utilities.sleep(1000 * Math.pow(2, attempt));
    try {
      var res = UrlFetchApp.fetch(url, options);
      result = parseGeminiResponse(res.getResponseCode(), res.getContentText());
      var code = res.getResponseCode();
      if (code !== 429 && code < 500) break;
    } catch (e) {
      // network errors, timeouts, UrlFetch quota
      result = { ok: false, error: 'request failed: ' + (e && e.message ? e.message : e) };
    }
  }
  if (!result.ok) console.warn('AI summary unavailable: ' + result.error);
  return result.ok ? result : { ok: false, error: 'AI summary unavailable (' + model + '): ' + result.error };
}
