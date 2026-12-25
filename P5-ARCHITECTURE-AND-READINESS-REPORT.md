# DISTROVA P5 — Supplier & Customer Management Architecture and Readiness Report

**Programme:** P5 Supplier & Customer Management (Canonical Party & Relationship Foundation)  
**Date:** 2026-12-24  
**Mode:** Architecture & planning baseline ONLY. Zero existing source, test, config, schema, or prior report files modified. No implementation started. P6 not started.  
**Protected-Path / Git Verification:** **`NOT VERIFIED — NO_GIT_REPO`** (no `.git` metadata or manifest script in workspace).

---

## 1. Executive Summary & Purpose

P5 establishes DISTROVA's **canonical Party and Relationship foundation** as pure, deterministic, database-agnostic TypeScript contracts first — unifying **Supplier** and **Customer** identity under a single immutable `PartyId` while preserving **strictly independent** `SupplierRelationshipId` and `CustomerRelationshipId` lifecycles, commercial profiles, verification evidence, governance approvals, and read-only performance/service intelligence.

A single legal business entity in Pakistani FMCG distribution may simultaneously be a **supplier** (e.g. a principal/wholesaler supplying stock), a **customer** (e.g. a regional sub-distributor purchasing stock), or operate **multiple branches/depots/retail outlets** under distinct trading names. Modeling Supplier and Customer as isolated duplicate master records causes split identities, broken tax/contact lineage, conflicting blocks, and inconsistent audit history. Modeling them as **one `Party` with independent role-scoped relationships** solves identity integrity without coupling procurement governance to sales/credit governance.

### Readiness Summary
| Dimension | Current Status | Evidence Basis |
|---|---|---|
| Upstream P4 contract baseline | **COMPLETE (QUALIFIED)** | `P4-FINAL-CLOSURE-AND-ACCEPTANCE-REPORT.md` — 25 modules (`24,804` lines), 12 test suites (`9,007` lines), `109/109` repo tests (`754/754` pass) verified at P4 closure. |
| P5 pure contract architecture readiness | **READY TO BEGIN (Session 01)** | Canonical primitives (`TenantId`, `ActorId`, `AuthPrincipal`, `TenantContext`, `SupplierId`, `WarehouseId`, `PaisaAmount`, `ScaledQuantity`, `VISIBILITY_LOCALE_DIRECTION`) exist and are verified. |
| Supplier / Customer Master persistence | **ABSENT (`BLOCKED`)** | `server/db/schema/postgres/index.ts` (9 lines) and `sqlite/index.ts` (9 lines) are empty `export {};` skeletons; all `server/` repos are `inMemory*Repository.ts`. |
| Operational execution readiness | **BLOCKED** | `WAREHOUSE_POSTING_DISABLED`, `P3_5_HIGH_01_UNRESOLVED`, `MW_GAP_10`, `rolePermissionMatrixVerified: false`, `NO_PERSISTED_AUDIT_SINK`, `OD-01`–`OD-10` open. |
| Production readiness | **BLOCKED** | `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `OBS-P3713-02` (`23/109` in `package.json`). |

---

## 2. Verified Repository Truth Baseline

Direct disk inspection confirmed:

1. **Identity primitives currently present:**
   - `SupplierId` exists ONLY as an optional branded string on `ProductRecord` (`src/shared/catalogue.ts:16,22,93`).
   - **Zero** `PartyId`, `CustomerId`, `OutletId`, `ContactId`, `AddressId`, `PartyRelationshipId`, or customer/party repository modules exist anywhere in `src/shared/` or `server/`.
2. **Existing P4.3 Supplier Identity foundation (`src/shared/supplierIdentityContracts.ts`, `p4.3.v1`, 537 lines):**
   - Explicitly declares `isSupplierMasterAuthority: false`, `isCanonicalIdentityAuthority: false`, `isPersisted: false`, `isDatabaseUnique: false`, `isTaxOrLegalVerificationPerformed: false`, `rolePermissionMatrixVerified: false`, `aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly`.
   - Provides reusable patterns & types: `DISALLOWED_SUPPLIER_PII_FIELDS`, `CanonicalSupplierIdentityRef`, `ExternalSupplierReference`, `SupplierContactRef`, `SupplierAddressRef`, `SupplierTaxRegistrationEvidence`, `SupplierProductMappingRecord`, `PreferredSupplierDesignation`, `SupplierCommercialRelationshipRecord`, `SUPPLIER_LIFECYCLE_TRANSITIONS` (`unverified_draft → pending_review → active → inactive / suspended / blocked → archived`), `SuppliedEvidenceProvenance`, `EffectiveDateWindow`.
3. **Existing P4.2 & P4.13 reusable types:**
   - `src/shared/procurementContracts.ts` (`p4.2.v1`): `CreditTermsEvidence`, `SupplierOfferId`, `ApprovalEvidenceRecord`, `UnresolvedPolicyInput`, `PROCUREMENT_INHERITED_OWNER_DECISIONS`.
   - `src/shared/procurementIntelligenceContracts.ts` (`p4.13.v1`): 4-tier supplier summary separation, zero auto-ranking/selection, EN/UR localization reusing `VISIBILITY_LOCALE_DIRECTION`.
4. **Shared foundation primitives:**
   - `src/shared/constants.ts`: `QUANTITY_SCALE = 1000`, `PAISA_PER_UNIT = 100`, 5 `DomainId` bounded domains, `AiAuthorityLevel`, `DatabaseRole`, `HTTP_HEADERS`.
   - `src/shared/security.ts`: `TenantId`, `ActorId`, `PermissionCode`, `ActorKind`, `TenantContext` (`auth_token` vs `header_unverified`), `AuthPrincipal`, `evaluateGovernanceGuard`, `AiGovernanceConstraint`.
   - `src/shared/unifiedDistributorVisibility.ts`: `VisibilityLocale` (`'en' | 'ur'`), `VISIBILITY_LOCALE_DIRECTION`, `EvidenceFreshnessState`, `EvidenceCompletenessState`.
   - `src/shared/index.ts`: 29 legacy exports ending at P3.8 (`planningExplainabilityDiagnostics.ts`); **P3.9, P3.10, and P4.2–P4.13 are intentionally NOT barrel-exported** (`P414-F03` collision hazard on `ReceivingDiscrepancyRecord` and `evaluateReplenishmentRecommendation`).
5. **Server & persistence reality:**
   - Every repository under `server/modules/` is in-memory (`inMemoryRepository.ts`, `inMemoryBatchRepository.ts`, `inMemoryReservationRepository.ts`, `inMemoryWarehouseRepository.ts`, etc.).
   - `server/db/schema/postgres/index.ts` and `server/db/schema/sqlite/index.ts` both contain only `export {};` (9 lines each).
6. **Test & CI reality:**
   - Discovered `tests/*.test.ts`: **`109` files** (`754/754` passed at P4 closure).
   - Configured `package.json` `scripts.test`: **`23` files** (`OBS-P3713-02` remains open; skips all 12 P4 suites).

---

## 3. Architectural Scope & Guiding Principles

### What P5 Covers (Pure, Deterministic, DB-Agnostic Contracts First)
1. Canonical `PartyId` identity, legal entity vs trading name, and external identifier namespace mapping.
2. Independent `SupplierRelationship` (bridging/referencing `SupplierId` & P4.3) and `CustomerRelationship` (new `CustomerId` / `OutletId` role boundary) lifecycles.
3. Hierarchical Party branches, depots, outlets, and billing/delivery sites.
4. Scoped Contacts, representatives, Addresses, and historical reference pointers (with strict PII minimization extending `DISALLOWED_SUPPLIER_PII_FIELDS`).
5. Verification & evidence provenance (internal manual review vs unverified external/tax/legal declarations).
6. Deterministic duplicate detection, conflict classification, and human-approved merge/split governance contracts (append-only lineage — never destructive overwrite).
7. Immutable relationship version history & effective-dated snapshots.
8. Commercial profile & approved-term reference pointers (referencing P4.2 `CreditTermsEvidence` / P4.4 offers without inventing pricing, credit, or tax policies).
9. Read-only Supplier performance evidence bridge (referencing P4.13 without duplicating KPI formulas) & Customer relationship/service intelligence (pure contract, zero fabricated baselines).
10. Import, external mapping, and offline-readiness sync envelope contracts (matching `DOMAIN_MANIFESTS[DigitalOperations]` idempotency envelope rules).
11. Tenant isolation, provisional RBAC, privacy/redaction, audit event envelope, concurrency/optimistic-version/idempotency contracts, and bilingual EN (`ltr`) / UR (`rtl`) search/usability contracts.

### What P5 Explicitly Does NOT Do
- Does **NOT** create PostgreSQL/SQLite tables, ORMs, migrations, HTTP APIs, or UI components inside the contract-architecture sessions (those remain blocked behind `PRODUCTION_BLOCKER_A/B`, `P2.4`, `I1–I14`, and owner approvals).
- Does **NOT** duplicate P3.3–P3.10 or P4.2–P4.13 authorities.
- Does **NOT** invent credit limits, tax determination, payment authorization, pricing, legal/FBR NTN verification, or accounting/GL policies.
- Does **NOT** grant AI actors authority to create, merge, split, verify, suspend, block, or activate parties or relationships (`AiAuthorityLevel.AdvisoryOnly` permanently).

---

## 4. Deliverable Set & Companion Documents

| Deliverable | Purpose |
|---|---|
| `P5-ARCHITECTURE-AND-READINESS-REPORT.md` | Executive baseline, verified repo truth, scope, and readiness verdict (this file). |
| `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md` | Layered architecture diagrams, P3/P4/P5/future authority map, dependency rules, and localization/search design. |
| `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md` | Complete ER diagram, entity definitions, fields, invariants, lifecycle state machines, versioning, merge/split lineage, and retention. |
| `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md` | Concurrency, idempotency, replay, partial import, unknown outcomes, audit failure, tenant/privacy/RBAC, and offline-sync failure sequences. |
| `P5-20-SESSION-ENGINEERING-PLAN.md` | Executable 20-session bounded engineering roadmap (15–20 min target per session) with exact files, deliverables, tests, risks, exit criteria, and handoffs. |
| `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md` | Complete gap classification matrix (`P5_REQUIRED`, `FUTURE_PHASE`, `POLICY_REQUIRED`, `INFRASTRUCTURE_BLOCKED`, `NOT_APPLICABLE`), ADRs, new P5 policy decisions, and all preserved inherited blockers. |

---

## 5. Preserved Inherited Blockers (Exact Original IDs)

All blockers from `P4-FINAL-BLOCKER-AND-DECISION-REGISTER.md` remain **`OPEN`** and are carried forward verbatim:
`OD-01`–`OD-10`, `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `P3_5_HIGH_01_UNRESOLVED` (`HIGH-01`), `WAREHOUSE_POSTING_DISABLED`, `MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `rolePermissionMatrixVerified: false`, `OBS-P3713-01`–`03`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `NO_PERSISTED_AUDIT_SINK`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`, plus accepted limitations `P414-F03`, `P414-F04`, and `NO_GIT_REPO`.

*(End of P5 Architecture & Readiness Report. Architecture session only — no implementation started.)*
