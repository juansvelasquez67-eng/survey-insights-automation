/**
 * Minimal in-memory stand-ins for the Apps Script services that src/Code.js uses
 * (SpreadsheetApp, PropertiesService, UrlFetchApp, Utilities, Charts builder).
 * It lets Node run the real Code.js + Logic.js end to end: integration tests and
 * the local preview render both use it. It is NOT Google Sheets: it only records
 * values, colors, notes, toasts and chart specs so they can be asserted on.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');

class FakeRange {
  constructor(sheet, row, col, nRows, nCols) {
    Object.assign(this, { sheet, row, col, nRows, nCols });
  }
  forEachCell(fn) {
    for (let r = 0; r < this.nRows; r++) for (let c = 0; c < this.nCols; c++) fn(this.row + r, this.col + c, r, c);
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nRows; r++) {
      out.push([]);
      for (let c = 0; c < this.nCols; c++) out[r].push(this.sheet.get(this.row + r, this.col + c));
    }
    return out;
  }
  setValues(values) {
    if (values.length !== this.nRows || values.some(v => v.length !== this.nCols)) {
      throw new Error(`setValues: data is ${values.length}x${values[0] && values[0].length}, range is ${this.nRows}x${this.nCols}`);
    }
    // like Sheets: strings are parsed as typed input unless the cell is plain text ('@')
    this.forEachCell((R, C, r, c) => {
      const v = values[r][c];
      this.sheet.set(R, C, typeof v === 'string' && this.sheet.style(R, C).numberFormat !== '@' ? sheetsAutoConvert(v, this.sheet.timeZone) : v);
    });
    return this;
  }
  setNumberFormat(f) { this.forEachCell((R, C) => this.sheet.style(R, C).numberFormat = f); return this; }
  setValue(v) { return this.setValues([[v]]); }
  setBackground(color) { this.forEachCell((R, C) => this.sheet.style(R, C).background = color); return this; }
  setNote(note) { this.forEachCell((R, C) => this.sheet.style(R, C).note = note); return this; }
  clearNote() { return this.setNote(''); }
  setFontWeight(w) { this.forEachCell((R, C) => this.sheet.style(R, C).fontWeight = w); return this; }
}

class FakeChartBuilder {
  constructor(sheet) { this.sheet = sheet; this.spec = { ranges: [], options: {} }; }
  setChartType(t) { this.spec.type = t; return this; }
  addRange(r) { this.spec.ranges.push({ sheet: r.sheet.name, row: r.row, col: r.col, nRows: r.nRows, nCols: r.nCols }); return this; }
  setPosition(row, col) { this.spec.position = { row, col }; return this; }
  setOption(k, v) { this.spec.options[k] = v; return this; }
  setNumHeaders(n) { this.spec.numHeaders = n; return this; }
  build() { return { spec: this.spec }; }
}

class FakeSheet {
  constructor(name, timeZone) { this.name = name; this.timeZone = timeZone; this.cells = []; this.styles = {}; this.charts = []; }
  getName() { return this.name; }
  get(r, c) { const row = this.cells[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  set(r, c, v) { while (this.cells.length < r) this.cells.push([]); this.cells[r - 1][c - 1] = v; }
  style(r, c) { const k = r + ',' + c; return (this.styles[k] = this.styles[k] || {}); }
  getLastRow() { return this.cells.length; }
  getLastColumn() { return Math.max(0, ...this.cells.map(r => r.length)); }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  getRange(r, c, nr, nc) { return new FakeRange(this, r, c, nr || 1, nc || 1); }
  clear() { this.cells = []; this.styles = {}; return this; }
  autoResizeColumns() { return this; }
  getCharts() { return this.charts.slice(); }
  removeChart(ch) { this.charts = this.charts.filter(x => x !== ch); }
  newChart() { return new FakeChartBuilder(this); }
  insertChart(ch) { this.charts.push(ch); }
}

class FakeSpreadsheet {
  constructor(timeZone) { this.timeZone = timeZone; this.sheets = []; this.toasts = []; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new FakeSheet(n, this.timeZone); this.sheets.push(s); return s; }
  getSpreadsheetTimeZone() { return this.timeZone; }
  toast(msg) { this.toasts.push(msg); }
}

/**
 * What Google Sheets does to typed/pasted text (en_US locale): numbers become
 * numbers, YYYY-MM and M/D become Dates, and a leading = + - starts a formula
 * (plain prose after it is a parse error).
 */
function sheetsAutoConvert(text, timeZone) {
  if (text === '') return '';
  const m = /^(\d{4})-(\d{2})$/.exec(text);
  if (m) return midnightIn(timeZone, +m[1], +m[2] - 1, 1);
  const md = /^(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (md && +md[1] >= 1 && +md[1] <= 12) return midnightIn(timeZone, new Date().getFullYear(), +md[1] - 1, +md[2]);
  if (/^[=+-]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) return '#ERROR!';
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

/** Date for 00:00 local time on y-m-d in an IANA time zone. */
function midnightIn(timeZone, y, m, d) {
  const utc = Date.UTC(y, m, d);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(utc)).reduce((o, p) => (o[p.type] = p.value, o), {});
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return new Date(utc - (asLocal - utc));
}

function formatDate(d, timeZone, fmt) {
  if (fmt !== 'yyyy-MM') throw new Error('fake Utilities.formatDate only supports yyyy-MM');
  const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(d)
    .reduce((o, x) => (o[x.type] = x.value, o), {});
  return p.year + '-' + p.month;
}

/**
 * Builds a sandbox with the fake services and loads src/Logic.js + src/Code.js.
 * opts: { timeZone, csv (text for the Export tab), properties, fetch(url, options) }
 */
function createAppsScript(opts = {}) {
  const timeZone = opts.timeZone || 'America/Bogota';
  const ss = new FakeSpreadsheet(timeZone);
  if (opts.csv !== undefined) {
    const sh = ss.insertSheet('Export');
    opts.csv.trim().split('\n').forEach((line, r) =>
      line.split(',').forEach((v, c) => sh.set(r + 1, c + 1, r === 0 ? v : sheetsAutoConvert(v, timeZone))));
  }
  const fetchCalls = [];
  const sleeps = [];
  const logs = [];
  const props = Object.assign({}, opts.properties);
  const sandbox = {
    SpreadsheetApp: {
      getActive: () => ss,
      getUi: () => ({ createMenu: () => ({ addItem() { return this; }, addToUi() {} }) }),
      ChartType: { LINE: 'LINE', BAR: 'BAR', COLUMN: 'COLUMN' },
    },
    Charts: { ChartType: { LINE: 'LINE', BAR: 'BAR', COLUMN: 'COLUMN' } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null) }) },
    UrlFetchApp: {
      fetch(url, options) {
        fetchCalls.push({ url, options });
        if (!opts.fetch) throw new Error('UrlFetchApp.fetch called but no fake fetch was configured');
        const res = opts.fetch(url, options, fetchCalls.length);
        return { getResponseCode: () => res.status, getContentText: () => (typeof res.body === 'string' ? res.body : JSON.stringify(res.body)) };
      },
    },
    Utilities: { formatDate, sleep: ms => sleeps.push(ms) },
    console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')) },
    Date, JSON, Math,
  };
  vm.createContext(sandbox);
  for (const f of ['Logic.js', 'Code.js']) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), sandbox, { filename: f });
  }
  return { ss, sandbox, fetchCalls, sleeps, logs, run: name => sandbox[name]() };
}

/** Rows of a fake sheet as plain arrays (header included). */
function table(sheet) { return sheet ? sheet.getDataRange().getValues() : null; }

module.exports = { createAppsScript, table, sheetsAutoConvert, midnightIn };
