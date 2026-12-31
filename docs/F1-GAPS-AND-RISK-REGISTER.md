# DISTROVA — Consolidated F1 Engineering Gaps & Risk Register

Total unresolved gaps tracked across F1.01–F1.29 policies: **`145`** (unique canonical keys: **`145`**, raw ID collisions surfaced: **`6`**).  
Severity distribution (as recorded by predecessor policies): `high=18`, `low=20`, `medium=51`, `unspecified=56`.

## 1. Integration Defects Found & Handled in F1.30

| ID | Severity | Status | Summary | Resolution |
| --- | --- | --- | --- | --- |
| INT-DEF-01 | low | resolved | Stale cascade range in docs/toolchain-command-registry.json | Updated two prose references from F1.06–F1.17 to F1.06–F1.29 and registered f1:verify (41 total commands, 29 verify:* preserved). |
| INT-DEF-02 | medium | mitigated_preserved_predecessors | Raw gap-ID prefix collision on CG-GAP-01..06 between F1.08 and F1.29 | Preserved both accepted predecessor files unmodified (F1.08 is referenced by baseline-pinned docs/type-safety-policy.json) and resolved collisions at the F1.30 registry level using globally unique <phase>:<id> canonical keys. |
| INT-DEF-03 | low | resolved | No single canonical orchestrator command spanning all 29 validators and cross-policy checks | Added zero-dependency scripts/run-f1-acceptance.mjs exposed as npm run f1:verify without modifying any accepted verify:* script. |

## 2. Raw Gap-ID Collision Notice (`INT-DEF-02`)

Predecessor files `docs/api-contract-governance.json` (F1.08) and `docs/ci-quality-gates-policy.json` (F1.29) both use the `CG-GAP-01`..`06` prefix. Both accepted predecessor files are preserved unmodified; this register assigns globally unique `<phase>:<id>` canonical keys (`F1.08:CG-GAP-01` vs `F1.29:CG-GAP-01`).

## 3. Unavailable Infrastructure & Outcome Classification

| Capability | Outcome | Honest Reason |
| --- | --- | --- |
| REMOTE_GIT_REPO | `BLOCKED` | NO_GIT_REPO mode (OD-IR-10); no authoritative .git remote. |
| REMOTE_CI_GITHUB_ACTIONS | `BLOCKED` | Staged workflow inactive without connected GitHub repository. |
| BRANCH_PROTECTION_AND_PR_CHECKS | `BLOCKED` | Requires hosting-level GitHub repository administration. |
| LIVE_POSTGRESQL_AND_RLS | `BLOCKED` | No live PostgreSQL instance or container DB available locally. |
| BROWSER_AND_MOBILE_E2E | `NOT_APPLICABLE` | Playwright/Cypress/Appium/Maestro not installed in this runtime. |
| LIVE_CVE_ADVISORY_SCANNING | `BLOCKED` | Offline workspace; advisory status UNKNOWN_OFFLINE_NOT_QUERIED. |
| CRYPTOGRAPHIC_SIGNING_AND_ATTESTATION | `BLOCKED` | No cosign/Sigstore/GPG keyring configured. |
| EXTERNAL_OBSERVABILITY_STACK | `BLOCKED` | No OpenTelemetry, Prometheus, Grafana, or centralized log sink. |
| MUTATION_TESTING | `NOT_APPLICABLE` | No mutation-testing tool (e.g. Stryker) installed. |
| EGRS_PEQ_SPECIFICATIONS | `BLOCKED` | Unresolved external specifications; nothing invented. |

## 4. Complete Canonical Gap Inventory (`145` entries)

| Canonical Key | Phase | Severity | Status | Title | Source |
| --- | --- | --- | --- | --- | --- |
| `F1.08:CG-GAP-01` | F1.08 | unspecified | open | No generated OpenAPI, JSON Schema, or Protobuf artifacts exist on disk | `docs/api-contract-governance.json` |
| `F1.08:CG-GAP-02` | F1.08 | unspecified | open | No automated cross-version schema diff or breaking-change detector | `docs/api-contract-governance.json` |
| `F1.08:CG-GAP-03` | F1.08 | unspecified | open | No durable event schema registry, transactional outbox, or wired subscribers | `docs/api-contract-governance.json` |
| `F1.08:CG-GAP-04` | F1.08 | unspecified | open | SalesCommandCentre DTOs live under server/sales/ instead of src/shared/ | `docs/api-contract-governance.json` |
| `F1.08:CG-GAP-05` | F1.08 | unspecified | open | Unbacked PostgreSQL persistence and unmounted KPI module | `docs/api-contract-governance.json` |
| `F1.08:CG-GAP-06` | F1.08 | unspecified | open | Human owner handles pending and no remote Git hosting repository | `docs/api-contract-governance.json` |
| `F1.20:ACT-GAP-01` | F1.20 | medium | open | No OpenAPI, JSON Schema, Protobuf, Zod, Ajv, or Pact packages/artifacts exist | `docs/api-contract-testing-policy.json` |
| `F1.20:ACT-GAP-02` | F1.20 | medium | open | 3 contracts are CONTRACT_ONLY with no executable provider verification | `docs/api-contract-testing-policy.json` |
| `F1.20:ACT-GAP-03` | F1.20 | medium | open | Full-stack live HTTP contract checks do not cover all 10 mounted REST paths | `docs/api-contract-testing-policy.json` |
| `F1.20:ACT-GAP-04` | F1.20 | medium | open | Deep TypeScript AST field-level and constraint diffing is not yet automated | `docs/api-contract-testing-policy.json` |
| `F1.20:ACT-GAP-05` | F1.20 | low | open | 8 mounted feature/health REST paths lack /v1/ URL path prefix | `docs/api-contract-testing-policy.json` |
| `F1.20:ACT-GAP-06` | F1.20 | low | open | No deployed multi-version consumer telemetry or Git PR-base diff automation | `docs/api-contract-testing-policy.json` |
| `F1.09:VG-01` | F1.09 | unspecified | open | Existing feature REST routes lack /v1/ URL path prefix | `docs/api-versioning-compatibility.json` |
| `F1.09:VG-02` | F1.09 | unspecified | open | No deployed multi-version client adoption or telemetry evidence | `docs/api-versioning-compatibility.json` |
| `F1.09:VG-03` | F1.09 | unspecified | open | Compatibility evidence is static only (no consumer-driven runtime contract tests) | `docs/api-versioning-compatibility.json` |
| `F1.09:VG-04` | F1.09 | unspecified | open | No Git history or automated PR baseline snapshot for AST field-level diffing | `docs/api-versioning-compatibility.json` |
| `F1.09:VG-05` | F1.09 | unspecified | open | No durable event version registry, upcasters, or wired subscribers | `docs/api-versioning-compatibility.json` |
| `F1.09:VG-06` | F1.09 | unspecified | open | Deprecation SLA timelines and human owner handles pending approval | `docs/api-versioning-compatibility.json` |
| `F1.11:EV-GAP-01` | F1.11 | unspecified | open | No transactional outbox table or relay worker implemented | `docs/async-events-standards.json` |
| `F1.11:EV-GAP-02` | F1.11 | unspecified | open | No durable consumer inbox or persistent deduplication store | `docs/async-events-standards.json` |
| `F1.11:EV-GAP-03` | F1.11 | unspecified | open | No dead-letter queue, poison-message isolation, or retry/backoff worker | `docs/async-events-standards.json` |
| `F1.11:EV-GAP-04` | F1.11 | unspecified | open | Zero event subscribers wired in server/ | `docs/async-events-standards.json` |
| `F1.11:EV-GAP-05` | F1.11 | unspecified | open | No event retention policy, replay pipeline, or schema upcasters | `docs/async-events-standards.json` |
| `F1.11:EV-GAP-06` | F1.11 | unspecified | open | Human owner handles pending and no remote Git hosting repository | `docs/async-events-standards.json` |
| `F1.29:CG-GAP-01` | F1.29 | high | open | No Git repository or remote CI execution active (NO_GIT_REPO) | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-02` | F1.29 | high | open | No branch protection, required reviewers, or mandatory PR status checks | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-03` | F1.29 | medium | open | Staged workflow directly lists F1.01–F1.05 standalone scripts and 6 test files only | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-04` | F1.29 | medium | open | Staged CI uses npm install --no-audit --no-fund without package-lock.json | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-05` | F1.29 | medium | open | Shell NODE_ENV=development build diverges from production compile_applet dist/ hash | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-06` | F1.29 | medium | open | No remote advisory/SAST/SBOM CI jobs active | `docs/ci-quality-gates-policy.json` |
| `F1.29:CG-GAP-07` | F1.29 | low | open | EGRS/PEQ quality-gate specifications remain unresolved | `docs/ci-quality-gates-policy.json` |
| `F1.15:SA-GAP-01` | F1.15 | unspecified | open | No ESLint, Prettier, or Biome package installed | `docs/code-standards-static-analysis-policy.json` |
| `F1.15:SA-GAP-02` | F1.15 | unspecified | open | 158 production TS/TSX files exceed 1,000 lines | `docs/code-standards-static-analysis-policy.json` |
| `F1.15:SA-GAP-03` | F1.15 | unspecified | open | 7 baseline eslint-disable-next-line suppressions and 4 comment-only empty catch blocks | `docs/code-standards-static-analysis-policy.json` |
| `F1.15:SA-GAP-04` | F1.15 | unspecified | open | No automated copy-paste / clone detection tooling | `docs/code-standards-static-analysis-policy.json` |
| `F1.15:SA-GAP-05` | F1.15 | unspecified | open | 667 double assertions preserved from F1.14 ratchet | `docs/code-standards-static-analysis-policy.json` |
| `F1.15:SA-GAP-06` | F1.15 | unspecified | open | CI workflow staged/inactive and human owner handles pending | `docs/code-standards-static-analysis-policy.json` |
| `F1.13:DEP-GAP-01` | F1.13 | unspecified | open | Package manager & lockfile alignment undecided (OD-IR-08) | `docs/dependency-governance-policy.json` |
| `F1.13:DEP-GAP-02` | F1.13 | unspecified | open | No engines or packageManager field pinned in package.json | `docs/dependency-governance-policy.json` |
| `F1.13:DEP-GAP-03` | F1.13 | unspecified | open | All 18 direct dependencies use caret (^) ranges rather than exact pins | `docs/dependency-governance-policy.json` |
| `F1.13:DEP-GAP-04` | F1.13 | unspecified | open | Unreferenced direct packages retained pending owner approval | `docs/dependency-governance-policy.json` |
| `F1.13:DEP-GAP-05` | F1.13 | unspecified | open | Build-time Vite/Tailwind plugins reside in dependencies rather than devDependencies | `docs/dependency-governance-policy.json` |
| `F1.13:DEP-GAP-06` | F1.13 | unspecified | open | No automated CVE/provenance CI scanning, remote Git hosting, or named owner handles | `docs/dependency-governance-policy.json` |
| `F1.25:DV-GAP-01` | F1.25 | high | open | No authoritative CVE/advisory scan executed offline | `docs/dependency-security-license-policy.json` |
| `F1.25:DV-GAP-02` | F1.25 | medium | open | No local vulnerability or SBOM scanners installed | `docs/dependency-security-license-policy.json` |
| `F1.25:DV-GAP-03` | F1.25 | medium | open | 2 transitive MPL-2.0 packages and 1 CC-BY-4.0 data package require formal review | `docs/dependency-security-license-policy.json` |
| `F1.25:DV-GAP-04` | F1.25 | medium | open | 108 lockfile entries for optional/non-host OS targets are not installed locally | `docs/dependency-security-license-policy.json` |
| `F1.25:DV-GAP-05` | F1.25 | medium | open | Nested duplicate esbuild versions installed (0.25.12 direct, 0.28.2 under vite) | `docs/dependency-security-license-policy.json` |
| `F1.25:DV-GAP-06` | F1.25 | low | open | No automated CI advisory/provenance scanning active under NO_GIT_REPO | `docs/dependency-security-license-policy.json` |
| `F1.21:E2E-GAP-01` | F1.21 | high | open | No browser E2E runner or Chromium binary installed | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-02` | F1.21 | high | open | No live authentication/IdP/session login flow implemented | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-03` | F1.21 | high | open | No live PostgreSQL persistence backing workflow tests | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-04` | F1.21 | medium | open | No mobile E2E tooling installed | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-05` | F1.21 | medium | open | Screenshot, browser trace, and video evidence are unsupported | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-06` | F1.21 | medium | open | Order-to-cash and live sales/customer mutation journeys are unimplemented (501 / CONTRACT_ONLY) | `docs/e2e-testing-policy.json` |
| `F1.21:E2E-GAP-07` | F1.21 | low | open | No standalone test:e2e script; staged CI workflow remains inactive | `docs/e2e-testing-policy.json` |
| `F1.16:ENV-GAP-01` | F1.16 | medium | open | STAGING environment value not yet accepted by parseNodeEnv | `docs/environment-config-policy.json` |
| `F1.16:ENV-GAP-02` | F1.16 | high | open | GEMINI_API_KEY and SESSION_SIGNING_SECRET are not yet validated by loadServerEnv | `docs/environment-config-policy.json` |
| `F1.16:ENV-GAP-03` | F1.16 | high | open | Production PostgreSQL TLS and non-default host/DB guards are not enforced | `docs/environment-config-policy.json` |
| `F1.16:ENV-GAP-04` | F1.16 | medium | open | ALLOWED_ORIGINS silently drops '*' and no encryption-key variable is wired | `docs/environment-config-policy.json` |
| `F1.16:ENV-GAP-05` | F1.16 | medium | open | No centralized secret manager, rotation workflow, or runtime log-redaction middleware | `docs/environment-config-policy.json` |
| `F1.16:ENV-GAP-06` | F1.16 | low | open | CI governance workflow staged/inactive and human owners pending under NO_GIT_REPO | `docs/environment-config-policy.json` |
| `F1.27:EH-GAP-01` | F1.27 | medium | open | No unified base runtime error class across 23 existing *Error types | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-02` | F1.27 | high | open | No shared retry/backoff or circuit-breaker middleware implemented | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-03` | F1.27 | medium | open | No background job runner, dead-letter queue, or automated saga compensation | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-04` | F1.27 | medium | open | Unhandled error logging uses console.error rather than structured redacted JSON logger | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-05` | F1.27 | medium | open | No distributed tracing or OpenTelemetry span propagation | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-06` | F1.27 | low | open | Frozen ApiErrorCode lacks dedicated DEPENDENCY, TIMEOUT, RATE_LIMITED, and BUSINESS_RULE wire codes | `docs/error-handling-failure-policy.json` |
| `F1.27:EH-GAP-07` | F1.27 | low | open | EGRS/PEQ error-handling specifications remain unresolved | `docs/error-handling-failure-policy.json` |
| `F1.19:IT-GAP-01` | F1.19 | high | open | No live PostgreSQL driver or test server installed | `docs/integration-testing-policy.json` |
| `F1.19:IT-GAP-02` | F1.19 | high | open | Real SQL ACID rollback, RLS, and row-locking tests are not yet possible | `docs/integration-testing-policy.json` |
| `F1.19:IT-GAP-03` | F1.19 | medium | open | No SQLite driver, Redis, or durable message broker/transactional outbox installed | `docs/integration-testing-policy.json` |
| `F1.19:IT-GAP-04` | F1.19 | medium | open | No sandbox replay suite for external SaaS or Gemini API integrations | `docs/integration-testing-policy.json` |
| `F1.19:IT-GAP-05` | F1.19 | low | open | No standalone test:integration npm script separate from test:start / test:p5 / test:all | `docs/integration-testing-policy.json` |
| `F1.19:IT-GAP-06` | F1.19 | medium | open | Staged CI workflow inactive and omits verify:integration-testing / test:start | `docs/integration-testing-policy.json` |
| `F1.07:IG-01` | F1.07 | unspecified | open | Shared auth/access types reside in module-internal router/repository files | `docs/internal-api-standards.json` |
| `F1.07:IG-02` | F1.07 | unspecified | open | No uniform in-process Result<T, E> union across internal services | `docs/internal-api-standards.json` |
| `F1.07:IG-03` | F1.07 | unspecified | open | Standardized timeout and AbortSignal budgets not enforced across all clients and internal async resolvers | `docs/internal-api-standards.json` |
| `F1.07:IG-04` | F1.07 | unspecified | open | In-memory DomainEventBus lacks durable delivery, transactional outbox, and wired subscribers | `docs/internal-api-standards.json` |
| `F1.07:IG-05` | F1.07 | unspecified | open | Unmounted KPI helper and unbacked PostgreSQL adapter | `docs/internal-api-standards.json` |
| `F1.07:IG-06` | F1.07 | unspecified | open | Human owner handles pending and no remote Git hosting repository | `docs/internal-api-standards.json` |
| `F1.28:OB-GAP-01` | F1.28 | medium | open | No structured redacted JSON logger middleware wired into runtime | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-02` | F1.28 | high | open | No OpenTelemetry SDK or distributed tracing spans active | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-03` | F1.28 | high | open | No metrics exporter, collector, or /metrics endpoint implemented | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-04` | F1.28 | medium | open | No dashboards or visualization configured (Grafana or equivalent) | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-05` | F1.28 | medium | open | No centralized log storage, indexing, or retention pipeline | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-06` | F1.28 | medium | open | No alerting rules, paging thresholds, or SLO burn-rate monitors | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-07` | F1.28 | low | open | No dedicated /ready or /live operational probes beyond GET /api/health | `docs/observability-telemetry-policy.json` |
| `F1.28:OB-GAP-08` | F1.28 | low | open | EGRS/PEQ observability specifications remain unresolved | `docs/observability-telemetry-policy.json` |
| `F1.22:RN-GAP-01` | F1.22 | medium | open | No mutation-testing framework installed | `docs/regression-negative-testing-policy.json` |
| `F1.22:RN-GAP-02` | F1.22 | high | open | No live PostgreSQL negative tests (constraints, deadlocks, rollback, RLS) | `docs/regression-negative-testing-policy.json` |
| `F1.22:RN-GAP-03` | F1.22 | medium | open | No browser-level negative UI journey tests | `docs/regression-negative-testing-policy.json` |
| `F1.22:RN-GAP-04` | F1.22 | medium | open | No durable broker/outbox timeout, retry-storm, or DLQ negative tests | `docs/regression-negative-testing-policy.json` |
| `F1.22:RN-GAP-05` | F1.22 | medium | open | No live IdP token-expiry, revocation, or brute-force rate-limit negative tests | `docs/regression-negative-testing-policy.json` |
| `F1.22:RN-GAP-06` | F1.22 | low | open | No standalone test:regression npm script; staged CI workflow inactive | `docs/regression-negative-testing-policy.json` |
| `F1.24:SP-GAP-01` | F1.24 | high | open | No remote Git/GitHub secret scanning or push protection active | `docs/secret-protection-policy.json` |
| `F1.24:SP-GAP-02` | F1.24 | high | open | No managed secret vault/KMS or automated credential rotation system deployed | `docs/secret-protection-policy.json` |
| `F1.24:SP-GAP-03` | F1.24 | medium | open | No entropy-based secret scanner (e.g., Gitleaks/TruffleHog) installed | `docs/secret-protection-policy.json` |
| `F1.24:SP-GAP-04` | F1.24 | medium | open | 4 pre-existing synthetic JWT_LITERAL stubs tracked as auditable exceptions | `docs/secret-protection-policy.json` |
| `F1.24:SP-GAP-05` | F1.24 | medium | open | No centralized runtime log-redaction audit across future third-party SDK loggers | `docs/secret-protection-policy.json` |
| `F1.24:SP-GAP-06` | F1.24 | low | open | Staged CI workflow remains inactive and omits standalone verify:secrets step | `docs/secret-protection-policy.json` |
| `F1.26:SC-GAP-01` | F1.26 | medium | open | No Git repository or commit SHA available (NO_GIT_REPO) | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-02` | F1.26 | high | open | No cryptographic signing or SLSA/in-toto attestation implemented | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-03` | F1.26 | medium | open | No CI-hosted build provenance or remote transparency log | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-04` | F1.26 | medium | open | Reproducible builds not independently verified | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-05` | F1.26 | medium | open | Uninstalled optional/non-host OS lockfile entries lack local license metadata | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-06` | F1.26 | medium | open | Transitive weak-copyleft and attribution-required licenses pending review | `docs/supply-chain-integrity-policy.json` |
| `F1.26:SC-GAP-07` | F1.26 | low | open | Dedicated external SBOM/verification CLI tools not installed | `docs/supply-chain-integrity-policy.json` |
| `F1.10:SYNC-GAP-01` | F1.10 | unspecified | open | No automated HTTP retry/backoff helper implemented | `docs/sync-communication-standards.json` |
| `F1.10:SYNC-GAP-02` | F1.10 | unspecified | open | No circuit breaker implementation exists (deferred until external dependencies are added) | `docs/sync-communication-standards.json` |
| `F1.10:SYNC-GAP-03` | F1.10 | unspecified | open | Global request timeout and server AbortSignal propagation not standardized | `docs/sync-communication-standards.json` |
| `F1.10:SYNC-GAP-04` | F1.10 | unspecified | open | Idempotency persistence is single-process and non-durable | `docs/sync-communication-standards.json` |
| `F1.10:SYNC-GAP-05` | F1.10 | unspecified | open | Authoritative PostgreSQL UnitOfWork transactions not verified | `docs/sync-communication-standards.json` |
| `F1.10:SYNC-GAP-06` | F1.10 | unspecified | open | Human owner handles pending and no remote Git hosting repository | `docs/sync-communication-standards.json` |
| `F1.23:TDI-GAP-01` | F1.23 | high | open | No live PostgreSQL or container DB for database-level isolation and transaction rollback cleanup | `docs/test-data-isolation-policy.json` |
| `F1.23:TDI-GAP-02` | F1.23 | medium | open | Tenant isolation is verified in-process/in-memory only (no PostgreSQL RLS) | `docs/test-data-isolation-policy.json` |
| `F1.23:TDI-GAP-03` | F1.23 | medium | open | No centralized versioned tests/fixtures/ catalog | `docs/test-data-isolation-policy.json` |
| `F1.23:TDI-GAP-04` | F1.23 | medium | open | No container or dedicated parallel-runner orchestration installed | `docs/test-data-isolation-policy.json` |
| `F1.23:TDI-GAP-05` | F1.23 | low | open | Static regex scanning cannot catch all custom or obfuscated PII | `docs/test-data-isolation-policy.json` |
| `F1.23:TDI-GAP-06` | F1.23 | low | open | Staged CI workflow remains inactive under NO_GIT_REPO | `docs/test-data-isolation-policy.json` |
| `F1.17:TC-GAP-01` | F1.17 | medium | open | ESLint, Prettier, and Biome are not installed | `docs/toolchain-command-registry.json` |
| `F1.17:TC-GAP-02` | F1.17 | medium | open | Staged CI workflow covers F1.01–F1.05 standalone scripts only and is inactive | `docs/toolchain-command-registry.json` |
| `F1.17:TC-GAP-03` | F1.17 | medium | open | Package manager and lockfile duality (bun.lock vs npm commands) | `docs/toolchain-command-registry.json` |
| `F1.17:TC-GAP-04` | F1.17 | low | open | No engines field declared in package.json | `docs/toolchain-command-registry.json` |
| `F1.17:TC-GAP-05` | F1.17 | low | open | scripts.test covers 23 pinned legacy files (OBS-P3713-02) | `docs/toolchain-command-registry.json` |
| `F1.17:TC-GAP-06` | F1.17 | medium | open | No automated CVE/SBOM scanner integrated into local toolchain | `docs/toolchain-command-registry.json` |
| `F1.12:TX-GAP-01` | F1.12 | unspecified | open | No live PostgreSQL driver, ACID transactions, migrations, or RLS policies | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-02` | F1.12 | unspecified | open | Disjoint StockLedgerRepository and ReservationRepository transactions | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-03` | F1.12 | unspecified | open | No durable transactional outbox table, relay worker, or consumer inbox store | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-04` | F1.12 | unspecified | open | No durable idempotency store or cross-process concurrency locks | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-05` | F1.12 | unspecified | open | No live invoice persistence schema, duplicate invoice authority, or tax determination engine | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-06` | F1.12 | unspecified | open | Warehouse posting disabled and distribution reconciliation KPI module unmounted | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-07` | F1.12 | unspecified | open | Zero event subscribers wired and non-durable in-memory event bus | `docs/transaction-consistency-standards.json` |
| `F1.12:TX-GAP-08` | F1.12 | unspecified | open | Human owner handles pending and no remote Git hosting repository | `docs/transaction-consistency-standards.json` |
| `F1.14:TS-GAP-01` | F1.14 | unspecified | open | Four compiler hardening options not yet enabled | `docs/type-safety-policy.json` |
| `F1.14:TS-GAP-02` | F1.14 | unspecified | open | 667 pre-existing 'as unknown as' double assertions in production code | `docs/type-safety-policy.json` |
| `F1.14:TS-GAP-03` | F1.14 | unspecified | open | allowJs and skipLibCheck remain enabled in tsconfig.json | `docs/type-safety-policy.json` |
| `F1.14:TS-GAP-04` | F1.14 | unspecified | open | Runtime schema validation gap at external boundaries | `docs/type-safety-policy.json` |
| `F1.14:TS-GAP-05` | F1.14 | unspecified | open | Test-suite unsafe type debt (informational) | `docs/type-safety-policy.json` |
| `F1.14:TS-GAP-06` | F1.14 | unspecified | open | Human owner handles pending for exception governance | `docs/type-safety-policy.json` |
| `F1.18:UT-GAP-01` | F1.18 | low | open | Vitest and Jest are not installed | `docs/unit-testing-policy.json` |
| `F1.18:UT-GAP-02` | F1.18 | medium | open | No repo-wide coverage baseline or CI coverage threshold gate yet | `docs/unit-testing-policy.json` |
| `F1.18:UT-GAP-03` | F1.18 | medium | open | No mutation-testing engine installed | `docs/unit-testing-policy.json` |
| `F1.18:UT-GAP-04` | F1.18 | low | open | scripts.test covers 23 pinned legacy files (OBS-P3713-02) | `docs/unit-testing-policy.json` |
| `F1.18:UT-GAP-05` | F1.18 | medium | open | Staged CI workflow inactive and runs only 6 foundation test files directly | `docs/unit-testing-policy.json` |
