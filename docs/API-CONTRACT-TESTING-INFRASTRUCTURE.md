# DISTROVA — API Contract Testing Infrastructure (F1.20)

Authoritative policy & registry: `docs/api-contract-testing-policy.json` (`f1.20.v1`).
Executable contract snapshot: `docs/api-contract-snapshot.json` (`f1.20.v1`, derived directly from `F1.08` + `F1.09`).
Automated validator & compatibility engine: `node scripts/verify-api-contract-testing.mjs` (`npm run verify:contract-tests`), integrated into `scripts/verify-architecture.mjs` under rule ID `CONTRACT_TESTING`.

## 1. Contract Testing Classifications (`5`)

1. `SCHEMA_STRUCTURE_VALIDATION` — required/optional fields, types, enums, exported symbol integrity
2. `REQUEST_RESPONSE_VALIDATION` — valid, invalid, boundary, and malformed payloads + `ApiError` envelope
3. `PROVIDER_CONTRACT_VERIFICATION` — executable provider output verification (never claimed for `CONTRACT_ONLY`)
4. `CONSUMER_COMPATIBILITY_VERIFICATION` — consumer tolerance for additive fields and rejection of breaking drift
5. `VERSION_BACKWARD_COMPATIBILITY` — executable snapshot comparison against `docs/api-contract-snapshot.json`

## 2. Static vs. Runtime Verification Distinction

- **Artifact reality:** Zero OpenAPI, Swagger, JSON Schema, Protobuf, Zod, Ajv, or Pact packages/files exist in the workspace (`CG-GAP-01`, `VG-03`).
- **`RUNTIME_HTTP_VERIFICATION` (`11` contracts):** `SC-01`, `SC-02`, `SC-03`, `SC-04`, `SC-07`, `SC-08`, `SC-09`, `SC-10`, `SC-11`, `SC-12`, `SC-14`. Verified via `tests/startup.test.ts`, `tests/salesCommandCentre.test.ts` (loopback HTTP `listen`/`fetch`), and domain `*Api.test.ts` harnesses.
- **`STATIC_TYPESCRIPT_CONTRACT` (`9` contracts):** `SC-05`, `SC-06`, `SC-13`, `SC-15`, `SC-16`, `SC-17`, `SC-18`, `SC-19`, `SC-20`.
- **Unimplemented / `CONTRACT_ONLY` (`3` contracts, `providerVerified: false`):** `SC-13` (`ReservationRecord`), `SC-15` (`SalesCommandCentreReadModel`), `SC-17` (`SyncEnvelope`).

## 3. Executable Compatibility Comparison (`compareContractCompatibility`)

Exported from `scripts/verify-api-contract-testing.mjs` and run automatically against `docs/api-contract-snapshot.json`:

- **`BREAKING`:** removed contract ID, removed/renamed exported symbol, changed surface, version downgrade, unsupported minimum-version raise, removed REST mount, or `IMPLEMENTED` → `CONTRACT_ONLY` regression.
- **`CONDITIONALLY_BREAKING`:** enum expansion, `ACTIVE` → `DEPRECATED` transition, or major version bump preserving prior minimum supported version.
- **`NON_BREAKING`:** added contract ID, added exported symbol, added REST mount, `CONTRACT_ONLY` → `IMPLEMENTED` promotion, or no change.

## 4. Automated Validator Checks (`scripts/verify-api-contract-testing.mjs`)

1. `contract_test_policy_schema`: Validates `policyVersion`, 5 classifications, 2 verification modes, 3 compatibility classifications, 4 scenario requirements, and gaps.
2. `artifact_honesty`: Cross-checks `package.json` dependencies so uninstalled OpenAPI/Zod/Ajv/Pact tools cannot be falsely claimed.
3. `snapshot_compatibility`: Rebuilds live snapshot from `docs/api-contract-governance.json` (`F1.08`) + `docs/api-versioning-compatibility.json` (`F1.09`) and runs `compareContractCompatibility(baseline, live)`; fails on any `BREAKING` drift.
4. `contract_test_traceability`: Verifies all `20/20` `SC-01`–`SC-20` contracts are registered with matching `ownerModuleId`, zero duplicates, verified existing `tests/*.test.ts` files, and `providerVerified: false` for all `CONTRACT_ONLY` contracts.
5. `legacy_preservation`: Confirms `scripts.test` preserves `23` files (`OBS-P3713-02`).

## 5. Known Open Gaps (`ACT-GAP-01`–`ACT-GAP-06`)

- **`ACT-GAP-01` (medium):** No OpenAPI, JSON Schema, Protobuf, Zod, Ajv, or Pact packages/artifacts exist.
- **`ACT-GAP-02` (medium):** `SC-13`, `SC-15`, and `SC-17` are `CONTRACT_ONLY` (`providerVerified: false`).
- **`ACT-GAP-03` (medium):** Live server startup test covers `/api/health`, `/api/v1/foundation`, and `/api/v1/core-distribution/orders` (`501`), not all `10` mounted REST paths.
- **`ACT-GAP-04` (medium):** Deep TypeScript AST field-level/nullability/constraint diffing is not yet automated.
- **`ACT-GAP-05` (low):** `8` mounted feature/health REST paths lack `/v1/` URL path prefix (`VG-01`).
- **`ACT-GAP-06` (low):** No deployed multi-version consumer telemetry or Git PR-base diff automation (`NO_GIT_REPO`, `VG-02`, `VG-04`).
