# DISTROVA — P5 Genuine Independent Acceptance Review Report

**Review Title:** Genuine Independent Acceptance Review of P5 (P5.17 & Original Sessions 17–19)  
**Date:** 2026-12-24  
**Mode:** STRICT READ-ONLY REVIEW (zero source, test, config, `package.json`, schema, or historical report edits)  
**Authoritative Plan:** `P5-20-SESSION-ENGINEERING-PLAN.md`  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Final Verdict:** **`INCONCLUSIVE`** — **`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`**  
**Operational Execution / Production Readiness:** **`BLOCKED`**

---

## 1. Reviewer Identity & Independence Gate

- **Independence Status:** **`NOT ESTABLISHED` — Same-Session Authorship Disclosed (`GEN-IND-01`)**
- **Prior Involvement:** This model/chat session previously authored:
  - **P5.17 (`p5.17.v1`):** `src/shared/partyCsvImportPreviewContracts.ts`, `src/shared/partyCsvImportPreview.ts`, `tests/partyCsvImportPreview.test.ts`
  - **Session 17 (`p5.security-privacy.v1`):** `src/shared/partySecurityAuditContracts.ts`, `src/shared/partySecurityAuditValidators.ts`, `tests/partySecurityAuditContracts.test.ts`
  - **Session 18 (`p5.integration-compatibility.v1`):** `src/shared/p5CrossDomainCompatibility.ts`, `tests/p5CrossDomainCompatibility.test.ts`
  - **Session 19 (`p5.reliability-adversarial.v1`):** fixes `S19-01`–`S19-06` and `tests/p5AdversarialReliability.test.ts`
  - **Prior Review Reports:** `P5-SESSION-20-INDEPENDENT-FINAL-ACCEPTANCE.md` and `P5-INDEPENDENT-EXTERNAL-VERIFICATION-REPORT.md`
- **Hard Rule Applied:** Re-running an independent-acceptance prompt inside the same authoring conversation **cannot** manufacture genuine reviewer independence. Accordingly, this report **MUST** issue **`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`**, and does **not** certify P5 closure or production readiness.
- **Concrete Action Required for Independence:** Assign a **brand-new chat/reviewer session or separate human/external auditor** with zero prior authorship of P5.17–S19 or the prior review reports to audit these exact files and findings.

---

## 2. Direct Runtime Reproductions & Line-Level Source Verification

Executed read-only against the unmodified repository in this review pass:

### 2.1 `EXT-CSV-01` — Raw `referenceKey` Exposure in Errors & Resolution Output (**REPRODUCED**, `LOW`)
- **Command:** Inline `npx tsx -e` invocation of `previewPartyCsvImport` with `rawExternalCode = 'SECRET-CNIC-35202-1234567-1'` and no `externalMappings` registry (exit `0`).
- **Observed Output (verbatim):**
  - `EXT-CSV-01 status: UNRESOLVED_EXTERNAL_MAPPING`
  - `EXT-CSV-01 leakedInMessage: true`
  - `EXT-CSV-01 message: [ 'External reference "erp:*:SECRET-CNIC-35202-1234567-1" cannot be resolved because no validated ExternalMappingRecord registry was provided.' ]`
  - `EXT-CSV-01 leakedInResolutionKey: true`
- **Verified Exact Source Lines (`src/shared/partyCsvImportPreview.ts`):**
  - **Lines `1275`, `1334`, `1364`:** Interpolate raw `${referenceKey}` directly into `issues[].message`:
    - `1275`: `` `External reference "${referenceKey}" cannot be resolved because no validated ExternalMappingRecord registry was provided.` ``
    - `1334`: `` `No valid tenant-scoped external mapping found for "${referenceKey}".` ``
    - `1364`: `` `External reference "${referenceKey}" matched ${matches.length} mapping records; ambiguous mappings are never auto-resolved.` ``
  - **Lines `1264`, `1285`, `1323`, `1350`, `1378`, `1404`, `1427`, `1449`:** Store `referenceKey` verbatim in `mappingResolution.referenceKey`.
- **Assessment:** Raw external codes (which may contain untrusted PII such as a CNIC) escape P5.17's own preview output unredacted. Mitigated downstream **only** if callers pass output through Session 17's `redactSensitivePayload` / `redactDiagnosticMessage`.

### 2.2 `EXT-CSV-02` & `EXT-CSV-02b` — Missing `hasOwnAccessor` and `isPlainObject` Validation on `columnMapping` (**REPRODUCED**, `LOW`)
- **Commands:** Inline `npx tsx -e` invocations of `previewPartyCsvImport` (exit `0`):
  1. `request.columnMapping` with an own enumerable getter on `rowId` throwing `new Error('REPRO_COLMAP_GETTER_BOOM')`:
     - **Observed:** `EXT-CSV-02 threw: true -> REPRO_COLMAP_GETTER_BOOM` (uncaught exception instead of returning `FAILED_INPUT`).
  2. `request.columnMapping: null as any`:
     - **Observed:** `EXT-CSV-02b null columnMapping status: PREVIEW_READY` (silently fell back to `DEFAULT_COLUMN_MAPPING` instead of rejecting a non-plain-object `columnMapping`).
- **Verified Exact Source Lines (`src/shared/partyCsvImportPreview.ts:1625–1657`):**
  - Directly reads `request.columnMapping?.rowId` through `request.columnMapping?.rawExternalCode` with `?? DEFAULT_COLUMN_MAPPING.<field>` and **no** `isPlainObject` or `hasOwnAccessor` guard.
- **Assessment:** Breaks the uniform hostile-input/accessor-safety boundary that P5.17 enforces on `request`, `parseOptions`, `headerPolicy`, `tenantContext`, and `actor`.

### 2.3 `EXT-CSV-03` — Omitted `baseVersion` Default (`INFO`)
- **Verified Exact Source Line (`src/shared/partyCsvImportPreview.ts:1975`):** `baseVersion: baseVersionParsed ?? 0`.
- **Assessment:** Non-breaking documentation/clarity note. Invalid or empty present cell values are already rejected via `preCanonicalIssues` → `CANONICALLY_INVALID`.

---

## 3. Test Execution Evidence & `OBS-P3713-02` Distinction

- **Reused Verified Run Note:** The 124-file test partition, `compile_applet`, and `lint_applet` (`tsc --noEmit`) figures below come from the immediately preceding read-only verification run in this same session (no source, test, or config files changed between that run and this report). These are **in-memory/pure contract, validator, API-handler, UI-helper, and bundle-boot tests — NOT live database or production integration tests**.

| Batch | Command / Scope | Files | Tests | Pass | Fail | Skipped / Cancelled |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **A (Session 19 set)** | `npx tsx --test` (15 P5 + 12 P4 + 8 P3 files) | 35 | 278 | 278 | 0 | 0 / 0 |
| **B (`npm test`)** | `package.json` `scripts.test` (P1/P2/P3.2–P3.4) | 23 | 141 | 141 | 0 | 0 / 0 |
| **C (Cost/Intel/Loc/Custody)** | `npx tsx --test` (P3 files) | 28 | 204 | 204 | 0 | 0 / 0 |
| **D (Res/Xfer/WH/Van/Plan)** | `npx tsx --test` (P3 files) | 37 | 286 | 286 | 0 | 0 / 0 |
| **E (`npm run test:start`)** | `tsx --test tests/startup.test.ts` (ephemeral port) | 1 | 1 | 1 | 0 | 0 / 0 |
| **Total (Exact Partition)** | **`ALL=124 COVERED=124 MISSING=0 EXTRA=0 DUPLICATE=0`** | **124** | **910** | **910** | **0** | **0 / 0** |

### Configured vs. Direct Test Execution (`OBS-P3713-02`)
- Verified directly in `package.json` (lines `13–14`):
  - `scripts.test` explicitly lists **23** files (`tests/foundation.test.ts` through `tests/batchInventoryUi.test.ts`) = **18.5%** of `124` discovered `tests/*.test.ts` files.
  - `scripts.test:start` lists **1** file (`tests/startup.test.ts`); combined = **24** (`19.4%`).
- **Silent Skip Impact:** Running `npm test` silently skips **101 of 124 files (81.5%)**, with **`OVERLAP_S19_PKG=0`** — meaning **ALL 15 P5 suites**, **ALL 12 P4 suites**, and **ALL 74 P3.5–P3.10 suites** (security, reservations, warehouses, transfers, van planning, costing, intelligence, reconciliation, and compatibility) are **NOT** executed by `npm test`.
- `OBS-P3713-02` appears **`128`** times across workspace reports/docs (excluding `node_modules`, `dist`, `.git`).

### Other Verified Structural Checks (Reused Read-Only)
- `compile_applet`: Build succeeded; `lint_applet` (`tsc --noEmit`): 0 errors.
- `src/shared/index.ts`: **29 legacy exports**, **`0` P5 exports** (`P414-F03` honored).
- `src/shared/` P5 modules: `24` files; P5 tests: `15` files; static runtime hygiene scan (`tests/p5AdversarialReliability.test.ts` Test 12): `0` forbidden runtime APIs, `0` `?? 0n`.
- `server/db/schema/postgres/index.ts` & `sqlite/index.ts`: `9` lines each (`export {};` skeletons).
- Git status: **`NOT VERIFIED — NO_GIT_REPO`**.

---

## 4. Session-by-Session Acceptance Matrix

| Scope | Technical Status | Verified Boundaries & Caveats | Acceptance Verdict |
| --- | --- | --- | --- |
| **P5.17** (`partyCsvImportPreview*.ts`, `tests/partyCsvImportPreview.test.ts`) | `PASS WITH QUALIFICATIONS` | Pure linear-time RFC-4180 parser, BOM/CRLF/quotes/Urdu RTL, header/P5.16 validation, zero persistence/auto-merge, fail-closed `auth_token`. **Confirmed defects:** `EXT-CSV-01` (raw `referenceKey` leak), `EXT-CSV-02` (throwing getter crashes preview), `EXT-CSV-02b` (`null` `columnMapping` silent fallback). | `INCONCLUSIVE` *(self-authored + open findings)* |
| **Session 15** (Customer Relationship & Service Intelligence) | **`BLOCKED`** | Deliberately unimplemented pending owner ratification (`SESSION_15_NOT_READY`, `P5-OD-08`, `P5-OD-09`, `PRR-OBS-02`, `P5R-F03`). | **`BLOCKED`** |
| **Session 17** (`partySecurityAudit*.ts`, `tests/partySecurityAuditContracts.test.ts`) | `PASS WITH QUALIFICATIONS` | Consolidated `PartyAuditEventEnvelope`, provisional RBAC (32 verbs), `NO_AI` & `header_unverified` denial, case-insensitive PII sweep, idempotent redaction, `S19-01`–`S19-02` fixed. **Limits:** `NO_PERSISTED_AUDIT_SINK`, `rolePermissionMatrixVerified: false`, no live JWT or DB RLS. | `INCONCLUSIVE` *(self-authored)* |
| **Session 18** (`p5CrossDomainCompatibility.ts`, `tests/p5CrossDomainCompatibility.test.ts`) | `PASS WITH QUALIFICATIONS` | Zero P3/P4 edits; single canonical `SupplierId`, `CustomerId`, `SyncEnvelope<TPayload>`, exact BigInt `PaisaAmount`, `NO_AI` parity, `S19-06` own-accessor guards, frozen blocker register. | `INCONCLUSIVE` *(self-authored)* |
| **Session 19** (`tests/p5AdversarialReliability.test.ts` + `S19-01`–`06`) | `PASS WITH QUALIFICATIONS` | 10x determinism, deep-freeze immutability, BigInt/SHA-256 boundaries, malformed CSV, prototype/accessor/cycle safety, Urdu RTL, static hygiene scan (`0` violations, `0 ?? 0n`). **Note:** upstream `?? 0` remains in P5.3/P5.4 (`S20-UP-01`). | `INCONCLUSIVE` *(self-authored)* |
| **Session 20** (`P5-SESSION-20-INDEPENDENT-FINAL-ACCEPTANCE.md`) | `INCONCLUSIVE` | Accurately refused self-acceptance and preserved blockers; did not isolate `EXT-CSV-01`–`03`. | `INCONCLUSIVE` *(self-authored)* |

---

## 5. Consolidated Findings Register

| ID | Severity | Status | Location / Evidence | Reproducibility |
| --- | --- | --- | --- | --- |
| **`GEN-IND-01`** | **HIGH** *(process gate)* | **OPEN** | Same-session authorship across P5.17, Sessions 17–19, S20 report, prior external verification report, and this review. | Structural fact; forces **`INCONCLUSIVE`**. |
| **`EXT-CSV-01`** | **LOW** | **OPEN** | `src/shared/partyCsvImportPreview.ts:1275,1334,1364` (`issues[].message`) and `1264,1285,1323,1350,1378,1404,1427,1449` (`mappingResolution.referenceKey`). | **Reproduced** (`erp:*:SECRET-CNIC-35202-1234567-1` leaked verbatim). |
| **`EXT-CSV-02`** | **LOW** | **OPEN** | `src/shared/partyCsvImportPreview.ts:1625–1657` (`request.columnMapping?.<field>` lacks `hasOwnAccessor`). | **Reproduced** (uncaught `REPRO_COLMAP_GETTER_BOOM`). |
| **`EXT-CSV-02b`** | **LOW** | **OPEN** | `src/shared/partyCsvImportPreview.ts:1625–1657` (`request.columnMapping` lacks `isPlainObject`). | **Reproduced** (`columnMapping: null` returns `PREVIEW_READY`). |
| **`EXT-CSV-03`** | **INFO** | **OPEN** | `src/shared/partyCsvImportPreview.ts:1975` (`baseVersion: baseVersionParsed ?? 0`). | Verified in source. |
| **`OBS-P3713-02`** | **MEDIUM** | **OPEN** | `package.json:13` (`scripts.test` lists `23/124` = `18.5%`; skips `101/124` = `81.5%`, `OVERLAP_S19_PKG=0`). | Verified directly in `package.json`. |
| **`WSB-V2-OBS-01`** | **MEDIUM** | **OPEN** | `supplierRelationshipValidators.ts:980–985`, `relationshipLifecycleArchitectureValidators.ts:329–336` (`party_hold_release` omits `status === 'approved'` and `subjectId === partyRecord.partyId`). | Inherited verified finding. |
| **`WSB-V2-OBS-02`** | **LOW** | **OPEN** | `partyContactValidators.ts:856–861` (`designation.approvalEvidence` omits `status === 'approved'` / `subjectId` binding). | Inherited verified finding. |
| **`S20-UP-01`** | **LOW** | **OPEN** | `relationshipLifecycleArchitectureValidators.ts:741`, `supplierRelationshipValidators.ts:1016` (`?? 0` on nullable open-tx counts when `historyAvailable === true`). | Inherited verified finding. |
| **`S20-PII-01`** | **LOW** | **OPEN** | `partyImportOfflineValidators.ts:283`, `partyRelationshipHistoryValidators.ts:674`, `partySupplierPerformanceBridge.ts:654` (case-sensitive `DISALLOWED_PARTY_PII_FIELDS.has(...)`). | Inherited verified finding; mitigated externally by S17 sweep. |
| **`WSB-F05`** | **LOW** | **BLOCKED** | Unified copy-on-write Address Master (`AddressId`), P5.2 `'outlet_lifecycle'`, P5.9 `partyLocationRef` deferred. | Preserved blocker. |
| **`WSB-F06`** | **LOW** | **BLOCKED** | `OBS-P3713-02` + `NOT VERIFIED — NO_GIT_REPO`. | Preserved blocker. |
| **`PRR-OBS-02`** | **LOW** | **OPEN** | `PartyApprovalSubjectType` (`partyIdentityContracts.ts:346–355`) lacks `'aggregation_policy'` / `'customer_kpi_policy'`. | Preserved finding. |

---

## 6. Comparison Against Prior Reports

| Aspect | `P5-SESSION-20-INDEPENDENT-FINAL-ACCEPTANCE.md` | `P5-INDEPENDENT-EXTERNAL-VERIFICATION-REPORT.md` | This Report (`P5-GENUINE-INDEPENDENT-ACCEPTANCE-REPORT.md`) |
| --- | --- | --- | --- |
| **Independence Disclosure** | Honest (`INCONCLUSIVE`). | Honest (`INCONCLUSIVE`). | Honest (`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`). |
| **Test Coverage Claim** | Accurate (`35/124`, `278/278`, `89` unexecuted). | Executed all `124/124` (`910/910`). | Reuses verified `124/124` (`910/910`) and re-verifies `package.json` `23/124` gap verbatim. |
| **`EXT-CSV-01` (raw `referenceKey`)** | **Omitted** (not isolated). | Identified by line inspection (`1275,1334,1364`). | **Reproduced at runtime** + cites `mappingResolution.referenceKey` lines (`1264,1285,1323,1350,1378,1404,1427,1449`). |
| **`EXT-CSV-02` (`columnMapping` accessor)** | **Omitted**. | Identified by inspection (no line numbers). | **Reproduced at runtime** (uncaught throw) + exact lines (`1625–1657`). |
| **`EXT-CSV-02b` (`columnMapping: null`)** | **Omitted**. | **Omitted**. | **Newly reproduced at runtime** (`null` silently yields `PREVIEW_READY`). |
| **`EXT-CSV-03` (`baseVersion ?? 0`)** | **Omitted**. | Identified (`line 1975`). | Re-verified verbatim at line `1975`. |
| **Blockers & Owner Decisions** | Preserved. | Preserved. | Preserved without alteration. |

**Key Accuracy Note:** Neither prior report fabricated passing tests or falsely claimed closure. However, Session 20 omitted `EXT-CSV-01`/`02`/`02b`/`03`, and the prior external verification report did not include live runtime reproductions or the `EXT-CSV-02b` `null`-fallback observation. Most importantly, **none** of the three reports provides genuine external independence because all three were generated within the same authoring session.

---

## 7. Complete Preserved Owner Decisions & Inherited Blockers

All items remain **`OPEN`** (zero fabricated signatures, ratifications, policies, or closures):

- **Session 15 Gate:** **`SESSION_15_NOT_READY`**
- **Owner Decisions:**
  - P3/P4: **`OD-01` through `OD-10`**
  - P5: **`P5-OD-01` through `P5-OD-08`** (`P5-ARCHITECTURE-DECISION-AND-GAP-REGISTER.md`), pending **`P5-OD-05`**, **`P5-OD-08`**, **`P5-OD-09`**, and candidate decisions **`P5-OD-10` through `P5-OD-13`**
- **Production, Execution, Security & Architecture Blockers:**
  - `PRODUCTION_BLOCKER_A`, `PRODUCTION_BLOCKER_B`
  - `NO_PERSISTED_AUDIT_SINK`, `rolePermissionMatrixVerified: false`, `header_unverified`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED` (`HIGH-01`)
  - `WAREHOUSE_POSTING_DISABLED`, `P3.7.5`, `P3.7.10` (read-only/501), `P3.7.13`, `P3.8`/`P3.9`, `P3.10`, `P2.4` (`P2_4_MIGRATION_RECONCILIATION_HOLD`)
  - `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`
  - `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`
  - Empty DB schema skeletons (`server/db/schema/postgres/index.ts` & `sqlite/index.ts`, `9` lines each, `export {};`)
  - `OBS-P3713-01`–`03`, `P414-F03`, `P414-F04`
  - `P5R-F03`, `P5R-F04`, `P5R-F05`, `P5R-F10`, `P5R-F12` (local pure-TS SHA-256 in P5.13 only), `P5R-F13`, `P5R-F14`–`F17`
  - `WSB-F05`, `WSB-F06`, `WSB-V2-OBS-01`–`03`, `PRR-OBS-01`–`03`
  - `NOT VERIFIED — NO_GIT_REPO`

---

## 8. Final Verdict

- **Final Verdict:** **`INCONCLUSIVE`** (**`INCONCLUSIVE — GENUINE EXTERNAL INDEPENDENCE NOT ESTABLISHED`**)
- **Operational / Production Readiness:** **`BLOCKED`**
- **Rationale:** Despite clean technical execution across all `124/124` in-memory/contract/boot test files (`910/910` pass, zero P5 barrel exports, 0 TS/build errors), (1) genuine external reviewer independence is **not** established (`GEN-IND-01`), (2) `EXT-CSV-01`, `EXT-CSV-02`, and `EXT-CSV-02b` were directly reproduced in P5.17, (3) `OBS-P3713-02` (`npm test` skipping `101/124` files) plus `WSB-V2-OBS-01/02`, `S20-UP-01`, `S20-PII-01`, `WSB-F05/F06`, and `PRR-OBS-02` remain open, and (4) `SESSION_15_NOT_READY`, `OD-01`–`10`, `P5-OD-01`–`13`, and all production/persistence blockers remain unwaived and open.

*(Strict read-only review complete. No source, test, config, `package.json`, schema, or historical report files were modified. P5 closure is NOT claimed.)*
