# DISTROVA P5 — CSV Import Reliability Remediation Report (`REM-01`)

**Date:** 2026-12-24  
**Mode:** Narrowly scoped, authorized implementation (P5.17 CSV import preview only)  
**Source Baseline:** `P5-FRESH-INDEPENDENT-REVIEW.md`  
**Git Evidence:** `NOT VERIFIED — NO_GIT_REPO`  
**Independent Review Status:** Self-implemented; requires separate non-authoring reviewer verification.  
**Production Readiness / P5 Closure:** **`BLOCKED`** (pure in-memory contract remediation only; NOT claimed closed or production-ready).

---

## 1. Authorized Scope & Boundary Compliance

- **Changed source & test files (ONLY):**
  - `src/shared/partyCsvImportPreview.ts`
  - `tests/partyCsvImportPreview.test.ts`
- **Created report:** `P5-REM-01-CSV-REMEDIATION-REPORT.md`
- **Untouched (verified):**
  - `src/shared/partyCsvImportPreviewContracts.ts` (contract types preserved backwards-compatibly, including `PartyCsvMappingResolution.referenceKey: string | null`)
  - `package.json` (`scripts.test` still lists `23` files)
  - `tests/domainDependencyGraph.test.ts` (untouched; `OBS-P3713-02` preserved)
  - `src/shared/index.ts` (`29` legacy exports, `0` P5 exports)
  - All P1–P4 modules and all unrelated P5 modules (including `supplierRelationshipValidators.ts`, `relationshipLifecycleArchitectureValidators.ts`, `partyContactValidators.ts`, `partyImportOfflineValidators.ts`, `partyRelationshipHistoryValidators.ts`, `partySupplierPerformanceBridge.ts`, `partySecurityAudit*.ts`, `p5CrossDomainCompatibility.ts`)
- **Explicitly excluded (NOT started):** `REM-04` (`OBS-P3713-02` / test-runner expansion) and `REM-05` (frozen upstream P5.3/P5.4/P5.9/P5.13/P5.14/P5.16 hardening: `WSB-V2-OBS-01/02`, `S20-UP-01`, `S20-PII-01`).

---

## 2. Finding-to-Fix Traceability

| Finding ID | Review Ref | Remediation Implemented in `src/shared/partyCsvImportPreview.ts` | Regression Test | Status |
| --- | --- | --- | --- | --- |
| **`EXT-CSV-01a`** | `REM-01` | Removed raw `${referenceKey}` interpolation from the no-registry diagnostic message in `resolveExternalMappingForRow`; replaced `mappingResolution.referenceKey` with deterministic SHA-256 fingerprint `[REDACTED_EXTERNAL_REF:<12 hex>]` via `redactExternalReferenceKey()` (reusing P5.13 `computeCanonicalPayloadSha256Hex`). | Test `13` (`tests/partyCsvImportPreview.test.ts`) | **FIXED** |
| **`EXT-CSV-01b`** | `REM-01` | Removed raw `${referenceKey}` interpolation from the no-matching-mapping diagnostic message; stored redacted fingerprint in `mappingResolution.referenceKey`. | Test `13` | **FIXED** |
| **`EXT-CSV-01c`** | `REM-01` | Removed raw `${referenceKey}` interpolation from the ambiguous-match diagnostic message (preserved match count `${matches.length}`); stored redacted fingerprint across all 8 `mappingResolution.referenceKey` return sites. | Test `13` | **FIXED** |
| **`EXT-CSV-02`** | `REM-02` | Added `resolveSafeColumnMapping()` using `isPlainObject`, `hasOwnAccessor`, and `Object.getOwnPropertyDescriptor` over allowed `DEFAULT_COLUMN_MAPPING` keys only; never invokes throwing getters on known or unknown keys; returns `FAILED_INPUT`. | Test `14` | **FIXED** |
| **`EXT-CSV-02b/c/d/e`** | `REM-02` | Rejects `null`, string primitives, arrays, non-string overrides, blank/whitespace overrides, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) with `FAILED_INPUT` and targeted `field` (`columnMapping` / `columnMapping.<key>`). | Test `14` | **FIXED** |
| **`EXT-CSV-02f`** | `REM-02` | Moved `columnMapping`, `headerPolicy.requiredValueHeaders`, `headerPolicy.requiredHeaders`, and `externalMappings` validation **before** the `dataRecords.length === 0` (`EMPTY_VALID`) short-circuit so header-only CSVs cannot bypass validation. | Test `14` & Test `15` | **FIXED** |
| **`FRESH-CSV-03`** | `REM-03` *(CSV scope)* | Added bounded `readOwnDataArrayElements(value, maxLength?)` checking `Array.isArray`, `maxLength` before iteration, own property descriptors (zero getter invocation), and sparse-hole prototype lookup (`i in value`); applied to `headerPolicy.requiredValueHeaders`, `headerPolicy.requiredHeaders`, and `headerPolicy.allowedHeaders`. Fails closed with `FAILED_INPUT` / `FAILED_HEADER`. | Test `15` | **FIXED** |
| **`FRESH-CSV-04`** | `REM-03` *(CSV scope)* | Applied `readOwnDataArrayElements(request.externalMappings, MAX_IMPORT_PRIOR_KEYS)` before calling P5.16 `validateExternalMappingRecord` (fixing `TS2345` by casting snapshot element `as ExternalMappingRecord`). Fails closed with `FAILED_INPUT` (`MappingRegistryInvalid`) on accessor elements or oversized sparse arrays. | Test `15` | **FIXED** |
| **`EXT-CSV-03`** | `REM-05` *(doc note only)* | Added concise inline comment on `baseVersion: baseVersionParsed ?? 0` clarifying omitted `baseVersion` header semantics (no behavioral change or invented policy). | Existing Test `08` | **DOCUMENTED** |

*(Note: Zero import policies, duplicate-precedence rules, or mapping semantics were invented or altered.)*

---

## 3. Fresh Verification Evidence (Post-Edit Commands & Results)

All checks below were executed **freshly after the final edit** (note: an intermediate `lint_applet` caught `TS2345` on `mappingsArr.values[i]` before casting `as ExternalMappingRecord`; all checks below are post-fix):

| Command / Tool | Scope | Result | Exit |
| --- | --- | --- | --- |
| `npx tsx --test tests/partyCsvImportPreview.test.ts` | Focused P5.17 CSV preview + 3 new regression tests (`#13`–`#15`) | **`15/15` pass**, `0` fail, `0` skipped, `0` cancelled (`1290.65ms`) | `0` |
| `npx tsx --test tests/partyImportOfflineContracts.test.ts` | P5.16 import/offline regression | **`6/6` pass**, `0` fail, `0` skipped, `0` cancelled (`423.66ms`) | `0` |
| `npx tsx --test tests/partySecurityAuditContracts.test.ts` | P5 Session 17 security/redaction regression | **`8/8` pass**, `0` fail, `0` skipped, `0` cancelled (`476.44ms`) | `0` |
| `npx tsx --test tests/p5CrossDomainCompatibility.test.ts` | P5 Session 18 cross-domain compatibility | **`8/8` pass**, `0` fail, `0` skipped, `0` cancelled (`555.82ms`) | `0` |
| `npx tsx --test tests/p5AdversarialReliability.test.ts` | P5 Session 19 adversarial & comment-stripped static runtime-hygiene scan | **`12/12` pass**, `0` fail, `0` skipped, `0` cancelled (`527.64ms`) | `0` |
| Combined 5-file command (`npx tsx --test ...`) | All 5 files above together | **`49/49` pass**, `0` fail, `0` skipped, `0` cancelled (`2523.18ms`) | `0` |
| `compile_applet` | Full Vite + esbuild production build | **Build succeeded** | `0` |
| `lint_applet` (`tsc --noEmit`) | Whole-repo TypeScript check | **`0` errors** | `0` |
| Structural/boundary check (`node -e`) | Test inventory, `package.json`, `src/shared/index.ts`, `.git` | `ALL_TESTS=124`, `RAN=5`, `UNEXECUTED=119`, `PKG_SCRIPTS_TEST=23`, `INDEX_EXPORTS=29` (`0` P5 exports), `NO_GIT_REPO=true` | `0` |

*(Runtime-purity note: `tests/p5AdversarialReliability.test.ts` Test 12 performs comment-stripped forbidden-API and `?? 0n` scanning across all P5 shared modules and passed cleanly; a naive substring scan of `src/shared/partyCsvImportPreview.ts` matches only its JSDoc header comment listing prohibited APIs.)*

---

## 4. Exact Unexecuted Tests in This Remediation Pass

- **Executed in this pass:** `5` of `124` discovered `tests/*.test.ts` files (`49/49` tests passed).
- **Unexecuted in this pass:** **`119` of `124`** discovered `tests/*.test.ts` files:
  - `10` other P5 test files (`customerRelationshipContracts.test.ts`, `outletIdentityContracts.test.ts`, `partyCommercialProfileContracts.test.ts`, `partyContactContracts.test.ts`, `partyGovernanceResolutionContracts.test.ts`, `partyIdentityContracts.test.ts`, `partyRelationshipHistoryContracts.test.ts`, `partySupplierPerformanceBridge.test.ts`, `relationshipLifecycleArchitecture.test.ts`, `supplierRelationshipContracts.test.ts`).
  - `1` boot smoke test (`startup.test.ts`).
  - `108` P1–P4 test files (not re-run because zero P1–P4 files were modified).

---

## 5. Remaining Open Findings, Limitations & Preserved Blockers

All unrelated findings, owner decisions, and blockers remain **`OPEN`** and unchanged:
- **Independent Verification:** Still required from a **separate, non-authoring reviewer** (`GEN-IND-01`).
- **Open Technical Findings Outside Authorized Scope:**
  - `OBS-P3713-02` (`package.json` `scripts.test` lists `23/124`; locked by `tests/domainDependencyGraph.test.ts:535–536`)
  - `WSB-V2-OBS-01` (`supplierRelationshipValidators.ts:980–985`, `relationshipLifecycleArchitectureValidators.ts:329–336`)
  - `WSB-V2-OBS-02` (`partyContactValidators.ts:856–861`)
  - `S20-UP-01` (`supplierRelationshipValidators.ts:1016`, `relationshipLifecycleArchitectureValidators.ts:741`)
  - `S20-PII-01` (`partyImportOfflineValidators.ts:283`, `partyRelationshipHistoryValidators.ts:674`, `partySupplierPerformanceBridge.ts:654`)
  - `WSB-F05`, `WSB-F06`, `PRR-OBS-02`
- **Operational / Architectural Note:** Raw CSV cell fields remain in `row.rawFields` / `row.rawValues` by P5.17 preview contract design (caller-supplied CSV preview); callers emitting logs/diagnostics must still project outputs through Session 17's `redactSensitivePayload` / `redactDiagnosticMessage`.
- **Preserved Owner Decisions & Blockers:** `SESSION_15_NOT_READY`, `OD-01`–`OD-10`, `P5-OD-01`–`P5-OD-08`, pending `P5-OD-05`/`08`/`09`, candidates `P5-OD-10`–`13`, `PRODUCTION_BLOCKER_A/B`, `NO_PERSISTED_AUDIT_SINK`, `rolePermissionMatrixVerified: false`, `header_unverified`, `MW_GAP_10`, `P3_5_HIGH_01_UNRESOLVED`, `WAREHOUSE_POSTING_DISABLED`, `P3.7.5`, `P3.7.10`, `P3.7.13`, `P3.8`/`P3.9`, `P3.10`, `P2.4`, `MASTER_INTEGRATION_I1_I14_HOLD`, `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO`, `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`, `NO_INVOICE_PERSISTENCE_SCHEMA`, `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA`, `NO_AP_OR_GL`, `NO_TAX_DETERMINATION_ENGINE`, `NO_SUPPLIER_PAYMENT_AUTHORIZATION`, empty `server/db/schema/*` (`9` lines each, `export {};`), `OBS-P3713-01`–`03`, `P414-F03`/`F04`, `P5R-F03`/`F04`/`F05`/`F10`/`F12`/`F13`/`F14`–`F17`, `WSB-V2-OBS-01`–`03`, `PRR-OBS-01`–`03`, and `NOT VERIFIED — NO_GIT_REPO`.

*(Authorized CSV remediation complete. Stopped cleanly — REM-04 test-runner remediation and REM-05 upstream P5 module hardening have NOT been started.)*
