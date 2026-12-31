# DISTROVA — Synchronous Communication Standards

- **Task Reference:** `F1.10` — Synchronous Communication Standards
- **Predecessors:** `F1.01`–`F1.09` (`ACCEPTED — PASS`)
- **Machine-Readable Policy:** `docs/sync-communication-standards.json` (`f1.10.v1`)
- **Validator Command:** `npm run verify:sync` (`node scripts/verify-sync-communication.mjs`, also executed automatically by `npm run verify:architecture` when the file exists)

> **Evidence Boundary:** Zero unimplemented retries, circuit breakers, or global timeout wrappers are claimed as implemented. Every `IMPLEMENTED*` claim is backed by verified source evidence on disk.

---

## 1. Synchronous Communication Patterns (`3`)

1. **`INTERNAL_MODULE_CALL`** (`8` interactions): Composition-root wiring (`server/app.ts`) and read-only injected adapters (`baseUnitResolver`).
2. **`APPLICATION_SERVICE_INTERFACE`** (`13` interactions): In-process typed service, repository, resolver, and middleware interfaces (including `AE-01`–`AE-08` type-only links).
3. **`EXTERNAL_REST_REQUEST_RESPONSE`** (`5` interactions): HTTP JSON `/api/*` requests consuming `ApiResponse<TData>`.

Total verified coverage: **`26/26`** synchronous `F1.06` interactions (`IX-01`–`IX-19`, `IX-19B`, `IX-20`–`IX-25`).

---

## 2. Lifecycle, Reliability & Transaction Rules

- **Request Lifecycle (`6` controls):** Request/tenant context (`attachRequestContext`, `source: 'header_unverified'`), fail-closed auth (`PrincipalResolver` / `WarehouseAccessResolver`), boundary validation (`SAFE_ID_PATTERN`, `100kb` JSON limit, `requireTenantContext`, `requireIdempotencyKey`), typed response envelopes (`ApiResponse<TData>`), sanitized error classification (`ApiErrorCode`, `globalErrorHandler`), and cancellation (`AbortController` in `taxonomyClient.ts` only).
- **Reliability Controls (Honest Implementation Status):**
  - **Retry & Backoff:** `POLICY_ONLY_NOT_IMPLEMENTED` — eligible only for transient network/`502`/`503`/`504` on idempotent GETs or idempotency-keyed commands; prohibited for `400`/`401`/`403`/`404`/`405`/`409`/`413`/`501` and unkeyed mutations.
  - **Idempotency & Duplicate Protection:** `IMPLEMENTED_IN_MEMORY` (`requireIdempotencyKey` + `InMemoryIdempotencyStore` — non-durable, single-process).
  - **Circuit Breaker:** `NOT_IMPLEMENTED` — not justified for single-process in-memory calls; apply only when introducing unstable external dependencies.
  - **Timeout & Cancellation:** `IMPLEMENTED_PARTIAL` (`AbortController` in `src/services/taxonomyClient.ts` only).
- **Coupling & Dependency Chains:** Zero synchronous circular dependency chains permitted (`AB-09`); preferred max cross-module sync hop depth is `2`.
- **Transaction Ownership:** Single-module write authority exclusively; distributed atomicity and 2PC assumptions are **strictly prohibited**. `server/db/unitOfWork.ts` remains a non-operational skeleton (`realPostgresVerified = false`).

---

## 3. Open Gaps (`SYNC-GAP-01`–`SYNC-GAP-06`)

1. **`SYNC-GAP-01`:** No automated HTTP retry/backoff helper implemented.
2. **`SYNC-GAP-02`:** No circuit breaker implementation (deferred until external dependencies exist).
3. **`SYNC-GAP-03`:** Global request timeout & server `AbortSignal` propagation not standardized.
4. **`SYNC-GAP-04`:** `InMemoryIdempotencyStore` is single-process and non-durable.
5. **`SYNC-GAP-05`:** PostgreSQL `UnitOfWork` transactions remain unverified (`realPostgresVerified = false`).
6. **`SYNC-GAP-06`:** `26/26` records remain `PENDING_OWNER_ASSIGNMENT` under `NO_GIT_REPO` (`OD-IR-10`).
