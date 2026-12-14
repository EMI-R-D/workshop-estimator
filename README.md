# Workshop Estimator

A web version of the *Workshop Project Estimate Template* (Feb 2026), published with GitHub Pages.

- **This repository is public** and holds only the app (HTML, CSS, JavaScript). It never contains
  prices, salaries or estimates.
- **The data lives in a private repository** (`workshop-estimator-data`): the library price lists
  (`standards.json`) and one file per project (`projects/<id>.json`). The browser reads and saves
  it directly through the GitHub API with each person's own access token, which is stored only in
  that browser. Nothing passes through this site.

## Using it
1. Open the GitHub Pages address of this repository.
2. The first time, the app opens **Settings**: enter the organization, the data repository and a
   fine-grained access token (the page explains how to make one: only the data repository,
   *Contents: Read and write*).
3. Work as before. Edits are kept in the browser at once and saved to GitHub after a 15-second
   pause, when you leave a page, or with Ctrl+S. Every save is a commit, so
   *Project details → Restore an earlier version* lists the repository history for that project.
   If someone else saved the same project in the meantime, the app says so instead of overwriting.

Workbook import (.xlsm) and Excel export run inside the browser (`web/js/xlsx.js`, `web/js/importer.js`);
no Python or other install is needed.

## Files
| Path | Contents |
|---|---|
| `web/` | The app, published as-is by `.github/workflows/pages.yml` |
| `web/js/engine.js` | Calculation engine (reproduces the workbook formulas) |
| `web/js/github.js` | Storage in the private data repository |
| `web/js/xlsx.js`, `web/js/importer.js` | Excel reading/writing and workbook import |
| `web/js/config.js` | Default organization / data repository names (no secrets) |
| `tools/importer.py`, `tools/verify.js` | Check the engine against values Excel saved in a workbook |

## Calculation modes (Project details)
- **Match original workbook** reproduces the template exactly, including its formula bugs.
  Checked against three real project workbooks: 1,973 values, all identical.
- **Corrected formulas** (default for new projects) fixes:
  1. Install small tools summed the manufacturing rows and used manufacturing labor
  2. Transport carbon looked up blank cells (always 0)
  3. Manufacturing truck carbon ignored quantity
  4. Install "other subcontract" rows had no formula
  5. General-conditions lookup matched description only (first match wins) instead of category
  6. Air time double-counted in lodging codes 01102 and 01104

The out-of-town allowance is shown on Job Cost line 01107 but, as in the template, is not part of
the Total Project Cost; the Summary and Job Cost Report flag it as something to check before finalizing.

## Developing
Serve the `web` folder locally, e.g. `python -m http.server 8765 --bind 127.0.0.1 --directory web`,
and open http://127.0.0.1:8765 (it uses the same GitHub data repository).

Check the engine against a workbook:
```
python tools/importer.py "Some Project.xlsm" out.json --expected
node tools/verify.js out.json original
```
