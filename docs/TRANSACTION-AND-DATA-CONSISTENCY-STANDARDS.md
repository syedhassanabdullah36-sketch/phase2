# DISTROVA — Cross-Module Transaction & Data Consistency Standards (`f1.12.v1`)

Machine-readable source of truth: `docs/transaction-consistency-standards.json`  
Validator: `npm run verify:transactions` (`scripts/verify-transactions.mjs`), integrated into `scripts/verify-architecture.mjs`.

## 1. Purpose & Honesty Boundary
This standard defines enforceable transaction ownership, cross-module consistency models, financial/inventory integrity safeguards, and authoritative data-ownership restrictions across DISTROVA, anchored to `F1.03`–`F1.11` registries and verified source code.

**Non-claims enforced by tooling:**
- `realPostgresVerified: false` — no PostgreSQL driver, migrations directory, or live RLS is active (`RC-DB-01`, `OD-IR-01..06`).
- `distributedTwoPhaseCommitAllowed: false` — no 2PC/XA or distributed ACID guarantees exist.
- `crossModuleAcidClaimAllowed: false` and `crossRepositoryAtomicClaimAllowed: false` — disjoint repositories (`StockLedgerRepository` and `ReservationRepository`) do **not** share a live ACID transaction (`P3_5_HIGH_01_UNRESOLVED`).
- `transactionalOutbox`, `consumerInboxDedupe`, `durableIdempotencyStore`, `invoiceAndFinancialPostingPersistence`, and `liveTaxDeterminationEngine` are all `NOT_IMPLEMENTED`.

## 2. Transaction Ownership
- **Single-module boundaries (`6`):**
  - `TX-BOUND-01` — `mod.core-distribution.catalogue`: Product & taxonomy mutations (`IMPLEMENTED_IN_MEMORY`).
  - `TX-BOUND-02` — `mod.core-distribution.inventory`: Append-only stock ledger posting & reversal (`IMPLEMENTED_IN_MEMORY`).
  - `TX-BOUND-03` — `mod.core-distribution.inventory`: Reservation lifecycle & allocation store (`IMPLEMENTED_IN_MEMORY`, disjoint from ledger tx).
  - `TX-BOUND-04` — `mod.server.db`: Driver-agnostic `TransactionalUnitOfWork` 7-tier lock skeleton (`IMPLEMENTED_CONTRACT_ONLY`, `realPostgresVerified: false`).
  - `TX-BOUND-05` — `mod.server.sales`: Sales order & invoice eligibility governance `p6.15.v1` (`CONTRACT_ONLY_NON_PERSISTENT`).
  - `TX-BOUND-06` — `mod.server.warehouse`: Non-posting warehouse governance helpers (`PURE_GOVERNANCE_NON_POSTING`, `WAREHOUSE_POSTING_DISABLED`).
- **Permitted cross-module coordination (`3`):**
  - `COORD-01`: Fail-closed two-repository guard in `ReservationLedgerCoordinator` (`fail_closed_require_atomic_tx` default; local-only mode explicitly sets `atomicityGuaranteed: false`, `isProductionSafe: false`).
  - `COORD-02`: Composition-root read-only adapter injection (`IX-25`, `baseUnitResolver`).
  - `COORD-03`: Type-only `LedgerLockKey` reuse between `server/db/unitOfWork.ts` and `inventory/repository.ts` (`IX-17`, `AE-05`).

## 3. Data Consistency Models
1. **`STRONG_WITHIN_TRANSACTION`**: Atomic within a single owning module's transaction boundary (currently in-memory or contract-only; no live PostgreSQL ACID).
2. **`EVENTUAL_ASYNC_BOUNDARY`**: Cross-module updates via `DomainEventEnvelope` with idempotent consumers (`F1.11`, `exactlyOnceClaimAllowed: false`; currently non-durable bus with `0` wired subscribers).
3. **`READ_MODEL_PROJECTION`**: Derived read-only balance/visibility projections checkpointed via `sourceMaxSequence`, rebuildable and reconcilable read-only without mutating the authoritative ledger.

## 4. Core Transaction & Integrity Rules
- **`TC-01` Atomicity & Rollback:** Atomic commit bundles (`LedgerCommitBundle`), fail-closed rollback, `connectionDiscarded: true` on rollback failure, `AsyncLocalStorage` nested-transaction blocking.
- **`TC-02` Idempotent Writes:** Scoped `[tenantId, operation, idempotencyKey]` with `requestHash` conflict checks (durable store pending `RC-IDEM-01`).
- **`TC-03` Duplicate Prevention:** Target PostgreSQL unique constraints for idempotency keys, per-product sequences, opening stock, and single reversals.
- **`TC-04` Optimistic Concurrency:** `expectedVersion` positive-integer checks on mutable taxonomy updates (target SQL `WHERE id = $1 AND tenant_id = $2 AND version = $3`).
- **`TC-05` Isolation & Lock Ordering:** Canonical 7-tier deadlock-free order in `server/db/unitOfWork.ts` subsuming P3.3 `LedgerLockKey` (`idempotency < reversal < product < batch`).
- **`TC-06` Cross-Module Referential Integrity:** No direct cross-module store mutation; validate via read-only adapters or immutable snapshot digests.

## 5. Financial & Inventory Integrity Safeguards
- **`FI-01` Immutability:** No silent edit/delete of posted stock ledger entries or finalized commercial documents.
- **`FI-02` Controlled Reversal:** Separate traceable reversal transactions with single-reversal prevention; credit notes are never silently treated as cash refunds.
- **`FI-03` Stock Traceability:** Explicit direction, positive exact `BigInt` magnitude (`QUANTITY_SCALE = 1000`, zero floats), tenant/product/sequence/correlation tracking, and batch-linked legs.
- **`FI-04` Financial Consistency:** Exact `BigInt` paisa arithmetic (`src/shared/money.ts`, zero floats); unknown tax/GST/FBR rules are never coerced to zero.
- **`FI-05` Audit & Reconciliation:** Full actor/tenant/correlation metadata, read-only reconciliation computing exact `BigInt` diffs, explicit human-authorized repairs, and `AI_AUTHORITY_MODE=advisory_only` (AI actors blocked from mutating `UnitOfWork`).

## 6. Failure Recovery, Partial Completion & Outbox/Inbox Status
- Disjoint cross-repository writes fail closed (`blocked_no_atomic_transaction`).
- Local-only two-step coordination tracks `ledger_posted_pending_reservation`, `reconciliation_required`, and `completed` without marking reservations consumed until verified ledger equality passes.
- Bounded retries (`maxRetries` 0–5) apply only after clean rollback on undiscarded connections for PostgreSQL `40001` and `40P01`.
- Transactional outbox (`ALLOWED_OUTBOX_TRANSITIONS` helper only) and durable consumer inbox remain `NOT_IMPLEMENTED`, aligned with `F1.11`.

## 7. Authoritative Data Ownership Matrix
All `12/12` `authoritativeData` keys from `F1.04` (`docs/module-ownership-registry.json`) are explicitly mapped in `dataOwnershipMatrix` with owning module, authority level, consistency model, write restriction, and read access pattern.

## 8. Open Runtime Gaps (`TX-GAP-01`–`TX-GAP-08`)
- `TX-GAP-01`: No live PostgreSQL driver, ACID transactions, migrations, or RLS (`RC-DB-01`, `OD-IR-01..06`).
- `TX-GAP-02`: Disjoint stock ledger and reservation repositories (`P3_5_HIGH_01_UNRESOLVED`).
- `TX-GAP-03`: No durable transactional outbox or consumer inbox (`EV-GAP-01`, `EV-GAP-02`, `OD-IR-03`, `OD-IR-T0`).
- `TX-GAP-04`: No durable idempotency store (`RC-IDEM-01`) or multi-process projection locks.
- `TX-GAP-05`: No live invoice persistence schema, duplicate invoice authority, or tax determination engine (`P6-OD-04`, `P6-OD-05`).
- `TX-GAP-06`: `WAREHOUSE_POSTING_DISABLED` active and `distributionReconciliationRecoveryKpi.ts` unmounted (`OBS-P3713-03`).
- `TX-GAP-07`: Zero wired event subscribers on non-durable in-memory `DomainEventBus` (`EV-GAP-04`).
- `TX-GAP-08`: Human owner handles pending under `NO_GIT_REPO` (`OD-IR-10`).
