# FabricBOM for FortiAgent

Prebuilt, single-file copy of [msalty/FabricBOM](https://github.com/msalty/FabricBOM) that runs inside a FortiAgent artifact (no iframes, no network calls, no browser storage).

The FortiAgent skill `fabricbom-artifact` downloads `dist/fabricbom-artifact.html` and saves it as an artifact. The agent never clones or builds anything.

## What's here

| Path | Purpose |
|---|---|
| `dist/fabricbom-artifact.html` | The built page (about 2.5 MB). |
| `dist/fabricbom-artifact.html.sha256` | Checksum the skill verifies after download. |
| `dist/BUILD_INFO.json` | Upstream commit, build time, product count, size, sha256. |
| `scripts/build-artifact.js` | Repacks upstream into one page, then runs the release checks. Exits non-zero and names the failed check. |
| `scripts/smoke-test.js` | Opens the page in Chromium, opens every configurator, checks every inline handler resolves, adds a FortiGate to the Project BOM end to end. |
| `.github/workflows/build.yml` | Daily at 09:17 UTC: rebuilds when upstream has a new commit. Also runs on changes to `scripts/` and on demand (Actions > Build FabricBOM artifact > Run workflow). |
| `skill/fabricbom-artifact/` | The FortiAgent skill source. |

If upstream changes in a way the build can't handle, the workflow fails (GitHub emails the repo owner) and `dist/` keeps the last good build.

## What the build changes

- Configurators load into the page instead of iframes. Only the open one stays in the document, because configurators reuse element IDs.
- Top-level names shared between configurators, or with the shell, get a per-product suffix (`generateBOM__fortigate`), so one configurator can't replace another's functions.
- `DOMContentLoaded` / `load` handlers in a configurator run when it opens.
- `window.parent` references point at the shell (Add to Project BOM, Pricing & Quotes reading the live BOM).
- localStorage, sessionStorage and IndexedDB are in-memory shims. Nothing persists after the artifact closes.
- Product icons are inlined as data URIs.

## Build locally

```bash
git clone --depth 1 https://github.com/msalty/FabricBOM.git upstream
node scripts/build-artifact.js upstream dist/fabricbom-artifact.html --commit "$(git -C upstream rev-parse HEAD)"
npm install --no-save playwright@1.49.1 && npx playwright install chromium
node scripts/smoke-test.js dist/fabricbom-artifact.html
```

## Known upstream issue

`products/fortiweb-bomgen.html` calls `onHwChange()` before `const ADDONS` is declared, so FortiWeb throws `Cannot access 'ADDONS' before initialization` on load, on the live site too. The smoke test allowlists it.

FabricBOM is by msalty under the MIT license (see `LICENSE`). Not an official Fortinet product; validate output against Fortinet ordering guides.
