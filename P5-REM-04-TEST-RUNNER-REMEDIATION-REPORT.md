# DISTROVA P5 — Test Runner Reliability Remediation Report (`REM-04`, Option A)

**Date:** 2026-12-24  
**Authorization:** Option A — Zero-breakage approach exclusively  
**Mode:** Narrow implementation (test-runner scripts only)  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**`OBS-P3713-02` Status:** **`OPEN_UNRESOLVED`** (intentionally NOT closed — historical `scripts.test` preserved untouched)  
**Production Readiness / P5 Closure:** **`BLOCKED`** (passing in-memory/contract/boot tests do NOT establish production readiness or independent acceptance).

---

## 1. Option A Implementation Details

1. **Dynamic cross-platform test runner (`scripts/run-all-tests.mjs`):**
   - Dynamically discovers every file matching `tests/*.test.ts` (non-recursive directory scan) so newly added test files cannot be silently omitted.
   - Sorts discovered file paths deterministically by ASCII/UTF-16 code unit order (`compareCodeUnit`, zero `.localeCompare` dependence).
   - Resolves the local `tsx` CLI directly (`node_modules/tsx/dist/cli.mjs`) and executes via `spawnSync(process.execPath, [tsxCli, '--test', ...batch], { cwd: rootDir, stdio: 'inherit' })` — no shell wrapper and no `npx`/`npx.cmd` platform issues.
   - Automatically chunks invocations if total argument characters exceed `16_000`, avoiding OS command-line length limits as the suite grows (ran in `1` batch for the current `124` files).
   - Verifies `tests/`, `node_modules/tsx/dist/cli.mjs`, non-zero discovered file count, and `dist/server.js` + `dist/index.html` prerequisite (when `tests/startup.test.ts` is present); fails closed with non-zero exit code if any precondition fails, any batch fails, or `executedFiles !== discovered.length`.
   - Prints explicit reconciliation output: `[test:all] Reconciliation: discovered=<N> executed=<N> failedBatches=<M>`.
2. **`package.json` script additions (only):**
   - Preserved `scripts.test` **byte-for-byte** (exact original `23`-file command).
   - Preserved `scripts.test:start` and all other scripts (`dev`, `build`, `start`, `preview`, `clean`, `lint`) **byte-for-byte**.
   - Added `scripts.test:p5` listing all **15** P5 test files (including `tests/partyCsvImportPreview.test.ts` with the three `REM-01` regression tests).
   - Added `scripts.test:all`: `"npm run build && node scripts/run-all-tests.mjs"` (ensures fresh `dist/server.js` and `dist/index.html` before `tests/startup.test.ts`; zero recursion because `build` does not invoke `test:all`).

---

## 2. Exact Changed & Untouched Files

- **Created:**
  - `scripts/run-all-tests.mjs`
  - `P5-REM-04-TEST-RUNNER-REMEDIATION-REPORT.md`
- **Modified:**
  - `package.json` (added `scripts.test:p5` and `scripts.test:all` only; `dependencies` = `9`, `devDependencies` = `9`, unchanged)
- **Explicitly Untouched (verified):**
  - `package.json` `scripts.test` (`23` files), `scripts.test:start` (`1` file), and all other scripts
  - `tests/domainDependencyGraph.test.ts` (historical `OBS-P3713-02` lock untouched)
  - `src/shared/domainDependencyGraph.ts` (`OBS-P3713-02` status remains `OPEN_UNRESOLVED`)
  - `src/shared/index.ts` (`29` legacy exports, `0` P5 exports)
  - All P1–P5 runtime/domain/contract/test files, DB schema skeletons (`server/db/schema/*`), API routes, UI files, and historical reports

---

## 3. Before / After Script Behavior

| Script | Before (`package.json`) | After (`package.json`) |
| --- | --- | --- |
| `npm test` | Runs original `23` P1/P2/P3.2–P3.4 files (`101/124` skipped). | **Unchanged** — runs exact original `23` files (`OBS-P3713-02` remains `OPEN_UNRESOLVED`). |
| `npm run test:start` | Runs `tests/startup.test.ts` (requires prior build). | **Unchanged** — runs `tests/startup.test.ts`. |
| `npm run test:p5` | *(Absent)* | Runs all **`15`** P5 test files explicitly via `tsx --test`. |
| `npm run test:all` | *(Absent)* | Runs `npm run build && node scripts/run-all-tests.mjs` (discovers & executes all **`124`** `tests/*.test.ts` files dynamically). |

---

## 4. Fresh Verification Evidence (Exact Commands & Results)

All commands below were executed **freshly after the edits** (zero historical results reused):

| # | Command / Tool | Files Discovered / Executed | Tests | Suites | Pass | Fail | Skipped / Cancelled | Duration | Exit |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `npm test` | `23` (configured legacy list) | `141` | `0` | `141` | `0` | `0 / 0` | `13833.31ms` | `0` |
| 2 | `npx tsx --test tests/domainDependencyGraph.test.ts` | `1` | `8` | `0` | `8` | `0` | `0 / 0` | `1709.19ms` | `0` |
| 3 | `npm run test:p5` | `15` (all P5 files) | `159` | `0` | `159` | `0` | `0 / 0` | `7478.19ms` | `0` |
| 4 | `compile_applet` (`npm run build`) | Full Vite + esbuild build | — | — | Build succeeded | — | — | — | `0` |
| 5 | `npm run test:all` | **`124` discovered / `124` executed** (`1` batch, `failedBatches=0`) | **`913`** | `7` | **`913`** | **`0`** | **`0 / 0`** | `29646.57ms` | `0` |
| 6 | `npm run test:start` | `1` (`tests/startup.test.ts`) | `1` | `0` | `1` | `0` | `0 / 0` | `767.41ms` | `0` |
| 7 | `lint_applet` (`tsc --noEmit`) | Whole-repo TypeScript check | — | — | `0` errors | — | — | — | `0` |

*(Build output emitted inside `npm run test:all`: `dist/server.js  2.6mb`, `dist/index.html  1.22 kB`, `dist/assets/index-Br1uXlzR.css  35.68 kB`, `dist/assets/index-DTfLMwmh.js  1,310.91 kB` — Vite emitted its pre-existing `__dirname` and chunk-size advisory warnings with exit `0`.)*

---

## 5. Discovery & Execution Reconciliation

- **Total `tests/*.test.ts` files discovered on disk:** **`124`**
- **Executed by `npm run test:all`:** **`124`** (`failedBatches=0`, `0` skipped, `0` cancelled, `0` omitted)
  - Includes all `15` P5 test files (`159` tests — `156` pre-REM-01 + `3` new REM-01 CSV remediation regression tests `#13`–`#15` → `910 + 3 = 913` total tests).
  - Includes `tests/startup.test.ts` (`1/1` pass against fresh `dist/server.js` built by `test:all`).
  - Includes all `23` `npm test` files and all `85` remaining P3/P4 files.
- **Configured `npm test` scope (intentionally unchanged):** `23/124` (`18.5%`), silently skipping `101/124` (`81.5%`).
- **Structural check output:** `SCRIPT_KEYS=dev,build,start,preview,clean,lint,test,test:start,test:p5,test:all`, `TEST_COUNT=23`, `P5_COUNT=15`, `DEPS_COUNT=9`, `DEV_DEPS_COUNT=9`, `INDEX_EXPORTS=29` (`0` P5 exports), `NO_GIT_REPO=true`.

---

## 6. Explicit Observation & Governance Preservation Statement

- **`OBS-P3713-02` remains `OPEN_UNRESOLVED`.** Option A deliberately leaves `package.json` `scripts.test` at its original `23`-file list and leaves `src/shared/domainDependencyGraph.ts` and `tests/domainDependencyGraph.test.ts` unchanged. This remediation provides reliable opt-in commands (`npm run test:p5` and `npm run test:all`) without claiming `OBS-P3713-02` is closed.
- **Preserved Open Findings, Owner Decisions & Blockers (unchanged):**
  - `GEN-IND-01` (separate non-authoring external reviewer still required for independent P5 acceptance)
  - `REM-05` upstream hardening items NOT started (`WSB-V2-OBS-01`, `WSB-V2-OBS-02`, `S20-UP-01`, `S20-PII-01`, `PRR-OBS-02`)
  - `SESSION_15_NOT_READY`, `OD-01`–`OD-10`, `P5-OD-01`–`P5-OD-08`, pending `P5-OD-05`/`08`/`09`, candidates `P5-OD-10`–`13`
  - `PRODUCTION_BLOCKER_A/B`, `NO_PERSISTED_AUDIT_SINK`, `rolePermissionMatrixVerified: false`, `header_unverified`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P3.7.5`, `P3.7.10`, `P3.7.13`, `P3.8`/`P3.9`, `P3.10`, `P2.4`, `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`, empty `server/db/schema/*` skeletons, `OBS-P3713-01`–`03`, `P414-F03`/`F04`, `P5R-F03`/`F04`/`F05`/`F10`/`F12`/`F13`/`F14`–`F17`, `WSB-F05`, `WSB-F06`, `WSB-V2-OBS-01`–`03`, `PRR-OBS-01`–`03`, and `NOT VERIFIED — NO_GIT_REPO`.

*(REM-04 Option A complete. Stopped cleanly — REM-05 and any governance-record edits have NOT been started.)*
