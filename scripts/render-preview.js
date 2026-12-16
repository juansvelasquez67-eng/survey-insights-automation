/**
 * Local preview of what "Survey tools -> Run full check" writes to the sheet.
 *
 * Runs the real src/Code.js + src/Logic.js on sample-data/ inside the fake Apps
 * Script services (tools/fake-apps-script.js), then renders the resulting tabs
 * (values, cell colors, notes, chart data) as sheet-like HTML in docs/preview/.
 * This is a LOCAL RENDER, not a Google Sheets screenshot: fonts, gridlines and
 * the chart are drawn here. No API key is set, so the Summary tab is "skipped".
 *
 *   node scripts/render-preview.js            # writes docs/preview/*.html
 *   node scripts/render-preview.js --png      # also screenshots to docs/img/*.png (needs Chrome)
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createAppsScript, table } = require('../tools/fake-apps-script.js');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'preview');
const IMG = path.join(ROOT, 'docs', 'img');
const csv = fs.readFileSync(path.join(ROOT, 'sample-data', 'brand_tracker_export.csv'), 'utf8');

const app = createAppsScript({ csv, properties: { FOCUS_BRAND: 'Nimbus' } });
app.run('runAll');
const ss = app.ss;

const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const shown = v => (v instanceof Date ? v.toISOString().slice(0, 10) : v === true ? 'TRUE' : v === false ? 'FALSE' : v);
const colName = i => String.fromCharCode(65 + i);

const CSS = `
body{font:13px/1.35 Arial,Helvetica,sans-serif;color:#1f1f1f;margin:0;background:#fff}
.banner{background:#fff4e5;border-bottom:1px solid #f0c36d;padding:6px 12px;font-size:12px}
h1{font-size:15px;margin:10px 12px 6px}
.tabs{margin:0 12px 8px;font-size:12px;color:#5f6368}.tabs b{color:#188038}
table.grid{border-collapse:collapse;margin:0 12px 12px}
.grid td,.grid th{border:1px solid #e2e3e3;padding:3px 6px;white-space:nowrap;position:relative}
.grid th{background:#f8f9fa;color:#5f6368;font-weight:normal;text-align:center}
.grid td.rn{background:#f8f9fa;color:#5f6368;text-align:center}
.grid td.num{text-align:right}.grid td.bold{font-weight:bold}
.grid td.wrap{white-space:normal;max-width:420px}
.grid td.noted::after{content:"";position:absolute;top:0;right:0;border-left:6px solid transparent;border-top:6px solid #e37400}
.grid td.note{border:none;color:#5f6368;font-size:11px;white-space:pre;padding-left:12px}
.toast{margin:0 12px 12px;display:inline-block;background:#323232;color:#fff;padding:8px 12px;border-radius:4px;font-size:12px}
.flex{display:flex;align-items:flex-start;gap:8px}
`;

function sheetHtml(sheet, { showNotes = false, wrapCols = [] } = {}) {
  const rows = table(sheet);
  const nCols = rows[0].length;
  let h = '<table class="grid"><tr><th></th>' + rows[0].map((_, i) => `<th>${colName(i)}</th>`).join('') + (showNotes ? '<th style="border:none;background:none"></th>' : '') + '</tr>';
  rows.forEach((r, ri) => {
    const notes = [];
    h += `<tr><td class="rn">${ri + 1}</td>`;
    for (let c = 0; c < nCols; c++) {
      const st = sheet.styles[(ri + 1) + ',' + (c + 1)] || {};
      const v = shown(r[c]);
      const cls = [typeof r[c] === 'number' ? 'num' : '', st.fontWeight === 'bold' ? 'bold' : '', st.note ? 'noted' : '', wrapCols.includes(c) ? 'wrap' : ''].filter(Boolean).join(' ');
      if (st.note) notes.push(`${colName(c)}${ri + 1}: ${st.note.replace(/\n/g, ' | ')}`);
      h += `<td class="${cls}"${st.background ? ` style="background:${st.background}"` : ''}>${esc(v)}</td>`;
    }
    if (showNotes) h += `<td class="note">${notes.length ? '◀ note ' + esc(notes.join('  ')) : ''}</td>`;
    h += '</tr>';
  });
  return h + '</table>';
}

function lineChartSvg(sheet) {
  const { spec } = sheet.getCharts()[0];
  const rg = spec.ranges[0];
  const [header, ...data] = sheet.getRange(rg.row, rg.col, rg.nRows, rg.nCols).getValues();
  const W = 520, H = 300, m = { l: 44, r: 110, t: 36, b: 34 };
  const x = i => m.l + (i * (W - m.l - m.r)) / (data.length - 1);
  const y = v => m.t + (1 - v / 100) * (H - m.t - m.b);
  const colors = ['#257de0', '#f47230', '#00b894']; // validated categorical slots 1-3
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Arial" font-size="11">`;
  s += `<text x="${m.l}" y="18" font-size="13" font-weight="bold" fill="#1f1f1f">${esc(spec.options.title)}</text>`;
  for (let g = 0; g <= 100; g += 25) {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(g)}" y2="${y(g)}" stroke="#e8eaed"/><text x="${m.l - 6}" y="${y(g) + 4}" text-anchor="end" fill="#5f6368">${g}</text>`;
  }
  data.forEach((r, i) => { s += `<text x="${x(i)}" y="${H - m.b + 16}" text-anchor="middle" fill="#5f6368">${esc(r[0])}</text>`; });
  header.slice(1).forEach((name, k) => {
    const pts = data.map((r, i) => (r[k + 1] === '' ? null : [x(i), y(r[k + 1]), r[k + 1]])).filter(Boolean);
    s += `<polyline fill="none" stroke="${colors[k]}" stroke-width="2" points="${pts.map(p => p[0] + ',' + p[1]).join(' ')}"/>`;
    pts.forEach(p => { s += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${colors[k]}" stroke="#fff" stroke-width="2"/>`; });
    const last = pts[pts.length - 1];
    s += `<text x="${last[0] + 8}" y="${last[1] + 4}" fill="#1f1f1f">${esc(name)} ${last[2]}</text>`;
  });
  return s + '</svg>';
}

function page(title, tabName, body) {
  const tabs = ss.sheets.map(sh => (sh.name === tabName ? `<b>${sh.name}</b>` : sh.name)).join(' · ');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>
<div class="banner"><b>Local render</b> of the real Code.js + Logic.js run in Node against fake Sheets services (scripts/render-preview.js). Not a Google Sheets screenshot.</div>
<h1>${esc(title)}</h1><div class="tabs">Tabs: ${tabs}</div>${body}</body></html>`;
}

fs.mkdirSync(OUT, { recursive: true });
const charts = ss.getSheetByName('Charts');
const pages = {
  'export': page('Export tab after "Run full check": problem cells colored, notes attached', 'Export',
    sheetHtml(ss.getSheetByName('Export'), { showNotes: true }) +
    '<div style="margin:0 12px 12px;font-size:12px;color:#5f6368">Wave cells hold Dates, as Sheets auto-converts "2026-08" on paste; they are read back as YYYY-MM in the spreadsheet time zone.</div>'),
  'issues': page('Issues tab', 'Issues', sheetHtml(ss.getSheetByName('Issues')) + `<div class="toast">${esc(ss.toasts[0].replace(/in [\d.]+ s$/, 'in 0.0 s'))}</div>`),
  'insights': page('Insights tab (focus brand: Nimbus)', 'Insights', sheetHtml(ss.getSheetByName('Insights'), { wrapCols: [8] })),
  'charts': page('Charts tab: suggestions, chart data and the inserted line chart', 'Charts',
    `<div class="flex">${sheetHtml(charts, { wrapCols: [2] })}<div>${lineChartSvg(charts)}</div></div>` +
    '<div style="margin:0 12px;font-size:12px;color:#5f6368">In Sheets the chart is an EmbeddedChart anchored next to the chart data; drawn here as SVG from the same range.</div>'),
};
for (const [name, html] of Object.entries(pages)) fs.writeFileSync(path.join(OUT, name + '.html'), html);
console.log('wrote', Object.keys(pages).map(n => `docs/preview/${n}.html`).join(', '));

if (process.argv.includes('--png')) {
  const chrome = process.env.CHROME || 'google-chrome';
  const sizes = { export: [1060, 1400], issues: [760, 400], insights: [1120, 340], charts: [1500, 440] };
  fs.mkdirSync(IMG, { recursive: true });
  for (const [name, [w, h]] of Object.entries(sizes)) {
    const png = path.join(IMG, name + '.png');
    execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--window-size=${w},${h}`,
      `--screenshot=${png}`, 'file://' + path.join(OUT, name + '.html')], { stdio: 'ignore' });
    console.log('wrote', path.relative(ROOT, png));
  }
}
