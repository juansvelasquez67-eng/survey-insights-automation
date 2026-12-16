/**
 * Google Sheets entry points. Paste the survey export into a tab named "Export"
 * (columns: wave, brand, metric, pct, base) and run  Survey tools → Run full check.
 *
 * Optional AI narrative: set Script Properties GEMINI_API_KEY (and FOCUS_BRAND).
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

function writeTable_(name, header, rows) {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sh.getRange(2, 1, rows.length, header.length).setValues(rows);
  sh.autoResizeColumns(1, header.length);
  return sh;
}

function runValidation() {
  var data = readExport_();
  var issues = validateRows(data.rows);
  data.sheet.getDataRange().setBackground(null);
  issues.forEach(function (i) {
    var col = data.header.indexOf(i.field === 'row' ? 'wave' : i.field) + 1 || 1;
    data.sheet.getRange(i.row, col).setBackground(i.severity === 'error' ? '#f4c7c3' : '#fce8b2')
      .setNote(i.message);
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
  var brand = props.getProperty('FOCUS_BRAND') || data.rows[0].brand;
  var insights = buildInsights(data.rows, brand);
  writeTable_('Insights', ['metric', 'wave', 'value', 'rank', 'change_pts', 'significant', 'test_base', 'gap_vs_competitors', 'insight'],
    insights.map(function (i) {
      return [i.metric, i.wave, i.value, i.rank + '/' + i.of, i.change === undefined ? '' : i.change,
        i.significant === undefined ? '' : i.significant, i.testBase,
        i.gapVsCompetitors === undefined ? '' : i.gapVsCompetitors, i.text];
    }));
  writeTable_('Charts', ['title', 'chart type', 'why'],
    suggestCharts(data.rows, brand).map(function (c) { return [c.title, c.type, c.why]; }));
  var key = props.getProperty('GEMINI_API_KEY');
  if (key) {
    var summary = narrate_(insights, brand, key);
    writeTable_('Summary', ['executive summary'], [[summary]]);
  }
  var errors = issues.filter(function (i) { return i.severity === 'error'; }).length;
  SpreadsheetApp.getActive().toast(errors + ' errors, ' + (issues.length - errors) + ' warnings, ' +
    insights.length + ' insights in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s', 'Survey tools', 8);
}

function narrate_(insights, brand, key) {
  var prompt = 'You write for a client presentation. Turn these computed survey insights about ' + brand +
    ' into 3 short bullets for an executive. Use only the numbers given; do not add new numbers or causes.' +
    ' Mark non-significant changes as stable.\n\n' + JSON.stringify(insights);
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
  });
  if (res.getResponseCode() !== 200) return 'AI summary unavailable (' + res.getResponseCode() + ')';
  return JSON.parse(res.getContentText()).candidates[0].content.parts[0].text;
}
