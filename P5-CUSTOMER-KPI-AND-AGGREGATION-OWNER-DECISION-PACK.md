# DISTROVA — P5 Customer KPI & Aggregation Owner Decision Pack

**Document ID:** `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK`  
**Task ID:** `p5.customer-kpi-decision-pack.v1`  
**Mode:** Evidence-led architecture analysis ONLY — strictly read-only; zero implementation  
**Status:** **`OWNER DECISION REQUIRED`** *(this pack makes zero business-policy decisions and does NOT modify the Session 15 `NOT READY` verdict)*  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Implementation Status:** Session 15 and Session 16 have **NOT** started. Zero source, test, schema, migration, API, UI, package, configuration, or prior-report files were modified.

---

## 0. How to Read This Document (Decision vs Recommendation Boundary)

- **Fact / Verified Evidence:** Directly observed in repository files cited with exact paths and line numbers.
- **Non-binding Technical Recommendation:** Clearly labeled as **`[REC — NOT APPROVED]`**. Recommendations carry **zero** policy authority until formally signed by the owner.
- **Approved Decision:** **NONE in this document.** Every policy item in Section 4 is marked **`OWNER DECISION REQUIRED`**.
- **Anti-Invention Guarantee:** This document contains **zero** invented KPI formulas, **zero** invented denominators, **zero** default thresholds, **zero** default risk weights, and **zero** implemented aggregation logic.

---

## 1. Customer KPI Authority Analysis & Proposed `P5R-F03` Annex Structure

### 1.1 Verified Existing Foundations vs Missing Authoritative Sources

| Category | Current Repository Evidence | Authority Status |
| --- | --- | --- |
| **Canonical Customer & Party Identity** | `src/shared/partyIdentityContracts.ts` (`p5.2.v1`, `PartyId`, string-assignable `CustomerId:273`), `src/shared/customerRelationshipContracts.ts` (`p5.6.v1`, `CustomerSegment:197`, `CustomerRelationshipProfileNonClaims:96`) | **EXISTS** — Identity & lifecycle only; explicitly disclaims KPIs (`isCreditworthinessScore: false`, `isPaymentReliabilityProof: false`, `isFinancialRiskRating: false`, `isSalesOrderAuthority: false`, `isKhataOrReceivableAuthority: false`). |
| **Outlet & Multi-Location Identity** | `src/shared/outletIdentityContracts.ts` (`p5.10.v1`, `OutletId`) | **EXISTS** — Outlet identity distinct from Party/Customer/Warehouse/route. **Missing:** canonical Address Master (`WSB-F05`). |
| **Commercial Terms & Snapshots** | `src/shared/partyCommercialProfileContracts.ts` (`p5.12.v1`, `SUPPORTED_COST_CURRENCY:88`), `src/shared/partyRelationshipHistoryContracts.ts` (`p5.13.v1`, `isPerformanceOrQualityClaimGenerated:170`) | **EXISTS (pointer/history only)** — Zero credit limits, pricing, customer payment terms, or KPI claims; non-PKR remains `UNRESOLVED_POLICY_REQUIRED` (`P5-OD-13` / `OD-06`). |
| **Verification & Identity Lineage (`P5R-F04`)** | `src/shared/partyGovernanceResolutionContracts.ts` (`PartyVerificationRecord:243`, `DuplicateCandidateRecord:491`, `PartyIdentityLineageEdge:620`), `Validators.ts` (`validatePartyIdentityLineageAcyclic:1644`) | **EXISTS** — Acyclic DAG validation only; zero automatic merge or cross-ID equivalence authority. |
| **Bilingual Labels, Completeness & Redaction Patterns** | `src/shared/unifiedDistributorVisibility.ts` (`p3.10.9.v1`, `VISIBILITY_LOCALE_DIRECTION:70`, `EpistemicKind:121`, `EvidenceFreshnessState:128`, `EvidenceCompletenessState:129`); `src/shared/procurementIntelligenceContracts.ts` (`p4.13.v1`, `LocalizedText:227`, `LocalizedPresentationMeta:232`, `ProcurementKpiValueState:271`, `ProcurementPriceVisibilityAssessment:456`, `ProcurementKpiDefinition:468`, `ProcurementKpiResult:682`) | **PATTERN EXISTS ONLY** — P4.13 governs **supplier procurement KPIs**, NOT customer relationship/service KPIs. |
| **Authoritative Customer Order / Commitment Source** | `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:33` (`P5-G19` = `FUTURE_PHASE`). No canonical `SalesOrder` contract or persisted order schema exists in P3/P4/P5. | **MISSING** — Required before order-count, order-value, or fulfillment-rate KPIs can cite an authoritative source. |
| **Authoritative Customer Delivery / Fulfillment Source** | P3.7.8/P3.7.9 (`vanLoadPlanningEngine.ts`, `vehicleStockReturnsOffline.ts`) cover van-load planning and offline vehicle-stock returns using `CustomerId` strings, NOT confirmed customer delivery acceptance or signed proof-of-delivery authority. | **MISSING / PARTIAL** — Van-custody contracts are not canonical customer-service fulfillment authorities (`P5-G19` = `FUTURE_PHASE`). |
| **Authoritative Customer Return / Damage Source** | `vehicleStockReturnsOffline.ts` covers offline vehicle stock return envelopes only; no canonical customer return-reason, disposition, or credit-note authority exists. | **MISSING / PARTIAL** — Requires source-authority designation or explicit `CALLER_SUPPLIED_UNVERIFIED_EVIDENCE` limitation. |
| **Authoritative Customer Dispute / Claim Source** | No canonical customer dispute lifecycle, adjudication, or SLA-resolution contract exists in P3/P4/P5. | **MISSING** — Required before any dispute count, aging, or resolution KPI can be defined. |
| **Authoritative Customer Coverage / Visit / Territory Source** | `CustomerRelationshipMetadata` stores optional unverified `territoryCodeRef` / `routeCodeRef` strings only (`customerRelationshipContracts.ts:234-235`). No canonical route-schedule or visit-plan authority exists (`P5-G19` = `FUTURE_PHASE`). | **MISSING** — Required before any coverage KPI can define expected vs visited denominators. |
| **Authoritative AR / Credit / Payment History Source** | `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:32` (`P5-G18` = `FUTURE_PHASE`). Explicitly out of P5 scope (`P5-OD-04`). | **OUT OF P5 SCOPE / MISSING** — Must NOT be inferred or approximated inside Session 15. |
| **Customer KPI Specification Annex (`P5R-F03`)** | Verified absent in `P5.15-READINESS-AND-DEPENDENCY-RECONCILIATION.md` (only `P3.7.12-RECONCILIATION-RECOVERY-AND-KPI-VERIFICATION-REPORT.md` matches `*kpi*`/`*annex*`). | **MISSING — MANDATORY BLOCKER (`HIGH`)** |

**Data-Dependency Reality Check:** Even after `P5R-F03` defines the KPI specification, P5 remains pure, database-agnostic TypeScript (`PRODUCTION_BLOCKER_A/B`, empty/absent DB schemas, `NO_PERSISTED_AUDIT_SINK`). Therefore any Session 15 contract can validate **caller-supplied evidence snapshots only** and cannot claim live operational telemetry, persisted baselines, or real-time KPI completeness.

### 1.2 Proposed Mandatory `P5R-F03` Customer KPI Specification Annex Structure

**[REC — NOT APPROVED]:** Adapt the structural discipline of P4.13's `ProcurementKpiDefinition` (`src/shared/procurementIntelligenceContracts.ts:468-483`), expanded with P4.14-F02/F05 and P5R-F04 governance fields, so **no KPI may enter Session 15 code without a fully signed row** completing every field below:

| Required Annex Field | Why Mandatory | Required Owner Content (Must Be Supplied — Not Invented Here) |
| --- | --- | --- |
| `kpiId` | Stable canonical identifier, collision-free vs P4.13 `ProcurementKpiId` | `<OWNER_RATIFICATION_REQUIRED>` |
| `domainScope` | Prevents supplier/customer or Outlet/Customer conflation | Exact entity grain (`CustomerId`, `CustomerRelationshipId`, `OutletId`, or `PartyId`) |
| `label` (`en` LTR / `ur` RTL) | Bilingual parity (`VISIBILITY_LOCALE_DIRECTION`, `P5-G17`) | Approved English & Urdu business terminology |
| `businessPurposeAndNonClaims` | Separates factual observation from risk/credit/blocking decisions | Explicit statement of what the KPI does *not* prove |
| `formula` | Eliminates ambiguous or ad-hoc math | Exact deterministic **zero-float BigInt** expression (no `number`/`parseFloat`) |
| `numerator` | Prevents hidden filtering or double counting | Exact included record predicate, field, and unit/scale |
| `denominator` | Prevents misleading percentages or zero-division hacks | Exact population predicate, unit/scale, and zero-denominator state |
| `unitAndRoundingMode` | Preserves exact arithmetic (`OD-03` lesson) | Exact unit (`COUNT`, `RATIO_EXACT`, `SCALED_QTY_1000`, `PAISA_PKR`, `HOURS_EXACT`, etc.) + truncation/rounding rule |
| `periodWindow` | Guarantees reproducible time slicing | Window bounds (`periodStartIso`, `periodEndIso`), timestamp basis (occurrence vs recorded vs effective — P5.13), timezone (UTC), and `asOfIso` / staleness cutoff |
| `authoritativeSource` | Prevents fabricating data from non-authoritative modules | Exact P3/P4/P5 contract file/type **or** explicit `FUTURE_PHASE_CALLER_SUPPLIED_ONLY` tag + `historyAvailable` requirement |
| `exclusions` | Eliminates `P414-F02`-class inconsistent filtering | Cancelled, draft, superseded, reversed, test, duplicate-suspected, unverified, `UNRESOLVED_POLICY_REQUIRED`, `BLOCKED_MISSING_EVIDENCE`, and cross-tenant rows |
| `completenessRule` | Eliminates `P414-F05`-class partial-null coercion | Exact mapping to 4-member `EvidenceCompletenessState` (`COMPLETE | PARTIAL | MISSING | UNAVAILABLE`) when any source field is `null` or missing |
| `zeroVsUnavailableSemantics` | Guarantees explicit `0` never merges with missing data | Distinct state mapping (e.g., `EXPLICIT_ZERO` vs `UNAVAILABLE_MISSING_HISTORY` vs `INSUFFICIENT_EVIDENCE` vs `UNRESOLVED_POLICY_REQUIRED` vs `STALE_EVIDENCE` vs `BLOCKED_UNAUTHORIZED`) |
| `comparabilityRules` | Prevents nonsensical mixing across units/currencies/entities | Same-currency (`PKR` only unless `P5-OD-13`/`OD-06` ratified), same-base-unit, same-grain, same-period rules |
| `lineageAndDeduplicationRule` (`P5R-F04`) | Prevents double counting across merged/split parties | Exact handling of `PartyIdentityLineageEdge`, `AMBIGUOUS_SPLIT`, and `P5-OD-09` aggregation status |
| `visibilityAndRedactionRule` | Protects pricing/margin/PII (`OD-10`, `P5-OD-01`, `P5-OD-02`) | Required provisional `PermissionCode` (`rolePermissionMatrixVerified: false`), `header_unverified` denial, redacted (`null`) field list |
| `policyDependencies` | Traces every unresolved decision blocking the KPI | Exact IDs (`P5-OD-08`, `P5-OD-09`, `P5-OD-13`, `OD-03`, `OD-06`, `OD-10`, etc.) |
| `signOffStatus` | Hard gate before implementation | Owner name, date, version (`UNRATIFIED` today) |

### 1.3 Candidate KPI Domains Mentioned in Plan (Formulas Deliberately Unspecified)

`P5-20-SESSION-ENGINEERING-PLAN.md:165` names five evidence domains for Session 15. **Every row below intentionally omits formulas, numerators, denominators, and source authorities pending owner ratification of `P5R-F03`:**

| Candidate Domain (Plan Ref) | Missing Authoritative Source Dependency | Required Annex Elements Status |
| --- | --- | --- |
| **Order evidence** | Canonical `SalesOrder` contract (`P5-G19` = `FUTURE_PHASE`) | Formula: `<UNRATIFIED>` · Numerator/Denominator: `<UNRATIFIED>` · Source: `<MISSING>` · Period/Exclusions/Completeness/Zero-vs-Unavailable/Comparability: `<UNRATIFIED>` |
| **Fulfillment evidence** | Confirmed delivery / acceptance / PoD authority (`P5-G19` = `FUTURE_PHASE`; P3.7.8 is planning only) | Formula: `<UNRATIFIED>` · Numerator/Denominator: `<UNRATIFIED>` · Source: `<MISSING>` · Period/Exclusions/Completeness/Zero-vs-Unavailable/Comparability: `<UNRATIFIED>` |
| **Return evidence** | Canonical customer return-reason & disposition authority (P3.7.9 is offline van custody only) | Formula: `<UNRATIFIED>` · Numerator/Denominator: `<UNRATIFIED>` · Source: `<MISSING>` · Period/Exclusions/Completeness/Zero-vs-Unavailable/Comparability: `<UNRATIFIED>` |
| **Dispute evidence** | Canonical customer dispute/claim lifecycle & adjudication authority | Formula: `<UNRATIFIED>` · Numerator/Denominator: `<UNRATIFIED>` · Source: `<MISSING>` · Period/Exclusions/Completeness/Zero-vs-Unavailable/Comparability: `<UNRATIFIED>` |
| **Coverage evidence** | Canonical route schedule / visit plan authority (`OutletId` exists in P5.10; route plan does not) | Formula: `<UNRATIFIED>` · Numerator/Denominator: `<UNRATIFIED>` · Source: `<MISSING>` · Period/Exclusions/Completeness/Zero-vs-Unavailable/Comparability: `<UNRATIFIED>` |

---

## 2. `P5-OD-08` — Baselines, SLA Thresholds & Service-Risk Weighting

**Status:** **`OWNER DECISION REQUIRED`** *(OPEN in `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:63`)*  
**Core Architectural Distinction (Must Never Be Collapsed):**

| Layer | Meaning | Permitted Without `P5-OD-08`? |
| --- | --- | --- |
| **Observed Metric** | Factual count or exact ratio computed strictly from verified, comparable source evidence (e.g., `COMPLETE`/`PARTIAL`, explicit `0` vs `UNAVAILABLE`). | Only *after* `P5R-F03` defines the formula & authoritative source. |
| **Approved Threshold / Baseline** | Normative target or alert boundary (e.g., "good", "late", "overdue", "low coverage") signed by the business owner. | **NO** — must return `UNRESOLVED_POLICY_REQUIRED` with zero invented cutoffs. |
| **Composite Risk / Reliability Score** | Weighted combination or label classifying a customer's reliability, churn risk, or priority. | **NO** — prohibited as normative without signed weighting, governance, and bias/gaming controls (`P5-G18`/`P5-OD-04` also keep credit scoring out of P5). |

### Policy Alternatives for `P5-OD-08` (No Default Thresholds or Weights Proposed)

| Option | Description | Benefits | Limitations | Data Requirements | Gaming / Abuse Risks | Operational Consequences |
| --- | --- | --- | --- | --- | --- | --- |
| **Option 8A — Observed Evidence Only (Zero Thresholds / Zero Weights)** | Expose factual metrics & completeness states only; keep all threshold/alert/risk fields `UNRESOLVED_POLICY_REQUIRED` (mirrors P4.13's `rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED'`). | Fastest safe path; zero unvalidated judgment; zero risk of false customer penalties; aligns with P5 pure-contract discipline. | Managers must interpret raw evidence manually; no automated exception triage. | Verified period evidence only (no historical baseline corpus required). | Lowest gaming risk — no cliff cutoff to manipulate. | Manual review workload stays higher; zero risk of wrongful blocking or mis-pricing. |
| **Option 8B — Owner-Configured Static Thresholds (No Composite Score)** | Expose observed metrics plus owner-signed, effective-dated, tenant/segment-scoped static alert boundaries (`info`/`warning`/`critical`); zero composite weighted score. | Transparent, explainable alerts; auditable versioned policy; supports Urdu/English alert notices without black-box scoring. | Static thresholds may misclassify seasonal, rural, or newly onboarded customers (`CustomerSegment`). | Signed baseline table per segment/channel, effective dates, minimum sample-size rule, and exception override workflow. | **Split-order / timing gaming:** reps delay booking or split orders to stay under dispute/return count cutoffs; cherry-picking easy outlets. | Requires owner-maintained threshold governance and human review before any operational action (`NO_AI`). |
| **Option 8C — Cohort / Historical Baseline Comparisons (Relative Bands)** | Compare each customer/outlet against its own prior period or same-segment cohort distribution (still advisory-only, zero automated blocking). | Accounts for seasonality and regional distribution differences better than global cutoffs. | High risk of misleading signals when history is sparse, incomplete, or shifted by promotions/stockouts; complex comparability rules. | Multi-period complete historical baseline data, minimum sample size, stockout/holiday exclusion markers, and lineage continuity. | **Baseline inflation / sandbagging:** poor baseline performance normalizes bad service; hiding returns in miscodes lowers return rate. | Heavy data-hygiene burden; unusable while DB/history persistence is absent (`PRODUCTION_BLOCKER_A/B`). |
| **Option 8D — Composite Weighted Service-Risk Score (Advisory-Only)** | Owner-ratified formula combining multiple normalized KPIs with explicit weights, caps, and mandatory evidence-completeness gates. | Single summary indicator for prioritization (strictly advisory, never credit/blocking). | Opaque trade-offs (e.g., high order volume masks frequent disputes); hardest to calibrate, defend, and audit; risks drifting into banned creditworthiness scoring (`P5-OD-04`). | Complete verified history across **every** component KPI, sensitivity testing, owner-signed weight table, and mandatory re-review SLA. | **Severe gaming risk:** optimizing easy high-weight metrics while ignoring low-weight severe disputes; data suppression to avoid score drops. | High dispute/fairness burden with distributors and customers; strong governance & legal review recommended before ever authorizing. |

**[REC — NOT APPROVED]:** Because P5 lacks live persisted order/delivery/dispute history and `P5-OD-04` (credit policy) remains open, **Option 8A** (or Option 8A as Phase 1 before revisiting Option 8B once real history exists) avoids premature normative cutoffs. **This is NOT an approved decision.**

---

## 3. `P5-OD-09` — Cross-Identifier Aggregation Policy

**Status:** **`OWNER DECISION REQUIRED`** *(candidate addition from `P5R-F15`; explicitly unresolved and blocked in `src/shared/partySupplierPerformanceBridge.ts:125,150,1765`)*  
**Scope:** Governs BOTH **Supplier-side cross-`SupplierId` aggregation** (post-P5.14) AND **Customer-side cross-`CustomerId` / cross-`OutletId` / cross-`PartyId` aggregation** (if requested in Session 15).

### Preservation of `P5R-F04` Lineage Requirements (Applies to ALL Options)
- Any reference to merged or split parties MUST reuse P5.11 `PartyIdentityLineageEdge` (`src/shared/partyGovernanceResolutionContracts.ts:620`) and `validatePartyIdentityLineageAcyclic` (`src/shared/partyGovernanceResolutionValidators.ts:1644`).
- `1 → N` splits lacking explicit disambiguating context MUST return `AMBIGUOUS_SPLIT` (never arbitrarily assigned to one branch).
- Missing required lineage MUST return `LINEAGE_MISSING`; cycles and cross-tenant edges MUST fail closed.
- Duplicate candidates (`DuplicateCandidateRecord`), shared phones/addresses, matching names, or unverified tax IDs are **NEVER** proof of identity equivalence and MUST NOT trigger aggregation or merging.
- Dual-role Parties (same `PartyId` acting as both Supplier and Customer) keep Supplier (`SupplierId`) and Customer (`CustomerId`) identities and lifecycles strictly independent.

### Policy Alternatives for `P5-OD-09` (Zero Aggregation Implemented)

| Option | Description | Identity & Lineage Implications | Duplication & Double-Counting Implications | Historical Comparability Implications | Audit & Explainability Implications |
| --- | --- | --- | --- | --- | --- |
| **Option 9A — Prohibit Cross-Identifier Aggregation (Strict Isolation)** | Keep every canonical `SupplierId`, `CustomerId`, and `OutletId` strictly unaggregated — mirrors P5.14 (`isAggregatedAcrossSupplierIds: false`). Even two `SupplierId`s under the same `PartyId` stay separate rows. | Simplest and safest; zero risk of false entity collapse; merged/split lineage is displayed as *reference metadata only* without combining numbers. | Zero cross-ID double-counting risk by construction. | Exact continuity per canonical ID; pre-merge and post-merge series remain transparently distinct (users see continuity break explicitly). | Highest audit clarity — every figure maps 1:1 to a single canonical source ID and period snapshot. |
| **Option 9B — Explicitly Linked Lineage Aggregation (Human-Approved Merges Only)** | Permit rollups across IDs **only** when linked by an approved, acyclic P5.11 `PartyIdentityLineageEdge` (verified `merge_superseded`, strict 3-role SoD, zero `AMBIGUOUS_SPLIT`, zero `PARTY_HOLD`, same `tenantId`). | Requires exact tie-breaking rule for dual-`SupplierId` / dual-`CustomerId` ownership, reversal rule for later compensating `split_superseded`, and strict exclusion of unapproved `DuplicateCandidate`s. | High risk if the same historical transaction is referenced under both source and target IDs during transition windows — requires **canonical source-transaction dedup keys** (absent today without persisted order/invoice ledgers). | Retroactive restatement risk: approving a merge changes past period rollups unless snapshots record both *as-reported* and *lineage-adjusted* views (`asOfIso`, P5.13). | Must preserve full lineage edge IDs, approval evidence, contributing source IDs, and unaggregated breakdown alongside any combined figure (`isAggregated: true`). |
| **Option 9C — Owner-Approved Scoped Rollups (Explicit Policy Matrix)** | Keep default strictly **prohibited** (Option 9A), while allowing **only** explicitly whitelisted, owner-signed rollup scopes (e.g., additive counts across a Customer's own `OutletId`s *only*, or same-tenant `PartyId` exposure view labeled `ADVISORY_ROLLUP_ONLY`, while keeping `SupplierId` KPIs separate or vice versa). | Allows granular risk separation (e.g., outlet-to-customer count rollup ≠ merging two distinct `SupplierId`s). Every allowed scope requires its own signed policy entry. | Still requires exact deduplication keys and explicit rules for **non-additive ratios** (never average percentages — sum verified numerators & denominators only where unit/currency match) and mixed completeness (`PARTIAL` propagates!). | Must stamp every rollup with `policyVersionId`, `aggregationScope`, `includedEntityIds`, and `asOfIso` so periods computed under different policy versions are flagged non-comparable. | Moderate-to-high governance overhead; prevents silent drift only if validators fail closed on any unwhitelisted scope and always emit the unaggregated per-ID rows too. |

**[REC — NOT APPROVED]:** Keep **Option 9A** active for P5 pure contracts until persisted transaction dedup keys (`PRODUCTION_BLOCKER_A/B`) and signed tie-breaking / compensating-split policies exist, or restrict future approvals to explicitly scoped **Option 9C** policies with zero silent averaging. **This is NOT an approved decision.**

---

## 4. Owner Decision Register (All Items `OWNER DECISION REQUIRED`)

Nothing below is approved or inferred from existing contracts.

| ID | Exact Decision Question | Available Options | Required Evidence / Input | Consequences of Choice | Required Approval | Status |
| --- | --- | --- | --- | --- | --- | --- |
| **`P5R-F03-A`** | Which exact Customer KPIs are authorized in Session 15, and what is the authoritative source contract for each (order, fulfillment, return, dispute, coverage)? | (1) Defer KPIs until `FUTURE_PHASE` sales/delivery/dispute authorities exist; (2) Authorize caller-supplied-evidence-only KPIs using signed `P5R-F03` annex definitions; (3) Split Session 15 into `15a` (evidence shapes only, zero math) and `15b` (KPI evaluators after annex sign-off). | Signed `P5R-F03` Customer KPI Specification Annex (Section 1.2 fields completed for every KPI). | Determines whether Session 15 implements real evaluators, stays blocked, or splits into non-computing shapes. | Business Owner + Architecture Lead | **`OWNER DECISION REQUIRED`** |
| **`P5R-F03-B`** | What are the exact BigInt formulas, numerator/denominator predicates, units, rounding/truncation rules, period windows, exclusions, `completeness` rules, and explicit-zero vs unavailable mappings for every authorized Customer KPI? | Must be supplied explicitly per KPI row (zero defaults). | Completed Section 1.2 matrix verified against `P414-F02`/`F05` rules. | Eliminates float errors, `null → 0n` coercion, and inconsistent filtering across KPIs and summaries. | Business Owner + Data/Architecture Lead | **`OWNER DECISION REQUIRED`** |
| **`P5R-F03-C`** | How should non-PKR currency and mixed-unit records be handled in Customer KPIs? | (1) Exclude and emit `UNRESOLVED_POLICY_REQUIRED` (matches P5.12 `P5-OD-13` / `OD-06`); (2) Ratify separate FX/unit conversion policy first (`OD-06`). | Link to `OD-06` and `P5-OD-13` decision record. | Prevents invalid cross-currency or cross-unit sums. | Finance Owner + Business Owner | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-08`** | Should Session 15 expose observed metrics only, static owner-signed thresholds, relative cohort baselines, or a composite weighted risk score? | Option `8A` / `8B` / `8C` / `8D` (Section 2). | If `8B`/`8C`/`8D`: signed baseline/threshold/weight table, min sample size, gaming controls, override workflow. | Governs whether normative alerts or risk indicators are allowed or remain `UNRESOLVED_POLICY_REQUIRED`. | Business Owner (+ Risk/Legal if `8D`) | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-09`** | Should cross-identifier aggregation (`SupplierId`, `CustomerId`, `OutletId`, `PartyId`) remain prohibited, allow approved-lineage rollups, or allow only whitelisted scoped rollups? | Option `9A` / `9B` / `9C` (Section 3). | If `9B`/`9C`: dual-ID tie-breaking rule, compensating-split restatement rule, transaction dedup key spec, non-additive ratio rule. | Determines whether cross-`SupplierId` (post-P5.14) and cross-`CustomerId`/outlet rollups stay blocked. | Business Owner + Architecture Lead | **`OWNER DECISION REQUIRED`** |
| **`P5R-F04-S15`** | Confirm Session 10 (`OutletId`) and Session 11 (`PartyIdentityLineageEdge` / `validatePartyIdentityLineageAcyclic`) are explicit deep-import dependencies of Session 15 alongside Sessions 08, 12, and 13. | (1) Approve explicit dependency update; (2) Exclude Outlet/lineage references from Session 15. | Written scope alignment against `P5-20-SESSION-ENGINEERING-PLAN.md:164-173`. | Keeps coverage/lineage scope unambiguous and prevents undeclared coupling. | Architecture Lead | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-01` / `OD-10`** | What verified role-to-permission matrix governs reading Customer KPIs, monetary values, and PII-adjacent notes? | Provisional `PARTY_PROVISIONAL_PERMISSIONS` / `PROCUREMENT_PERMISSIONS.INVOICE_READ` (`rolePermissionMatrixVerified: false`) until signed matrix exists. | Signed RBAC matrix (`:party:*`, `:customer:*`, `:outlet:*`, price visibility). | Without sign-off, `rolePermissionMatrixVerified` stays strictly `false`. | Security / Business Owner | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-04`** | Confirm Customer credit-limit, payment-term, AR aging, and hold scoring remain strictly excluded from Session 15. | (1) Reaffirm exclusion (`FUTURE_PHASE`, `P5-G18`); (2) Issue separate Sales/AR charter (outside P5). | Written boundary confirmation. | Prevents scope creep into banned creditworthiness/payment-reliability claims. | Business Owner + Finance Owner | **`OWNER DECISION REQUIRED`** |

---

## 5. Preserved Open Findings, Owner Decisions & Inherited Blockers

All items remain **`OPEN`** / unwaived verbatim (zero closed by this pack):

- **WS-B Findings & Observations:** `WSB-F05` (Address Master scope gap, P5.2 `'outlet_lifecycle'`, P5.9 `partyLocationRef` — `BLOCKED`), `WSB-F06` (`OBS-P3713-02` — `23/119` tests in `package.json` `scripts.test` / `NO_GIT_REPO` — `BLOCKED`), `WSB-V2-OBS-01` (MEDIUM — pre-existing P5.3/P5.4/P5.6 `party_hold_release` omitting `status === 'approved'` & `subjectId === partyRecord.partyId`), `WSB-V2-OBS-02` (LOW — pre-existing P5.9 `validateRepresentativeDesignation` optional `approvalEvidence` binding), `WSB-V2-OBS-03` (INFO).
- **Owner Decisions (ALL `OPEN`):** Inherited `OD-01`–`OD-10` (`src/shared/costingPolicyArchitecture.ts:190-201`); P5-specific `P5-OD-01`–`P5-OD-08`; candidate `P5R-F15` decisions `P5-OD-09`–`P5-OD-13` (`P5-OD-13` linked to `OD-06`).
- **`P5R` Findings:** `P5R-F03` (mandatory blocker), `P5R-F04`, `P5R-F05`, `P5R-F10`, `P5R-F12` *(local pure-TS FIPS 180-4 SHA-256 inside P5.13 only; shared extraction deferred)*, `P5R-F13`, `P5R-F14`–`P5R-F17`.
- **Security & Auth:** `rolePermissionMatrixVerified: false`, `header_unverified`.
- **Inherited Infrastructure & Release Blockers:** `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `NO_PERSISTED_AUDIT_SINK`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`, `MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, empty/absent DB schemas, `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`.
- **Repository Integrity:** `NOT VERIFIED — NO_GIT_REPO`.

---

## 6. Session 15 Readiness Reassessment Entry Criteria

Before reclassifying Session 15 from **`NOT READY`** to `READY` or `READY WITH CONDITIONS`:

1. **Signed Owner Artifacts:**
   - Ratified `P5R-F03` Customer KPI Specification Annex (every Section 1.2 column populated with zero `<UNRATIFIED>` placeholders), **OR** explicit signed authorization splitting Session 15 into `15a` (non-computing evidence shapes only) and `15b` (KPI evaluators post-annex).
   - Signed disposition on `P5-OD-08` (confirming Option `8A`, or supplying complete signed threshold/weight artifacts).
   - Signed disposition on `P5-OD-09` (confirming Option `9A`, or supplying complete tie-breaking/split/dedup/non-additive-ratio rules).
   - Confirmed `P5R-F04-S15` dependency list (Sessions 08, 10, 11, 12, 13 + P3.10.9 + P4.13 pattern-only).
   - Confirmed `P5-OD-04` exclusion of credit/AR/payment scoring and `P5-OD-13`/`OD-06` non-PKR handling.
2. **Contract Expectations (When Authorized):**
   - Pure, deterministic, database-agnostic, browser-safe TypeScript only (`src/shared/partyCustomerIntelligenceContracts.ts` & `Validators.ts`); zero `src/shared/index.ts` exports (`BARREL_P5_HITS=0`); zero edits to `p5.2.v1`–`p5.14.v1` or P3/P4.
   - Reuses `CustomerId` (string-assignable), `PartyId`, `OutletId`, `VISIBILITY_LOCALE_DIRECTION`, `EvidenceCompletenessState`, `EpistemicKind`, `EvidenceFreshnessState`, `PartyIdentityLineageEdge`, and `PARTY_GOVERNANCE_NON_CLAIMS` verbatim.
   - Enforces `rolePermissionMatrixVerified: false`, `isPersistedAuditRecord: false`, `isCreditworthinessScore: false`, `isPaymentReliabilityProof: false`, `isBaselineFabricated: false`, `aiAuthorityLevel: AiAuthorityLevel.None` (`NO_AI`) on authorization/gating, and `isAggregatedAcrossSupplierIds: false` unless explicitly changed by signed `P5-OD-09`.
3. **Validator Expectations:**
   - Exact zero-float `BigInt` arithmetic; reject `number`/`parseFloat`/NaN/Infinity; reject mixed currencies/units.
   - Strict `P414-F02`/`F05` parity (exclude `UNRESOLVED_POLICY_REQUIRED` and `BLOCKED_MISSING_EVIDENCE` consistently; never coerce `null` to `0n`; propagate `PARTIAL`/`MISSING`/`UNAVAILABLE` completeness identically across KPIs and summaries).
   - Strict `tenantId` isolation, `header_unverified` denial, monetary redaction (`null`), `PARTY_HOLD` binding `status === 'approved'` & `subjectId === partyRecord.partyId` (`WSB-V2-OBS-01` parity), `AMBIGUOUS_SPLIT`/`LINEAGE_MISSING`/cycle rejection (`P5R-F04`), PII/prototype-pollution/accessor/circular/unknown-field rejection.
4. **Adversarial-Test & Build Expectations:**
   - Focused `tests/partyCustomerIntelligenceContracts.test.ts` testing every exclusion, explicit-zero vs partial-null vs unavailable, EN LTR / UR RTL labels, price redaction, `PARTY_HOLD`, `NO_AI`, lineage splits/cycles, forbidden aggregation flags, hostile payloads, and 10x determinism.
   - Targeted regressions across `customerRelationshipContracts`, `outletIdentityContracts`, `partyGovernanceResolutionContracts`, `partyCommercialProfileContracts`, `partyRelationshipHistoryContracts`, `partySupplierPerformanceBridge`, `procurementIntelligenceContracts`, and `unifiedDistributorVisibility` + `compile_applet` + `lint_applet` (`tsc --noEmit`) + static purity & barrel checks.
   - Separate reporting of discovered (`119+`), `package.json` (`23`), executed, and unexecuted counts (never claiming a full-suite pass from a subset).
5. **Independent Review Expectations:**
   - Strictly read-only review confirming every implemented KPI matches the signed `P5R-F03` annex verbatim, zero unapproved thresholds/weights/aggregations exist, zero P3/P4 or frozen P5 regressions occurred, and all open blockers remain preserved honestly.

---

## 7. Verification of This Decision Pack

- **Exact evidence paths cited:** `P5.15-READINESS-AND-DEPENDENCY-RECONCILIATION.md`, `P5.14-READINESS-AND-DEPENDENCY-RECONCILIATION.md`, `P5.14-SUPPLIER-PERFORMANCE-EVIDENCE-BRIDGE-REPORT.md`, `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md`, `P5-20-SESSION-ENGINEERING-PLAN.md`, `P5.5-ARCHITECTURE-EXIT-GATE-REPORT.md`, `P5-WS-B-FINAL-INDEPENDENT-EXIT-REVIEW.md`, `P5.12-COMMERCIAL-PROFILE-REPORT.md`, `P5.13-RELATIONSHIP-TIMELINE-AND-HISTORY-REPORT.md`, `src/shared/partyIdentityContracts.ts`, `src/shared/customerRelationshipContracts.ts`, `src/shared/outletIdentityContracts.ts`, `src/shared/partyGovernanceResolutionContracts.ts`, `src/shared/partyGovernanceResolutionValidators.ts`, `src/shared/partyCommercialProfileContracts.ts`, `src/shared/partyRelationshipHistoryContracts.ts`, `src/shared/partyRelationshipHistoryValidators.ts`, `src/shared/partySupplierPerformanceBridge.ts`, `src/shared/procurementIntelligenceContracts.ts`, `src/shared/procurementIntelligenceValidators.ts`, `src/shared/unifiedDistributorVisibility.ts`, `src/shared/costingPolicyArchitecture.ts`.
- **Recommendations vs approved decisions:** All 3 technical notes are tagged `[REC — NOT APPROVED]`; all 8 register items are tagged **`OWNER DECISION REQUIRED`**.
- **KPI source-authority check:** Every candidate KPI domain explicitly names its missing authoritative source contract.
- **Anti-invention check:** Zero formulas, zero thresholds, zero risk weights, and zero aggregation policies were invented or implemented.
- **Zero-mutation check:** Only `/P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md` was created. Existing contracts, tests, schemas, configs, and prior reports (including Session 15's `NOT READY` verdict) remain untouched.
- **No production/operational readiness claims; `rolePermissionMatrixVerified: false` and `NOT VERIFIED — NO_GIT_REPO` preserved.**

**STOP:** Decision pack complete. Session 15 and Session 16 have **NOT** started.
