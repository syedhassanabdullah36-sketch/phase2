# DISTROVA P5 — Architecture Decision and Gap Register

**Date:** 2026-12-24  
**Version:** `p5.register.v1`  
**Classification Legend:** `P5_REQUIRED` | `FUTURE_PHASE` | `POLICY_REQUIRED` | `INFRASTRUCTURE_BLOCKED` | `NOT_APPLICABLE`

---

## 1. Mandatory Gap Classification Matrix

Every required gap from the P5 brief is explicitly classified with repository evidence and rationale.

| Gap ID | Topic | Classification | Direct Evidence & Rationale | Target Session / Owner |
|---|---|---|---|---|
| `P5-G01` | Legal entity vs trading name distinction | **`P5_REQUIRED`** | P4.3 has `legalName`/`displayName` only for suppliers; no unified `Party` distinguishes legal entity vs bilingual trading names (`tradingNameEn`/`Ur`) or former legal names. | Session 06 |
| `P5-G02` | Multi-branch parties / depots / retail outlets | **`P5_REQUIRED`** | P4.3 `SupplierAddressRef` is flat on a supplier profile; distributors serve multi-outlet retailers and multi-depot principals requiring `PartyLocation` + `OutletId`. | Sessions 06, 10 |
| `P5-G03` | Shared contacts across parties/locations | **`P5_REQUIRED`** | P4.3 embeds `SupplierContactRef` inline per supplier; Pakistani distributors frequently share brokers/agents/family numbers across entities (`N:M` `PartyContactBinding`). | Session 09 |
| `P5-G04` | Recycled phone numbers | **`P5_REQUIRED`** | Telcos recycle mobile numbers; treating phone as unique canonical identity causes cross-party hijacking. Must flag `isRecycledOrSharedRisk` & forbid phone-as-PK. | Sessions 09, 11 |
| `P5-G05` | Tax identity verification (NTN/STRN/FBR) | **`POLICY_REQUIRED`** + **`INFRASTRUCTURE_BLOCKED`** | No external FBR/tax verification adapter or jurisdiction policy exists (`OD-06`). P5 stores unverified declarations only (`UNVERIFIED_EVIDENCE`). | Session 11 + Tax/Finance |
| `P5-G06` | Relationship restrictions & independent holds | **`P5_REQUIRED`** | Suspending a supplier must not implicitly suspend its customer role on the same `Party`; needs separate lifecycle + explicit human `PARTY_HOLD`. | Sessions 04, 07, 08 |
| `P5-G07` | Historical commercial terms & snapshots | **`P5_REQUIRED`** *(refs)* + **`POLICY_REQUIRED`** *(terms)* | Effective-dated `CommercialProfileRef` & `RelationshipVersionSnapshot` are P5-required; actual credit/pricing/scheme rules remain unresolved policies (`OD-01`–`OD-06`). | Sessions 12, 13 |
| `P5-G08` | Duplicate imports & replay protection | **`P5_REQUIRED`** *(contract)* + **`INFRASTRUCTURE_BLOCKED`** *(durable)* | Pure `SyncEnvelope` idempotency/checksum contracts belong in P5; cross-restart durable idempotency requires PostgreSQL (`PRODUCTION_BLOCKER_B`). | Session 16 + Platform |
| `P5-G09` | External identifier mappings | **`P5_REQUIRED`** | ERP/principal/legacy codes must map cleanly to canonical `PartyId` via namespaced `PartyExternalId` without becoming canonical identity. | Session 06 |
| `P5-G10` | Data retention schedules | **`POLICY_REQUIRED`** | Legal retention durations for tax docs, ended contacts, rejected duplicate candidates, and archived parties require owner/legal sign-off (`P5-OD-06`). | Legal / Owner |
| `P5-G11` | Privacy & individual-trader PII boundaries | **`P5_REQUIRED`** *(minimization)* + **`POLICY_REQUIRED`** *(exceptions)* | P4.3 `DISALLOWED_SUPPLIER_PII_FIELDS` blocks CNIC/DOB/homeAddress/personalPhone; any sole-proprietor/individual-trader exception requires legal policy (`P5-OD-02`). | Sessions 09, 17 + Legal |
| `P5-G12` | Merge / split identity governance | **`P5_REQUIRED`** | Append-only `DuplicateCandidate` → `MergeSplitProposal` → acyclic `PartyIdentityLineage` with SoD & zero hard delete prevents silent corruption. | Session 11 |
| `P5-G13` | Outstanding transactions on deactivation/archive | **`P5_REQUIRED`** *(evidence gate)* + **`POLICY_REQUIRED`** *(rule)* | Contract checks `openTransactionEvidence` honestly (`UNAVAILABLE_HISTORY` when missing); policy choosing hard-block vs freeze-new-only requires owner sign-off (`P5-OD-03`). | Sessions 04, 07, 08 |
| `P5-G14` | Audit log durability | **`INFRASTRUCTURE_BLOCKED`** | `NO_PERSISTED_AUDIT_SINK` verified; P5 defines `PartyAuditEventEnvelope` (`isPersistedAuditRecord: false`, `auditPersistenceRequired: true`). | Session 17 + Platform |
| `P5-G15` | Backup, restore & reconciliation | **`P5_REQUIRED`** *(DAG check)* + **`INFRASTRUCTURE_BLOCKED`** *(ops)* | P5 defines pure checksum/lineage/orphan reconciliation contract; actual backup/restore drills require PostgreSQL (`PRODUCTION_BLOCKER_A`). | Session 19 + Platform |
| `P5-G16` | Search performance (GIN/trigram/FTS5) | **`INFRASTRUCTURE_BLOCKED`** | P5 defines deterministic EN/UR normalization tokens & `MAX_PARTY_SEARCH_RESULTS = 100`; indexed query performance requires PostgreSQL/SQLite. | Session 06 + Platform |
| `P5-G17` | Bilingual Urdu (`rtl`) / English (`ltr`) localization | **`P5_REQUIRED`** | Must reuse `VISIBILITY_LOCALE_DIRECTION` from `unifiedDistributorVisibility.ts` with deterministic Urdu Unicode folding (zero `.localeCompare()`). | Sessions 06, 10, 15 |
| `P5-G18` | Live credit-limit calculation & AR aging | **`FUTURE_PHASE`** | Out of P5 scope; belongs to future Sales / AR / Finance phase after credit policy ratification (`P5-OD-04`). | Future Phase |
| `P5-G19` | Live sales order, routing & van delivery execution | **`FUTURE_PHASE`** | Out of P5 scope; P5 exposes `CustomerId`/`OutletId`/`AddressId` reference contracts only. | Future Phase |
| `P5-G20` | Automated AI party merge / verification / ranking | **`NOT_APPLICABLE`** *(prohibited by governance)* | Permanently forbidden under `AiAuthorityLevel.AdvisoryOnly`; AI may only surface candidate flags for human SoD review. | Permanent Governance |

---

## 2. Key Architecture Decision Records (ADRs)

| ADR | Decision | Alternatives Rejected | Rationale |
|---|---|---|---|
| `P5-ADR-01` | **Unified `Party` root + independent `SupplierRelationship` & `CustomerRelationship`** | Separate disconnected Supplier and Customer tables | Supports dual-role counterparties & multi-branch entities without identity duplication or cross-role lifecycle contagion. |
| `P5-ADR-02` | **Bridge canonical `SupplierId` (`catalogue.ts:22`) rather than replacing it** | Mint a second incompatible `PartySupplierId` | Preserves zero-breakage compatibility with P4.2–P4.13 and `ProductRecord.supplierId`. |
| `P5-ADR-03` | **Append-only merge/split lineage (`PartyIdentityLineage`), zero hard deletes** | Destructive row deletion + FK rewriting | Preserves historical PO/GRN/invoice/audit integrity and allows compensating split proposals. |
| `P5-ADR-04` | **Deep-import P5 modules; do NOT touch `src/shared/index.ts`** | Blind `export *` into barrel | Avoids confirmed collisions (`ReceivingDiscrepancyRecord`, `evaluateReplenishmentRecommendation` — `P414-F03`) and keeps P3/P4 untouched. |
| `P5-ADR-05` | **Keep P5 pure TypeScript contracts first; block DB/API/UI behind `PRODUCTION_BLOCKER_A/B`** | Build in-memory repos and imply durability | Prevents false distributed-reliability claims; honours `P5-G08`/`G14`/`G15` honesty rules. |
| `P5-ADR-06` | **Reuse P4.14-R2/R3 partial-null & comparable allowlist rules in Customer Intelligence from day one** | Coerce `null` companion metrics to `0n` | Eliminates repeat `P414-F02`/`F05` defects by design. |
| `P5-ADR-07` | **Enforce strict PII minimization extending `DISALLOWED_SUPPLIER_PII_FIELDS`** | Store raw CNIC/DOB/personal phone by default | Minimizes privacy/regulatory breach surface while awaiting `P5-OD-02`. |

---

## 3. New P5-Specific Owner Decisions (All `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`)

| ID | Topic | Status | Closure Condition |
|---|---|---|---|
| `P5-OD-01` | Customer & Party RBAC matrix (aligned with `OD-10`) | **OPEN** | Signed role-to-permission matrix covering `:party:*`, `:supplier:*`, `:customer:*`, and PII/price visibility. |
| `P5-OD-02` | Sole-proprietor / individual-trader PII exception policy | **OPEN** | Written legal/privacy decision defining whether any government ID / personal phone may ever be stored (encrypted, scoped, consented). |
| `P5-OD-03` | Deactivation / archive rule when open POs/GRNs/orders/claims exist | **OPEN** | Signed rule choosing hard-block vs freeze-new-business-only per relationship role & transaction type. |
| `P5-OD-04` | Customer credit-limit, payment-term & hold policy (future Sales/AR) | **OPEN** | Signed credit governance policy (never implemented inside P5 contracts). |
| `P5-OD-05` | Partial-import commit mode (atomic batch rollback vs row-level partial accept) | **OPEN** | Signed operational policy for bulk supplier/customer onboarding imports. |
| `P5-OD-06` | Data retention & archival schedule for parties, tax docs, contacts, and duplicate records | **OPEN** | Signed legal/tax retention durations by record class and jurisdiction. |
| `P5-OD-07` | External tax/legal verification workflow (FBR/SECP manual vs API integration) | **OPEN** | Signed verification SLA and authorized evidence sources (links to `OD-06`). |
| `P5-OD-08` | Customer intelligence baselines, SLA thresholds & service-risk weighting | **OPEN** | Signed policy before any automated risk scoring or threshold alerts are treated as normative. |

---

## 4. Preserved Inherited Blockers & Decisions (Exact Original IDs — ALL `OPEN`)

Carried forward verbatim from `P4-FINAL-BLOCKER-AND-DECISION-REGISTER.md` (zero closed, renamed, downgraded, or bypassed):

- **Owner / Accounting Decisions:** `OD-01`, `OD-02`, `OD-03`, `OD-04`, `OD-05`, `OD-06`, `OD-07`, `OD-08`, `OD-09`, `OD-10`
- **Production / Reliability Blockers:** `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `NO_PERSISTED_AUDIT_SINK`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`
- **Integration / Security / Execution Blockers:** `P3_5_HIGH_01_UNRESOLVED` (`HIGH-01`), `WAREHOUSE_POSTING_DISABLED`, `MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `rolePermissionMatrixVerified: false`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`
- **Observations & Accepted Limitations:** `OBS-P3713-01` (type-only cycle outside P4/P5), `OBS-P3713-02` (`package.json` `scripts.test` lists `23/109` discovered test files), `OBS-P3713-03` (P3.7.12 route not wired), `P414-F03` (deep-import convention), `P414-F04` (duplicated serializer/hostile helpers across P3.10/P4 validators)
- **Environment Limitation:** `NOT VERIFIED — NO_GIT_REPO` (no `.git` metadata or hash manifest script in workspace)

*(End of P5 Architecture Decision & Gap Register. Architecture & planning complete — no implementation or P6 started.)*
