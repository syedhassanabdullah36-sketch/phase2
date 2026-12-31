# DISTROVA — Integration Testing Infrastructure (F1.19)

Authoritative machine-readable policy: `docs/integration-testing-policy.json` (`f1.19.v1`).
Automated validator: `node scripts/verify-integration-testing.mjs` (`npm run verify:integration-testing`), integrated into `scripts/verify-architecture.mjs` under rule ID `INTEGRATION_TESTING`.

## 1. Integration Scope & Fidelity Classifications

Reusing F1.18 conventions (`node:test`, `node:assert/strict`, `tsx --test`, `scripts/run-all-tests.mjs`):

| Classification | Count | Scope |
| --- | --- | --- |
| `MODULE_TO_MODULE` | `12` | Cross-domain/cross-module interactions and compatibility adapters |
| `SERVICE_BOUNDARY` | `8` | Express router HTTP, auth/security, validation, and envelope tests |
| `CONFIG_AND_INFRASTRUCTURE` | `3` | Production bundle boot (`startup.test.ts`), env validation, foundation contract |
| `PERSISTENCE_BOUNDARY` | `0` real DB | Real database tests empty until PostgreSQL/SQLite drivers are installed |

**Fidelity labels (strictly enforced):**
- `REAL_RUNTIME_VERIFIED`: Executes real built server process on ephemeral loopback (`tests/startup.test.ts`).
- `IN_PROCESS_REAL_MODULE`: Executes real in-process routers, services, and cross-domain modules without mocking the target boundary.
- `CONTROLLED_TEST_DOUBLE`: In-memory doubles/adapters; **never** labeled as real DB or broker integration.
- `UNAVAILABLE_FAIL_CLOSED`: Real backing infrastructure is absent (`UnavailablePostgresDriverAdapter`).

## 2. Verified Infrastructure Reality

- **NOT installed / NOT operational:** PostgreSQL (`pg` / `drizzle-orm`), SQLite (`better-sqlite3` / `sqlite3`), Redis, durable message broker, transactional outbox.
- **Present as in-process primitives only:**
  - `server/db/unitOfWork.ts`: driver-agnostic contract, `realPostgresVerified: false`, default `UnavailablePostgresDriverAdapter` failing closed with `NO_AUTHORITATIVE_DATABASE`.
  - `server/events/eventBus.ts`: in-memory `DomainEventBus` (deduplication `Set` capped at `5000` keys; no durable outbox).
- **Real DB integration tests count:** **`0`** (explicitly recorded honestly).

## 3. Contract Traceability (`F1.06`–`F1.12`)

- `F1.06` → `docs/module-interaction-contracts.json` (`41` interactions)
- `F1.07` → `docs/internal-api-standards.json` (`22` interfaces)
- `F1.08` → `docs/api-contract-governance.json` (`20` schemas)
- `F1.09` → `docs/api-versioning-compatibility.json`
- `F1.10` → `docs/sync-communication-standards.json`
- `F1.11` → `docs/async-events-standards.json`
- `F1.12` → `docs/transaction-consistency-standards.json`

## 4. Setup, Teardown, Isolation & External Service Policy

- Production service calls are **prohibited** in automated tests; only synthetic fixtures and local loopback (`127.0.0.1` / `localhost` / `example.com` / `example.invalid`) are permitted.
- Spawned processes (`tests/startup.test.ts`) bind ephemeral port `127.0.0.1:0`, terminate deterministically via `SIGTERM` (with `SIGKILL` fallback) in `finally`, and verify `databases[].connectionStatus === 'not_connected_unverified'`.
- Temporary files/dirs must live under `os.tmpdir()` and be removed in `finally`.
- Run targeted startup integration via `npm run test:start`, P5 contracts via `npm run test:p5`, or full deterministic discovery via `npm run test:all` (`scripts.test` remains pinned at `23` files, `OBS-P3713-02`).

## 5. Failure, Resilience & Tenant-Isolation Status

- **Failure propagation:** Verified in-process and over HTTP (`4xx`/`5xx`/`501`).
- **Timeout handling:** Startup readiness timeout verified (`waitForHealth` in `tests/startup.test.ts`); downstream network timeouts await live integrations.
- **Duplicate request / idempotency:** Verified in-process only; durable DB-backed idempotency pending PostgreSQL (`IT-GAP-01`).
- **Partial failure & rollback:** Covered via `UnitOfWork` doubles only; real SQL ACID rollback NOT verified (`IT-GAP-02`).
- **Tenant isolation:** Verified in-process and in `UnitOfWork` guards; PostgreSQL RLS NOT verified (`IT-GAP-02`).

## 6. Automated Validator Checks (`scripts/verify-integration-testing.mjs`)

1. `integration_policy_schema`: Validates `policyVersion`, 4 classifications, fidelity levels, isolation policy, resilience scenarios, and gaps.
2. `infrastructure_honesty_and_fidelity`: Cross-checks `package.json` dependencies; fails if policy claims uninstalled DB/Redis/broker drivers are installed or labels tests as `REAL_DATABASE_INTEGRATION` without a real driver.
3. `contract_traceability`: Verifies all referenced `F1.06`–`F1.12` JSON files exist.
4. `registered_suite_integrity`: Ensures all `23` registered suites exist under `tests/`, obey naming rules, have no duplicates, and carry valid classifications/fidelities.
5. `external_service_and_isolation_safety`: Rejects non-local/non-reserved external URLs in registered suites and verifies `tests/startup.test.ts` retains ephemeral port, `SIGTERM` teardown, and `not_connected_unverified` assertion.
6. `legacy_and_runner_preservation`: Preserves `scripts.test` (`23` files, `OBS-P3713-02`), `scripts['test:all']` invoking `scripts/run-all-tests.mjs`, and `forbidProductionServiceCalls: true`.

## 7. Known Open Gaps (`IT-GAP-01`–`IT-GAP-06`)

- **`IT-GAP-01` (high):** No live PostgreSQL driver (`pg` / `drizzle-orm`) or server installed (`RC-DB-01`, `OD-IR-01..06`).
- **`IT-GAP-02` (high):** Real SQL ACID rollback, RLS, and `SELECT ... FOR UPDATE` locking cannot be integration-tested yet.
- **`IT-GAP-03` (medium):** No SQLite driver, Redis, or durable message broker / transactional outbox installed.
- **`IT-GAP-04` (medium):** No recorded sandbox replay suite for external SaaS / Gemini API integrations.
- **`IT-GAP-05` (low):** No standalone `test:integration` npm script separate from `test:start`, `test:p5`, and `test:all`.
- **`IT-GAP-06` (medium):** `.github/workflows/governance-check.yml` remains staged/inactive (`NO_GIT_REPO`).
