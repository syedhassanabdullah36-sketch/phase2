# DISTROVA — F1.22 Regression & Negative Testing

**Policy:** `docs/regression-negative-testing-policy.json` (`f1.22.v1`)  
**Validator:** `scripts/verify-regression-testing.mjs` (`npm run verify:regression`)  
**Reused Standards:** `F1.01`–`F1.21` (with `F1.18`–`F1.21` testing infrastructure and registries)

## 1. Classifications
**Regression Classifications (`5`):**
- `UNIT_REGRESSION`
- `INTEGRATION_REGRESSION`
- `API_CONTRACT_REGRESSION`
- `E2E_WORKFLOW_REGRESSION`
- `ARCHITECTURE_GOVERNANCE_REGRESSION`

**Negative-Test Classifications (`6`):**
- `INVALID_MALFORMED_INPUT`
- `BOUNDARY_MISSING_VALUE`
- `UNAUTHORIZED_FORBIDDEN_OPERATION`
- `DUPLICATE_REPEATED_OPERATION`
- `INVALID_STATE_TRANSITION`
- `FAILURE_TIMEOUT_PARTIAL_FAILURE`

## 2. Negative-Test Quality & Honesty Rules
- Assert exact HTTP status / error code / typed failure reason (no generic truthy failure checks).
- Use `node:assert/strict` with zero `.only`/`.skip`/`.todo` markers and zero swallowed `catch` blocks.
- Isolate the single failing condition against real mounted routes so a `404` or setup crash cannot masquerade as `401`/`403`/`400`.
- Test quantity is **never** treated as proof of quality.
- No mutation-testing framework is installed; mutation resistance and defect-detection rates are **not** claimed.

## 3. Baseline Update Governance (SHA-256 Pinned)
Silent regeneration or automatic weakening of baselines is prohibited (`allowSilentRegeneration: false`, `allowAutoWeakening: false`). Any update requires explicit approval, a recorded audit reason, and full re-verification of all `verify:*` scripts.

Pinned baselines:
- `BL-01` — `docs/architecture-boundary-policy.json` (`F1.03`: 4 baseline violations, 8 approved exceptions)
- `BL-02` — `docs/type-safety-policy.json` (`F1.14`: `maxDoubleAssertions=667`, `maxExplicitAny=0`, `maxAsAny=0`)
- `BL-03` — `docs/code-standards-static-analysis-policy.json` (`F1.15`: `maxLintSuppressions=7`, `maxEmptyCatchBlocks=4`, `maxFilesOver1000Lines=158`)
- `BL-04` — `docs/api-contract-snapshot.json` (`F1.20`: 20 contracts, 10 REST mounts)

## 4. Verified Protection vs. Documented Untested Risks
- **Verified today:** SHA-256 baseline integrity, fail-closed `401`/`403`/`404`/`405`/`413`/`501` & malformed-JSON `400` envelopes, API snapshot compatibility checks, in-memory idempotency replay/conflict (`409`) & stale-version guards, exact-boundary determinism & locale fallback, and positive/negative validator tests (`F1.16`–`F1.22`).
- **Documented untested risks (`RN-GAP-01`–`RN-GAP-06`):** mutation resistance (`RN-GAP-01`), live PostgreSQL constraint/deadlock/RLS negatives (`RN-GAP-02`), browser-level negative UI journeys (`RN-GAP-03`), durable broker/outbox timeout & DLQ negatives (`RN-GAP-04`), live IdP token-expiry/revocation negatives (`RN-GAP-05`), and standalone `test:regression` script / inactive staged CI workflow (`RN-GAP-06`).

## 5. Verification Command
```bash
npm run verify:regression
```
Integrated into `scripts/verify-architecture.mjs` under rule ID `REGRESSION_TESTING` and registered in `docs/toolchain-command-registry.json`.
