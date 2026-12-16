# Taking real Google Sheets screenshots (about 10 minutes)

The images in `docs/img/` are a **local render**: `npm run preview` runs the real
`src/Code.js` + `src/Logic.js` in Node against fake Sheets services and draws the
resulting tabs as HTML. They show the actual output values, colors and notes, but
not the Google Sheets UI. To replace them with real screenshots:

1. **Create the sheet.** In Google Drive: New → Google Sheets. Name it `Survey insights demo`.
   File → Settings → Locale `United States`, Time zone `(GMT-05:00) Bogota`.
2. **Add the script.** Extensions → Apps Script. Create files `Logic` and `Code`
   and paste `src/Logic.js` and `src/Code.js`. In Project Settings tick
   "Show appsscript.json manifest file in editor" and paste `src/appsscript.json`.
   (Or with clasp: `npm ci && npm run login`, copy `.clasp.json.example` to
   `.clasp.json`, set `scriptId` from Project Settings, then `npm run push`.)
3. **Paste the export.** Rename the first tab to `Export`. Open
   `sample-data/brand_tracker_export.csv` in a text editor, copy everything, click
   A1 and paste (Sheets offers "Split text to columns": accept). The wave column
   turns into dates; that is expected and handled.
4. **Set the focus brand.** Apps Script → Project Settings → Script Properties →
   add `FOCUS_BRAND` = `Nimbus`. Optional: add `GEMINI_API_KEY` to fill the Summary tab.
5. **Run.** Reload the sheet, then **Survey tools → Run full check**. Authorize
   the script the first time (it asks for "this spreadsheet only" and
   "connect to an external service"). Expect the toast
   `4 errors, 3 warnings, 3 insights in … s`.
6. **Capture** (Windows: Win+Shift+S; macOS: Cmd+Shift+4), browser zoom 100 %:
   - `export.png`: the `Export` tab, rows 1-50, with cell D46 hovered so its two-line note is visible.
   - `issues.png`: the `Issues` tab with the toast visible.
   - `insights.png`: the `Insights` tab (widen column I or wrap text).
   - `charts.png`: the `Charts` tab including the inserted line chart.
   - Optional `run.gif`: menu click → toast, recorded with ScreenToGif / Kap.
7. **Replace** the files in `docs/img/` with the same names and remove the
   "Local render" wording under the screenshots in `README.md`.
