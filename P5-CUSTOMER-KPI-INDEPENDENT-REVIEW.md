# DISTROVA — P5 Independent Customer KPI Decision Pack Review

**Document ID:** `P5-CUSTOMER-KPI-INDEPENDENT-REVIEW`  
**Task ID:** `p5.customer-kpi-independent-review.v1`  
**Target Reviewed:** `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md` (`p5.customer-kpi-decision-pack.v1`)  
**Mode:** STRICT READ-ONLY INDEPENDENT REVIEW  
**Independent Verdict:** **`PASS WITH QUALIFICATIONS`** *(sufficient framing for owner review once the 2 MEDIUM and 3 LOW clarifications below are attached; zero decisions approved)*  
**Session 15 Readiness Recommendation:** **KEEP `NOT READY`** *(do NOT start Session 15 or Session 16)*  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Zero-Mutation Guarantee:** Zero source, test, schema, migration, API, UI, configuration, decision-pack, or prior-report files were modified.

---

## 1. Verified Strengths

1. **Zero invented policy or math:** Confirmed across all `196` lines of `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md` — zero KPI formulas, zero denominators, zero default thresholds, zero risk weights, and zero aggregation code paths were fabricated or presented as settled.
2. **Clear recommendation vs decision separation:** All `3` technical recommendations carry explicit `[REC — NOT APPROVED]` markers (`lines 44, 101, 125`), and all `8` decision-register items carry **`OWNER DECISION REQUIRED`** (`lines 135–142`). Zero approval is manufactured or inferred from existing contracts.
3. **Accurate source-authority audit:** Correctly identifies that no canonical `SalesOrder`, confirmed delivery/PoD, customer return-disposition, customer dispute/claim, or route/visit-plan authority exists in P3/P4/P5, and that AR/credit remains `FUTURE_PHASE` (`P5-G18`/`P5-G19`).
4. **Accurate P4.13 / P5.2–P5.14 code citations (except `KPI-REV-F01`):**
   - `src/shared/partyIdentityContracts.ts:273` (`CustomerId` string-assignable) — exact.
   - `src/shared/customerRelationshipContracts.ts:98-99,118-119,197,234-235` (`isCreditworthinessScore`, `isPaymentReliabilityProof`, `CustomerSegment`, `territoryCodeRef`/`routeCodeRef`) — exact.
   - `src/shared/partyRelationshipHistoryContracts.ts:170` (`isPerformanceOrQualityClaimGenerated: false`) — exact.
   - `src/shared/partySupplierPerformanceBridge.ts:125,150,1765` (`isAggregatedAcrossSupplierIds: false`) — exact.
   - `src/shared/procurementIntelligenceContracts.ts:121,152` (`isBaselineFabricated: false`) and `468–483` (`ProcurementKpiDefinition`) — exact.
   - `src/shared/partyGovernanceResolutionContracts.ts:620` (`PartyIdentityLineageEdge`) and `Validators.ts:1644` (`validatePartyIdentityLineageAcyclic`) — exact.
   - `src/shared/costingPolicyArchitecture.ts:190-201` (`OD-01`–`OD-10`) — exact.
   - `package.json` `scripts.test` / discovered inventory (`23/119`, matching `P5.15-READINESS-AND-DEPENDENCY-RECONCILIATION.md`) — exact.
5. **Complete governance & blocker preservation:** `WSB-F05`, `WSB-F06`, `WSB-V2-OBS-01`/`02`/`03`, `OD-01`–`OD-10`, `P5-OD-01`–`08`, `P5-OD-09`–`13`, `P5R-F03`/`F04`/`F05`/`F10`/`F12`/`F13`/`F14`–`F17`, `rolePermissionMatrixVerified: false`, `header_unverified`, `PRODUCTION_BLOCKER_A/B`, `NO_PERSISTED_AUDIT_SINK`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`, and `NOT VERIFIED — NO_GIT_REPO` are preserved verbatim (`lines 146–155`).

---

## 2. Independent Findings

| Finding ID | Severity | Evidence Path & Lines | Precise Explanation & Required Correction |
| --- | --- | --- | --- |
| **`KPI-REV-F02`** | **MEDIUM** | `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:46-65` | **Missing testability & edge-case dimensions in proposed `P5R-F03` annex structure:** Although strong overall, the proposed `18`-row annex template omits `5` concrete dimensions needed to prevent ambiguous or untestable KPI contracts: (1) **`minSampleSizeRule`** (low-volume suppression — referenced in Section 2 `lines 97–98` for Options `8B`/`8C`, absent from Section 1.2); (2) **period-attribution & restatement rule for returns/disputes/late-arriving evidence** (original order period vs event period, tying directly to `OD-09` and P5.13 late-arrival flagging); (3) **out-of-range / negative / reversal outcome semantics** (e.g., returns in a period exceeding period orders, or numerator > denominator); (4) **explicit `INCOMPARABLE` value state** distinct from `UNAVAILABLE_MISSING_HISTORY` and `UNRESOLVED_POLICY_REQUIRED` (for mixed currency, mixed unit, or mismatched grain — `line 60` omits it); and (5) **worked golden test vectors** (input snapshot → expected exact BigInt numerator/denominator/state/completeness) per signed KPI. **Correction:** Append these `5` mandatory fields to the `P5R-F03` annex template before owner sign-off. |
| **`KPI-REV-F03`** | **MEDIUM** | `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:110-125`; `src/shared/outletIdentityContracts.ts:26` | **Unclosed authorization-bypass & attribution vectors in `P5-OD-09` options:** Four concrete gaps remain in Section 3: (1) **Outlet ownership transfer / shared-outlet ambiguity:** Option `9C` (`line 123`) cites "additive counts across a Customer's own `OutletId`s", yet `outletIdentityContracts.ts:26` explicitly marks Customer-to-Customer Outlet ownership transfer as an unresolved/blocked policy — without an effective-dated `asOfIso` assignment rule, historical Outlet events can be misattributed or double-counted; (2) **Caller-supplied `policyVersionId` / `aggregationScope` spoofing:** Option `9C` relies on stamping `policyVersionId` and a whitelist check, without requiring a **verified, signed `PartyApprovalEvidenceRecord`** (bound `status === 'approved'`, `subjectId`, `tenantId`, effective window) or explicitly forbidding caller-supplied ad-hoc rollup flags; (3) **Non-additive distinct-count & concentration pitfalls:** Option `9C` warns against averaging percentages, but omits **unique/distinct counts** (unique disputed SKUs, unique active dates), **min/max/median metrics**, and **share-of-total denominators** that change non-linearly on rollup; (4) **Cross-role net-exposure guard:** Option `9C` mentions "`same-tenant PartyId exposure view`" without explicitly banning combining Supplier and Customer metrics into a net/offset balance or net reliability indicator (which would also collide with `P5-OD-04` / AR/AP boundaries). **Correction:** Add these `4` explicit constraints to Options `9B`/`9C` prior to owner decision. |
| **`KPI-REV-F01`** | **LOW** | `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:122`; `src/shared/partyGovernanceResolutionContracts.ts:518-519,626` | **Terminology mismatch on P5.11 lineage enum literals:** Option `9B` (`line 122`) refers to "`merge_superseded`" and "`split_superseded`" as if they were `PartyIdentityLineageEdge` values. In actual code, `'merge_superseded' | 'split_superseded'` are **resolution proposal/outcome literals** (`partyGovernanceResolutionContracts.ts:518-519`), whereas `PartyIdentityLineageEdge.relationKind` (`line 626`) is **`'merged_into' | 'split_into' | 'superseded_by'`**. **Correction:** Cite proposal outcome vs lineage `relationKind` separately so implementers do not mismatch edge filters. |
| **`KPI-REV-F04`** | **LOW** | `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:94-101,125` | **`P5-OD-08` implicit display-threshold, `NO_AI`, and contestability gaps:** Options `8A`–`8D` are genuinely distinct and insert zero default thresholds or weights. However: (1) it does not explicitly prohibit **implicit normative UI cues** (e.g., red/amber/green coloring, "top/bottom N" sorting, warning badges) under Option `8A`; (2) Options `8B`–`8D` omit explicit **`AiAuthorityLevel.None` (`NO_AI`)** prohibition on threshold authoring/calibration and a **customer/outlet dispute/contest process** for disputed scores/flags; and (3) phased wording in `[REC — NOT APPROVED]` (`"as Phase 1 before revisiting Option 8B"` at `line 101` and `"or restrict future approvals to explicitly scoped Option 9C"` at `line 125`) should add an explicit line clarifying that **no phased roadmap from `8A→8B` or `9A→9C` is pre-approved**. **Correction:** Add these three clarifications in an addendum note. |
| **`KPI-REV-F05`** | **LOW** | `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md:133-142,164` | **Decision-register cross-link omissions & `15a` speculative-shape warning:** Section 4 omits explicit register rows/cross-links for five items that directly affect KPI definitions and rollups: (1) **`OD-03`** (rounding/precision — referenced at `lines 55, 64` but absent from Section 4); (2) **`OD-09`** (restatement vs period variance for late returns/disputes & post-merge restatements); (3) **`P5-OD-03`** (whether archived/deactivated/held Customers remain in period KPI denominators — survivorship bias!); (4) **`P5-OD-06`** (retention limits constraining Option `8C` baseline depth & Option `9B` restatements); and (5) **`WSB-F02` executor SoD confirmation** (3-person vs 2-person) for any lineage-gated aggregation in Option `9B`. Additionally, the optional `Session 15a` split (`line 164`) correctly notes it is NOT authorized, but should warn that **even non-computing evidence shapes carry premature-contract risk** unless the owner approves exact entity grain and fields before `P5-G19` (`SalesOrder`/Delivery/Dispute) authorities exist. **Correction:** Cross-link all five IDs into Section 4 and record the `15a` speculative-shape caveat. |

---

## 3. Dimension-by-Dimension Assessment

| Review Dimension | Result | Notes |
| --- | --- | --- |
| **1. `P5R-F03` Annex Completeness** | `PASS WITH QUALIFICATIONS` | Core `18` fields cover identity grain, formulas, numerator/denominator, period, source, exclusions, completeness, zero-vs-unavailable, comparability, lineage, redaction, deps, and sign-off. Add the `5` missing dimensions in **`KPI-REV-F02`**. |
| **2. `P5-OD-08` Alternatives & Neutrality** | `PASS WITH QUALIFICATIONS` | Options `8A`–`8D` are genuinely distinct with zero default thresholds/weights and solid gaming-risk coverage. Add display-cue, `NO_AI` authoring, contestability, and non-pre-approved phasing notes (**`KPI-REV-F04`**). |
| **3. `P5-OD-09` & `P5R-F04` Lineage/Aggregation** | `PASS WITH QUALIFICATIONS` | Preserves `P5R-F04`, `AMBIGUOUS_SPLIT`, `LINEAGE_MISSING`, cycle denial, and duplicate-candidate non-proof. Close the `4` bypass/attribution gaps in **`KPI-REV-F03`** and fix `relationKind` terminology (**`KPI-REV-F01`**). |
| **4. Governance & Traceability** | `PASS WITH QUALIFICATIONS` | Zero approvals fabricated, non-binding `[REC — NOT APPROVED]` maintained, all blockers/decisions/`rolePermissionMatrixVerified: false`/`NOT VERIFIED — NO_GIT_REPO` intact. Cross-link `OD-03`, `OD-09`, `P5-OD-03`, `P5-OD-06`, `WSB-F02` (**`KPI-REV-F05`**). |
| **5. Session 15 Entry Gate Clarity** | `PASS WITH QUALIFICATIONS` | Strong enough to put before the owner for decision-making **together with this review's addendum** (`KPI-REV-F01`–`F05`). **Insufficient to authorize coding today.** |

---

## 4. Independent Verdict & Session 15 Readiness Recommendation

- **Independent Review Verdict:** **`PASS WITH QUALIFICATIONS`**
  - The decision pack is **accepted as a read-only owner-briefing artifact** with `KPI-REV-F01`–`F05` attached as mandatory clarifications to resolve inside the signed `P5R-F03` annex and owner decisions. It does **not** need a full rewrite to brief the owner, provided this review travels with it.
- **Additional Prerequisites Before Session 15 Can Move Off `NOT READY`:**
  1. Signed `P5R-F03` Customer KPI Specification Annex **including** `KPI-REV-F02` fields (`minSampleSizeRule`, return/late-arrival period attribution, out-of-range/reversal semantics, `INCOMPARABLE` state, golden BigInt test vectors).
  2. Signed disposition on `P5-OD-08` (covering **`KPI-REV-F04`**: implicit UI cues, `NO_AI` authoring, contestability).
  3. Signed disposition on `P5-OD-09` (covering **`KPI-REV-F03`**: effective-dated Outlet assignment / transfer block, signed approval binding preventing `policyVersionId` spoofing, non-additive distinct/share rules, zero Supplier+Customer netting) and accurate `PartyIdentityLineageEdge.relationKind` (`KPI-REV-F01`).
  4. Explicit owner cross-links for `OD-03`, `OD-09`, `P5-OD-03`, `P5-OD-06`, and `WSB-F02` SoD (`KPI-REV-F05`), plus `P5R-F04-S15` deps, `P5-OD-04` exclusion, and `P5-OD-01`/`OD-10` acknowledgement (`rolePermissionMatrixVerified: false`).
  5. If the owner chooses an optional `15a` non-computing split, explicit sign-off on exact entity grain and caller-supplied evidence fields to avoid conflicting with future `P5-G19` modules.
- **Session 15 Readiness Recommendation:** **Maintain `NOT READY`.** Neither Session 15 nor Session 16 may begin. Operational execution and production readiness remain **`BLOCKED`**.

---

## 5. Preserved Blockers & Verification

- **Preserved verbatim (zero closed):** `WSB-F05`, `WSB-F06`, `WSB-V2-OBS-01`–`03`, `OD-01`–`10`, `P5-OD-01`–`08`, `P5-OD-09`–`13`, `P5R-F03`/`F04`/`F05`/`F10`/`F12` (local P5.13 SHA-256 only)/`F13`/`F14`–`F17`, `rolePermissionMatrixVerified: false`, `header_unverified`, `PRODUCTION_BLOCKER_A/B`, `NO_PERSISTED_AUDIT_SINK`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`, `NOT VERIFIED — NO_GIT_REPO`.
- **Evidence directly verified in this review:** `P5-CUSTOMER-KPI-AND-AGGREGATION-OWNER-DECISION-PACK.md`, `P5.15-READINESS-AND-DEPENDENCY-RECONCILIATION.md`, `src/shared/partyGovernanceResolutionContracts.ts` (`lines 518–519, 620–630`), `src/shared/partyRelationshipHistoryContracts.ts` (`lines 157–194`), `src/shared/partySupplierPerformanceBridge.ts` (`lines 120–166`), `src/shared/customerRelationshipContracts.ts` (`lines 98–99, 118–119, 197, 234–235`), `src/shared/procurementIntelligenceContracts.ts` (`lines 121, 152, 468–483`), `src/shared/outletIdentityContracts.ts` (`line 26`), `src/shared/partyCommercialProfileContracts.ts` (`lines 17, 38, 88, 137, 156`), `src/shared/costingPolicyArchitecture.ts` (`lines 190–201`).
- **Zero-mutation confirmation:** Only `/P5-CUSTOMER-KPI-INDEPENDENT-REVIEW.md` was created. No existing file was modified.

**STOP:** Independent review complete. Session 15 and Session 16 have **NOT** started.
