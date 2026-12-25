# DISTROVA — P5 Customer KPI Decision Pack Remediation Addendum

**Document ID:** `P5-CUSTOMER-KPI-DECISION-PACK-REMEDIATION-ADDENDUM`  
**Task ID:** `p5.customer-kpi-decision-remediation.v1`  
**Remediates:** `KPI-REV-F01` through `KPI-REV-F05` from `P5-CUSTOMER-KPI-INDEPENDENT-REVIEW.md`  
**Companion Originals (UNMODIFIED):**
- `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md` (`p5.customer-kpi-decision-pack.v1`)
- `P5-CUSTOMER-KPI-INDEPENDENT-REVIEW.md` (`p5.customer-kpi-independent-review.v1`)

**Mode:** Traceable read-only documentation addendum ONLY — zero implementation, zero KPI formulas, zero thresholds, zero weights, zero aggregation policies, zero inferred owner approvals  
**Session 15 Readiness Status:** **`NOT READY`** *(unchanged — neither Session 15 nor Session 16 has started)*  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`

---

## Governance Notice

- Every item requiring business or policy judgment remains explicitly marked **`OWNER DECISION REQUIRED`**.
- Every technical note proposing structure or guardrails is explicitly labeled **`[PROPOSED — NOT APPROVED]`**.
- This addendum introduces **zero** new canonical types, **zero** new enum literals, **zero** new KPI formulas, **zero** new thresholds/weights, and **zero** competing authorities.

---

## 1. `KPI-REV-F01` — Canonical P5.11 Lineage Terminology Reconciliation

**Original Finding (`LOW`):** Option `9B` (`P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:122`) referred to `merge_superseded` and `split_superseded` as if they were `PartyIdentityLineageEdge` literals.

### Canonical Mapping (Reused Verbatim — Zero Competing Vocabulary)

| Canonical P5.11 Type | File & Lines | Exact Canonical Literals | Correct Role |
| --- | --- | --- | --- |
| **`ResolutionOutcomeType`** | `src/shared/partyGovernanceResolutionContracts.ts:515-523` | `'dismiss_no_action'`, `'keep_separate_distinct_entities'`, `'merge_superseded'`, `'split_superseded'`, `'escalate_owner_policy'`, `'ownership_transfer_blocked'`, `'archival_disposition_blocked'`, `'destructive_delete_forbidden'` | **Proposal / execution outcome** of a `MergeSplitProposal` — NOT an edge kind. |
| **`PartyIdentityLineageEdge.relationKind`** | `src/shared/partyGovernanceResolutionContracts.ts:620-630` | `'merged_into'`, `'split_into'`, `'superseded_by'` | **Append-only directed acyclic edge** (`sourcePartyId -> targetPartyId`) validated by `validatePartyIdentityLineageAcyclic` (`src/shared/partyGovernanceResolutionValidators.ts:1644`). |

**Remediation Statement:** Wherever Option `9B` (or any downstream `P5R-F03` annex / `P5-OD-09` decision record) references authorized lineage records, it MUST distinguish:
- **Outcome filter:** `ResolutionOutcomeType` (`'merge_superseded'` or `'split_superseded'`, excluding `'ownership_transfer_blocked'`, `'archival_disposition_blocked'`, and `'destructive_delete_forbidden'`).
- **Lineage edge filter:** `PartyIdentityLineageEdge.relationKind` (`'merged_into' | 'split_into' | 'superseded_by'`).
- **Do NOT invent** a competing lineage vocabulary or merge those two enums.

---

## 2. `KPI-REV-F02` — `P5R-F03` Annex Completeness, Edge-Case Definitions & Test Vectors

**Original Finding (`MEDIUM`):** Section 1.2 (`P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:46-65`) omitted `5` required testability/edge-case dimensions from the proposed `P5R-F03` annex template.

### 2.1 Five Mandatory Additions to Proposed `P5R-F03` Annex Template (`[PROPOSED — NOT APPROVED]`)

| Added Annex Column | Required Owner Content (Zero Formulas Invented Here) | Decision Status |
| --- | --- | --- |
| **`minSampleSizeRule`** | Minimum eligible observation count before a ratio/rate is reported as `COMPUTED` (and exact low-volume state/label when below minimum). | **`OWNER DECISION REQUIRED`** (`P5R-F03-B` / `P5-OD-08`) |
| **`periodAttributionAndRestatementRule`** | For returns, reversals, disputes, and P5.13 late-arriving records (`lateArrivingEntryIds`, `isChronologyRewritten: false` at `partyRelationshipHistoryContracts.ts:605-607`), specify whether each event attaches to the **original transaction period** (restate) or the **event/recorded period** (period variance) — linked directly to **`OD-09`**. | **`OWNER DECISION REQUIRED`** (`P5R-F03-B` / `OD-09`) |
| **`outOfRangeAndNegativeOutcomeRule`** | Exact deterministic outcome when returns/credits exceed period orders, reversals yield negative net counts/amounts, or numerator exceeds denominator (preserve exact BigInt vs cap vs explicit anomaly state — zero silent clamping). | **`OWNER DECISION REQUIRED`** (`P5R-F03-B`) |
| **`incomparableOutcomeState`** | Explicit distinct state (e.g., `INCOMPARABLE` / non-comparable mixed currency/unit/grain) separated from `UNAVAILABLE_MISSING_HISTORY`, `UNRESOLVED_POLICY_REQUIRED`, and `EXPLICIT_ZERO`. *(Note: final literal name requires ratification inside `P5R-F03` — not added to any existing P4.13 enum.)* | **`OWNER DECISION REQUIRED`** (`P5R-F03-B` / `P5R-F03-C`) |
| **`goldenTestVectors`** | At least one owner-signed worked input→output vector per KPI edge class (exact input snapshot, `asOfIso`, expected BigInt numerator, exact BigInt denominator, expected value state, expected `EvidenceCompletenessState`). | **`OWNER DECISION REQUIRED`** (`P5R-F03-B`) |

### 2.2 Required Edge-Case Behavior Matrix (No Formulas Invented)

Every KPI row in the future signed `P5R-F03` annex MUST define explicit expected behavior for all `8` evidence states below:

| Evidence Condition | Required Non-Invention / Fail-Closed Contract Rule | Owner Ratification Needed |
| --- | --- | --- |
| **Missing** (no source record / `historyAvailable: false`) | MUST NOT coerce to `0` / `0n` / `0%`; MUST emit explicit unavailable/missing state and `EvidenceCompletenessState` (`'MISSING'` or `'UNAVAILABLE'`, reusing `unifiedDistributorVisibility.ts:129`). | Exact value-state literal & inclusion in summary denominator (`OWNER DECISION REQUIRED`). |
| **Incomplete / partial-null** (`P414-F05` parity) | MUST NOT coerce `null` companion fields to `0n`; MUST propagate `'PARTIAL'` completeness identically across individual KPI and summary projections. | Whether KPI emits partial figure flagged `'PARTIAL'` or suppresses to insufficient-evidence state (`OWNER DECISION REQUIRED`). |
| **Duplicated** (duplicate source event/ID or duplicate summary) | MUST fail closed or explicitly quarantine duplicate keys rather than double-counting (`isDatabaseUnique: false` — local caller-supplied check only). | Canonical source transaction deduplication key per future source authority (`OWNER DECISION REQUIRED`). |
| **Conflicting** (`PartyEvidenceVerificationState` = `'CONFLICTED'`, contradictory correction, or mismatched versions) | MUST surface conflict visibly; MUST NOT silently pick latest timestamp or highest value (no silent last-write-wins). | Whether conflicting records exclude row from numerator+denominator or block whole KPI (`OWNER DECISION REQUIRED`). |
| **Stale** (beyond period `maxEvidenceAgeMs` / `asOfIso` cutoff) | Reuses `EvidenceFreshnessState` (`'STALE'`, `unifiedDistributorVisibility.ts:128`); MUST distinguish stale snapshot from fresh evidence and never claim real-time telemetry. | Approved staleness window per KPI (`OWNER DECISION REQUIRED`). |
| **Explicit zero** (complete verified evidence confirming `0`) | MUST remain strictly distinct from missing/unavailable/null (`isExplicitZero: true`, `isZeroCoercedFromMissing: false` pattern from `procurementIntelligenceContracts.ts:692-693`). | Zero-denominator handling (`0/0` is NEVER `0%` or `100%`) (`OWNER DECISION REQUIRED`). |
| **Unavailable** (source authority absent — e.g., `P5-G19` `FUTURE_PHASE` or unauthorized redaction) | MUST distinguish **absent system capability** (`UNAVAILABLE`) from **denied permission** (`BLOCKED_UNAUTHORIZED` / redacted `null`). | Whether caller-supplied unverified inputs are allowed temporarily (`OWNER DECISION REQUIRED` — `P5R-F03-A`). |
| **Incomparable** (mixed currency non-PKR `P5-OD-13`/`OD-06`, mixed base unit, mixed entity grain, or different policy versions) | MUST reject arithmetic mixing; MUST NOT apply unapproved FX/unit conversion; MUST remain distinct from missing history. | Explicit comparability keys & non-PKR disposition (`OWNER DECISION REQUIRED` — `P5R-F03-C`). |

### 2.3 Mandatory Adversarial Test-Vector Classes (When Authorized)

Each ratified KPI in Session 15 MUST supply adversarial vectors covering:
1. Empty / `historyAvailable: false` input vs verified explicit-zero input (zero-vs-missing parity).
2. Partial-null companion field (`P414-F05`) verifying completeness parity across KPI & summary.
3. Duplicate source record ID / duplicate relationship ID rejection.
4. Conflicting evidence (`'CONFLICTED'`) & contradictory `HistoricalCorrectionRecord` (`isSilentOverwrite: false`).
5. Stale evidence (`asOfIso` past cutoff) & late-arriving event (`lateArrivingEntryIds`, `OD-09`).
6. Zero denominator (`0 / 0`) and out-of-range reversal/return (`numerator > denominator` / negative net).
7. Mixed currency (PKR + non-PKR) & mixed unit (`INCOMPARABLE` / `UNRESOLVED_POLICY_REQUIRED`).
8. Below `minSampleSizeRule` low-volume suppression case (if ratified).
9. Unauthorized / `header_unverified` monetary redaction & cross-tenant rejection.
10. 10x byte-identical determinism across shuffled input orderings.

---

## 3. `KPI-REV-F03` — `P5-OD-09` Aggregation Gaps, Bypass Vectors & Prohibited Paths

**Original Finding (`MEDIUM`):** Section 3 (`P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:110-125`) left `4` concrete attribution and authorization-bypass risks open in Options `9B`/`9C`.

### 3.1 Four Explicit Risk Analyses (Zero Aggregation Policy Approved)

1. **Outlet Ownership Transfer & Shared-Outlet Ambiguity (`src/shared/outletIdentityContracts.ts:26`):**
   - P5.10 explicitly blocks silent Customer-to-Customer Outlet ownership transfer (`ownership_transfer_blocked` in `ResolutionOutcomeType`, `partyGovernanceResolutionContracts.ts:521`).
   - Rolling up `OutletId` counts under a `CustomerId` (Option `9C`) **requires** an owner-approved, effective-dated `OutletId → CustomerId` assignment valid at each event's occurrence time (`asOfIso`). Without it, transferred Outlets cause double-counting across old and new Customers or retroactive erasure of the former Customer's history.
2. **Caller-Supplied `policyVersionId` / `aggregationScope` Spoofing:**
   - Stamping a rollup with a plain caller-supplied string `policyVersionId` or `aggregationScope` does **NOT** prove owner authorization.
   - **Canonical Approval Gap Noted Honestly:** Existing `PartyApprovalSubjectType` (`src/shared/partyIdentityContracts.ts:346-355`) contains `'party_activation' | 'party_hold' | 'party_hold_release' | 'party_verification' | 'party_merge' | 'party_split' | 'party_archive' | 'supplier_relationship_lifecycle' | 'customer_relationship_lifecycle'` — it has **NO** `'aggregation_policy'` or `'customer_kpi_policy'` literal today.
   - Therefore, any future Option `9B`/`9C` implementation MUST validate a **signed owner approval artifact** binding `tenantId`, `subjectId`, `status === 'approved'`, `approverActorId !== submitterActorId` (SoD), non-expired `expiresAtIso`, and `AiAuthorityLevel.None` (`NO_AI`) — **and** adding any new `PartyApprovalSubjectType` literal requires explicit owner authorization rather than modifying frozen `p5.2.v1` silently.
3. **Non-Additive Metrics & Distinct-Count Pitfalls:**
   - Beyond never averaging percentages, the following metrics are **strictly non-additive** across IDs and cannot be summed safely:
     - **Unique/distinct counts** (unique disputed SKUs, unique active delivery dates, unique products/categories).
     - **Order-statistic / distribution metrics** (min/max/median lead time, percentiles).
     - **Share-of-total / concentration ratios** (e.g., P4.13 `SUPPLIER_CONCENTRATION_EXPOSURE` — denominator changes when entities merge or expand).
     - **Mixed-completeness rollups** (combining `COMPLETE` + `PARTIAL` or `UNAVAILABLE` rows MUST NOT emit `COMPLETE`!).
4. **Cross-Role Dual-Party Netting Prohibition:**
   - Same `PartyId` acting as both Supplier (`SupplierId`) and Customer (`CustomerId`) MUST keep Supplier performance/evidence and Customer performance/evidence **strictly separated**.
   - **Zero cross-role netting, offsetting, or blended reliability score** is permitted — combining supplier payables/performance with customer orders/disputes collides with `P5-OD-04` (AR/AP/credit = `FUTURE_PHASE` `P5-G18`), P5.3/P5.4/P5.6 role independence, and `P5-ADR-01`.

### 3.2 Explicitly Prohibited Aggregation Paths (Unless Changed by Signed Owner Policy)

1. Cross-`SupplierId` aggregation (remains blocked per P5.14 `isAggregatedAcrossSupplierIds: false`).
2. Cross-`CustomerId` or cross-`OutletId` aggregation without signed `P5-OD-09` policy + effective-dated assignment.
3. Aggregation triggered by `DuplicateCandidateRecord`, matching legal/trading name, shared phone/email/address, or unverified NTN/STRN.
4. Aggregation across unresolved `AMBIGUOUS_SPLIT`, `LINEAGE_MISSING`, cyclic lineage, cross-tenant edges, or active `PARTY_HOLD` without bound `party_hold_release` (`status === 'approved'`, `subjectId === partyRecord.partyId`).
5. Aggregation enabled by caller-supplied unverified `policyVersionId`, ad-hoc scope flags, or AI actors (`NO_AI`).
6. Cross-role Supplier + Customer netting or blended scoring.
7. Silent averaging of ratios/percentages or summing non-additive distinct counts / min / max / medians.

### 3.3 Mandatory Identity & Lineage Evidence for Any Future Approved Rollup (`P5R-F04`)

- Canonical `tenantId` verified (never `header_unverified`).
- Acyclic P5.11 `PartyIdentityLineageEdge[]` passing `validatePartyIdentityLineageAcyclic` (`relationKind` ∈ `{'merged_into', 'split_into', 'superseded_by'}`).
- Matching `ResolutionOutcomeType` (`'merge_superseded'` or `'split_superseded'`), executed under owner-confirmed SoD (`WSB-F02`).
- Disambiguating context resolving any `1 → N` split (else fail closed with `AMBIGUOUS_SPLIT`).
- Canonical source-transaction deduplication keys (`isDatabaseUnique: false` until PostgreSQL persistence exists).
- Both unaggregated per-ID rows and lineage-adjusted view preserved alongside `asOfIso` (P5.13).

**Status:** **`OWNER DECISION REQUIRED` (`P5-OD-09`).** No phased roadmap (`9A → 9C`) is pre-approved.

---

## 4. `KPI-REV-F04` — Distributor-Facing Interpretation, Display Cues, `NO_AI` & Contestability

**Original Finding (`LOW`):** Options `8A`–`8D` (`P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:94-101,125`) omitted implicit UI-cue constraints, `NO_AI` threshold-authoring restrictions, contest/correction pathways, and an explicit non-pre-approved phasing note.

### 4.1 Mandatory Neutral Display Cues (`[PROPOSED — NOT APPROVED]` — Zero Implicit Thresholds)

Reuses P3.10.9 (`src/shared/unifiedDistributorVisibility.ts:70,121-129`) `VISIBILITY_LOCALE_DIRECTION` (`en`: `ltr`, `ur`: `rtl`), `EpistemicKind`, `EvidenceFreshnessState`, and `EvidenceCompletenessState`:

| Information State | Required Label / Presentation Rule | Strictly Prohibited Implicit Cue |
| --- | --- | --- |
| **Unavailable** (`MISSING` / `UNAVAILABLE` / `FUTURE_PHASE`) | Explicit text state ("Unavailable — source/history missing" / Urdu RTL equivalent); numeric value strictly `null`; `EpistemicKind: 'UNSUPPORTED_OR_UNVERIFIED'`. | Never display `0`, `0%`, `—` without explanation, red danger badge, or implied poor performance. |
| **Incomplete** (`PARTIAL`) | Explicit `"Partial evidence"` / Urdu RTL indicator naming missing subset count or completeness gap; never hide missing rows. | Never style identically to `COMPLETE`; never silently drop partial-null fields or rank against complete entities. |
| **Disputed / Conflicted** (`CONFLICTED` / open dispute / `AMBIGUOUS_SPLIT`) | Explicit `"Disputed / Under review"` indicator linking to reference IDs and conflict note; preserve both sides neutrally. | Never auto-mark as confirmed fault, overdue breach, or credit default. |
| **Provisional / Unverified** (`UNVERIFIED_SUBMITTED`, `rolePermissionMatrixVerified: false`, `UNRESOLVED_POLICY_REQUIRED`) | Explicit `"Provisional — unverified / policy pending"` badge; `isCreditworthinessScore: false`, `isPaymentReliabilityProof: false`; clearly distinguish caller-supplied advisory evidence from verified operational or financial facts. | Never present as audited financial statement, credit rating, or verified compliance status. |
| **Option `8A` Neutral Ordering** | Deterministic ASCII ID ordering or explicit user-selected field sort (labeled `"Neutral sort"`). | **Prohibited under Option `8A`:** red/amber/green traffic lights, "top/bottom N" rankings, star ratings, warning icons, or "risky/reliable" badges that smuggle implicit thresholds into a zero-threshold policy. |

### 4.2 `NO_AI` Restrictions (All Options `8A`–`8D`)

- Authoritative threshold authoring, weighting calibration, policy ratification, approval, verification, blocking, pricing, credit decisions, and dispute adjudication remain strictly **`AiAuthorityLevel.None` (`NO_AI`)** on `DomainId.CoreDistribution`.
- AI actors may **at most** surface non-binding advisory review flags (`isEvidenceVerifiedByAi: false`, `recordingState: 'unverified'` per P5.13 `RelationshipInteractionRecord`), never modify KPI outputs, thresholds, weights, or customer status.

### 4.3 Explanation, Contestability & Correction Pathways

For any future advisory KPI, threshold flag, or score (Options `8B`–`8D`):
1. **Explainability:** Every displayed value MUST expose exact source record references, period window, `asOfIso`, exclusions applied, `completeness`, `freshness`, `policyDependencies`, and exact BigInt numerator/denominator (never an opaque score alone).
2. **Contestability:** Affected distributors, sales managers, or counterparty representatives MUST have a documented human-review dispute workflow before any operational consequence (suspending, credit hold, route change, or penalty) can occur. No automated adverse action is permitted.
3. **Traceable Correction (Reusing P5.13 Verbatim):** Contested underlying records MUST be corrected exclusively via append-only **`HistoricalCorrectionRecord`** (`src/shared/partyRelationshipHistoryContracts.ts:499`) preserving the original record (`preservesOriginalRecord: true`, `isSilentOverwrite: false`, `isRecordDeleted: false`), enforcing SoD, `NO_AI`, and `PARTY_HOLD` binding.

### 4.4 Explicit Non-Pre-Approval of Phased Roadmaps

- Any wording in the original decision pack mentioning `"Option 8A as Phase 1 before revisiting Option 8B"` (`line 101`) or `"restrict future approvals to explicitly scoped Option 9C"` (`line 125`) is **strictly non-binding commentary**. **NO phased transition (`8A → 8B` or `9A → 9C`) is approved or pre-authorized.**

**Status:** **`OWNER DECISION REQUIRED` (`P5-OD-08`).**

---

## 5. `KPI-REV-F05` — Missing Traceability Cross-Links & Session `15a` Speculative-Shape Warning

**Original Finding (`LOW`):** Section 4 of the decision pack omitted explicit cross-links for `OD-03`, `OD-09`, `P5-OD-03`, `P5-OD-06`, and `WSB-F02` executor SoD, and needed an explicit speculative-shape warning for optional `Session 15a`.

### 5.1 Supplemental Decision Register Cross-Links (All `OWNER DECISION REQUIRED`)

| Cross-Linked ID | Canonical Source | Exact Impact on Session 15 / `P5R-F03` / `P5-OD-09` | Decision Status |
| --- | --- | --- | --- |
| **`OD-03`** | `src/shared/costingPolicyArchitecture.ts:193` | Governs internal precision & rounding/truncation mode (`HALF_UP` vs `FLOOR` vs `TRUNC`, remainder rule) for any exact-rational BigInt ratio or monetary KPI display. | **`OWNER DECISION REQUIRED`** |
| **`OD-09`** | `src/shared/costingPolicyArchitecture.ts:199` | Governs historical restatement vs period-variance booking for late-arriving returns, credit notes, P5.13 `lateArrivingEntryIds`, and post-merge lineage restatements under Option `9B`. | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-03`** | `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:58` | Governs deactivation/archival disposition with open POs/orders/claims — **directly controls KPI denominator survivorship bias** (whether archived, deactivated, or `PARTY_HOLD` Customers remain in historical/active period denominators). | **`OWNER DECISION REQUIRED`** |
| **`P5-OD-06`** | `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:61` | Governs legal/tax data retention schedules — **caps maximum historical lookback** for Option `8C` cohort baselines, Option `9B` restatements, and historical `asOfIso` queries. | **`OWNER DECISION REQUIRED`** |
| **`WSB-F02` (3-person vs 2-person executor SoD)** | `P5-WS-B-FINAL-INDEPENDENT-EXIT-REVIEW.md:52,114` | P5.11 currently enforces strict 3-role SoD (`proposer !== reviewer !== executor`) on merge/split execution; if the owner later prefers 2-person (`reviewer === executor`), explicit signed policy change is required. Directly governs trustworthiness of approved lineage feeding Option `9B` aggregation. | **`OWNER DECISION REQUIRED`** |

### 5.2 Session `15a` Speculative-Shape Warning (Architecture Proposal ≠ Repository Authority)

- **Clarification on Proposed Architecture vs Verified Authority:**
  - **Verified Repository Authority Today:** `PartyId`, string-assignable `CustomerId`, `CustomerRelationshipId`, `CustomerSegment`, `OutletId`, `CommercialProfileRefId`, `PartyIdentityLineageEdge`, `RelationshipVersionSnapshotRecord`, `HistoricalCorrectionRecord`, `VISIBILITY_LOCALE_DIRECTION`, `EvidenceCompletenessState`, `EvidenceFreshnessState`, and `EpistemicKind`.
  - **NOT Verified Repository Authority (`FUTURE_PHASE` / `MISSING`):** `SalesOrder`, confirmed customer delivery / signed PoD, customer return disposition, customer dispute adjudication, route/visit schedule, and AR/credit/payment history (`P5-G18`/`P5-G19`).
- **Warning on Optional `Session 15a` Split:** Even if the owner authorizes splitting Session 15 into **non-computing `15a`** (caller-supplied evidence envelopes + EN/UR labels + `UNRESOLVED_POLICY_REQUIRED` placeholders, zero KPI math) and **`15b`** (KPI evaluators post-`P5R-F03`), `15a` **still carries premature-contract risk**: guessing field names or statuses for orders, deliveries, returns, disputes, or visits before `P5-G19` authorities exist could lock in speculative shapes incompatible with future canonical modules.
- **Mitigation if `15a` Is Ever Authorized:** Require explicit owner sign-off on exact entity grain and minimal pointer-only caller-supplied evidence envelopes tagged `isAuthoritativeSourceContract: false`, `sourceAuthorityStatus: 'FUTURE_PHASE_CALLER_SUPPLIED_ONLY'` — keeping Session `15a` strictly **unauthorized today**.

---

## 6. Preserved Open Findings, Decisions & Inherited Blockers (Zero Closed)

All items remain **`OPEN`** / unwaived verbatim:
- **WS-B:** `WSB-F05` (`BLOCKED`), `WSB-F06` (`BLOCKED` — `OBS-P3713-02` `23/119` tests in `package.json`), `WSB-V2-OBS-01` (MEDIUM — P5.3/P5.4/P5.6 `party_hold_release`), `WSB-V2-OBS-02` (LOW — P5.9 `validateRepresentativeDesignation`), `WSB-V2-OBS-03` (INFO).
- **Owner Decisions:** `OD-01`–`OD-10`, `P5-OD-01`–`P5-OD-08`, candidate `P5-OD-09`–`P5-OD-13` (`P5-OD-13` linked to `OD-06`).
- **`P5R` Findings:** `P5R-F03`, `P5R-F04`, `P5R-F05`, `P5R-F10`, `P5R-F12` (local pure-TS FIPS 180-4 SHA-256 inside P5.13 only), `P5R-F13`, `P5R-F14`–`P5R-F17`.
- **Security & Auth:** `rolePermissionMatrixVerified: false`, `header_unverified`.
- **Infrastructure & Release Blockers:** `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID`, `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY`, `NO_PERSISTED_AUDIT_SINK`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`, `MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, empty/absent DB schemas, `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`.
- **Repository Integrity:** `NOT VERIFIED — NO_GIT_REPO`.

---

## 7. Per-Finding Remediation Verification Matrix

| Finding ID | Status | Verified Evidence Paths | Remaining Ambiguity / Owner Dependency | Unsupported Authority or Policy Introduced? |
| --- | --- | --- | --- | --- |
| **`KPI-REV-F01`** | **ADDRESSED** *(documentation)* | `src/shared/partyGovernanceResolutionContracts.ts:515-523,620-630`; `src/shared/partyGovernanceResolutionValidators.ts:1644`; `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:122` | None on terminology; actual aggregation choice remains `OWNER DECISION REQUIRED` (`P5-OD-09`). | **NO** (reuses exact existing literals verbatim). |
| **`KPI-REV-F02`** | **ADDRESSED** *(annex template)* | `src/shared/unifiedDistributorVisibility.ts:128-129`; `src/shared/procurementIntelligenceContracts.ts:692-693`; `src/shared/partyRelationshipHistoryContracts.ts:605-607`; `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:46-65` | Concrete KPI formulas, denominators, `minSampleSizeRule` values, exact `INCOMPARABLE` enum literal name, and golden test vectors remain **`OWNER DECISION REQUIRED`** inside signed `P5R-F03`. | **NO** (zero formulas, zero literals forced into P4.13). |
| **`KPI-REV-F03`** | **ADDRESSED** *(risk & guardrail analysis)* | `src/shared/outletIdentityContracts.ts:26`; `src/shared/partyGovernanceResolutionContracts.ts:521`; `src/shared/partyIdentityContracts.ts:346-355`; `src/shared/partySupplierPerformanceBridge.ts:125,150,1765` | Effective-dated Outlet assignment policy, potential new `PartyApprovalSubjectType` literal (absent today), dedup keys, and rollup scope matrix remain **`OWNER DECISION REQUIRED`** (`P5-OD-09`). | **NO** (explicitly notes `'aggregation_policy'` does NOT exist in `PartyApprovalSubjectType`). |
| **`KPI-REV-F04`** | **ADDRESSED** *(governance & UX rules)* | `src/shared/unifiedDistributorVisibility.ts:70,121-129`; `src/shared/partyRelationshipHistoryContracts.ts:499`; `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:94-101,125` | Choice among Options `8A`–`8D`, threshold tables (if any), and operational appeal SLA remain **`OWNER DECISION REQUIRED`** (`P5-OD-08`). | **NO** (zero thresholds, zero weights, zero pre-approved phasing). |
| **`KPI-REV-F05`** | **ADDRESSED** *(traceability)* | `src/shared/costingPolicyArchitecture.ts:193,199`; `P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md:32-33,58,61`; `P5-WS-B-FINAL-INDEPENDENT-EXIT-REVIEW.md:52,114` | Owner sign-off on `OD-03`, `OD-09`, `P5-OD-03`, `P5-OD-06`, `WSB-F02` SoD, and whether to split `15a`/`15b` remains **`OWNER DECISION REQUIRED`**. | **NO** (clearly separates verified authority from proposed `15a` shapes). |

---

## 8. Final Verification Checklist & Stop

- Original documents (`P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md`, `P5-CUSTOMER-KPI-INDEPENDENT-REVIEW.md`) preserved completely **unmodified**.
- Zero source, test, schema, migration, API, UI, config, `package.json`, or prior report modifications.
- Zero KPI formulas, scoring, thresholds, weights, or aggregation logic invented or implemented.
- Every unresolved policy item marked **`OWNER DECISION REQUIRED`**; zero inferred approvals.
- All blockers, findings, `rolePermissionMatrixVerified: false`, and `NOT VERIFIED — NO_GIT_REPO` preserved verbatim.
- **Session 15 remains `NOT READY`. Neither Session 15 nor Session 16 has started.**

**STOP:** Remediation addendum complete and verified.
