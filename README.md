# survey-insights-automation

[![CI](https://github.com/juansvelasquez67-eng/survey-insights-automation/actions/workflows/ci.yml/badge.svg)](https://github.com/juansvelasquez67-eng/survey-insights-automation/actions/workflows/ci.yml)

**A bound Apps Script for Google Sheets that turns a raw brand-survey export into checked data, flagged errors, significance-tested insights and a ready chart for the client deck.**

Pasting a survey export into a spreadsheet and preparing it for a presentation usually takes hours: check that numbers make sense, spot broken rows, compare waves, decide what is actually a change and what is noise, choose charts. This script does that first pass in seconds and leaves the judgment calls to the analyst.

> Generic, rebuilt version of a workflow I automate at work. Brands, numbers and the export format here are **synthetic**; no client, vendor or real survey data is included.

![Export tab after a run: problem cells colored with notes](docs/img/export.png)

<sub>Local render of a real run: `npm run preview` executes `src/Code.js` + `src/Logic.js` in Node against fake Sheets services and draws the resulting tabs. Not a Google Sheets screenshot; see [docs/real-screenshots.md](docs/real-screenshots.md) to capture those.</sub>

## What it does

| Step | Output tab | Details |
|---|---|---|
| Validate | `Issues` + cell colors and notes | missing values, % outside 0–100, unknown metric names, duplicates, low base size (n<100), funnel logic (consideration > awareness), suspicious wave-over-wave jumps. A cell with several problems keeps all of them in its note |
| Insights | `Insights` | for the focus brand: value, rank, change vs last wave **with a significance test**, trend since the first wave, gap vs competitor average. Rows with errors are excluded |
| Charts | `Charts` | which chart to build for each story and why, plus the **first one built for real** (line chart of the trend, or funnel by brand with < 3 waves) |
| AI summary (optional) | `Summary` | 3 executive bullets written by Gemini from the computed insights only. The model never sees raw rows and is told not to add numbers. Blocked, truncated or failed calls show up as `error` with the reason instead of breaking the run |

## Sample run

On [`sample-data/brand_tracker_export.csv`](sample-data/brand_tracker_export.csv) (4 waves, 4 fictional brands, 6 planted problems):

| row | severity | issue |
|---:|---|---|
| 7 | error | percentage out of 0-100: 112 |
| 19 | warning | low sample (n=64) |
| 22 | error | unknown metric "consideraton" |
| 32 | error | missing value |
| 46 | warning | preference above consideration |
| 46 | warning | jump of 18.1 pts vs 2026-10, check before reporting |
| 50 | error | duplicate of row 49 |

Insights for the focus brand:

- Nimbus awareness is 69.8% in 2026-11 (#2 of 4), stable vs last wave (+3.3 pts, not significant); up 7.5 pts since 2026-08 (significant trend); 11.2 pts above the competitor average.
- Nimbus consideration is 41.7% in 2026-11 (#2 of 4), stable vs last wave (+0.4 pts, not significant); 7.9 pts above the competitor average.

The significance test matters: a +3.3 pt month looks like a win on a slide, but with n≈400 it is noise. The 4-month trend is the real story.

| Insights | Charts |
|---|---|
| ![Insights tab](docs/img/insights.png) | ![Charts tab with the inserted line chart](docs/img/charts.png) |

<sub>Both images are local renders of the same run (see above). [Issues tab](docs/img/issues.png).</sub>

### Weighted samples

Brand trackers are usually weighted, and a weighted sample of 400 behaves like a smaller one. Add an optional `effective_base` column (n divided by the design effect) and it replaces `base` in every significance test; the `Insights` tab shows `test_base = effective`. Example from the tests: +5 pts on n=1000 is significant, but with `effective_base` = 500 (design effect 2) it is reported as stable.

Assumptions, stated plainly: two-proportion z-test at 95 %, **independent samples** per wave (fresh sample each wave, not a panel), and no correction for multiple comparisons (3 metrics × 2 comparisons per run). `pct` is in points (0–100), not fractions.

## Install

1. Open a Google Sheet → **Extensions → Apps Script** (the script is bound to that sheet).
2. Copy `src/Logic.js`, `src/Code.js` and `src/appsscript.json` into the project, or push with [clasp](https://github.com/google/clasp):
   ```bash
   npm ci
   npm run login                         # clasp login
   cp .clasp.json.example .clasp.json    # put your scriptId (Project Settings)
   npm run push                          # clasp push
   ```
3. Reload the sheet, paste your export into a tab named `Export` with columns `wave, brand, metric, pct, base` (optional `effective_base`). Sheets turns `2026-08` into a date when you paste it; the script reads it back as `YYYY-MM` in the spreadsheet's time zone.
4. **Survey tools → Run full check.**
5. Optional: in Project Settings → Script Properties set `FOCUS_BRAND`, `GEMINI_API_KEY` and `GEMINI_MODEL` (default `gemini-2.5-flash`).

## Development

The logic lives in `src/Logic.js` with no Google dependencies, so it runs in Node. `src/Code.js` (Sheets and UrlFetch I/O) is tested end to end against in-memory fakes of `SpreadsheetApp`, `UrlFetchApp` and friends ([`tools/fake-apps-script.js`](tools/fake-apps-script.js)) that reproduce how Sheets parses pasted text (dates, `2/4`, leading `-`).

```bash
npm ci
npm test            # 35 tests: logic, significance edge cases, Code.js integration, Gemini failure modes
npm run lint        # ESLint
npm run typecheck   # tsc --checkJs against @types/google-apps-script
npm run preview     # regenerate docs/img/*.png (needs Chrome)
```

CI runs lint, typecheck and tests on Node 20 and 22.

## Credits

- [google/clasp](https://github.com/google/clasp) (Apache-2.0): local development and `clasp push`.
- [@types/google-apps-script](https://www.npmjs.com/package/@types/google-apps-script) from DefinitelyTyped (MIT): type-checking the Apps Script calls without a build step.
- [Gemini API `generateContent`](https://ai.google.dev/api/generate-content) reference: response fields (`candidates`, `finishReason`, `promptFeedback.blockReason`) handled in `parseGeminiResponse`.
- [googleworkspace/apps-script-samples](https://github.com/googleworkspace/apps-script-samples) (Apache-2.0): reference for bound-script structure and documentation; no code copied.
- ESLint and Node's built-in `node:test`.

## About

Built by Juan Sebastián Velásquez, data analyst automating reporting and insight workflows with Apps Script, Python and LLMs. MIT license.

Built with Claude Code as a pair programmer: I set the requirements, business rules and acceptance tests, and reviewed every change.
