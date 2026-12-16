# survey-insights-automation

**A Google Sheets add-on (Apps Script) that turns a raw brand-survey export into checked data, flagged errors, draft insights and chart suggestions, ready for the client deck.**

Pasting a survey export into a spreadsheet and preparing it for a presentation usually takes hours: check that numbers make sense, spot broken rows, compare waves, decide what is actually a change and what is noise, choose charts. This script does that first pass in seconds and leaves the judgment calls to the analyst.

> Generic, rebuilt version of a workflow I automate at work. Brands, numbers and the export format here are **synthetic**; no client, vendor or real survey data is included.

## What it does

| Step | Output tab | Details |
|---|---|---|
| Validate | `Issues` + cell colors and notes | missing values, % outside 0–100, unknown metric names, duplicates, low base size (n<100), funnel logic (consideration > awareness), suspicious wave-over-wave jumps |
| Insights | `Insights` | for the focus brand: value, rank, change vs last wave **with a significance test**, trend since the first wave, gap vs competitor average. Rows with errors are excluded |
| Charts | `Charts` | which chart to build for each story and why |
| AI summary (optional) | `Summary` | 3 executive bullets written by Gemini from the computed insights only. The model never sees raw rows and is told not to add numbers |

## Sample run

On [`sample-data/brand_tracker_export.csv`](sample-data/brand_tracker_export.csv) (4 waves, 4 fictional brands, 6 planted problems):

| row | severity | issue |
|---:|---|---|
| 7 | error | percentage out of 0-100: 112 |
| 19 | warning | low sample (n=64) |
| 22 | error | unknown metric "consideraton" |
| 32 | error | missing value |
| 46 | warning | jump of 18.1 pts vs 2026-10, check before reporting |
| 50 | error | duplicate of row 49 |

Insights for the focus brand:

- Nimbus awareness is 69.8% in 2026-11 (#2 of 4), stable vs last wave (+3.3 pts, not significant); up 7.5 pts since 2026-08 (significant trend); 11.2 pts above the competitor average.
- Nimbus consideration is 41.7% in 2026-11 (#2 of 4), stable vs last wave (+0.4 pts, not significant); 7.9 pts above the competitor average.

The significance test matters: a +3.3 pt month looks like a win on a slide, but with n≈400 it is noise. The 4-month trend is the real story.

## Install

1. Open a Google Sheet → **Extensions → Apps Script**.
2. Copy `src/Logic.js`, `src/Code.js` and `src/appsscript.json` into the project (or use [clasp](https://github.com/google/clasp): copy `.clasp.json.example` to `.clasp.json` and `clasp push`).
3. Reload the sheet, paste your export into a tab named `Export` with columns `wave, brand, metric, pct, base`.
4. **Survey tools → Run full check.**
5. Optional: in Project Settings → Script Properties set `FOCUS_BRAND` and `GEMINI_API_KEY`.

## Tests

The logic lives in `src/Logic.js` with no Google dependencies, so it runs in Node too:

```bash
npm test     # 5 tests, including "finds every planted problem"
```

## About

Built by Juan Sebastián Velásquez, data analyst automating reporting and insight workflows with Apps Script, Python and LLMs. MIT license.
