# DISTROVA — Module Interaction & Dependency Architecture

- **Task Reference:** `F1.06` — Module Interaction & Dependency Architecture
- **Predecessors:** `F1.01`–`F1.05` (`ACCEPTED — PASS`)
- **Machine-Readable Contracts:** `docs/module-interaction-contracts.json` (`f1.06.v1`)
- **Validator Command:** `npm run verify:interactions` (`node scripts/verify-interactions.mjs`, also executed automatically by `npm run verify:architecture` when the contracts file exists)

> **Evidence Boundary:** Built directly from the `23`-module `F1.04` ownership registry and `F1.03` dependency policy (`AB-01`–`AB-13`, `AE-01`–`AE-08`, `BE-01`–`BE-04`). Zero unverified business APIs, events, owners, or 20-domain 1:1 mappings are assumed.

---

## 1. Interaction Classification Summary (`41` Verified Records)

| Classification | Count | Status | Representative Evidence |
| --- | :---: | :---: | --- |
| **`ALLOWED_DIRECT_DEPENDENCY`** | `11` | `IMPLEMENTED` | Composition root (`server/app.ts`) → modules/routers; `components` → `services` → `shared`; `middleware` → `shared`. |
| **`CONTROLLED_INTERFACE_DEPENDENCY`** | `9` | `IMPLEMENTED` | `inventory` → `catalogue` type/resolver interfaces; all **8** `F1.03` type-only exceptions (`AE-01`–`AE-08`). |
| **`READ_ONLY_DATA_ACCESS`** | `6` | `IMPLEMENTED` | Typed HTTP clients consuming `/api/catalogue`, `/api/inventory`, `/api/warehouses`, `/api/distribution`, `/api/intelligence`, `/api/cost-intelligence`, `/api/sales-command-centre`; injected `baseUnitResolver`. |
| **`EVENT_BASED_INTERACTION`** | `2` | `IMPLEMENTED` *(publish only)* | `catalogue` (5 services) & `inventory` (`service.ts:559`) publish to in-memory `domainEventBus` (`0` subscribers wired). |
| **`PROHIBITED_DEPENDENCY`** | `6` | `PROHIBITED` | Reverse `shared`→`server` (`AB-01`), `services`→`components` (`AB-05`), cross-domain runtime (`AB-06`), AI ledger mutation, `db`→`modules` runtime (`AB-13`), `server`→`client` (`AB-03`). |
| **`UNRESOLVED_RELATIONSHIP`** | `7` | `UNRESOLVED` | Transactional outbox/subscribers (`OD-IR-03`/`T0`), PostgreSQL adapter (`OD-IR-01..06`), baseline debt `BE-01`–`BE-03`, unmounted `OBS-P3713-03`, absent 20-domain/7-engine catalogs (`WP1-OD-03`/`04`). |

---

## 2. Core Interaction Rules

1. **Provider & Consumer Responsibilities:** Providers expose typed public interfaces or versioned HTTP envelopes and fail closed (`401`/`403`/`501`). Consumers handle explicit unavailable/error states without substituting `0` for missing data.
2. **Cross-Module Data Access:** Zero direct mutation of another module's authoritative repository/state. Cross-module reads use injected interfaces (`baseUnitResolver`) or HTTP API envelopes.
3. **Dependency Direction & Cycle Prevention:** `components` → `services` → `shared`; `server` → `shared`; `server/app.ts` → bounded modules. Zero runtime circular dependencies (`AB-09`); pre-existing type-only cycle `OBS-P3713-01` remains honestly tracked as `BE-04`.
4. **Failure & Timeout Boundaries:** Express applies a `100kb` JSON limit, fail-closed auth/policy guards, and sanitized `globalErrorHandler`. `src/services/taxonomyClient.ts` applies `AbortController` stale-response cancellation; other browser clients currently rely on fetch defaults. `DomainEventBus` is in-memory (`MAX_SEEN_KEYS = 5000`, sequential dispatch, **no** transactional outbox rollback).

---

## 3. Preserved Deliverables & Open Items

- **Preserved untouched:** All `F1.01`–`F1.05` deliverables, `AB-01`–`AB-13`, `BE-01`–`BE-04`, `AE-01`–`AE-08`, `OBS-P3713-02`, `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `realPostgresVerified = false`, and `AI_AUTHORITY_MODE=advisory_only`.
- **Owner handles:** All `41` interaction records carry `PENDING_OWNER_ASSIGNMENT` (`OD-IR-10`).
- **Pre-existing type-only cycle (`BE-04` / `OBS-P3713-01`):** Preserved and tracked in `docs/architecture-boundary-policy.json` (not duplicated as a module-to-module edge).
