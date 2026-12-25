# DISTROVA — P5 WS-B Targeted Remediation Report

**Document ID:** `P5-WSB-TARGETED-REMEDIATION-REPORT`  
**Version:** `p5.wsb-remediation.v1`  
**Source Review:** `P5-WS-B-INDEPENDENT-EXIT-REVIEW.md`  
**Workstream Closure Status:** **NOT CLOSED** (requires a fresh independent exit review)  
**Operational Execution / Production Readiness:** **`BLOCKED`**  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Session 12 Status:** **NOT STARTED**

---

## 1. Executive Summary

Targeted, minimal remediations were applied to close the pure-contract validation defects identified in `P5-WS-B-INDEPENDENT-EXIT-REVIEW.md` (`WSB-F01` through `WSB-F04`), paired with focused adversarial tests covering every remediated path.

- **Modified implementation files (3):**
  1. `src/shared/partyContactValidators.ts`
  2. `src/shared/outletIdentityValidators.ts`
  3. `src/shared/partyGovernanceResolutionValidators.ts`
- **Modified test files (3):**
  1. `tests/partyContactContracts.test.ts` (+1 test block: scenario `25`)
  2. `tests/outletIdentityContracts.test.ts` (+1 test block: scenario `23`)
  3. `tests/partyGovernanceResolutionContracts.test.ts` (+3 test blocks: scenarios `13`, `14`, `15`)
- **Report created (1):**
  1. `P5-WSB-TARGETED-REMEDIATION-REPORT.md`

No contracts, canonical identity owners, P3/P4 authorities, `src/shared/index.ts`, database schemas (`export {};`), migrations, APIs, UI, `package.json`, or configuration files were modified. No canonical Address Master, ownership-transfer policy, archival-disposition policy, tax policy, or dual-`SupplierId` policy was invented.

---

## 2. Finding-by-Finding Remediation Disposition

| Finding | Severity | Status | Exact Evidence (File / Lines) | Summary of Change / Disposition |
| --- | --- | --- | --- | --- |
| **`WSB-F01`** | **MEDIUM** | **`FIXED`** *(with out-of-scope note)* | `src/shared/partyContactValidators.ts:1004-1012`; `src/shared/outletIdentityValidators.ts:2061-2076,2111-2129`; `tests/partyContactContracts.test.ts:818-913`; `tests/outletIdentityContracts.test.ts:849-900` | Enforced `release.subjectId === partyRecord.partyId` and `release.status === 'approved'` in P5.9 `checkPartyRestrictionForActivation`. Enforced `approvalEvidence.status === 'approved'` and (for `'party_hold_release'`) `approvalEvidence.subjectId === partyRecord.partyId` in P5.10 `validateOutletLifecycleTransition` both in the general approval gate and inside the `PARTY_HOLD` branch. *Note:* `validateRepresentativeDesignation` (`partyContactValidators.ts:856-861`) was outside the review's cited `WSB-F01` lines and was left unchanged; flagged for the next independent review. |
| **`WSB-F02`** | **MEDIUM** | **`FIXED`** | `src/shared/partyGovernanceResolutionValidators.ts:2026-2099,2154-2172,2288-2299,2392-2401,2431-2465`; `tests/partyGovernanceResolutionContracts.test.ts:682-776` | Enforced strict 3-role SoD (`actor.actorId !== proposal.proposerActorId && actor.actorId !== proposal.reviewerActorId`) in `validateResolutionExecution`, matching `P5.11-VERIFICATION-AND-DUPLICATE-GOVERNANCE-REPORT.md:41`. Bound `approvalEvidence.subjectId === input.proposalId`, `approverActorId === input.reviewerActorId`, and `submitterActorId === input.proposerActorId`. Validated `expectedSourceVersions` is an array, checks `SAFE_ID_PATTERN` on every `partyId`, rejects duplicates, and requires coverage for every ID in `sourcePartyIds ∪ targetPartyIds` (in both proposal and execution validators). Rejected duplicate and missing `involvedParties` snapshots during execution. *Policy note:* If the owner later chooses a 2-person `reviewer === executor` model, that requires an explicit policy decision. |
| **`WSB-F03`** | **LOW** | **`FIXED`** | `src/shared/partyGovernanceResolutionValidators.ts:1246-1265`; `tests/partyGovernanceResolutionContracts.test.ts:778-827` | Bound `approvalEvidence.subjectId === currentRecord.verificationRecordId`, `approvalEvidence.approverActorId === actor.actorId`, and `(submitterActorId !== null && approvalEvidence.submitterActorId === submitterActorId)` in `validateVerificationStateTransition`. |
| **`WSB-F04`** | **LOW** | **`FIXED`** | `src/shared/partyGovernanceResolutionValidators.ts:1914-2024,2488-2506`; `tests/partyGovernanceResolutionContracts.test.ts:829-862` | Validated `sourcePartyIds` and `targetPartyIds` as arrays of unique valid `SAFE_ID_PATTERN` IDs, required `length >= 1` for both on `merge_superseded` / `split_superseded`, and enforced strict disjointness (emitting critical `LineageCycleDetected` on overlap). Added an explicit fail-closed guard in `validateResolutionExecution` rejecting empty `sourcePartyIds`, `targetPartyIds`, or `proposedEdges` before calling `validatePartyIdentityLineageAcyclic`. |
| **`WSB-F05`** | **LOW** | **`BLOCKED`** *(scope/owner decision required)* | `P5-20-SESSION-ENGINEERING-PLAN.md:109-118`; `P5-INDEPENDENT-ARCHITECTURE-CONSISTENCY-REVIEW.md:117-120,157-160`; `src/shared/supplierIdentityContracts.ts:318-326`; `src/shared/outletIdentityContracts.ts:478-510`; `src/shared/partyContactContracts.ts:371` | Deferred canonical Address Master module, `partyLocationRef` widening, and P5.2 `'outlet_lifecycle'` literal require explicit owner authorization before modifying frozen contracts or introducing a new canonical authority. Detailed scope-gap report in Section 3 below. |
| **`WSB-F06`** | **LOW** | **`BLOCKED`** *(out of remediation scope)* | `package.json` `scripts.test` (`23/116`); `.git` absent | `OBS-P3713-02` test-script coverage gap (`23/116` discovered = `19.8%`) and `NOT VERIFIED — NO_GIT_REPO` remain open. `package.json` was intentionally left unmodified per remediation boundaries. |
| **`WSB-F07`** | **INFO** | **`NOT APPLICABLE`** *(accepted pattern)* | `partyContactValidators.ts`, `customerRelationshipValidators.ts`, `outletIdentityValidators.ts`, `partyGovernanceResolutionValidators.ts` | Oversized validator modules and duplicated pure helper code remain accepted per the `P414-F04` non-refactor decision. No refactoring was performed. |

---

## 3. Address Master Scope-Gap & Owner-Decision Report (`WSB-F05`)

No Address Master code was created because the roadmap delta leaves authority ownership unresolved.

### 3.1 Approved Roadmap Scope vs. Delivered Session 10
- **Original roadmap (`P5-20-SESSION-ENGINEERING-PLAN.md:109-118`):** Session 10 was specified as *Addresses & Branch Location Contracts* (`src/shared/partyAddressLocationContracts.ts`, `partyAddressLocationValidators.ts`, `tests/partyAddressLocationContracts.test.ts`), defining immutable copy-on-write `Address` (`AddressId`) and `PartyLocation` (`PartyLocationId`) for branches, depots, retail outlets, and billing/return sites, with bilingual EN/UR fields, zero live geocoding/Google Maps calls, and zero `homeAddress` PII.
- **Delivered Session 10 (`P5.10-OUTLET-IDENTITY-AND-LOCATION-GOVERNANCE-REPORT.md`):** Implemented **Outlet Identity & Customer Location Governance** (`outletIdentityContracts.ts` / `outletIdentityValidators.ts`) with branded `OutletId`, `OutletLocationReferenceRecord`, and non-authoritative `OutletAddressEvidenceRef` (`isAddressMasterAuthority: false`), intentionally deferring any canonical Address Master.

### 3.2 Remaining `P5R-F05` & `P5R-F13` Halves
- **`P5R-F05` (Address half still OPEN):** Original ER diagram contradicted table FK cardinality; required direction is `ADDRESS ||--o{ PARTY_LOCATION : locates` (or `PARTY_LOCATION }o--|| ADDRESS`). *(Note: the `Contact.countryCode` half of `P5R-F05` is already implemented in P5.9.)*
- **`P5R-F13` (Shared-Address half still OPEN):** Requires cross-party tenant/ownership guard on shared `Address` records (which lack `partyId`) and branch `Party` (`parentPartyId` / `branch_placeholder`) vs. `PartyLocation` modeling rule (`P5-OD-11`). *(Note: the `isPrimary` contact exclusivity half of `P5R-F13` is already implemented in P5.9.)*

### 3.3 Existing Overlapping Authorities
| Existing Type / Field | File & Lines | Current Role & Overlap |
| --- | --- | --- |
| `SupplierAddressRef` | `src/shared/supplierIdentityContracts.ts:318-326` | P4.3 business address / dispatch-origin reference pointer (non-master; no `AddressId` PK). |
| `OutletAddressEvidenceRef` | `src/shared/outletIdentityContracts.ts:478-496` | P5.10 non-authoritative outlet address evidence (`isAuthoritativeAddressMaster: false`, `isPersonalHomeAddress: false`). |
| `OutletLocationReferenceRecord` | `src/shared/outletIdentityContracts.ts:498-515` | P5.10 location/delivery designation bound to one `OutletId` (`isAddressMasterAuthority: false`, `isWarehouseLocation: false`). |
| `PartyContactAssociationRecord.partyLocationRef` | `src/shared/partyContactContracts.ts:371` | Frozen P5.9 `string \| null` placeholder awaiting canonical `PartyLocationId` / `OutletId`. |

### 3.4 Owner Decisions Needed Before Any Address Master Implementation
1. Authorize whether a standalone canonical copy-on-write **`Address` + `PartyLocation` (`AddressId`, `PartyLocationId`)** module should be added before persistence schema generation (and if so, how it relates to `OutletLocationReferenceRecord` and `SupplierAddressRef` without duplication).
2. Confirm **`P5-OD-11`** (child `Party` `branch_placeholder` vs. `PartyLocation`) and shared-`Address` cross-party tenant/ownership exclusivity rules (`P5R-F13`).
3. Confirm whether P5.2 `PartyApprovalSubjectType` should be widened to include a dedicated `'outlet_lifecycle'` literal (currently reusing `'party_hold_release'` for hold-release approvals) and whether P5.9 `partyLocationRef` should be typed as a union/branded ref in a coordinated revision.
4. Note: `owner` authorization for **Outlet ownership transfer**, **Customer archival disposition (`P5-OD-03`)**, **external tax verification (`P5-OD-07`)**, **dual-`SupplierId` tie-breaking (`P5-OD-09`)**, and **2- vs. 3-person resolution executor SoD** remain unresolved and uninvented.

---

## 4. Verification Results

### 4.1 Test Counts (Reported Separately — NOT a Full-Suite Pass)
- **Discovered test files (`ls tests/*.test.ts | wc -l`):** `116`
- **Listed in `package.json` `scripts.test`:** `23` (`19.8%` — `OBS-P3713-02` open)
- **Executed in combined regression run:** `16`
- **Unexecuted discovered test files:** `100` (**NOT a full-suite pass**)

### 4.2 Executed Commands & Exit Codes

| Check | Command | Exit Code | Result |
| --- | --- | --- | --- |
| **Combined 16-file regression run** | `npx tsx --test --test-reporter=spec tests/partyIdentityContracts.test.ts tests/supplierRelationshipContracts.test.ts tests/relationshipLifecycleArchitecture.test.ts tests/customerRelationshipContracts.test.ts tests/partyContactContracts.test.ts tests/outletIdentityContracts.test.ts tests/partyGovernanceResolutionContracts.test.ts tests/supplierIdentityContracts.test.ts tests/securityTenantIsolationContracts.test.ts tests/tenantAuthorizationBoundaryAssessment.test.ts tests/unifiedDistributorVisibility.test.ts tests/p3.10.10.adversarialIntegration.test.ts tests/p3.10.11.reliabilityRegression.test.ts tests/vanLoadPlanningContracts.test.ts tests/vanLoadPlanningEngine.test.ts tests/vehicleStockReturnsOffline.test.ts` | `0` | **`153` pass**, `0` fail, `0` cancelled, `0` skipped, `0` todo (`suites: 1`, `duration_ms: 5121.21`; up from `148` with `+5` new adversarial tests) |
| **3 remediated suites only** | `npx tsx --test --test-reporter=spec tests/partyContactContracts.test.ts tests/outletIdentityContracts.test.ts tests/partyGovernanceResolutionContracts.test.ts` | `0` | **`33` pass**, `0` fail, `0` cancelled, `0` skipped, `0` todo (`duration_ms: 608.96`) |
| **Production build** | `compile_applet` | `0` | `Build succeeded - the applet is compiled` |
| **TypeScript check** | `lint_applet` (`tsc --noEmit`) | `0` | `Linting completed successfully` (zero errors) |
| **Static purity scan** | `grep -rnIE 'Date\.now\|new Date\|Math\.random\|localeCompare\|node:crypto\|fetch\(\|parseFloat\|node:fs\|from .fs.'` across all 6 P5.9/P5.10/P5.11 contract & validator files | `0` | **0 runtime violations**; only JSDoc comments at `src/shared/partyContactValidators.ts:8` and `src/shared/partyGovernanceResolutionContracts.ts:30` |
| **Barrel check** | `grep -cE 'partyIdentity\|supplierRelationship\|relationshipLifecycleArchitecture\|customerRelationship\|partyContact\|outletIdentity\|partyGovernanceResolution' src/shared/index.ts` | `0` | `BARREL_P5_HITS=0` (zero P5 barrel exports) |
| **DB schema boundary check** | `cat server/db/schema/postgres/index.ts` & `server/db/schema/sqlite/index.ts` | `0` | Both remain `export {};` |
| **Git check** | `ls -la .git` | `0` | `GIT=NO_GIT_REPO` (`NOT VERIFIED — NO_GIT_REPO`) |

---

## 5. Preserved Open Decisions, Policies & Inherited Blockers

All items remain open and unchanged:
- **Owner Decisions:** `P5-OD-01`–`08`, candidate `P5-OD-09`–`13`, `OD-01`–`10`.
- **Unresolved Policies:** Ownership-transfer policy, archival-disposition policy (`P5-OD-03`), external tax verification policy (`P5-OD-07`), dual-`SupplierId` tie-breaking policy (`P5-OD-09`), Address Master authorization (`WSB-F05`), and 2- vs. 3-person executor SoD confirmation (`WSB-F02`).
- **Remaining `P5R` Findings:** `P5R-F03` (before Sessions 14/15), `P5R-F04`, `P5R-F05` (`Address` ER half), `P5R-F10`, `P5R-F12` (before Sessions 13/16), `P5R-F13` (branch + shared `Address` half), `P5R-F14`–`F17`.
- **Security & Auth:** `rolePermissionMatrixVerified: false`, `header_unverified`.
- **Inherited Infrastructure & Release Blockers:** `PRODUCTION_BLOCKER_A` / `PRODUCTION_BLOCKER_B`, `NO_PERSISTED_AUDIT_SINK`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P2_4_MIGRATION_RECONCILIATION_HOLD`, `MASTER_INTEGRATION_I1_I14_HOLD`, empty DB schemas (`export {};`), `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`, and `NOT VERIFIED — NO_GIT_REPO`.

---

## 6. Stopping Condition

Remediation is complete and verified for `WSB-F01` through `WSB-F04`. **Stop here:**
- WS-B is **not** self-closed.
- Operational and production readiness remain **`BLOCKED`**.
- Session 12 has **not** been started.
- A **fresh independent exit review** must verify these fixes before closing WS-B or authorizing Session 12.
