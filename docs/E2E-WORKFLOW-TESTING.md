# DISTROVA — F1.21 End-to-End & Critical Workflow Testing

**Policy:** `docs/e2e-testing-policy.json` (`f1.21.v1`)  
**Validator:** `scripts/verify-e2e-testing.mjs` (`npm run verify:e2e`)  
**Reused Standards:** `F1.18` (unit testing), `F1.19` (integration testing), `F1.20` (API contract testing)

## 1. Honest Tooling & Runtime Reality
- **Browser E2E (`0`):** Playwright, Cypress, Puppeteer, Selenium, `@testing-library/*`, `jsdom`, `happy-dom`, and headless Chromium binaries are **not** installed. No `playwright.config.*`, `cypress.config.*`, or `e2e/` directory exists.
- **Mobile E2E (`0`):** Maestro, Detox, and Appium are **not** installed.
- **Real Executable Workflows Available Today:**
  - `1` built-server live HTTP workflow (`tests/startup.test.ts` spawning `dist/server.js` on `127.0.0.1:<port>`).
  - `10` real Express loopback HTTP workflow entries (`createApiApp()` + `fetch()` over ephemeral ports with non-production in-memory repos and injected test principal resolvers).
  - `1` SSR + live-client UI journey bundle (`tests/batchInventoryUi.test.ts`, `tests/warehouseUi.test.ts`, `tests/distributionUi.test.ts`, `tests/intelligenceUi.test.ts`, `tests/costIntelligenceUi.test.ts`) — **explicitly NOT labeled as browser E2E**.
  - `4` in-process simulated cross-module / adversarial workflow entries — **explicitly NOT labeled as browser, HTTP, or DB E2E**.

## 2. Classifications & Fidelity Levels
**Classifications (`4`):**
- `UI_USER_JOURNEY`
- `API_DRIVEN_WORKFLOW`
- `CROSS_MODULE_BUSINESS_WORKFLOW`
- `CRITICAL_FAILURE_RECOVERY_JOURNEY`

**Execution Fidelity Levels (`5`):**
- `REAL_BUILT_SERVER_HTTP_E2E` — spawns compiled `dist/server.js` and calls live loopback HTTP.
- `REAL_EXPRESS_APP_HTTP_WORKFLOW` — binds `createApiApp()` on ephemeral `127.0.0.1` port and runs `fetch()` workflows.
- `SSR_AND_CLIENT_HARNESS` — SSR rendering + TypeScript API client calls (NOT browser DOM E2E).
- `IN_PROCESS_SIMULATED_WORKFLOW` — in-memory workflow engines and contract checks (NOT HTTP/browser/DB E2E).
- `BROWSER_E2E_UNAVAILABLE` — marks absent browser/mobile E2E runners honestly.

## 3. Scenario Matrix & Isolation Rules
Workflows validate across:
- `SUCCESS`
- `VALIDATION_ERROR`
- `AUTHORIZATION_FAILURE`
- `EMPTY_STATE`
- `RECOVERY_BEHAVIOR`

**Isolation & Safety Rules:**
- Zero production service calls; zero real customer data; synthetic fixtures only.
- Ephemeral `127.0.0.1` / `localhost` ports only; mandatory teardown/cleanup in `finally`.
- Deterministic execution order via `scripts/run-all-tests.mjs` (`npm run test:all`).
- `package.json` `scripts.test` remains pinned at `23` legacy files (`OBS-P3713-02`).

## 4. Diagnostic Evidence Policy
- **Unsupported without browser runner:** screenshots, browser traces, and video captures (`screenshotsSupported: false`, `browserTracesSupported: false`, `videoCaptureSupported: false`).
- **Supported today:** `node:test` TAP logs, HTTP status + sanitized `ApiError` JSON envelopes (`requestId`, `code`), child server `stderr` capture on boot failure, and validator `--json` output.
- **Redaction:** authorization headers, bearer tokens, API keys, credentials, real customer PII, and raw production payloads are prohibited in diagnostics.

## 5. Unimplemented / Untestable Workflows & Open Gaps (`E2E-GAP-01`–`E2E-GAP-07`)
- `E2E-GAP-01` (high): No browser E2E runner or Chromium binary installed (`browserE2ECount=0`).
- `E2E-GAP-02` (high): No live authentication/IdP/session login flow implemented (routes fail closed `401`).
- `E2E-GAP-03` (high): No live PostgreSQL persistence behind workflows (in-memory stores only; `IT-GAP-01`/`IT-GAP-02`).
- `E2E-GAP-04` (medium): No mobile E2E tooling installed (`mobileE2ECount=0`).
- `E2E-GAP-05` (medium): Screenshots, traces, and videos are unsupported without browser E2E tooling.
- `E2E-GAP-06` (medium): Order-to-cash / live sales & customer mutation journeys remain `501` / `CONTRACT_ONLY` (`SC-13`, `SC-15`, `SC-17`).
- `E2E-GAP-07` (low): No standalone `test:e2e` script; staged `.github/workflows/governance-check.yml` remains inactive (`OD-IR-10`).

## 6. Verification Command
```bash
npm run verify:e2e
```
Integrated into `scripts/verify-architecture.mjs` under rule ID `E2E_TESTING` and registered in `docs/toolchain-command-registry.json`.
