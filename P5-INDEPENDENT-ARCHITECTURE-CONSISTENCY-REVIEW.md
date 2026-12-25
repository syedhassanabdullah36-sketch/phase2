# DISTROVA P5 — Independent Architecture Consistency & Readiness Review

**Date:** 2026-12-24  
**Mode:** Strictly read-only independent review. Zero modifications to the six P5 planning deliverables, source files, tests, schemas, configuration, or prior reports. No implementation started. Session 1 and P6 NOT started.  
**Protected-Path / Git Verification:** **`NOT VERIFIED — NO_GIT_REPO`** (no `.git` metadata or manifest script in workspace).

---

## 1. Overall Verdict

| Scope | Verdict | Rationale |
|---|---|---|
| **P5 Six-Document Architecture Baseline (Overall)** | **`READY WITH QUALIFICATIONS`** | Coherent domain vision, strong authority-preservation intent, honest persistence/AI boundaries, and clean P3/P4 non-duplication — **but** contains verified cross-document contradictions, P4.2 type-reuse incompatibilities, missing `Party` lifecycle/hold & intelligence specs, and session-plan dependency defects. |
| **Starting Session 01 (Read-Only Readiness Checkpoint)** | **`READY`** | Safe to execute immediately; strictly read-only. |
| **Starting Session 06+ (Pure Contract Coding)** | **`NOT READY`** *(gated)* | Blocked until High findings `P5R-F01`–`P5R-F04` and contract-affecting Medium findings `P5R-F05`–`P5R-F13` are closed inside Sessions 02–05 specs (before code is written). |
| **Operational / Production Execution** | **`BLOCKED`** | Inherited `PRODUCTION_BLOCKER_A/B`, `HIGH-01`, `WAREHOUSE_POSTING_DISABLED`, `MW-GAP-10`, `P2.4`, `I1–I14`, `OD-01`–`OD-10`, `rolePermissionMatrixVerified: false`, and `NO_PERSISTED_AUDIT_SINK` remain open. |

**Bottom line:** The six documents form an authority-safe *direction*, not yet a contradiction-free *build specification*. Resolving the documented defects inside Sessions 02–05 (no P3/P4 edits required) makes the architecture genuinely implementable and testable.

---

## 2. Executive Findings Summary

| Severity | Count | Key Themes |
|---|---|---|
| **High** | **4** (`P5R-F01`–`F04`) | Unspecified `Party` lifecycle/hold state machine & permissions; incompatible verbatim reuse of `ApprovalEvidenceRecord` & `UnresolvedPolicyInput`; empty Customer Intelligence & merged-`SupplierId` aggregation specs; Session 05/06/10/14/17/18 dependency & ordering defects. |
| **Medium** | **9** (`P5R-F05`–`F13`) | `Address` ER cardinality contradiction & missing `Contact.countryCode`; `domains.ts` `NO_AI` vs `AdvisoryOnly` conflict; invented `EvidenceCompletenessState` literals; incomplete merge/split & dual-`SupplierId` rules; omitted P4.3 commercial child entities; missing `Outlet`, `PartyAuditEventEnvelope`, reconciliation contract & conflated `SyncEnvelope`; misattributed `OD-06` / `OD-01`–`03` & missing `P5-OD` metadata; unspecified isomorphic hash algorithm; missing `PartyGovernanceNonClaims` & identity invariants. |
| **Low** | **4** (`P5R-F14`–`F17`) | Soft Session 19 test gate (`if feasible`); 5 missing P5-specific owner decision candidates (`P5-OD-09`–`13`); PK ambiguity/text-length/RTL metadata nits; 4 sequential spec-only sessions & Session 08→07 rationale note. |

**Direct Repository Verification Confirmed (no fabricated PASS):**
- `ls tests/*.test.ts | wc -l` = **`109`**; `package.json:13` `scripts.test` lists **`23`** files (`OBS-P3713-02` confirmed open).
- `server/db/schema/postgres/index.ts` and `sqlite/index.ts` both contain only `export {};`.
- Zero `PartyId`, `CustomerId`, `OutletId`, `ContactId`, or `AddressId` exports exist in `src/shared/`.
- P4.3 line citations in `P5-20-SESSION-ENGINEERING-PLAN.md` (`71-84`, `235-246`, `274-302`, `307-316`, `317-327`, `328-339`, `422-537`) match `src/shared/supplierIdentityContracts.ts` accurately.
- Collision hazard (`P414-F03`) verified: `ReceivingDiscrepancyRecord` (`custodyContracts.ts:710` vs `procurementContracts.ts:836`) and `evaluateReplenishmentRecommendation` (`purchasePlanningEngine.ts:203` vs `replenishmentRecommendationRules.ts:478`).
- `VISIBILITY_LOCALE_DIRECTION` (`unifiedDistributorVisibility.ts:70`), `EvidenceFreshnessState` (`:128`), `EvidenceCompletenessState` (`:129`), `WarehouseAccessGrant` (`securityTenantIsolationContracts.ts:221`), `SupplierEvidenceSummary` (`procurementIntelligenceContracts.ts:817`), and `CreditTermsEvidence` (`procurementContracts.ts:541`) exist at cited locations.
- **No tests or builds were executed** in this strictly read-only review (zero code changes). Prior `754/754` pass figure is cited from P4 closure baseline, not re-run here.

---

## 3. Dimension-by-Dimension Assessment

1. **Authority consistency — QUALIFIED:** Cleanly assigns single contract ownership for `Party`, `ExternalId`, `SupplierRelationship`, `CustomerRelationship`, `Contact`, `Address`, verification, merge/split, and customer intel without mutating P3/P4. Gaps: omits P4.3 commercial child records (`P5R-F09`) and `Party` non-claims (`P5R-F13`), and conflicts with `domains.ts` `NO_AI` on three bounded domains (`P5R-F06`).
2. **Entity integrity — QUALIFIED:** Strong canonical `PartyId`, dual-role separation, shared-contact `N:M`, recycled-phone risk, and no-hard-delete discipline. Gaps: `Address` ER vs table contradiction, missing `Contact.countryCode`, missing `Outlet` row, `isPrimary` exclusivity, child-`Party` vs `PartyLocation` rule, dual-`SupplierId` bridge uniqueness, and split canonical lookup (`P5R-F05`, `F08`, `F09`, `F10`, `F13`).
3. **Lifecycle completeness — INCOMPLETE (High):** `SupplierRelationship` and `CustomerRelationship` inherit the 12-edge P4.3 state machine cleanly, **but** `Party` itself and `PARTY_HOLD` lack any transition table, SoD rules, release transitions, or parent-hold-to-child-relationship interaction (`P5R-F01`), and `MergeSplitProposal` omits executor SoD & abandonment recovery (`P5R-F08`).
4. **Reliability — QUALIFIED:** Honest about absence of PostgreSQL/SQLite/durable audit (`PRODUCTION_BLOCKER_A/B`, `NO_PERSISTED_AUDIT_SINK`), strong optimistic-version/idempotency/replay/partial-import intent. Gaps: missing `PartyAuditEventEnvelope` schema, missing reconciliation DAG contract module, conflated `SyncEnvelope`, and unspecified browser-safe isomorphic hash (`P5R-F10`, `F12`).
5. **Security / privacy — QUALIFIED:** Strong `auth_token` fail-closed check, `WarehouseAccessGrant` reuse, extended `DISALLOWED_SUPPLIER_PII_FIELDS`, zero-leakage error rule, and AI mutation block. Gaps: `Party` missing `activate`/`release_hold`/`verification_approve` permissions (`P5R-F01`), `domains.ts` `NO_AI` vs `AdvisoryOnly` inconsistency (`P5R-F06`), `rolePermissionMatrixVerified: false` remains open.
6. **Commercial boundaries — PASS WITH MINOR DRIFT:** Correctly refuses to invent credit limits, pricing, schemes, tax determination, or FX conversion. Minor drift: misattributes `OD-01`–`03` and `OD-06` meanings in Gap Register (`P5R-F11`) and omits non-PKR owner decision link (`P5R-F15`).
7. **Intelligence correctness — INCOMPLETE (High):** Correctly mandates P4.14-R2/R3 partial-null & explicit-zero discipline, **but** defines zero Customer KPI formulas/denominators/inputs, zero merged-party `SupplierId` aggregation rules, and invents non-existent `EvidenceCompletenessState` literals (`P5R-F03`, `F07`).
8. **Integration compatibility — QUALIFIED (High type gap):** Correctly mandates deep imports (`P414-F03`) and bridges `catalogue.ts:22` `SupplierId`. Verified incompatibility: `ApprovalEvidenceRecord.subjectType` and `UnresolvedPolicyInput.decisionId` cannot accept P5 verbs/IDs verbatim (`P5R-F02`).
9. **20-session execution plan — QUALIFIED (High dependency gaps):** Well-scoped 15–20 min boundaries and strong adversarial test intent, but has concrete ordering/ownership gaps in Sessions 05, 06/10, 14, 17, 18, and soft Session 19 gate (`P5R-F04`, `F14`).
10. **Decision register — QUALIFIED:** Clean 5-label gap taxonomy and verbatim inherited blockers, but misattributes `OD-06` / `OD-01`–`03`, omits `Owner`/`Evidence`/`Dependencies`/`Impact` on `P5-OD-01`–`08`, and misses 5 P5 policy candidates (`P5R-F11`, `F15`).

---

## 4. End-to-End Traceability Matrix

`Requirement → Architecture component → Authority → Session → Test/acceptance → Unresolved dependency`

| Requirement | Architecture Component | Owning Authority | Session | Test / Acceptance | Unresolved Dependency |
|---|---|---|---|---|---|
| Canonical `PartyId`, legal vs trading name, hierarchy (`P5-G01`) | `Party`, `PartyAlias` | P5 Party Core | 03, 06 | `partyIdentityContracts.test.ts` (cycle, verbatim legal, bilingual) | `P5R-F01`, `F13`, `P5-OD-11`, `PRODUCTION_BLOCKER_A` |
| External ID namespaces (`P5-G09`) | `PartyExternalId` | P5 External Identity Mapping | 03, 06 | Conflicting re-binding, `isCanonicalIdentity: false` | `P5R-F16`, `P5-OD-12`, `PRODUCTION_BLOCKER_A` |
| Multi-branch / depot / outlet (`P5-G02`) | `PartyLocation`, `Address`, `OutletId` | P5 Location & Address | 06*, 10 | Copy-on-write, delete-block, EN/UR, tenant check | `P5R-F04` (S06/S10 split), `F05`, `F10` (`Outlet`) |
| Shared contacts & recycled phones (`P5-G03`, `G04`) | `Contact`, `PartyContactBinding` | P5 Contact Contracts | 09 | N:M shared binding, recycled flag, PII ban | `P5R-F05` (`countryCode`), `F13` (`isPrimary`), `P5-OD-02` |
| Independent Supplier lifecycle & `SupplierId` bridge (`P5-G06`) | `SupplierRelationship` | P5 Supplier Rel (bridges P4.3) | 04, 07 | 12-edge P4.3 matrix, SoD, AI block, `MW-GAP-10` | `P5R-F02`, `F09`, `MW-GAP-10`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO` |
| Independent Customer lifecycle (`P5-G06`) | `CustomerRelationship` | P5 Customer Rel | 04, 08 | Supplier-suspended / customer-active isolation | `P5R-F02`, `P5-OD-01`, `P5-OD-03`, `P5-OD-04` |
| Party hold & restricted status (`P5-G06`) | `PARTY_HOLD` / `Party.status` | P5 Party Core | **UNASSIGNED** | **MISSING** hold/release/contagion tests | **`P5R-F01`**, `P5-OD-10` |
| Tax declarations & manual verification (`P5-G05`) | `PartyTaxEvidence`, `PartyVerificationRecord` | P5 Verification Governance | 11 | Rejects external verified claim, SoD, expiry | `P5-OD-07` (`OD-06` decoupled per `P5R-F11`), `P5R-F02` |
| Duplicate detection & merge/split lineage (`P5-G12`) | `DuplicateCandidate`, `MergeSplitProposal`, `PartyIdentityLineage` | P5 Identity Resolution | 11 | `source < target`, cycle reject, SoD, no hard delete | `P5R-F02`, `F08`, `P5-OD-09`, `PRODUCTION_BLOCKER_A` |
| Commercial term references (`P5-G07`) | `CommercialProfileRef` | P5 Commercial Boundary (refs P4.2/P4.4) | 12 | Non-overlapping window, non-PKR unresolved | `P5R-F02`, `F09`, `P5-OD-04`, `P5-OD-13`, `OD-04`–`OD-06` |
| Relationship version history (`P5-G07`) | `RelationshipVersionSnapshot` | P5 Relationship History | 13 | Version gap, broken chain, `asOfIso`, hash | `P5R-F12` (isomorphic hash), `NO_PERSISTED_AUDIT_SINK` |
| Supplier performance bridge | `partySupplierPerformanceBridge.ts` | Read-only ref → P4.13 | 14 | Zero KPI recomputation, redaction, lineage | `P5R-F03`, `P5R-F04` (add S11 dep), `OD-10` |
| Customer service intelligence | `partyCustomerIntelligenceContracts.ts` | P5 Customer Intelligence | 15 | Missing/partial-null/explicit-zero, EN/UR | **`P5R-F03`** (define KPIs first), `P5-OD-08`, `OD-10` |
| Bulk import & offline sync (`P5-G08`) | `PartyImportBatch`, `SyncEnvelope` | P5 Import & Offline (`DigitalOperations`) | 16 | Replay same/diff checksum, partial failure, cap | `P5R-F10` (split schemas), `P5-OD-05`, `PRODUCTION_BLOCKER_B` |
| Security, privacy, RBAC & audit (`P5-G11`, `G14`) | `PartyAuditEventEnvelope`, redaction, RBAC | P5 Security & Audit | 05*, 17 | Untrusted header, zero leakage, AI lock | `P5R-F04` (move envelope to S05), `F06`, `rolePermissionMatrixVerified: false`, `NO_PERSISTED_AUDIT_SINK` |
| Reconciliation & restore DAG (`P5-G15`) | **NO CONTRACT MODULE** | P5 Reliability | 19 | Orphan/cycle/chain/bridge DAG tests | **`P5R-F10`**, `PRODUCTION_BLOCKER_A` |
| Bilingual EN/UR search (`P5-G16`, `G17`) | Normalizer + `MAX_PARTY_SEARCH_RESULTS = 100` | P5 Party Core + P3.10 locale | 03, 06, 10, 15 | Urdu folding, zero `.localeCompare()`, `dir` | `INFRASTRUCTURE_BLOCKED` (GIN/trigram/FTS5) |
| P3/P4 cross-domain compatibility | Compatibility suite | P5 verification | 18 | End-to-end trace + P4/P3 regressions | `P5R-F04` (add S16 dep), `OBS-P3713-02` |
| Final contract acceptance | 4-part closure verdict | Independent review | 20 | Full test/build/`tsc` dossier, blockers intact | `NO_GIT_REPO`, `P2.4`, `I1–I14` |

*\*Indicates ambiguous/late session ownership flagged in `P5R-F04`.*

---

## 5. Detailed Findings Register

### High Findings

- **`P5R-F01` (HIGH) — Unspecified `Party` Lifecycle, `PARTY_HOLD` Entity & Missing Permissions**
  - *Evidence:* `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:49` names `Party.status` (`unverified_draft → pending_review → active / restricted_hold → merged_superseded / split_superseded / archived`) and `partyHoldStatus`, and `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md:117` references `PARTY_HOLD`. Yet Section 4 only defines the **relationship** state machine. `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md:88` omits `activate`, `release_hold`, and `verification_approve` from `core-distribution:party:*`.
  - *Impact:* Developers cannot implement legal `Party` transitions, `PARTY_HOLD` release, or parent-hold/superseded effects on child `SupplierRelationship` / `CustomerRelationship` without inventing unapproved governance rules.
  - *Correction:* In Session 04, add an explicit `Party` transition matrix (including `restricted_hold` enter/release, draft/review archive, SoD, and AI block), define `PartyHoldRecord` (enum, scope, reason, approver, expiry, effect on new vs open transactions), and add missing `:party:*` provisional permission codes.

- **`P5R-F02` (HIGH) — Incompatible Verbatim Reuse of `ApprovalEvidenceRecord` and `UnresolvedPolicyInput`**
  - *Evidence:* `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:38` lists `ApprovalEvidenceRecord` and `UnresolvedPolicyInput` as *"Reused verbatim (zero duplication)"*. Verified in `src/shared/procurementContracts.ts:618-625` and `:486`: `ApprovalEvidenceRecord.subjectType` allows only 7 procurement subjects; `UnresolvedPolicyInput.decisionId` allows only `ProcurementOwnerDecisionId` (`'OD-01'..'OD-10'`).
  - *Impact:* TypeScript compilation will fail in Sessions 07, 08, 11, and 12 when passing P5 approval subjects (`party_merge`, `party_split`, `party_verification`, `party_hold`, `supplier_lifecycle`, `customer_lifecycle`) or `P5-OD-01`–`08`.
  - *Correction:* Define P5-owned `PartyApprovalEvidenceRecord` (mirroring P4.2 structural fields with a `PartyApprovalSubjectType` union) and `PartyOwnerDecisionInput<TPolicy>` (accepting `P5OwnerDecisionId | ProcurementOwnerDecisionId`) without modifying `procurementContracts.ts`.

- **`P5R-F03` (HIGH) — Missing Customer KPI Specifications & Merged-Party Supplier Aggregation Semantics**
  - *Evidence:* `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md:93` and `P5-20-SESSION-ENGINEERING-PLAN.md:154-173` specify zero KPI definitions, formulas, denominators, evidence input shapes, or comparability rules for Customer Intelligence, and do not define how Session 14 aggregates multiple historical `SupplierId`s after a `Party` merge/split.
  - *Impact:* High risk of inventing unapproved KPIs, double-counting across merged `SupplierId`s, mixing incomparable currencies/units, or repeating `P414-F02`/`F05` completeness defects.
  - *Correction:* Before Session 14/15 coding, publish a KPI contract annex specifying exact KPI IDs, evidence input fields, BigInt formulas, denominators, explicit-zero vs `MISSING`/`UNAVAILABLE`/`PARTIAL` rules, comparability keys, and multi-`SupplierId` non-double-counting lineage rules (or scope Session 14 to pass-through unaggregated per-`SupplierId` P4.13 summaries linked via lineage until aggregation policy is signed).

- **`P5R-F04` (HIGH) — 20-Session Plan Dependency, Ordering & Dual-Ownership Defects**
  - *Evidence:* `P5-20-SESSION-ENGINEERING-PLAN.md`:
    1. Session 05 (`:57`) labels `partyCorePrimitives.ts` *"optional"*, yet Sessions 06–17 unconditionally import it (`:63`).
    2. Session 17 (`:186-195`) creates `PartyAuditEventEnvelope`, provisional RBAC evaluator, and redaction projector *after* Sessions 06–16 depend on emitting audit envelopes, evaluating RBAC, and redacting PII.
    3. Session 06 (`:66`) and Session 10 (`:110`) both claim `PartyLocation`.
    4. Session 14 (`:157`) omits Session 11 (`PartyIdentityLineage`) despite testing merged-party `SupplierId` lineage (`:159`).
    5. Session 18 (`:201`) omits Session 16 (`partyImportOfflineContracts.ts`) despite `DigitalOperations` cross-domain scope.
  - *Impact:* Rework, circular handoffs, inconsistent ad-hoc audit/redaction shapes across Sessions 06–16, and missing integration coverage.
  - *Correction:* Make `partyCorePrimitives.ts` + core `PartyAuditEventEnvelope`/permission constants/redaction helper mandatory in Session 05 (keeping Session 17 as cross-module hardening/matrix/redaction-sweep); move `PartyLocation` creation cleanly into Session 10 (Session 06 declares branded `PartyLocationId` only or vice versa); add Session 11→14 and Session 16→18 dependencies.

### Medium Findings

- **`P5R-F05` (MEDIUM) — Cross-Document Contradictions (`Address` Cardinality & `Contact.countryCode`)**
  - *Evidence:* ER diagram (`P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:22`) reads `PARTY_LOCATION ||--o{ ADDRESS : locates`, contradicting table rows `:52-53` (`PartyLocation.addressId`, `Address` referenced `1:N` by `PartyLocation`). `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md:137` requires preserving explicit `countryCode` on phone normalization, whereas `Contact` (`P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:54`) omits `countryCode`.
  - *Impact:* Opposite foreign-key direction and loss of explicit country calling code.
  - *Correction:* Fix ER relation to `ADDRESS ||--o{ PARTY_LOCATION : locates` (or `PARTY_LOCATION }o--|| ADDRESS`) and add explicit `countryCode: string | null` to `Contact`.

- **`P5R-F06` (MEDIUM) — AI Governance Conflict with `src/shared/domains.ts`**
  - *Evidence:* `src/shared/domains.ts:52,112,132` assigns `AiAuthorityLevel.None` (`NO_AI`) to `CoreDistribution`, `DigitalOperations`, and `ControlReliability`, and `AdvisoryOnly` only to `CommercialIntelligence`/`OperationalIntelligence` (`:72,92`). P5 documents describe AI as `AdvisoryOnly` uniformly (including duplicate candidate flagging inside core identity governance).
  - *Impact:* Ambiguous whether AI may even propose `DuplicateCandidate` rows inside `CoreDistribution`.
  - *Correction:* Explicitly adopt `AiAuthorityLevel.None` for all `CoreDistribution`/`DigitalOperations`/`ControlReliability` mutation & validation paths, confining any AI-generated `DuplicateCandidate` suggestions strictly to advisory read-only intelligence outputs (`OperationalIntelligence`/`CommercialIntelligence`) requiring human submission into `CoreDistribution`.

- **`P5R-F07` (MEDIUM) — Non-Existent `EvidenceCompletenessState` Literals**
  - *Evidence:* `src/shared/unifiedDistributorVisibility.ts:129` defines `'COMPLETE' | 'PARTIAL' | 'MISSING' | 'UNAVAILABLE'`. P5 uses `UNAVAILABLE_HISTORY` (`P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:89`) and `UNAVAILABLE_MISSING_HISTORY` (`P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md:23`) as completeness states.
  - *Impact:* Breaks verbatim P3.10 enum reuse and causes mismatched diagnostic vocabularies.
  - *Correction:* Keep `completeness: EvidenceCompletenessState` (`'UNAVAILABLE'`) and carry `'MISSING_HISTORY'` in a separate `reasonCode` / `diagnosticCode` field.

- **`P5R-F08` (MEDIUM) — Incomplete Merge / Split & Post-Approval Execution Rules**
  - *Evidence:* `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:61` omits: (a) split canonical resolution (`1 → N` has no single target `PartyId`), (b) merging two active `Party` records each holding an active `SupplierRelationship` with *different* `SupplierId`s, (c) merge collision rules for `PartyExternalId`, `PartyTaxEvidence`, `CustomerRelationship`, `CommercialProfileRef`, and (d) executor SoD & expiry/abandonment handling for `approved_for_execution → lineage_recorded`.
  - *Impact:* Silent identity ambiguity or dropped records during complex distributor mergers/splits.
  - *Correction:* Specify `resolvePartyLineage(partyId, context?: { relationshipId?, asOfIso? })` returning explicit `AMBIGUOUS_SPLIT` when `1 → N` lacks context; require explicit per-entity merge disposition table (`keep_primary | reparent | supersede | reject_conflict`); enforce SoD and expiry on `approved_for_execution`.

- **`P5R-F09` (MEDIUM) — Unmapped P4.3 Commercial Child Entities & `SupplierId` Bridge Uniqueness**
  - *Evidence:* `SupplierProductMappingRecord`, `PreferredSupplierDesignation`, `MoqPackConstraint`, `LeadTimeCommitmentEvidence`, and `FreightChargeEvidence` (`src/shared/supplierIdentityContracts.ts:369-420`) are absent from P5's ER diagram, authority table, and `CommercialProfileRef`. ER line 28 and `SupplierRelationship` invariants (`:57`) omit uniqueness of `supplierId` per tenant across active `SupplierRelationship`s.
  - *Impact:* Unclear ownership overlap between P4.3 commercial records and P5 `CommercialProfileRef`, and risk of two active `Party` records claiming the same `SupplierId`.
  - *Correction:* Explicitly state those 5 child records remain P4.3-owned (referenced, never duplicated) and add invariant: at most one active `SupplierRelationship` per `(tenantId, supplierId)` (`LOCAL_CALLER_SUPPLIED_ONLY` until DB unique index).

- **`P5R-F10` (MEDIUM) — Missing Contracts: `Outlet`, `PartyAuditEventEnvelope`, Reconciliation Engine & Conflated `SyncEnvelope`**
  - *Evidence:* `OutletId` has no entity spec row (only field references); `PartyAuditEventEnvelope` has no schema in Entity Model; Restore/reconciliation DAG checks (`P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md:106`) have no contract module in the 20-session plan; `PartyImportBatch` and `SyncEnvelope` share one table row (`:63`) omitting `tenantId` in `SyncEnvelope` key and omitting `clientTimestamp`, `sourceDeviceId`, `serverSequence`, `entityType`, `operationType`, `expectedVersion`, and `conflictResolutionState`.
  - *Impact:* Incomplete implementable contracts for Session 08/10, 16, 17, and 19.
  - *Correction:* Define whether `Outlet` is a `PartyLocation` role (`locationKind: 'retail_outlet'`) or separate entity; add `PartyAuditEventEnvelope` and `PartyReconciliationReport` schemas; split `PartyImportBatch` vs `SyncEnvelope` with full offline sync envelope fields.

- **`P5R-F11` (MEDIUM) — Misattributed `OD-06` / `OD-01`–`03` & Incomplete `P5-OD-01`–`08` Register Metadata**
  - *Evidence:* `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:19,62` links external FBR/SECP verification (`P5-G05`, `P5-OD-07`) to `OD-06`; `:21` links *"credit/pricing/scheme rules"* (`P5-G07`) to `OD-01`–`06`. Direct inspection of `src/shared/costingPolicyArchitecture.ts:191-196` confirms `OD-01`–`03` are costing method, pool granularity, and unit-cost precision/rounding; `OD-06` is tax recoverability & import FX policy (not FBR verification APIs). `P5-OD-01`–`08` (`:54-63`) also omit `Owner`, `Evidence`, `Dependencies`, and `Impact` columns.
  - *Impact:* Misroutes owner sign-off requests to the wrong policy domain and weakens traceability.
  - *Correction:* Fix `OD-*` cross-references precisely (`OD-04` landed cost/discounts, `OD-05` free-goods/schemes, `OD-06` tax recoverability/non-PKR FX, `OD-10` RBAC/financial visibility) and add `Owner | Evidence | Dependencies | Impact` columns to `P5-OD-01`–`08`.

- **`P5R-F12` (MEDIUM) — Unspecified Browser-Safe Isomorphic Hash Algorithm**
  - *Evidence:* `RelationshipVersionSnapshot.payloadHash` and `SyncEnvelope.checksum` (`P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:62-63`) require deterministic hashing in `src/shared/*` (isomorphic browser + Node), yet specify no algorithm or format (e.g. pure-TS SHA-256 hex vs caller-supplied verified format).
  - *Impact:* Risk of importing `node:crypto` (breaks Vite build) or accepting unvalidated arbitrary checksum strings.
  - *Correction:* Specify a pure-TS isomorphic SHA-256 contract helper (or explicit `algorithm: 'sha256'` + hex format validator with honest `checksumVerifiedLocally` flag) in Session 05.

- **`P5R-F13` (MEDIUM) — Missing `PartyGovernanceNonClaims` & Subtle Identity Invariants**
  - *Evidence:* Unlike P4.3 `SUPPLIER_GOVERNANCE_NON_CLAIMS` (`src/shared/supplierIdentityContracts.ts:85-113`), P5 defines no unified `PartyGovernanceNonClaims` constant. Also missing: exclusivity of `isPrimary: true` per `(tenantId, partyId, partyLocationId, roleScope, activeWindow)`, distinction criterion between child `Party` (`parentPartyId` / `branch_placeholder`) vs `PartyLocation`, and cross-party tenant/ownership guard on shared `Address` records (which lack `partyId`).
  - *Impact:* Inconsistent non-claim flags across P5 modules and ambiguous multi-primary contact or branch modeling.
  - *Correction:* Lock `PARTY_GOVERNANCE_NON_CLAIMS` in Session 02/05 and add those three invariants to Session 03/09/10 specs.

### Low Findings

- **`P5R-F14` (LOW) — Soft Session 19 Gate & Module Pairing Detail:** `P5-20-SESSION-ENGINEERING-PLAN.md:214` states *"all 109+ discovered files if feasible"*; replace with mandatory disjoint-batch execution reporting discovered vs executed counts (matching P4 closure rigor). Clarify whether Session 14 includes a paired validator file.
- **`P5R-F15` (LOW) — 5 Uncaptured P5-Specific Owner Decision Candidates:** Add explicit entries to the register: `P5-OD-09` (merge/split tie-breaking & dual-`SupplierId` policy), `P5-OD-10` (`PARTY_HOLD` trigger, scope, SLA, in-flight doc impact), `P5-OD-11` (legal-entity vs branch modeling rule), `P5-OD-12` (approved external-ID namespaces & revocation policy), `P5-OD-13` (non-PKR commercial profile currency policy, explicitly linked to `OD-06`).
- **`P5R-F16` (LOW) — Minor Entity Model Nits:** Clarify `PartyExternalId` surrogate `externalIdMappingId` PK vs `(tenantId, namespace, normalizedCode)` active-window unique key; add `dir`/`lang` guidance for `Contact`/`Address` text; define max text-length bounds honoring Urdu multi-byte strings alongside P4.3 `MAX_SUPPLIER_TEXT_LENGTH = 256`.
- **`P5R-F17` (LOW) — Spec Session Overhead & Session 08→07 Note:** Sessions 01–04 are four consecutive non-coding sessions (acceptable if kept concise, or merge Session 01+02 checkpoint checks if desired). Explicitly mark Session 08's dependency on Session 07 as *independence-test only* so customer implementation stays decoupled from supplier implementation.

---

## 6. Session-by-Session Readiness Table (01–20)

| Session | Readiness | Gate / Required Adjustment Before Execution |
|---|---|---|
| **01** | **READY** | Strictly read-only checkpoint. Execute as planned. |
| **02** | **READY** | Add `PARTY_GOVERNANCE_NON_CLAIMS`, `domains.ts` `NO_AI` reconciliation (`P5R-F06`), `EvidenceCompletenessState` separation (`F07`), and P5-owned `PartyApprovalEvidenceRecord` / `PartyOwnerDecisionInput` (`F02`). |
| **03** | **READY** | Include branch vs `PartyLocation` rule (`F13`), `Outlet` decision (`F10`), `PartyExternalId` PK clarification (`F16`), and dual-`SupplierId` uniqueness (`F09`). |
| **04** | **READY** | **Mandatory:** Add `Party` state machine, `PartyHoldRecord`, missing `:party:*` permissions (`F01`), and `MergeSplitProposal` executor SoD/abandonment (`F08`). |
| **05** | **QUALIFIED** | Remove *"optional"* label on `partyCorePrimitives.ts`; pull `PartyAuditEventEnvelope`, permission constants, redaction helper, and isomorphic hash spec into S05 (`F04`, `F10`, `F12`). |
| **06** | **GATED** *(after S02–S05)* | Remove `PartyLocation` implementation here (assign cleanly to S10, `F04`). |
| **07** | **GATED** *(after S06)* | Use `PartyApprovalEvidenceRecord` (`F02`); map P4.3 child commercial records as P4.3-owned (`F09`). |
| **08** | **GATED** *(after S06)* | Document S07 dep as *independence test only* (`F17`); resolve `Outlet` model (`F10`). |
| **09** | **GATED** *(after S06)* | Add `Contact.countryCode` (`F05`) and `isPrimary` exclusivity invariant (`F13`). |
| **10** | **GATED** *(after S06)* | Sole owner of `PartyLocation` + `Address` (`F04`); fix ER cardinality (`F05`) & shared-address tenant/party ownership (`F13`). |
| **11** | **GATED** *(after S06,09,10)* | Define split canonical lookup & merge collision table (`F08`); decouple `P5-OD-07` from `OD-06` (`F11`). |
| **12** | **GATED** *(after S07,08)* | Use `PartyOwnerDecisionInput` (`F02`); preserve P4.3 child ownership (`F09`); link non-PKR to `OD-06` / `P5-OD-13`. |
| **13** | **GATED** *(after S07,08,11,12)* | Use locked isomorphic hash spec from S05 (`F12`). |
| **14** | **GATED** *(after S07,11,13)* | **Add S11 dependency** (`F04`); define multi-`SupplierId` non-double-counting aggregation or pass-through (`F03`). |
| **15** | **GATED** *(after S08,12,13)* | **Mandatory pre-coding KPI annex** (`F03`) + strict `EvidenceCompletenessState` (`F07`). |
| **16** | **GATED** *(after S06,09,10,11)* | Split `PartyImportBatch` vs `SyncEnvelope` with full offline fields (`F10`); align scope to entities imported. |
| **17** | **GATED** *(after S06–16)* | Focus on consolidated RBAC evaluator, cross-module redaction sweep & privacy audit (base envelopes live in S05, `F04`). |
| **18** | **GATED** *(after S07,08,11–17)* | **Add S16 dependency** (`F04`). |
| **19** | **GATED** *(after S16–18)* | Replace *"if feasible"* with deterministic full-suite execution (`F14`); specify reconciliation DAG contract & finding codes (`F10`). |
| **20** | **GATED** *(after S19)* | Strictly read-only 4-part closure verdict; preserve all open blockers & `NO_GIT_REPO`. |

---

## 7. Missing Tests & Acceptance Criteria (To Add to Plan)

1. **`Party` hold & lifecycle tests (Session 06/07/08):** `PARTY_HOLD` enter/release, draft→archived, child `SupplierRelationship`/`CustomerRelationship` behavior under parent hold vs role-local suspension, unauthorized hold release.
2. **P4.2 type-compatibility checks (Session 07/11/12):** Compile-time proof that `PartyApprovalEvidenceRecord` and `PartyOwnerDecisionInput` handle P5 verbs/IDs without widening or modifying `procurementContracts.ts`.
3. **Split/merge complex lineage tests (Session 11/14):** `1 → N` split returning `AMBIGUOUS_SPLIT` without context; merging two active suppliers with distinct `SupplierId`s; external-ID/tax/commercial collision resolution; abandoned `approved_for_execution` expiry; executor SoD.
4. **Multi-`SupplierId` performance aggregation tests (Session 14):** Zero double counting across merged parties; incomparable currency/unit exclusion parity; strict P4.13 formula pass-through.
5. **Customer KPI adversarial tests (Session 15):** Exact denominator-zero, partial-null companion metric, explicit-zero vs `MISSING`/`UNAVAILABLE` parity, comparability allowlist (matching P4.14-R2/R3).
6. **Contact & address invariant tests (Session 09/10):** Duplicate active `isPrimary: true` rejection; missing/malformed `countryCode`; cross-party shared `Address` guard; Urdu multi-byte length edge cases.
7. **Isomorphic hash & build safety test (Session 05/13/16):** Zero `node:crypto` imports under `src/shared/party*.ts`; Vite browser bundle check passing.
8. **Reconciliation DAG tests (Session 19):** Orphan relationship, broken `previousVersionId` chain, cyclic `PartyIdentityLineage`, dangling `SupplierId` bridge, missing audit sequence gap, and missing-history honesty.
9. **SyncEnvelope offline-field tests (Session 16):** Missing `sourceDeviceId`/`clientTimestamp`/`expectedVersion`/`operationType`, stale offline version conflict escalation, tenant mismatch rejection.
10. **AI `NO_AI` domain-boundary test (Session 17):** Prove `ActorKind.AiAgent` is unconditionally denied on every `CoreDistribution`, `DigitalOperations`, and `ControlReliability` validator entry point (`domains.ts` parity).

---

## 8. P5-Owned vs Inherited Blockers (Exact Original IDs Preserved)

### P5-Owned Open Decisions & Gaps (Do NOT Invent Values)
- **Existing (`P5-OD-01`–`08`):** All **`OPEN`** — requires adding `Owner`, `Evidence`, `Dependencies`, and `Impact` columns (`P5R-F11`) and decoupling `P5-OD-07` from `OD-06`.
- **Recommended Additions (`P5R-F15`):** `P5-OD-09` (merge/split tie-breaking & dual-`SupplierId`), `P5-OD-10` (`PARTY_HOLD` scope/SLA/in-flight impact), `P5-OD-11` (branch `Party` vs `PartyLocation`), `P5-OD-12` (external-ID namespaces & revocation), `P5-OD-13` (non-PKR commercial profile currency policy linked to `OD-06`).
- **P5 Review Findings (`P5R-F01`–`F17`):** All **`OPEN`** pending Sessions 02–05 spec updates and contract implementation.

### Inherited Blockers (ALL **`OPEN`** — Exact IDs Preserved Verbatim, Zero Reclassified)
- **Owner / Accounting Decisions:** `OD-01`, `OD-02`, `OD-03`, `OD-04`, `OD-05`, `OD-06`, `OD-07`, `OD-08`, `OD-09`, `OD-10`
- **Production / Reliability / Financial Execution:** `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `NO_PERSISTED_AUDIT_SINK`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`
- **Integration / Security / Execution:** `P3.5 HIGH-01` (`P3_5_HIGH_01_UNRESOLVED`), `WAREHOUSE_POSTING_DISABLED`, `MW-GAP-10` (`MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION`), `P2.4` (`P2_4_MIGRATION_RECONCILIATION_HOLD`), `I1–I14` (`MASTER_INTEGRATION_I1_I14_HOLD`), `rolePermissionMatrixVerified: false`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`
- **Observations & Accepted Limitations:** `OBS-P3713-01`, `OBS-P3713-02` (`23/109` in `package.json:13`), `OBS-P3713-03`, `P414-F03`, `P414-F04`
- **Environment Limitation:** `NOT VERIFIED — NO_GIT_REPO`

---

## 9. Exact Conditions Required Before Session 1 (and Before Session 06 Coding)

### Before Session 01 (Read-Only Checkpoint)
1. **No blocking defect prevents Session 01** — Session 01 is strictly read-only.
2. Carry this report (`P5-INDEPENDENT-ARCHITECTURE-CONSISTENCY-REVIEW.md`) alongside the 6 P5 baseline documents into Session 01 as mandatory input.
3. Explicitly confirm zero drift in `src/shared/catalogue.ts`, `supplierIdentityContracts.ts`, `procurementContracts.ts`, `domains.ts`, `server/db/schema/*/index.ts`, and `package.json` `scripts.test`.

### Mandatory Gates Before Session 06 (First Domain Contract Coding)
1. Resolve `P5R-F01` (`Party` state machine, `PartyHoldRecord`, missing `:party:*` permissions) in Session 04.
2. Resolve `P5R-F02` (P5-owned `PartyApprovalEvidenceRecord` & `PartyOwnerDecisionInput`) in Session 02/05.
3. Resolve `P5R-F04` (make `partyCorePrimitives.ts` + core audit/RBAC/redaction envelopes mandatory in S05; lock `PartyLocation` to S10; add S11→S14 and S16→S18 dependencies) in Session 02/05.
4. Resolve `P5R-F05` (`Address` ER cardinality & `Contact.countryCode`), `P5R-F06` (`domains.ts` `NO_AI` parity), `P5R-F07` (`EvidenceCompletenessState`), `P5R-F08` (merge/split & executor SoD), `P5R-F09` (P4.3 child ownership & `SupplierId` uniqueness), `P5R-F10` (`Outlet`, audit, reconciliation, `SyncEnvelope` schemas), `P5R-F12` (browser-safe hash), and `P5R-F13` (`PartyGovernanceNonClaims`, `isPrimary`, branch vs location, shared `Address` ownership).
5. Correct `OD-01`–`03`/`OD-06` attributions and enrich `P5-OD-01`–`08` metadata (`P5R-F11`) plus capture `P5-OD-09`–`13` (`P5R-F15`).
6. Publish the Customer KPI & multi-`SupplierId` aggregation annex (`P5R-F03`) before Session 14/15 coding begins.

*(End of P5 Independent Architecture Consistency & Readiness Review. Strictly read-only — Session 1 and P6 NOT started.)*
