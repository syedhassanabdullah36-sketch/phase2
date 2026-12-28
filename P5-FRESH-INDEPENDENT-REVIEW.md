# DISTROVA P5 — Fresh Independent Acceptance & Remediation Preparation Report

**Date:** 2026-12-24  
**Mode:** STRICT READ-ONLY AUDIT (zero source, test, config, `package.json`, schema, or historical report edits)  
**Authoritative Plan:** `P5-20-SESSION-ENGINEERING-PLAN.md`  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Final Verdict:** **`INCONCLUSIVE`** — **`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`**  
**Operational Execution / Production Readiness:** **`BLOCKED`**  
**Implementation Status:** **STOPPED — Awaiting explicit implementation authorization**

---

## 1. Reviewer Independence Disclosure

- **Independence Status:** **`NOT ESTABLISHED` — Same-Session Authorship (`GEN-IND-01`)**
- **Disclosed Prior Involvement:** This conversation/model session previously authored P5.17 (`partyCsvImportPreview*.ts`, `tests/partyCsvImportPreview.test.ts`), Session 17 (`partySecurityAudit*.ts`, `tests/partySecurityAuditContracts.test.ts`), Session 18 (`p5CrossDomainCompatibility.ts`, `tests/p5CrossDomainCompatibility.test.ts`), Session 19 (`tests/p5AdversarialReliability.test.ts` and fixes `S19-01`–`S19-06`), `P5-SESSION-20-INDEPENDENT-FINAL-ACCEPTANCE.md`, `P5-INDEPENDENT-EXTERNAL-VERIFICATION-REPORT.md`, and `P5-GENUINE-INDEPENDENT-ACCEPTANCE-REPORT.md`.
- **Rule Applied:** Because self-review inside the authoring session cannot satisfy genuine independence, the overall acceptance verdict **remains `INCONCLUSIVE`**. What this fresh read-only audit delivers is **new direct runtime reproductions**, **newly uncovered edge-case defects (`EXT-CSV-02c–f`, `FRESH-CSV-03`, `FRESH-CSV-04`)**, **a critical `OBS-P3713-02` regression-test trap**, and **exact minimal remediation specifications** ready to execute once authorized.
- **To Achieve Genuine Independence:** A separate human/external auditor or brand-new non-authoring chat session must independently review P5.17 and Sessions 17–19 (and verify any subsequent remediation patch).

---

## 2. Original 20-Session Acceptance Matrix (`P5-20-SESSION-ENGINEERING-PLAN.md`)

Legend: `PASS` | `PASS WITH QUALIFICATIONS` | `BLOCKED` | `INCONCLUSIVE`

| Session | Master-Plan Scope | Verified Evidence | Technical Status | Caveats / Open Findings |
| --- | --- | --- | --- | --- |
| **01** | Readiness & Repo Truth Checkpoint | `P5.1-READINESS-CHECKPOINT-REPORT.md` | `PASS WITH QUALIFICATIONS` | `NOT VERIFIED — NO_GIT_REPO`. |
| **02** | Domain Boundaries & Primitives Alignment | `P5.2-*`, `P5-SYSTEM-DESIGN-AND-AUTHORITY-MAP.md` | `PASS` | `src/shared/index.ts` untouched (`29` legacy exports, `0` P5 exports). |
| **03** | Canonical Identity & External Ref Design | `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`, `partyIdentityContracts.ts` | `PASS` | Bridges `SupplierId` (`catalogue.ts`); phone/NTN never canonical PK. |
| **04** | Independent Relationships & Lifecycle Design | `P5.4-RELATIONSHIP-AND-LIFECYCLE-ARCHITECTURE-REPORT.md` | `PASS` | Independent Supplier/Customer lifecycles; hold isolation. |
| **05** | Data, Security & Reliability Architecture | `P5.5-*.md` (standalone `partyCorePrimitives.ts` omitted) | `PASS WITH QUALIFICATIONS` | Accepted non-refactor pattern (`P414-F04`); pure-TS SHA-256 implemented in P5.13 (`P5R-F12`). |
| **06** | Party Core, Legal/Trading Identity & External Refs | `partyIdentity*.ts`, `tests/partyIdentityContracts.test.ts` | `PASS` | `NO_AI`, EN/UR, zero DB; verified in fresh 15-file P5 run (`156/156`). |
| **07** | Supplier Relationship Contracts (Bridging P4.3) | `supplierRelationship*.ts`, `tests/supplierRelationshipContracts.test.ts` | `PASS WITH QUALIFICATIONS` | Open: `WSB-V2-OBS-01` (`:980–985`), `S20-UP-01` (`:1016`). |
| **08** | Customer Relationship Contracts | `relationshipLifecycleArchitecture*.ts`, `tests/customerRelationshipContracts.test.ts`, `tests/relationshipLifecycleArchitecture.test.ts` | `PASS WITH QUALIFICATIONS` | Open: `WSB-V2-OBS-01` (`:329–336`), `S20-UP-01` (`:741`). |
| **09** | Scoped Contacts & Representatives Contracts | `partyContact*.ts`, `tests/partyContactContracts.test.ts` | `PASS WITH QUALIFICATIONS` | Open: `WSB-V2-OBS-02` (`:856–861`), `partyLocationRef` (`WSB-F05`). |
| **10** | Addresses & Branch Location Contracts | `outletIdentity*.ts`, `tests/outletIdentityContracts.test.ts` | `PASS WITH QUALIFICATIONS` | Unified copy-on-write `AddressId` Master deferred (`WSB-F05` **`BLOCKED`**). |
| **11** | Verification, Duplicate Detection & Merge/Split | `partyGovernanceResolution*.ts`, `tests/partyGovernanceResolutionContracts.test.ts` | `PASS WITH QUALIFICATIONS` | `WSB-F02`–`F04` closed; 3-role vs 2-person SoD awaits owner sign-off. |
| **12** | Commercial Profile & Term Reference Boundaries | `partyCommercialProfile*.ts`, `tests/partyCommercialProfileContracts.test.ts` | `PASS` | Non-PKR → `UNRESOLVED_POLICY_REQUIRED`; zero credit/tax computation. |
| **13** | Relationship History & Immutable Snapshot Chain | `partyRelationshipHistory*.ts`, `tests/partyRelationshipHistoryContracts.test.ts` | `PASS WITH QUALIFICATIONS` | Pure-TS SHA-256 (`P5R-F12`), `isPersistedAuditRecord: false`; open: `S20-PII-01` (`:674`). |
| **14** | Supplier Performance Evidence Bridge (P4.13) | `partySupplierPerformanceBridge.ts`, `tests/partySupplierPerformanceBridge.test.ts` | `PASS WITH QUALIFICATIONS` | Zero formula duplication, `isAutomaticRanking: false`; open: `S20-PII-01` (`:654`). |
| **15** | Customer Relationship & Service Intelligence | Decision pack & post-remediation review only | **`BLOCKED`** | **`SESSION_15_NOT_READY`** — deliberately unimplemented pending owner ratification (`P5R-F03`, `P5-OD-08`, `P5-OD-09`, `PRR-OBS-02`). |
| **16** | Import, External Mapping & Offline-Readiness (+ **P5.17 CSV**) | `partyImportOffline*.ts`, `partyCsvImportPreview*.ts`, `tests/partyImportOfflineContracts.test.ts`, `tests/partyCsvImportPreview.test.ts` | `PASS WITH QUALIFICATIONS` | Confirmed defects in P5.17: `EXT-CSV-01a/b/c`, `EXT-CSV-02/b/c/d/e/f`, `FRESH-CSV-03`, `FRESH-CSV-04`, `EXT-CSV-03`; upstream `S20-PII-01` (`partyImportOfflineValidators.ts:283`); `P5-OD-05` unresolved. *(Note: Plan S16 barred CSV IO; P5.17 is pure, zero-IO preview.)* |
| **17** | Security, Privacy, Audit Envelope & Redaction | `partySecurityAudit*.ts`, `tests/partySecurityAuditContracts.test.ts` | `PASS WITH QUALIFICATIONS` | `rolePermissionMatrixVerified: false`, `isPersistedAuditRecord: false`, `auditPersistenceRequired: true`, `AiAuthorityLevel.None`, case-insensitive PII sweep verified. Limits: `NO_PERSISTED_AUDIT_SINK`, no live JWT/DB RLS. *Needs external reviewer.* |
| **18** | P3 / P4 Cross-Domain Compatibility | `p5CrossDomainCompatibility.ts`, `tests/p5CrossDomainCompatibility.test.ts` | `PASS WITH QUALIFICATIONS` | `P5_CROSS_DOMAIN_PRESERVED_BLOCKERS` verified (`:120–146+`); zero P3/P4 edits; `src/shared/index.ts` untouched. *Needs external reviewer.* |
| **19** | Reliability, Recovery & Adversarial Testing | `tests/p5AdversarialReliability.test.ts` + fixes `S19-01`–`06` | `PASS WITH QUALIFICATIONS` | Gap confirmed: neither `partyCsvImportPreview.test.ts` nor `p5AdversarialReliability.test.ts` tests `columnMapping`, `referenceKey`, `EXTERNAL_MAPPING_REGISTRY_NOT_PROVIDED`, or `NO_MATCHING_EXTERNAL_MAPPING`. *Needs external reviewer.* |
| **20** | Independent Final Acceptance | `P5-SESSION-20-INDEPENDENT-FINAL-ACCEPTANCE.md` + subsequent reviews | **`INCONCLUSIVE`** | Same-session authorship (`GEN-IND-01`). |

---

## 3. Exact Reproduced Findings & Direct Source Evidence

All P5.17 defects below were **reproduced directly at runtime** via inline `npx tsx -e` calls (exit `0`) against the unmodified codebase using a valid `PartyCsvPreviewRequest` (`batchId`, `tenantId`, `sourceSystem`, `idempotencyKey`, `submittedAtIso`, `tenantContext.source: 'auth_token'`, `ActorKind.HumanUser`, `PARTY_PROVISIONAL_PERMISSIONS.READ/WRITE`).

| ID | Severity | File & Line(s) | Exact Reproduced Behavior / Evidence |
| --- | --- | --- | --- |
| **`GEN-IND-01`** | **HIGH** *(process)* | Same authoring session | Reviewer authored P5.17, Sessions 17–19, and prior acceptance reports; forces **`INCONCLUSIVE`**. |
| **`EXT-CSV-01a`** | **LOW** | `src/shared/partyCsvImportPreview.ts:1264,1275` | No registry provided: `status: PREVIEW_REQUIRES_ACTION`, `rowClass: UNRESOLVED_EXTERNAL_MAPPING`, `code: P5_CSV_MAPPING_UNRESOLVED`, `message` leaks `"erp:*:SECRET-CNIC-35202-1234567-1"` AND `mappingResolution.referenceKey` stores `"erp:*:SECRET-CNIC-35202-1234567-1"` verbatim. |
| **`EXT-CSV-01b`** | **LOW** | `src/shared/partyCsvImportPreview.ts:1323,1334` | Empty registry (`externalMappings: []`): `rowClass: UNRESOLVED_EXTERNAL_MAPPING`, `message` leaks `"erp:*:SECRET-UNMATCHED-42101-9999999-3"` AND `mappingResolution.referenceKey` stores it verbatim. |
| **`EXT-CSV-01c`** | **LOW** | `src/shared/partyCsvImportPreview.ts:1350,1364` | Ambiguous mapping (2 matches): `rowClass: AMBIGUOUS_IDENTITY_OR_MAPPING`, `code: P5_CSV_MAPPING_AMBIGUOUS`, `message` leaks `"erp:*:SECRET-DUP-99999"` AND `mappingResolution.referenceKey` stores it verbatim. *(Same verbatim `referenceKey` assignment also appears at lines `1285, 1378, 1404, 1427, 1449`.)* |
| **`EXT-CSV-02`** | **LOW** | `src/shared/partyCsvImportPreview.ts:1625–1657` | Own getter on `request.columnMapping.rowId` throwing `REPRO_COLMAP_GETTER_BOOM` **escapes uncaught** out of `previewPartyCsvImport` instead of returning `FAILED_INPUT`. |
| **`EXT-CSV-02b`** | **LOW** | `src/shared/partyCsvImportPreview.ts:1625–1657` | `columnMapping: null` silently returns `PREVIEW_READY`, `errors: []` (falls back to `DEFAULT_COLUMN_MAPPING`). |
| **`EXT-CSV-02c`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1625–1657` | `columnMapping: 'not-an-object'` silently returns `PREVIEW_READY`, `errors: []`. |
| **`EXT-CSV-02d`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1625–1657` | `columnMapping: []` silently returns `PREVIEW_READY`, `errors: []`. |
| **`EXT-CSV-02e`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1625–1657` | `columnMapping: { rowId: 123 }` silently returns `PREVIEW_READY`, `errors: []`, `row0: "VALID_CANDIDATE"` (ignores non-string column override and falls back to synthetic `${batchId}-row-${n}` at line `1950`). |
| **`EXT-CSV-02f`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1605–1622` | Header-only CSV (`dataRecords.length === 0`) short-circuits to `EMPTY_VALID` **before** validating `request.columnMapping`, so even a throwing getter on `columnMapping` is silently ignored on empty CSVs. |
| **`FRESH-CSV-03`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1661–1666` | Throwing getter on array element `request.headerPolicy.requiredValueHeaders[0]` **escapes uncaught** (`REQVAL_GETTER_BOOM`). `hasOwnAccessor(policy)` at line `937` only inspects own properties of `policy`, not nested array elements. |
| **`FRESH-CSV-04`** *(new)* | **LOW** | `src/shared/partyCsvImportPreview.ts:1694–1700` | Throwing getter on array element `request.externalMappings[0]` **escapes uncaught** (`EXTMAP_GETTER_BOOM`) before `validateExternalMappingRecord` runs. |
| **`EXT-CSV-03`** | **INFO** | `src/shared/partyCsvImportPreview.ts:1975` | `baseVersion: baseVersionParsed ?? 0` defaults omitted column to `0` (empty/invalid present cell values are rejected via `preCanonicalIssues`). |
| **`OBS-P3713-02`** | **MEDIUM** | `package.json:13–14`, `src/shared/domainDependencyGraph.ts:245–254`, `tests/domainDependencyGraph.test.ts:523–536` | `npm test` runs `23/124` (`18.5%`) and silently skips `101/124` (`81.5%`). **Critical trap verified:** `tests/domainDependencyGraph.test.ts:535–536` explicitly asserts `coveredFiles.length < allTestFiles.length` and `coveredFiles.length === 23`! |
| **`WSB-V2-OBS-01`** | **MEDIUM** | `src/shared/supplierRelationshipValidators.ts:980–985`, `src/shared/relationshipLifecycleArchitectureValidators.ts:329–336` | Verified verbatim: `party_hold_release` checks call `validatePartyApprovalEvidence(...)` and check `subjectType === 'party_hold_release'`, but **omit** `status === 'approved'` and `subjectId === currentRecord.partyId` / `input.partyId`. |
| **`WSB-V2-OBS-02`** | **LOW** | `src/shared/partyContactValidators.ts:856–861` | Verified verbatim: `designation.approvalEvidence` calls `validatePartyApprovalEvidence(...)`, omitting `status === 'approved'` and `subjectId` binding. |
| **`S20-UP-01`** | **LOW** | `src/shared/supplierRelationshipValidators.ts:1016`, `src/shared/relationshipLifecycleArchitectureValidators.ts:741` | Verified verbatim: `(ot.openPoCount ?? 0) + (ot.openGrnCount ?? 0) + (ot.openClaimCount ?? 0)` and `(ot.openOrderCount ?? 0) + (ot.openClaimCount ?? 0)` coerce `null` to `0` when `historyAvailable === true`. |
| **`S20-PII-01`** | **LOW** | `src/shared/partyImportOfflineValidators.ts:283`, `src/shared/partyRelationshipHistoryValidators.ts:674`, `src/shared/partySupplierPerformanceBridge.ts:654` | Verified verbatim: case-sensitive `DISALLOWED_PARTY_PII_FIELDS.has(...)` (mitigated externally only when callers run Session 17's case-insensitive `NORMALIZED_DISALLOWED_PII_KEYS` sweep at `partySecurityAuditValidators.ts:68–70`). |
| **`PRR-OBS-02`** | **LOW** | `src/shared/partyIdentityContracts.ts:346–355` | Verified verbatim: `PartyApprovalSubjectType` omits `'aggregation_policy'` and `'customer_kpi_policy'`. |

*(Also note: `server/db/schema/postgres/index.ts` and `server/db/schema/sqlite/index.ts` verified verbatim at `9` lines each containing only `export {};` skeletons. `P5_SHARED_MODULES=24`, `P5_TEST_FILES=15`, `INDEX_EXPORTS=29` with `0` P5 exports.)*

---

## 4. Test-Runner Root Cause & Coverage Analysis

### 4.1 Freshly Executed in This Audit Pass
| Check / Command | Scope | Result | Exit |
| --- | --- | --- | --- |
| `npx tsx --test` (all 15 P5 files) | P5 full suite (`customerRelationshipContracts`, `outletIdentityContracts`, `p5AdversarialReliability`, `p5CrossDomainCompatibility`, `partyCommercialProfileContracts`, `partyContactContracts`, `partyCsvImportPreview`, `partyGovernanceResolutionContracts`, `partyIdentityContracts`, `partyImportOfflineContracts`, `partyRelationshipHistoryContracts`, `partySecurityAuditContracts`, `partySupplierPerformanceBridge`, `relationshipLifecycleArchitecture`, `supplierRelationshipContracts`) | **`156/156` pass**, `0` fail, `0` skipped, `0` cancelled (`4.30s`) | `0` |
| `npx tsx --test` (4 focused files) | `partyCsvImportPreview`, `partySecurityAuditContracts`, `p5CrossDomainCompatibility`, `p5AdversarialReliability` | **`40/40` pass** (`1.07s`) | `0` |
| `npm run test:start` | `tests/startup.test.ts` (ephemeral port boot of `dist/server.js`) | **`1/1` pass** (`0.96s`) | `0` |
| `npx tsx --test tests/domainDependencyGraph.test.ts` | Historical `OBS-P3713-01/02/03` regression guard | **`8/8` pass** (`0.40s`) | `0` |
| `lint_applet` (`tsc --noEmit`) | Whole-repo TypeScript check | **`0` errors** | `0` |

### 4.2 Reused Prior Full-Partition Evidence (Not Re-Run in This Pass)
From `P5-INDEPENDENT-EXTERNAL-VERIFICATION-REPORT.md` (same unmodified codebase, zero source/test/config edits since):
- **Full 124-file exact partition:** `ALL=124 COVERED=124 MISSING=0 EXTRA=0 DUPLICATE=0` → **`910/910` pass**, `0` fail, `0` skipped, `0` cancelled (Batches A: 35/278, B: 23/141, C: 28/204, D: 37/286, E: 1/1).
- **Important limit:** These are in-memory/pure contract, validator, API-handler, UI-helper, and bundle-boot tests — **NOT** PostgreSQL, SQLite, RLS, or live-auth integration tests.

### 4.3 `OBS-P3713-02` Root Cause & Governance Trap
- **`package.json:13` (`scripts.test`)** is a hardcoded list of the original **23** P1/P2/P3.2–P3.4 files (`tests/foundation.test.ts` .. `tests/batchInventoryUi.test.ts`) = **18.5%** of `124` discovered `tests/*.test.ts` files.
- **`package.json:14` (`scripts.test:start`)** lists **1** file (`tests/startup.test.ts`, not in `scripts.test`).
- **Silent skip impact:** `npm test` skips **`101/124` files (81.5%)**, including **ALL `15` P5 suites**, `1` startup test, and **`85` other P3/P4 suites** (zero overlap between `scripts.test` and P5).
- **Historical root cause:** Subsequent sessions (P3.5–P3.10, P4, P5) intentionally preserved `package.json` `scripts.test` untouched, AND **`tests/domainDependencyGraph.test.ts:535–536` locked that snapshot** (`assert.ok(coveredFiles.length < allTestFiles.length); assert.equal(coveredFiles.length, 23);`).
- **Remediation trap:** Blindly replacing `scripts.test` with all 124 files will immediately **fail `tests/domainDependencyGraph.test.ts:535–536`** unless handled via either a new script (e.g., `test:all` + `test:p5`, preserving `scripts.test` until `OBS-P3713-02` is formally closed) OR an authorized synchronized update to `domainDependencyGraph.ts`, `domainDependencyGraph.test.ts`, and `OBS-P3713-02` governance records.

---

## 5. Minimal Remediation Specifications (No Code Changed Yet)

### REM-01 — Fix `EXT-CSV-01a/b/c` (Raw `referenceKey` Exposure) — `LOW`
- **Target File:** `src/shared/partyCsvImportPreview.ts` (`resolveExternalMappingForRow`, lines `1254–1456`).
- **Minimal Change:**
  1. Never interpolate raw `referenceKey` / `rawExternalCode` / `existingExternalRefKey` into `issues[].message` at lines **`1275`, `1334`, and `1364`**. Replace with static/safe diagnostic messages referencing only the field name (`rawExternalCode` / `existingExternalRefKey`), source-system token (only if safe/allowlisted), and match count (e.g., `"External reference cannot be resolved because no validated ExternalMappingRecord registry was provided."`, `"No valid tenant-scoped external mapping found for the supplied external reference."`, `"External reference matched ${matches.length} mapping records; ambiguous mappings are never auto-resolved."`).
  2. For `mappingResolution.referenceKey` (`partyCsvImportPreviewContracts.ts:368`, assigned at lines `1264, 1285, 1323, 1350, 1378, 1404, 1427, 1449`): choose one explicit option upon authorization:
     - **Option A (strict redaction, preserves `string | null` type):** store a deterministic masked/hashed fingerprint (e.g., `sha256` prefix of `referenceKey` reusing P5.13 `computeCanonicalPayloadSha256Hex`, or `'[REDACTED_EXTERNAL_REF]'`).
     - **Option B (minimal surface change if callers require correlation):** mask `rawExternalCode` while keeping `sourceSystem:identifierType:[REDACTED]`.
  3. Do **not** alter `PartyCsvMappingResolution.referenceKey` type (`string | null`) so downstream consumers stay backwards compatible.

### REM-02 — Fix `EXT-CSV-02` & `EXT-CSV-02b–f` (`columnMapping` Validation) — `LOW`
- **Target File:** `src/shared/partyCsvImportPreview.ts` (move validation **before** the `dataRecords.length === 0` short-circuit at line `1605`, replacing direct reads at lines `1625–1657`).
- **Minimal Change:**
  1. Validate `request.columnMapping` immediately after `headerResult.ok` (before line `1605` so empty CSVs cannot bypass validation):
     - If `request.columnMapping !== undefined`:
       - Require `isPlainObject(request.columnMapping) && !hasOwnAccessor(request.columnMapping)`. Otherwise return `failPreview('FAILED_INPUT', request, [makeError(PartyCsvErrorCode.InputInvalidOptions, 'INPUT', 'CRITICAL', 'columnMapping', 'columnMapping must be a plain data object without accessor properties.', null)], globalPolicies, ...)`.
       - Iterate own keys via `Object.getOwnPropertyDescriptor(request.columnMapping, key)?.value` (never invoking getters), require each defined property for known mapping keys to be a non-empty `string` (otherwise return `FAILED_INPUT` with `field: 'columnMapping.<key>'`).
       - Copy validated string overrides onto `DEFAULT_COLUMN_MAPPING` without reading `request.columnMapping.<key>` again.

### REM-03 — Fix `FRESH-CSV-03` & `FRESH-CSV-04` (Array Element Accessor Safety) — `LOW`
- **Target File:** `src/shared/partyCsvImportPreview.ts` (lines `1661–1666` and `1694–1700`, plus `validateCsvHeaders` array handling in `src/shared/partyCsvImportPreview.ts` where `policy.requiredHeaders` / `policy.requiredValueHeaders` are inspected).
- **Minimal Change:**
  - Add a tiny local helper `readOwnDataArrayElements(arr: unknown): { ok: true; values: unknown[] } | { ok: false; index: number }` that checks `Array.isArray(arr)`, inspects `Object.getOwnPropertyDescriptor(arr, String(i))` for `0 <= i < arr.length`, rejects any entry with `typeof desc.get === 'function' || typeof desc.set === 'function'`, and returns safe `desc?.value` snapshots.
  - Apply it to `request.headerPolicy.requiredValueHeaders`, `request.headerPolicy.requiredHeaders` (lines `1661–1666`), and `request.externalMappings` (lines `1694–1700`). Return `FAILED_INPUT` (`PartyCsvErrorCode.InputInvalidOptions` / `MappingRegistryInvalid`) on accessor violation.

### REM-04 — Address `OBS-P3713-02` Safely Without Breaking Historical Guard — `MEDIUM`
- **Target Files:** `package.json` (and optionally `src/shared/domainDependencyGraph.ts`, `tests/domainDependencyGraph.test.ts`, and governance docs **only** if owner authorizes closing `OBS-P3713-02`).
- **Two Mutually Exclusive Options (Pick One When Authorizing):**
  - **Option A (Zero-breakage, recommended immediate step):** Keep `package.json` `scripts.test` unchanged (preserving `OBS-P3713-02` as honestly `OPEN` and keeping `tests/domainDependencyGraph.test.ts:535–536` green), and add `scripts.test:p5` (`15` P5 files) and `scripts.test:all` (Node script or glob running all `124` `tests/*.test.ts` files).
  - **Option B (Formal closure of `OBS-P3713-02`):** Replace `scripts.test` with all `124` files (e.g., via `node` runner), **and** in the same approved change update `src/shared/domainDependencyGraph.ts:245–254`, `tests/domainDependencyGraph.test.ts:523–536`, and `PARTY_OPEN_BLOCKERS` references (do **not** silently break `domainDependencyGraph.test.ts`).

### REM-05 — Optional Upstream Hardening Bundle (Separate Approval Recommended)
Because these live in frozen earlier P5 sessions, authorize separately from REM-01–03 if desired:
- **`WSB-V2-OBS-01` (`MEDIUM`):** In `src/shared/supplierRelationshipValidators.ts:980–985` and `src/shared/relationshipLifecycleArchitectureValidators.ts:329–336`, also require `releaseApproval.status === 'approved'` and `releaseApproval.subjectId === currentRecord.partyId` / `input.partyId`.
- **`WSB-V2-OBS-02` (`LOW`):** In `src/shared/partyContactValidators.ts:856–861`, require `approvalEvidence.status === 'approved'` and `subjectId` binding when present.
- **`S20-UP-01` (`LOW`):** In `src/shared/supplierRelationshipValidators.ts:1016` and `src/shared/relationshipLifecycleArchitectureValidators.ts:741`, when `historyAvailable === true` and any count field is `null`/`undefined`, emit an incomplete-history warning/error instead of coercing `?? 0`.
- **`S20-PII-01` (`LOW`):** Replace case-sensitive `DISALLOWED_PARTY_PII_FIELDS.has(k)` with a lowercased `Set` at `src/shared/partyImportOfflineValidators.ts:283`, `src/shared/partyRelationshipHistoryValidators.ts:674`, and `src/shared/partySupplierPerformanceBridge.ts:654`.
- **`EXT-CSV-03` (`INFO`):** Document `baseVersion: baseVersionParsed ?? 0` at `src/shared/partyCsvImportPreview.ts:1975` (or explicitly verify expected semantics for omitted `baseVersion` header).

---

## 6. Exact Regression Verification Requirements

After any authorized implementation patch, run and record ALL of the following:
1. **New P5.17 unit/adversarial tests in `tests/partyCsvImportPreview.test.ts` and/or `tests/p5AdversarialReliability.test.ts`:**
   - `EXT-CSV-01a` (no registry), `EXT-CSV-01b` (empty registry), `EXT-CSV-01c` (ambiguous 2-match): assert raw secret string (`SECRET-CNIC-...`, `SECRET-UNMATCHED-...`, `SECRET-DUP-...`) appears **nowhere** in `JSON.stringify(result.rows[0].issues)` or `mappingResolution.referenceKey` (verify masked/hashed format).
   - `EXT-CSV-02` (throwing getter on `columnMapping.rowId`): returns `status: 'FAILED_INPUT'` (zero throw).
   - `EXT-CSV-02b/c/d/e` (`null`, `'str'`, `[]`, `{ rowId: 123 }`, `{ rowId: '' }`): each returns `status: 'FAILED_INPUT'` with `field` referencing `columnMapping`.
   - `EXT-CSV-02f` (header-only CSV + throwing getter on `columnMapping`): returns `status: 'FAILED_INPUT'`, NOT `EMPTY_VALID`.
   - `FRESH-CSV-03` (throwing getter on `headerPolicy.requiredValueHeaders[0]` and `requiredHeaders[0]`): returns `status: 'FAILED_INPUT'`.
   - `FRESH-CSV-04` (throwing getter on `externalMappings[0]`): returns `status: 'FAILED_INPUT'`.
   - Existing valid custom `columnMapping` test (verify mapping still works and deterministic 10x parity holds).
2. **If `REM-04` Option A:** verify `npm test` (`23` files), `tests/domainDependencyGraph.test.ts` (`8/8` pass), `npm run test:p5` (`15/15` files), `npm run test:all` (`124/124` files), and `npm run test:start` (`1/1`).
3. **If `REM-05` implemented:** add targeted negative tests for unapproved/wrong-subject `party_hold_release` (`WSB-V2-OBS-01`), unapproved designation evidence (`WSB-V2-OBS-02`), `historyAvailable: true` with `null` open-tx count (`S20-UP-01`), and mixed-case PII keys like `'CNIC'` / `'PersonalPhone'` (`S20-PII-01`).
4. **Full gate checks:** `compile_applet`, `lint_applet` (`tsc --noEmit`), confirm `src/shared/index.ts` still has `29` legacy exports (`0` P5 exports), and confirm static runtime hygiene scan (`0` violations, `0 ?? 0n`).

---

## 7. Preserved Blockers & Unresolved Owner Decisions

All items remain **`OPEN`** (zero fabricated ratifications, signatures, or closures):
- **Session 15 Gate:** **`SESSION_15_NOT_READY`**
- **Owner Decisions:**
  - P3/P4: **`OD-01` through `OD-10`**
  - P5: **`P5-OD-01` through `P5-OD-08`** (`P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md`), pending **`P5-OD-05`**, **`P5-OD-08`**, **`P5-OD-09`**, and candidates **`P5-OD-10` through `P5-OD-13`**
- **Inherited Blockers & Limitations:**
  - `PRODUCTION_BLOCKER_A`, `PRODUCTION_BLOCKER_B`
  - `NO_PERSISTED_AUDIT_SINK`, `rolePermissionMatrixVerified: false`, `header_unverified`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED` (`HIGH-01`)
  - `WAREHOUSE_POSTING_DISABLED`, `P3.7.5`, `P3.7.10` (read-only/501), `P3.7.13`, `P3.8`/`P3.9`, `P3.10`, `P2.4` (`P2_4_MIGRATION_RECONCILIATION_HOLD`)
  - `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`
  - `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`
  - Empty DB schema skeletons: `server/db/schema/postgres/index.ts` (`9` lines, `export {};`) & `server/db/schema/sqlite/index.ts` (`9` lines, `export {};`)
  - `OBS-P3713-01`, `OBS-P3713-02`, `OBS-P3713-03`, `P414-F03`, `P414-F04`
  - `P5R-F03`, `P5R-F04`, `P5R-F05`, `P5R-F10`, `P5R-F12` (local pure-TS SHA-256 in P5.13 only), `P5R-F13`, `P5R-F14`–`F17`
  - `WSB-F05`, `WSB-F06`, `WSB-V2-OBS-01`–`03`, `PRR-OBS-01`–`03`
  - `NOT VERIFIED — NO_GIT_REPO`

---

## 8. Final Evidence-Based Verdict

- **Final Verdict:** **`INCONCLUSIVE`** (**`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`**)
- **Operational Execution / Production Readiness:** **`BLOCKED`**
- **Summary Basis:** All `15` P5 suites (`156/156`), `test:start` (`1/1`), `domainDependencyGraph.test.ts` (`8/8`), and `tsc --noEmit` (`0` errors) passed freshly in this read-only audit (with reused `124/124`, `910/910` full-partition pass), and `NO_AI`, tenant isolation, audit non-claims, and `src/shared/index.ts` isolation remain intact. However, (1) genuine external independence is **not** established (`GEN-IND-01`), (2) **`EXT-CSV-01a/b/c`**, **`EXT-CSV-02/b/c/d/e/f`**, **`FRESH-CSV-03`**, and **`FRESH-CSV-04`** were directly reproduced as concrete P5.17 defects, (3) **`OBS-P3713-02`** skips `101/124` files via `npm test` and is locked by `tests/domainDependencyGraph.test.ts:535–536`, and (4) `SESSION_15_NOT_READY`, `OD-01`–`10`, `P5-OD-01`–`13`, and all persistence/production blockers remain open.

*(Read-only stop condition satisfied. Zero implementation changes made. Awaiting explicit authorization before executing REM-01–REM-05.)*
