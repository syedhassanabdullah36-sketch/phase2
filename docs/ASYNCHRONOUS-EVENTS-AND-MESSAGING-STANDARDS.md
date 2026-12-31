# DISTROVA — Asynchronous Events & Messaging Standards

- **Task Reference:** `F1.11` — Asynchronous Events & Messaging Standards
- **Predecessors:** `F1.01`–`F1.10` (`ACCEPTED — PASS`)
- **Machine-Readable Policy & Registry:** `docs/async-events-standards.json` (`f1.11.v1`)
- **Validator Command:** `npm run verify:events` (`node scripts/verify-async-events.mjs`, also executed automatically by `npm run verify:architecture` when the file exists)

> **Evidence Boundary:** No message broker or dependencies are added in F1.11. Outbox, consumer inbox, dead-letter queue, replay, and retry workers are **NOT** claimed as implemented.

---

## 1. Event Classifications & Envelope Requirements

- **Classifications (`4`):** `DOMAIN_EVENT`, `INTEGRATION_EVENT`, `INTERNAL_ASYNC_COMMAND`, `NOTIFICATION`.
- **Required `DomainEventEnvelope` Fields (`src/shared/events.ts`):** `eventId`, `eventType`, `schemaVersion` (integer), `sourceDomain`, `tenantId`, `actorId`, `occurredAt`, `correlationId`, `idempotencyKey`, `payload` (optional: `causationId`).
- **Security & Tenant Isolation:** Every envelope requires non-empty `tenantId`/`actorId`; no secrets, tokens, or unapproved PII in payloads; AI events remain strictly `advisory_only`.

---

## 2. Delivery Semantics & Infrastructure Status

- **Prohibited Claim:** `exactlyOnceClaimAllowed: false` — distributed exactly-once claims are explicitly forbidden.
- **Target Model:** `at-least-once` delivery + idempotent consumers (`effectively-once` processing keyed by `[tenantId, eventType, idempotencyKey]`).
- **Current Runtime Reality (`server/events/eventBus.ts`):**
  - `inMemoryEventBus`: **`IMPLEMENTED_IN_MEMORY`** (sequential dispatch, `MAX_SEEN_KEYS = 5000` dedupe, **`0` subscribers wired**)
  - `transactionalOutbox`: **`NOT_IMPLEMENTED`** *(pure helper literals exist only in `server/warehouse/reliabilityFoundation.ts`)*
  - `consumerInboxDedupe`: **`NOT_IMPLEMENTED`**
  - `deadLetterAndPoisonMessageIsolation`: **`NOT_IMPLEMENTED`**
  - `replayAndRecoveryPipeline`: **`NOT_IMPLEMENTED`**
- **Compatibility:** Aligned with `F1.08` (`CG-10`) and `F1.09` (`INTEGER_SCHEMA_VERSION_ENVELOPE`).

---

## 3. Verified Event Emitters (`6`) & Open Gaps (`EV-GAP-01`–`EV-GAP-06`)

- **Verified Emitters (`6`, all `DOMAIN_EVENT`, `IMPLEMENTED_IN_MEMORY`, `0` subscribers, `PENDING_OWNER_ASSIGNMENT`):**
  - `EV-01` `ProductCatalogueService` (`catalogue/service.ts`, `IX-26`, `SC-19`)
  - `EV-02` `CategoryService` (`catalogue/categories/service.ts`, `IX-26`, `SC-09`)
  - `EV-03` `UnitService` (`catalogue/units/service.ts`, `IX-26`, `SC-09`)
  - `EV-04` `PackagingService` (`catalogue/packaging/service.ts`, `IX-26`, `SC-09`)
  - `EV-05` `BarcodeService` (`catalogue/barcodes/service.ts`, `IX-26`, `SC-09`)
  - `EV-06` `StockLedgerService` (`inventory/service.ts`, `IX-27`, `SC-20`)
- **Proposed Events:** `0` fabricated entries (`proposedEvents: []`).
- **Open Gaps:** No transactional outbox (`EV-GAP-01`), no durable consumer inbox (`EV-GAP-02`), no live DLQ/poison-message isolation/retry worker (`EV-GAP-03`), `0` wired subscribers (`EV-GAP-04`), no retention/replay pipeline or upcasters (`EV-GAP-05`), and pending owner handles under `NO_GIT_REPO` (`EV-GAP-06`, `OD-IR-10`).
