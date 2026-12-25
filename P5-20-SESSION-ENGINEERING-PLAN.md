# DISTROVA P5 — 20-Session Engineering Plan

**Date:** 2026-12-24  
**Target:** 15–20 minutes per bounded autonomous agent session (split any oversized session without weakening exit gates).  
**Mode:** Pure, deterministic, database-agnostic TypeScript contracts & adversarial tests first. **Zero** DB tables, APIs, UI, or P6 work unless a separate infrastructure programme clears `PRODUCTION_BLOCKER_A/B`, `P2.4`, `I1–I14`, and owner policy ratification.  
**Standing Rule for Every Session:** Deep-import P5 modules (do **not** modify `src/shared/index.ts`), preserve `OD-01`–`OD-10` & all inherited blockers, keep `rolePermissionMatrixVerified: false`, report discovered vs executed test counts separately, and report `NOT VERIFIED — NO_GIT_REPO` where applicable.

---

### Session 01 — Readiness & Repository Truth Verification
- **Objective:** Re-verify current repo baseline before writing any P5 code.
- **Inspect:** `P5-ARCHITECTURE-AND-READINESS-REPORT.md`, `P4-FINAL-CLOSURE-AND-ACCEPTANCE-REPORT.md`, `P4-FINAL-BLOCKER-AND-DECISION-REGISTER.md`, `src/shared/catalogue.ts`, `src/shared/supplierIdentityContracts.ts`, `server/db/schema/*/index.ts`, `package.json`.
- **Deliverables:** `P5.1-READINESS-CHECKPOINT-REPORT.md` (exact counts, drift check, blocker confirmation).
- **Dependencies:** P4 final closure + P5 architecture baseline.
- **Scope Boundaries:** Strictly read-only. Zero source/test/config edits.
- **Tests & Verification:** Check `tests/*.test.ts` count, `tsc --noEmit`, `NO_GIT_REPO`, confirm zero unintended `PartyId`/`CustomerId` drift.
- **Risks & Stop Conditions:** Unexpected schema/authority changes since P5 baseline → stop and reconcile before Session 02.
- **Exit Criteria:** Written checkpoint confirms exact baseline truth & open blockers.
- **Handoff:** Verified file list & blocker IDs passed to Session 02.

### Session 02 — Domain Boundaries & Shared Primitives Alignment
- **Objective:** Lock P5 contract module naming, non-claims, error-code conventions, and P3/P4 reuse boundaries.
- **Inspect:** `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md`, `src/shared/domains.ts`, `src/shared/constants.ts`, `src/shared/security.ts`, `src/shared/unifiedDistributorVisibility.ts`.
- **Deliverables:** `P5.2-DOMAIN-BOUNDARY-AND-CONTRACT-CONVENTIONS.md` (plus optional decision note on whether to introduce a tiny shared pure utility module for P5 only — never touching P3/P4).
- **Dependencies:** Session 01.
- **Scope Boundaries:** Documentation/design only; no modifications to P3/P4 or `src/shared/index.ts`.
- **Tests & Verification:** Verify zero naming collisions against `src/shared/index.ts` and P4 exports.
- **Risks & Stop Conditions:** Any proposed export colliding with `ReceivingDiscrepancyRecord` or `evaluateReplenishmentRecommendation` → rename before coding.
- **Exit Criteria:** Zero naming collisions, locked `p5.*.v1` version map, locked non-claims template.
- **Handoff:** Module naming matrix handed to Session 03.

### Session 03 — Canonical Identity & External Reference Design
- **Objective:** Finalize `PartyId` ↔ `SupplierId` bridging, `CustomerId`/`OutletId`, and external ID normalization rules.
- **Inspect:** `src/shared/catalogue.ts:12-23`, `src/shared/supplierIdentityContracts.ts:274-302`, `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`.
- **Deliverables:** `P5.3-CANONICAL-IDENTITY-SPEC.md` (including exact EN/UR normalization lookup table).
- **Dependencies:** Session 02.
- **Scope Boundaries:** Spec only; never replaces `SupplierId` from `catalogue.ts`.
- **Tests & Verification:** Worked edge-case table (recycled phone, Urdu `ي/ی`, former legal name, multi-branch).
- **Risks & Stop Conditions:** Treating phone or NTN as sole canonical ID → rejected immediately.
- **Exit Criteria:** Unambiguous identity & external-ID uniqueness scope (`LOCAL_CALLER_SUPPLIED_ONLY`).
- **Handoff:** Exact branded ID & normalizer rules passed to Session 06.

### Session 04 — Independent Relationships & Lifecycle Design
- **Objective:** Finalize `SupplierRelationship` vs `CustomerRelationship` lifecycle rules, SoD gates, and open-transaction deactivation contract.
- **Inspect:** `src/shared/supplierIdentityContracts.ts:422-537`, `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`.
- **Deliverables:** `P5.4-RELATIONSHIP-LIFECYCLE-SPEC.md` (transition matrices, open-tx evidence contract, cross-role hold isolation rule).
- **Dependencies:** Session 03.
- **Scope Boundaries:** Spec only; no credit/sales/PO mutations.
- **Tests & Verification:** Trace every illegal transition (`archived → *`, `blocked → active`, AI actor).
- **Risks & Stop Conditions:** Implicit cross-role suspension contagion → stop and isolate.
- **Exit Criteria:** Complete transition tables with permission & SoD flags per edge.
- **Handoff:** Lifecycle specs handed to Sessions 07 & 08.

### Session 05 — Data, Security & Reliability Contract Architecture
- **Objective:** Lock shared envelope shapes for optimistic locking (`expectedVersion`), idempotency (`idempotencyKey` + `checksum`), unknown outcomes, audit event envelope, and PII redaction.
- **Inspect:** `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md`, `src/shared/security.ts`, `src/shared/supplierIdentityContracts.ts:71-84`.
- **Deliverables:** `src/shared/partyCorePrimitives.ts` (optional tiny P5-only pure helper: ASCII compare, deepFreeze, hostile-input traversal, canonical JSON serializer, checksum placeholder check) + `tests/partyCorePrimitives.test.ts`.
- **Dependencies:** Sessions 02–04.
- **Scope Boundaries:** P5-only utility; do **not** refactor P4 validators (`P414-F04` accepted limitation).
- **Tests & Verification:** Focused unit tests (`__proto__`, cycle, accessor, PII, determinism, `tsc --noEmit`).
- **Risks & Stop Conditions:** Any runtime API (`Date.now`, `new Date`, `Math.random`, `.localeCompare`, `Number`, `parseFloat`) → fail and remove.
- **Exit Criteria:** Focused tests + `tsc --noEmit` exit `0`.
- **Handoff:** Primitives imported by Sessions 06–17.

### Session 06 — Party Core, Legal/Trading Identity & External Ref Contracts
- **Objective:** Implement canonical `Party`, `PartyAlias`, `PartyExternalId`, `PartyLocation` (root hierarchy), and EN/UR search key normalizer.
- **Inspect:** `P5.3-CANONICAL-IDENTITY-SPEC.md`, `src/shared/partyCorePrimitives.ts`.
- **Deliverables:** `src/shared/partyIdentityContracts.ts`, `src/shared/partyIdentityValidators.ts`, `tests/partyIdentityContracts.test.ts`, `P5.6-PARTY-CORE-REPORT.md`.
- **Dependencies:** Session 05.
- **Scope Boundaries:** Pure TS contracts only; zero DB/API/UI; zero P4.3 modification.
- **Tests & Verification:** Self-parent & hierarchy cycle rejection, legal vs trading name preservation, Urdu Unicode folding, conflicting external ref, replay checksum mismatch, tenant isolation, PII, determinism.
- **Risks & Stop Conditions:** If `partyIdentityValidators.ts` exceeds ~1,500 lines, split search normalizer into `partySearchContracts.ts`.
- **Exit Criteria:** Focused suite + `tsc --noEmit` + build pass.
- **Handoff:** `PartyId`, `PartyLocationId`, and normalizers passed to Sessions 07–11.

### Session 07 — Supplier Relationship Contracts (Bridging P4.3)
- **Objective:** Implement `SupplierRelationship` bridging `PartyId ↔ SupplierId` and reusing P4.3 classifications/lifecycles/permissions verbatim.
- **Inspect:** `src/shared/supplierIdentityContracts.ts`, `src/shared/partyIdentityContracts.ts`, `P5.4-RELATIONSHIP-LIFECYCLE-SPEC.md`.
- **Deliverables:** `src/shared/partySupplierRelationshipContracts.ts`, `src/shared/partySupplierRelationshipValidators.ts`, `tests/partySupplierRelationshipContracts.test.ts`, `P5.7-SUPPLIER-RELATIONSHIP-REPORT.md`.
- **Dependencies:** Session 06.
- **Scope Boundaries:** Bridges P4.3; never replaces `SupplierId` or mutates P4.3 files.
- **Tests & Verification:** Illegal transitions, `blocked → active` denied, AI denial, SoD, `MW-GAP-10` warehouse grant, stale `expectedVersion`, open-tx missing-history check, independence from `CustomerRelationship`.
- **Risks & Stop Conditions:** Duplicating P4.3 enums or loosening SoD → stop and reuse P4.3 directly.
- **Exit Criteria:** Focused suite + P4.3 regression + `tsc --noEmit` pass.
- **Handoff:** `SupplierRelationshipId` bridge handed to Sessions 12, 13, 14, 18.

### Session 08 — Customer Relationship Contracts
- **Objective:** Implement `CustomerId`, `OutletId`, and independent `CustomerRelationship` lifecycle contracts.
- **Inspect:** `P5.4-RELATIONSHIP-LIFECYCLE-SPEC.md`, `src/shared/partyIdentityContracts.ts`, `src/shared/partySupplierRelationshipContracts.ts`.
- **Deliverables:** `src/shared/partyCustomerRelationshipContracts.ts`, `src/shared/partyCustomerRelationshipValidators.ts`, `tests/partyCustomerRelationshipContracts.test.ts`, `P5.8-CUSTOMER-RELATIONSHIP-REPORT.md`.
- **Dependencies:** Sessions 06–07.
- **Scope Boundaries:** Zero credit-limit approval, pricing engine, or live sales-order logic.
- **Tests & Verification:** Supplier-suspended / customer-active independence proof, illegal transitions, SoD, AI denial, cross-tenant/WH grant, open-order check honesty (`historyAvailable: false`).
- **Risks & Stop Conditions:** Inventing credit tiers or order authorization → remove and mark `POLICY_REQUIRED`.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** `CustomerId`/`OutletId`/`CustomerRelationshipId` handed to Sessions 12, 13, 15, 18.

### Session 09 — Scoped Contacts & Representatives Contracts
- **Objective:** Implement `Contact` and `N:M` `PartyContactBinding` supporting shared contacts, recycled-phone risk flags, and strict PII exclusion.
- **Inspect:** `src/shared/supplierIdentityContracts.ts:71-84,307-316`, `src/shared/partyIdentityContracts.ts`.
- **Deliverables:** `src/shared/partyContactContracts.ts`, `src/shared/partyContactValidators.ts`, `tests/partyContactContracts.test.ts`, `P5.9-CONTACTS-REPORT.md`.
- **Dependencies:** Session 06.
- **Scope Boundaries:** Business-channel pointers only; zero personal PII (`cnic`, `dob`, `personalPhone`, `personalEmail`, etc.).
- **Tests & Verification:** Shared contact bound to 2 parties legitimately, recycled phone triggers manual-review flag, phone never accepted as canonical ID, disallowed PII rejection, tenant isolation.
- **Risks & Stop Conditions:** Global uniqueness enforced on phone/email → stop (breaks shared contacts & recycled phones).
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** `ContactId` & bindings passed to Sessions 11, 16, 17.

### Session 10 — Addresses & Branch Location Contracts
- **Objective:** Implement immutable copy-on-write `Address` and `PartyLocation` (branches, depots, retail outlets, billing/return sites) with EN/UR fields.
- **Inspect:** `src/shared/supplierIdentityContracts.ts:317-327`, `src/shared/partyIdentityContracts.ts`.
- **Deliverables:** `src/shared/partyAddressLocationContracts.ts`, `src/shared/partyAddressLocationValidators.ts`, `tests/partyAddressLocationContracts.test.ts`, `P5.10-ADDRESS-LOCATION-REPORT.md`.
- **Dependencies:** Session 06.
- **Scope Boundaries:** Zero live geocoding / Google Maps API calls / `homeAddress` PII.
- **Tests & Verification:** Immutable snapshot when referenced by finalized doc, copy-on-write produces new `AddressId`, bilingual EN/UR fields, cross-tenant location rejection, delete-block on open refs.
- **Risks & Stop Conditions:** Mutating referenced historical addresses in place → reject.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** `AddressId` & `PartyLocationId` passed to Sessions 11, 16, 18.

### Session 11 — Verification, Duplicate Detection & Merge/Split Governance
- **Objective:** Implement `PartyTaxEvidence`, `PartyVerificationRecord`, `DuplicateCandidate`, `MergeSplitProposal`, and append-only acyclic `PartyIdentityLineage`.
- **Inspect:** `src/shared/supplierIdentityContracts.ts:235-246,328-339`, `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`, `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md`.
- **Deliverables:** `src/shared/partyGovernanceResolutionContracts.ts`, `src/shared/partyGovernanceResolutionValidators.ts`, `tests/partyGovernanceResolutionContracts.test.ts`, `P5.11-VERIFICATION-MERGE-SPLIT-REPORT.md`.
- **Dependencies:** Sessions 06, 09, 10.
- **Scope Boundaries:** No external FBR/NTN API calls; zero destructive deletes; AI strictly advisory (`open` flag only).
- **Tests & Verification:** Claimed external tax verification rejected, canonical pair order `source < target`, shared phone alone cannot auto-merge, lineage cycle rejection, SoD on merge/split approval, AI denial, replay idempotency.
- **Risks & Stop Conditions:** Oversized validator → split `PartyVerificationRecord`/`PartyTaxEvidence` from `MergeSplitProposal`/`PartyIdentityLineage`.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** Lineage resolver contract passed to Sessions 13, 18, 19.

### Session 12 — Commercial Profile & Term Reference Boundaries
- **Objective:** Implement effective-dated `CommercialProfileRef` referencing P4.2 `CreditTermsEvidence`, P4.4 `SupplierOfferId`, and future customer term placeholders without inventing policies.
- **Inspect:** `src/shared/procurementContracts.ts` (`CreditTermsEvidence`), `src/shared/supplierCommercialOfferContracts.ts`, `src/shared/partySupplierRelationshipContracts.ts`, `src/shared/partyCustomerRelationshipContracts.ts`.
- **Deliverables:** `src/shared/partyCommercialProfileContracts.ts`, `src/shared/partyCommercialProfileValidators.ts`, `tests/partyCommercialProfileContracts.test.ts`, `P5.12-COMMERCIAL-PROFILE-REPORT.md`.
- **Dependencies:** Sessions 07–08.
- **Scope Boundaries:** Zero computed credit limits, balances, discounts, tax rates, or FX conversion. Non-PKR → `UNRESOLVED_POLICY_REQUIRED`.
- **Tests & Verification:** Overlapping active effective windows rejected, non-PKR flagged unresolved, historical term snapshots immutable, missing policy returns `UNRESOLVED_POLICY_REQUIRED`.
- **Risks & Stop Conditions:** Hardcoding credit days/limits or interest rules → remove immediately.
- **Exit Criteria:** Focused suite + P4.4 regression + `tsc --noEmit` pass.
- **Handoff:** `CommercialProfileRefId` passed to Sessions 13, 15, 18.

### Session 13 — Relationship History & Immutable Snapshot Chain
- **Objective:** Implement append-only `RelationshipVersionSnapshot` chain, effective-dated lookup, and tamper-evident canonical payload-hash verification.
- **Inspect:** `src/shared/partySupplierRelationshipContracts.ts`, `src/shared/partyCustomerRelationshipContracts.ts`, `src/shared/partyGovernanceResolutionContracts.ts`.
- **Deliverables:** `src/shared/partyRelationshipHistoryContracts.ts`, `src/shared/partyRelationshipHistoryValidators.ts`, `tests/partyRelationshipHistoryContracts.test.ts`, `P5.13-RELATIONSHIP-HISTORY-REPORT.md`.
- **Dependencies:** Sessions 07, 08, 11, 12.
- **Scope Boundaries:** Pure chain validator only; `isPersistedAuditRecord: false`.
- **Tests & Verification:** Version gap/regression rejected, broken `previousVersionId` rejected, timestamp regression rejected, historical lookup honors `asOfIso`, retroactive mutation blocked, determinism.
- **Risks & Stop Conditions:** Claiming durable tamper-proof storage without DB → keep `isPersistedAuditRecord: false`.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** Snapshot chain passed to Sessions 14, 15, 18, 19.

### Session 14 — Supplier Performance Evidence Bridge (P4.13 Reuse)
- **Objective:** Implement thin read-only bridge linking `PartyId`/`SupplierRelationshipId` to P4.13 `SupplierEvidenceSummary` and KPI snapshots without duplicating formulas.
- **Inspect:** `src/shared/procurementIntelligenceContracts.ts`, `src/shared/procurementIntelligenceValidators.ts`, `src/shared/partySupplierRelationshipContracts.ts`.
- **Deliverables:** `src/shared/partySupplierPerformanceBridge.ts`, `tests/partySupplierPerformanceBridge.test.ts`, `P5.14-SUPPLIER-PERFORMANCE-BRIDGE-REPORT.md`.
- **Dependencies:** Sessions 07, 13.
- **Scope Boundaries:** Read-only bridge only; zero recomputation of P4.13 KPIs; zero automated ranking/selection.
- **Tests & Verification:** Missing vs explicit-zero preserved verbatim from P4.13, merged-party lineage resolves historical `SupplierId` honestly, `isAutomaticRanking: false`, price-visibility redaction preserved.
- **Risks & Stop Conditions:** Any copied KPI formula diverging from P4.13 → delete and reference P4.13 directly.
- **Exit Criteria:** Focused suite + P4.13 regression + `tsc --noEmit` pass.
- **Handoff:** Performance bridge passed to Session 18.

### Session 15 — Customer Relationship & Service Intelligence Contracts
- **Objective:** Implement pure, read-only, zero-float BigInt customer relationship/service KPI contracts (order/fulfillment/return/dispute/coverage evidence shapes, explicit zero vs unavailable, bilingual EN/UR labels).
- **Inspect:** `src/shared/partyCustomerRelationshipContracts.ts`, `src/shared/unifiedDistributorVisibility.ts`, `src/shared/procurementIntelligenceContracts.ts` (pattern reuse only).
- **Deliverables:** `src/shared/partyCustomerIntelligenceContracts.ts`, `src/shared/partyCustomerIntelligenceValidators.ts`, `tests/partyCustomerIntelligenceContracts.test.ts`, `P5.15-CUSTOMER-INTELLIGENCE-REPORT.md`.
- **Dependencies:** Sessions 08, 12, 13.
- **Scope Boundaries:** Advisory-only; zero fabricated live baselines, credit scores, churn predictions, or automated blocking/pricing.
- **Tests & Verification:** Missing vs partial-null vs explicit-zero (applying P4.14-F02/F05 lessons from day one!), EN LTR / UR RTL labels, price redaction, determinism.
- **Risks & Stop Conditions:** Coercing `null` to `0n` or omitting `completeness` parity → block until fixed.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** Customer intel contracts passed to Sessions 18, 19.

### Session 16 — Import, External Mapping & Offline-Readiness Contracts
- **Objective:** Implement `PartyImportBatch` and `SyncEnvelope` matching `DOMAIN_MANIFESTS[DigitalOperations]` (`idempotencyKey`, `checksum`, conflict escalation, partial-failure row classification).
- **Inspect:** `src/shared/domains.ts:101-119`, `src/shared/partyIdentityContracts.ts`, `src/shared/partyContactContracts.ts`, `src/shared/partyAddressLocationContracts.ts`.
- **Deliverables:** `src/shared/partyImportOfflineContracts.ts`, `src/shared/partyImportOfflineValidators.ts`, `tests/partyImportOfflineContracts.test.ts`, `P5.16-IMPORT-OFFLINE-REPORT.md`.
- **Dependencies:** Sessions 06, 09, 10, 11.
- **Scope Boundaries:** Pure contract envelopes only; zero CSV/Excel parser IO, zero SQLite/PostgreSQL runtime.
- **Tests & Verification:** Replay same key + same checksum (`REPLAY_NO_OP`), replay same key + different checksum (`REPLAY_PAYLOAD_MISMATCH`), partial row failure isolation, duplicate row quarantine, max batch cap, cross-tenant row rejection.
- **Risks & Stop Conditions:** Silent last-write-wins overwrite on conflict → reject.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** Sync contracts passed to Sessions 17, 19.

### Session 17 — Security, Privacy, Audit Envelope & Redaction Hardening
- **Objective:** Implement consolidated `PartyAuditEventEnvelope`, redaction projector (safe error/log payloads), provisional RBAC matrix evaluator (`rolePermissionMatrixVerified: false`), and privacy-boundary sweep across all P5 modules.
- **Inspect:** `src/shared/security.ts`, `src/shared/party*.ts`, `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md`.
- **Deliverables:** `src/shared/partySecurityAuditContracts.ts`, `src/shared/partySecurityAuditValidators.ts`, `tests/partySecurityAuditContracts.test.ts`, `P5.17-SECURITY-PRIVACY-REPORT.md`.
- **Dependencies:** Sessions 06–16.
- **Scope Boundaries:** Contract-level provisional checks only; zero claims of persisted audit sink or verified RBAC.
- **Tests & Verification:** Untrusted header denied, cross-tenant zero-leakage error text, raw tax/phone redacted from findings, `auditPersistenceRequired: true` fail-closed contract flag, AI mutation blocked across all verbs.
- **Risks & Stop Conditions:** Any raw PII or cross-tenant identifier echoed in error messages → fix immediately.
- **Exit Criteria:** Focused suite + `tsc --noEmit` pass.
- **Handoff:** Security evidence handed to Session 19.

### Session 18 — P3 / P4 Cross-Domain Compatibility Verification
- **Objective:** Write cross-domain integration tests proving P5 coexists cleanly with P3.3–P3.10 and P4.2–P4.13 without duplicating authorities or breaking existing contracts.
- **Inspect:** All P5 modules + `src/shared/catalogue.ts`, `supplierIdentityContracts.ts`, `procurementCostEvidenceContracts.ts`, `procurementIntelligenceContracts.ts`, `unifiedDistributorVisibility.ts`.
- **Deliverables:** `tests/p5CrossDomainCompatibility.test.ts`, `P5.18-P3-P4-COMPATIBILITY-REPORT.md`.
- **Dependencies:** Sessions 07, 08, 11–15, 17.
- **Scope Boundaries:** Zero modifications to P3/P4 files.
- **Tests & Verification:** End-to-end pure trace (`Party → SupplierRelationship → SupplierId → P4.3–P4.13` AND independent `CustomerRelationship`), P4 regression suite, key P3 regressions, `tsc --noEmit`.
- **Risks & Stop Conditions:** Any P3/P4 breakage or duplicated authority discovered → stop and fix in P5 only.
- **Exit Criteria:** Integration suite + P4 + P3 regressions pass.
- **Handoff:** Compatibility matrix passed to Session 19.

### Session 19 — Reliability, Recovery & Adversarial Stress Suite
- **Objective:** Execute exhaustive adversarial testing covering concurrency/stale version, unknown transaction outcomes, restore/reconciliation DAG checks, collection bounds, determinism (10x), bilingual RTL parity, and static hygiene scan across ALL P5 modules.
- **Inspect:** All P5 modules & test files, `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md`.
- **Deliverables:** `tests/p5AdversarialReliability.test.ts`, `P5.19-RELIABILITY-AND-ADVERSARIAL-REPORT.md`.
- **Dependencies:** Sessions 16–18.
- **Scope Boundaries:** Pure contract verification only; fix only verified P5 defects found.
- **Tests & Verification:** Full P5 suite, all 12 P4 suites, P3 regressions (all `109+` discovered files if feasible; report discovered vs executed separately), `compile_applet`, `tsc --noEmit`, static forbidden-API scan.
- **Risks & Stop Conditions:** Any flaky/non-deterministic test or `?? 0n` partial-null leak → fix before Session 20.
- **Exit Criteria:** Zero failures, zero runtime hygiene violations, clean build & `tsc --noEmit`.
- **Handoff:** Complete test/build/scan dossier handed to Session 20.

### Session 20 — Independent Final P5 Contract Acceptance & Closure
- **Objective:** Strictly read-only independent final acceptance review issuing 4 separate verdicts (Pure P5 Contract Architecture, P3/P4 Integration Compatibility, Operational Execution `BLOCKED`, Production Readiness `BLOCKED`), closing P5 contract architecture cleanly without starting P6.
- **Inspect:** All P5.1–P5.19 reports, P5 source/test files, `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md`, `P4-FINAL-BLOCKER-AND-DECISION-REGISTER.md`.
- **Deliverables:** `P5-FINAL-CLOSURE-AND-ACCEPTANCE-REPORT.md`, `P5-FINAL-BLOCKER-AND-DECISION-REGISTER.md`.
- **Dependencies:** Session 19.
- **Scope Boundaries:** Strictly read-only (no source/test/config edits). Do **not** start P6.
- **Tests & Verification:** Re-verify key test counts, `compile_applet`, `tsc --noEmit`, `NO_GIT_REPO`, `OBS-P3713-02` count.
- **Risks & Stop Conditions:** Any unresolved Medium/High P5 defect → issue `QUALIFIED` / `HOLD` and document exact bounded remediation required.
- **Exit Criteria:** Four-part verdict issued, every gap/blocker preserved with exact IDs, stop cleanly.
- **Handoff:** Ready for owner policy ratification & future persistence/infrastructure programme (outside P5).

*(End of P5 20-Session Engineering Plan.)*
