# DISTROVA — CI Quality Gates & Automated Verification

**Policy:** `docs/ci-quality-gates-policy.json` (`f1.29.v1`)  
**Predecessors:** F1.01–F1.28 (all accepted validators, registries, and SHA-256 baselines reused intact)

## Quality-Gate Classifications (`8`)

1. `REPO_ARCHITECTURE_INTEGRITY`
2. `TYPESCRIPT_CODE_QUALITY`
3. `TESTING_PYRAMID`
4. `REGRESSION_TEST_DATA`
5. `SECRET_SENSITIVE_DATA`
6. `DEPENDENCY_LICENSE`
7. `SBOM_PROVENANCE_ARTIFACTS`
8. `ERROR_HANDLING_OBSERVABILITY`

## Canonical Gate Outcomes & Execution Rules

- **Severity-based outcomes:** `PASS`, `FAIL`, `BLOCKED`, `NOT_APPLICABLE`.
- **Deterministic order:** `32` required gates (`29` `verify:*` scripts + `lint` + `build` + `test:all`) executed in strictly increasing order (`1`–`32`), `failFast: true`, no skipped required gates, no `continue-on-error: true`, and no `|| true` bypasses.
- **Anti-weakening:** Pins the `4` F1.22 regression baselines and the SHA-256 of staged `.github/workflows/governance-check.yml`.

## Local vs Remote Enforcement Reality

- **Local enforcement:** Available and verified via `npm run verify:ci-gates` and `npm run verify:architecture`.
- **Remote / hosting-level controls:** **NOT active** under `NO_GIT_REPO` (`OD-IR-10`):
  - GitHub Actions execution: unverified / inactive
  - Branch protection rules: inactive
  - Mandatory PR status checks: inactive
  - Required reviewer enforcement: inactive
- **Unresolved gaps:** Tracked honestly as `CG-GAP-01` through `CG-GAP-07`. EGRS/PEQ specifications remain unresolved and were not invented.
