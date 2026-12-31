# DISTROVA — F1.23 Test Data & Test Isolation Governance

**Policy:** `docs/test-data-isolation-policy.json` (`f1.23.v1`)  
**Validator:** `scripts/verify-test-data-isolation.mjs` (`npm run verify:test-data`)  
**Reused Standards:** `F1.18`–`F1.22` (unit, integration, contract, E2E, regression/negative testing)

## 1. Test-Data Classifications (`5`)
- `STATIC_FIXTURES` — deterministic inline or committed synthetic fixtures.
- `GENERATED_TEST_DATA` — deterministic counter/factory data and ephemeral temp dirs cleaned in `finally`.
- `SYNTHETIC_BUSINESS_DATA` — fabricated tenants, SKUs, warehouses, and orders (zero real PII).
- `EXTERNAL_SERVICE_TEST_DATA` — loopback stubs and RFC 2606 (`example.com`, `example.invalid`) doubles.
- `SENSITIVE_RESTRICTED_DATA` — **strictly prohibited** in automated tests (production customer records, credentials, tokens, private keys, real PII).

**Masking Rule:** Masking production data does **not** automatically make it safe for tests (`maskingAloneMakesProdDataSafe: false`).

## 2. Fixture Governance & Determinism
- Current repository has no `tests/fixtures/` directory (`dedicatedFixtureDirExists: false`); fixtures are inline synthetic objects or ephemeral `mkdtempSync` directories.
- Lifecycle: `CREATE` → `ISOLATE` → `USE` → `TEARDOWN_FINALLY` → `DELETE`.
- Uncontrolled `Math.random()` calls, shared mutable cross-test state, and execution-order dependencies are prohibited.
- `scripts/run-all-tests.mjs` discovers and executes `tests/*.test.ts` in deterministic ASCII/UTF-16 code-unit order across sequential chunks.

## 3. Isolation Levels & Honest Runtime Reality
- `FILE`: supported (each test file is self-contained).
- `SUITE`: supported (factory fixtures and `try/finally` teardown).
- `PROCESS`: supported for `tests/startup.test.ts` (isolated child Node process on port `0`).
- `TENANT`: supported in-process and over Express routers only (PostgreSQL RLS **not** verified).
- `DATABASE`: **not supported** — no PostgreSQL, SQLite, or container DB is installed; transaction rollback cleanup is **not** fabricated.

## 4. Cleanup, Ephemeral Ports & Parallel Safety
- All `mkdtemp*` creators in `tests/*.test.ts` must pair with `rmSync(`.
- All `.listen(...)` test servers must bind ephemeral port `0`.
- Parallel cross-file runner orchestration (Vitest/Jest/Docker/Testcontainers) is not installed; `npm run test:all` uses deterministic sequential chunks.

## 5. Sensitive-Data Scanning & Open Gaps (`TDI-GAP-01`–`TDI-GAP-06`)
`verify-test-data-isolation.mjs` scans all `tests/*.test.ts` files for AWS keys (`AKIA*`), Google API keys (`AIza*`), secret keys (`sk-*`), GitHub tokens (`ghp_*`), Slack tokens (`xoxb-*`), and PEM private keys.

Open gaps:
- `TDI-GAP-01` (high): No live PostgreSQL or container DB for DB isolation / rollback cleanup.
- `TDI-GAP-02` (medium): Tenant isolation verified in-process/in-memory only (no RLS).
- `TDI-GAP-03` (medium): No centralized versioned `tests/fixtures/` catalog.
- `TDI-GAP-04` (medium): No container or dedicated parallel-runner infrastructure.
- `TDI-GAP-05` (low): Static regex scanning cannot detect all custom/obfuscated PII.
- `TDI-GAP-06` (low): Staged `.github/workflows/governance-check.yml` remains inactive (`OD-IR-10`).

## 6. Verification Command
```bash
npm run verify:test-data
```
Integrated into `scripts/verify-architecture.mjs` under rule ID `TEST_DATA_ISOLATION` and registered in `docs/toolchain-command-registry.json`.
