# DISTROVA — Unit Testing Infrastructure (F1.18)

Authoritative machine-readable policy: `docs/unit-testing-policy.json` (`f1.18.v1`).
Automated validator: `node scripts/verify-unit-testing.mjs` (`npm run verify:unit-testing`), integrated into `scripts/verify-architecture.mjs` under rule ID `UNIT_TESTING`.

## 1. Test Runner & Tooling Reality

DISTROVA uses **zero-extra-dependency** unit testing built on verified installed tools:
- **Test runner:** Node.js `v22.24.0` built-in `node:test`, executed via `tsx` `4.23.18` (`npx tsx --test`).
- **Assertions:** `node:assert/strict` (`234/234` existing test files).
- **Dynamic full discovery:** `npm run test:all` (`npm run build && node scripts/run-all-tests.mjs`), which discovers every `tests/*.test.ts` file, sorts deterministically by ASCII/UTF-16 code unit order, chunks safely for OS arg limits, and fails closed on missing files or errors.
- **Not installed:** `vitest`, `jest`, and mutation-testing engines (e.g., Stryker).

## 2. Unit-Testing Scope & Scenario Matrix

**Scope (6 categories):**
1. Pure functions (formatters, normalizers, parsers, deterministic helpers)
2. Validators and evaluators (governance scripts, policy/schema validators)
3. Domain rules (business invariants, authorization guards, contract rules)
4. Calculations (pricing, credit, FEFO allocation, expiry, inventory projections)
5. State transitions (allowed and forbidden lifecycle transitions)
6. Error and edge cases (fail-fast throws, empty inputs, malformed payloads)

**Required scenario matrix (5 dimensions):** `POSITIVE`, `NEGATIVE`, `BOUNDARY`, `NULL_UNDEFINED`, `MALFORMED_INPUT`.

## 3. Structure, Naming, Isolation & Determinism

- All test files live under `tests/` and match `*.test.ts` (zero stray non-test files allowed).
- Every test file must be non-empty, import `node:test`, import `node:assert` / `node:assert/strict`, and contain assertions.
- Follow Arrange / Act / Assert structure with descriptive test titles and independent execution order.
- **Forbidden in test code (error):** `test.only`/`it.only`/`describe.only`, `test.skip`/`it.skip`/`describe.skip`, `test.todo`/`it.todo`, real `Math.random()` calls, and external HTTP/HTTPS URLs outside `127.0.0.1`, `localhost`, or `example.com`.
- **Observed repo baseline (`234` files):** `234/234` import `node:test` and `node:assert/strict`; `0` `.only`, `0` `.skip`, `0` `.todo`, `0` real `Math.random()` calls, `0` external network calls.
- **Temp fixtures:** create isolated temp directories via `fs.mkdtempSync(path.join(os.tmpdir(), ...))` and remove them in `finally` blocks.

## 4. Mock, Stub & Fixture Policy

- Prefer real pure implementations and isolated synthetic temp fixtures.
- Never mock the unit under test or introduce silent fallback stubs that mask defects.
- Use synthetic fixtures only; never embed real credentials or production data.

## 5. Coverage & Mutation-Testing Honesty

- **Coverage tool:** Node.js `v22.24.0` built-in `--experimental-test-coverage` works with `tsx --test` (probe verified on `tests/workspaceFoundation.test.ts` — emitted line/branch/function percentages and uncovered lines with zero new dependencies).
- **Important limit:** No repo-wide coverage percentage is fabricated or claimed, and no CI coverage threshold gate is enforced yet (`UT-GAP-02`).
- **Mutation testing:** No mutation-testing engine is installed or executed. **Mutation resistance is NOT claimed** (`UT-GAP-03`).

## 6. Automated Validator Checks (`scripts/verify-unit-testing.mjs`)

1. `unit_test_policy_schema`: Validates `policyVersion`, all 6 scope entries, all 5 scenarios, isolation rules, `mutationResistanceClaimed === false`, ratchets, and gaps.
2. `test_discovery_and_naming`: Validates `tests/` hygiene, `*.test.ts` naming, `minimumTestFileCount` ratchet (`234`), `scripts/run-all-tests.mjs` presence/deterministic sort, `scripts.test` (`23` files, `OBS-P3713-02`), and `scripts['test:all']`.
3. `test_structure_and_assertions`: Ensures every `tests/*.test.ts` is non-empty, imports `node:test` and `node:assert`, and uses `assert`.
4. `test_isolation_and_determinism`: Rejects `.only`, `.skip`, `.todo`, real `Math.random()` calls, and non-local/non-`example.com` external URLs (comments and string literals safely stripped so static-policy test fixtures do not false-positive).
5. `coverage_and_mutation_honesty`: Rejects `mutationResistanceClaimed: true` without installed tooling/evidence and rejects `repoWideCoverageBaselineMeasured: true` when no baseline report file exists.

## 7. Known Open Gaps (`UT-GAP-01`–`UT-GAP-05`)

- **`UT-GAP-01` (low):** `vitest` and `jest` are not installed; Node `node:test` + `tsx` is used.
- **`UT-GAP-02` (medium):** Repo-wide coverage baseline and numeric threshold gates are not yet enabled in CI/scripts.
- **`UT-GAP-03` (medium):** No mutation-testing engine is installed; mutation resistance is not claimed.
- **`UT-GAP-04` (low):** `scripts.test` pins `23` legacy files (`OBS-P3713-02`); full discovery uses `npm run test:all`.
- **`UT-GAP-05` (medium):** `.github/workflows/governance-check.yml` remains staged/inactive (`NO_GIT_REPO`) and executes only 6 foundation test files directly.
