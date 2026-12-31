# DISTROVA — API Contract & Schema Governance

- **Task Reference:** `F1.08` — API Contract & Schema Governance
- **Predecessors:** `F1.01`–`F1.07` (`ACCEPTED — PASS`)
- **Machine-Readable Policy & Registry:** `docs/api-contract-governance.json` (`f1.08.v1`)
- **Validator Command:** `npm run verify:contracts` (`node scripts/verify-api-contracts.mjs`, also executed automatically by `npm run verify:architecture` when the file exists)

> **Evidence Boundary:** All `20` registered schemas (`SC-01`–`SC-20`) are verified TypeScript static contracts on disk. Zero OpenAPI, JSON Schema, Protobuf, or Avro artifacts are claimed to exist.

---

## 1. Separate Governance Profiles (`3`)

| Profile | Format | Unknown Fields | Nullability | Error Format | Evolution Policy |
| --- | --- | --- | --- | --- | --- |
| **`EXTERNAL_REST_API`** (`5` schemas) | `TYPESCRIPT_STATIC_CONTRACT` | Reject unknown command fields; clients ignore additive response fields. | Explicit `null` for intentional absence; `?` for conditional metadata. | `ApiError` (`ApiErrorCode` + `meta.requestId`). | Additive-only; breaking changes require major version or new endpoint. |
| **`INTERNAL_APPLICATION_INTERFACE`** (`10` schemas) | `TYPESCRIPT_STATIC_CONTRACT` | Reject/strip at boundary; no silent pass. | Distinguish omitted `?` from explicit `null`; never coerce missing data to `0`. | Domain `ErrorCode` enum or typed `null`/result. | Additive-only without `BREAKING_CONTRACT` approval. |
| **`ASYNCHRONOUS_EVENT_CONTRACT`** (`5` schemas) | `TYPESCRIPT_STATIC_CONTRACT` | Tolerant reader on consumer; strict on producer. | Envelope metadata (`eventId`, `eventType`, `schemaVersion`, `sourceDomain`, `tenantId`, `actorId`, `occurredAt`, `correlationId`, `idempotencyKey`) required non-null. | `PublishResult` dedupe (`MAX_SEEN_KEYS = 5000`); DLQ pending `OD-IR-03`/`T0`. | Integer `schemaVersion`; additive-only within version. |

---

## 2. Schema Rules (`CG-01`–`CG-10`) & Evolution Matrix

- **Rules:** Explicit request/response schemas (`CG-01`), naming/types/paisa-`bigint`/scaled-quantity constraints (`CG-02`), required vs. nullable semantics (`CG-03`), boundary validation & safe serialization (`CG-04`), standard error envelopes (`CG-05`), single F1.04 owner + consumer/F1.06 traceability (`CG-06`), documentation/discoverability & frozen legacy barrel (`CG-07`), unknown-field handling (`CG-08`), deprecation lifecycle (`CG-09`), and enum expansion / breaking-change governance (`CG-10`).
- **Evolution Classifications:** `NON_BREAKING`, `CONDITIONALLY_BREAKING` (including enum expansion), and `BREAKING` (renames, removals, type/unit/nullability flips, tightened validation).

---

## 3. Coverage & Open Gaps (`CG-GAP-01`–`CG-GAP-06`)

- **Registered Schemas:** `20` verified entries (`SC-01`–`SC-20`): `17` `IMPLEMENTED`, `3` `CONTRACT_ONLY` (`ReservationRecord`, `SalesCommandCentreReadModel`, `SyncEnvelope`).
- **Owner Handles:** `20/20` marked `PENDING_OWNER_ASSIGNMENT` (`OD-IR-10`).
- **Open Gaps:** No generated OpenAPI/JSON Schema/Protobuf artifacts (`CG-GAP-01`), no automated cross-version schema diff tool (`CG-GAP-02`), no durable event registry/outbox/subscribers (`CG-GAP-03`), `SalesCommandCentre` DTOs under `server/sales/` (`BE-02`/`BE-03`, `CG-GAP-04`), unverified PostgreSQL & unmounted `OBS-P3713-03` (`CG-GAP-05`), and pending owner handles under `NO_GIT_REPO` (`CG-GAP-06`).
