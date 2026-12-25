# DISTROVA P5 — Reliability, Security and Failure Model

**Date:** 2026-12-24  
**Version:** `p5.reliability.v1`  
**Honesty Rule:** Process-local locks, JavaScript `Map`s, and `inMemory*Repository.ts` implementations are **NOT** distributed reliability. Where durable infrastructure is absent, this document defines the **safe pure contract boundary** and the **exact measurable infrastructure prerequisite**.

---

## 1. Failure-Mode & Recovery Matrix

| Failure Mode | Pure Contract Invariant / Guard (P5 Scope) | Safe Failure Behavior | Required Durable Infrastructure Prerequisite |
|---|---|---|---|
| **Concurrent party creation** | Validate `(tenantId, normalizedKey)` & `idempotencyKey` against caller-supplied set; explicitly flag `uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY'`, `isDatabaseUnique: false`. | Emit `DUPLICATE_CANDIDATE_OR_CONFLICT` / `REPLAY_CHECK_LOCAL_ONLY`; never silently overwrite or pick a winner. | PostgreSQL `UNIQUE` constraints + transactional serializable/advisory-lock creation (`PRODUCTION_BLOCKER_A`). |
| **Duplicate & conflicting identities** | Canonical pair ordering (`sourcePartyId < candidatePartyId`); conflicting `(namespace, code)` mappings fail closed as `CONFLICTING_EXTERNAL_REF`; shared phone alone never triggers auto-merge. | Quarantine candidate into `DuplicateCandidate` (`status: 'open'`); require human SoD resolution. | DB-backed external-ID unique index + global fuzzy search index (GIN/trigram). |
| **Stale updates (lost update)** | Require `expectedVersion: number` on every mutation contract; reject `actualVersion !== expectedVersion` with `VERSION_CONFLICT`. | Reject mutation cleanly; return current version ref without merging fields silently. | PostgreSQL `UPDATE ... WHERE version = $expected` optimistic locking (`PRODUCTION_BLOCKER_A`). |
| **Cross-tenant access** | Require `TenantContext.source === 'auth_token'` (reject `header_unverified`); verify `principal.tenantId === target.tenantId === record.tenantId` on every entity, link, contact, address, and query. | Hard `BLOCKED` / `TENANT_MISMATCH` with zero data leakage (do not echo foreign record names/IDs). | PostgreSQL Row-Level Security (RLS) + server-verified auth session (`MW-GAP-10`). |
| **Cross-warehouse access** | Reuses P3.6/P3.7 `WarehouseAccessGrant` (`explicit_allowlist`, `source: 'server_verified_allowlist'`). | Missing or unauthorized grant fails closed (`WAREHOUSE_ACCESS_DENIED`). | Persisted DB-backed warehouse grant table (`MW-GAP-10`). |
| **Replayed verification / import operations** | Envelope carries `(tenantId, idempotencyKey, payloadChecksum)`; same key + same checksum → idempotent `REPLAY_NO_OP`; same key + different checksum → hard `REPLAY_PAYLOAD_MISMATCH`. | Zero duplicate state transitions or duplicate lineage entries inside contract evaluation. | Durable PostgreSQL idempotency ledger (`PRODUCTION_BLOCKER_B`). |
| **Partial import failures** | Row-level validation classifies each row independently (`accepted` / `duplicate_skipped` / `conflict_quarantined` / `invalid_rejected`); never drops or mutates valid rows silently. | Deterministic batch report with exact row counts + per-row provenance & error codes; all-or-nothing vs partial commit mode explicit in contract (`POLICY_REQUIRED` for operational policy). | Transactional staging tables + resumable batch checkpoint table. |
| **Unknown transaction outcomes (timeout/crash)** | Mutation envelope includes `outcomeState: 'UNKNOWN_PENDING_RECONCILIATION'` when caller cannot confirm commit. | Never blindly retry mutating operation without original `idempotencyKey`; route to reconciliation check. | Durable outbox/idempotency lookup + PostgreSQL commit verification. |
| **Audit / event delivery failure** | Every mutating contract emits a deterministic `PartyAuditEventEnvelope` (`isPersistedAuditRecord: false`, `deliveryStatus: 'EMITTED_CONTRACT_ONLY'`). | Contract marks `auditPersistenceRequired: true`; live execution **must fail closed** if audit sink cannot commit (no silent fire-and-forget). | Transactional outbox + append-only PostgreSQL audit sink (`NO_PERSISTED_AUDIT_SINK`). |
| **Relationship suspension & historical references** | `suspended`/`blocked`/`inactive`/`archived` block **new** transactional eligibility only; historical POs/GRNs/invoices/orders remain readable with original `partyId`, `relationshipVersionId`, and snapshot. | Explicit `INELIGIBLE_*` decision; zero retroactive mutation of historical records or cross-role contagion between supplier and customer. | Immutable snapshot retention + foreign-key `RESTRICT` (never `ON DELETE CASCADE`). |
| **Missing vs explicit-zero intelligence inputs** | Reuse P3.10.9 `EvidenceCompletenessState` & P4.14-R2/R3 rules: `null` / partial-null paired metrics → `UNAVAILABLE_MISSING_HISTORY` or `PARTIAL` (never `?? 0n` or `EXPLICIT_ZERO`). | Explicit `isExplicitZero: boolean`, `isZeroCoercedFromMissing: false`, `completeness` parity across KPIs and summaries. | Verified historical data feed + period snapshot store. |

---

## 2. Failure & Recovery Sequence Diagrams

### 2.1 Concurrent Create / Idempotent Replay / Unknown Outcome

```mermaid
sequenceDiagram
  participant Client as Field/API Client
  participant Contract as P5 Pure Validator
  participant DB as Future PostgreSQL (BLOCKED)
  participant Audit as Future Audit Sink (BLOCKED)

  Client->>Contract: Submit PartyCreate (idempotencyKey, checksum, auth_token)
  Contract-->>Client: Validate shape, PII, tenant, normalized keys (LOCAL ONLY)
  Note over DB,Audit: Below requires PRODUCTION_BLOCKER_A/B + NO_PERSISTED_AUDIT_SINK
  Client->>DB: BEGIN TX — check idempotencyKey
  alt Same key + same checksum
    DB-->>Client: Return stored receipt (REPLAY_NO_OP)
  else Same key + different checksum
    DB-->>Client: ROLLBACK — REPLAY_PAYLOAD_MISMATCH
  else New key + unique constraint hit
    DB-->>Client: ROLLBACK — DUPLICATE_CANDIDATE_OR_CONFLICT (quarantine)
  else New key + unique ok
    DB->>Audit: Write append-only audit event inside TX/outbox
    alt Audit write fails
      DB-->>Client: ROLLBACK — fail closed (no unaudited mutation)
    else Commit timeout / unknown outcome
      Client->>DB: Query by original idempotencyKey (never mint new key)
    end
  end
```

### 2.2 Partial Import & Offline Sync Conflict Flow

```mermaid
sequenceDiagram
  participant Offline as SQLite Field Buffer (Future)
  participant Sync as P5 SyncEnvelope Validator
  participant Auth as Future PostgreSQL Authority

  Offline->>Sync: BatchEnvelope (tenantId, idempotencyKey, checksum, rows[1..N])
  Sync->>Sync: Validate tenant, PII, __proto__, cycle, row limits
  alt Envelope invalid / checksum mismatch
    Sync-->>Offline: REJECT entire batch (no row applied)
  else Envelope valid
    loop Each row
      Sync->>Sync: Classify: accepted | duplicate_skipped | conflict_quarantined | invalid_rejected
    end
    Sync-->>Offline: Deterministic batch report (zero silent overwrites)
    Note over Auth: Conflicts escalate to manual review; offline buffer NEVER overrides PostgreSQL
  end
```

---

## 3. Security, Privacy & Governance Model

### 3.1 Tenant & Authorization Boundaries
- Reuses `TenantContext`, `AuthPrincipal`, `ActorKind`, and `evaluateGovernanceGuard` from `src/shared/security.ts`.
- **Fail-closed untrusted tenant rule:** `source === 'header_unverified'` is unconditionally rejected.
- **Role-permission matrix status:** `rolePermissionMatrixVerified` remains **`false`** across all P5 contracts until `OD-10` is ratified and enforced server-side.
- **Provisional P5 Permission Namespaces** (strictly separated, non-verified):
  - Party core: `core-distribution:party:{read,write,review,hold,merge_propose,merge_approve,split_propose,split_approve,archive}`
  - Supplier role: reuses `SUPPLIER_PROVISIONAL_PERMISSIONS` (`core-distribution:procurement:supplier:*`) verbatim from P4.3.
  - Customer role: `core-distribution:customer:{read,write,review,activate,suspend,block,archive}`
  - Intelligence/price-sensitive fields: gated separately via read permission (redacted when denied, matching P4.13 pattern).

### 3.2 Segregation of Duties (SoD) & AI Authority Lock
- **SoD enforced on:** activating a relationship, reinstating from `suspended`, escalating to `blocked`, re-evaluating from `blocked`, approving a merge/split proposal, approving internal manual verification, and archiving a blocked entity (`approverActorId !== submitterActorId`).
- **AI Actors (`ActorKind.AiAgent`):** Permanently locked to `AiAuthorityLevel.AdvisoryOnly`. AI **cannot**:
  - create or activate a canonical `PartyId`,
  - approve verification or tax declarations,
  - execute a merge or split,
  - suspend, block, reactivate, or archive a supplier/customer relationship,
  - override `DuplicateCandidate` conflicts.

### 3.3 Privacy, Redaction & Hostile-Input Defense
- **Prohibited PII:** Extends P4.3 `DISALLOWED_SUPPLIER_PII_FIELDS` (`cnic`, `nationalId`, `ssn`, `passportNumber`, `dateOfBirth`, `dob`, `homeAddress`, `personalEmail`, `personalPhone`, `bankPassword`, `bankPin`) across all P5 entities.
- **Log & error redaction:** Findings never echo raw tax IDs, phone numbers, emails, or cross-tenant record names.
- **Structural hostile-input guards:** Own `__proto__` / `constructor` / `prototype` rejection, circular reference detection, non-plain-object rejection, getter/setter accessor rejection, nesting depth cap, scanned node cap, and collection-size cap (consistent with P4.2–P4.13 patterns).
- **Restore & Reconciliation Contract:** Defines pure checksum/lineage-DAG reconciliation rules (detect orphan relationships, broken `previousVersionId` chains, cyclic `PartyIdentityLineage`, dangling `SupplierId` bridges, and missing audit sequence numbers). Actual backup/restore execution is `INFRASTRUCTURE_BLOCKED`.

*(End of P5 Reliability, Security & Failure Model.)*
