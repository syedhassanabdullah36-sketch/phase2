# DISTROVA P4 — Final Blocker and Owner Decision Register

**Date:** 2026-12-24  
**Status:** Companion register to `P4-FINAL-CLOSURE-AND-ACCEPTANCE-REPORT.md`  
**Governance Rule:** Zero blocker or owner decision may be silently closed, renamed, downgraded, or bypassed by P4 contract closure. All items below remain **`OPEN`**.

---

## 1. Unresolved Owner & Accounting Decisions (`OD-01`–`OD-10`)

Source authority verified directly in `src/shared/costingPolicyArchitecture.ts:191–200` and referenced in `16` P4 modules (`UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`):

| ID | Topic | Status | P4/P3 Impact & Dependencies | Owner | Measurable Closure Condition |
|---|---|---|---|---|---|
| `OD-01` | Primary costing method (`FIFO_FINANCIAL` vs `MOVING_WEIGHTED_AVERAGE` vs `SPECIFIC_IDENTIFICATION_BATCH`) | **OPEN** | P3.9.4, P4.12 (`costingMethodSelected: null`), P4.13 | Business Owner / Finance Lead | Signed policy document specifying method & SKU/category overrides, referenced via ratified policy ID + `ratificationEvidenceRef`. |
| `OD-02` | Cost-pool granularity (`TENANT_GLOBAL` vs `PER_WAREHOUSE` vs `PER_WAREHOUSE_PER_BATCH`) | **OPEN** | P3.9.4, P4.12 | Business Owner / Finance Lead | Signed policy selecting pool scope and transfer continuity rules. |
| `OD-03` | Internal unit-cost precision & rounding mode (exact rational BigInt vs fixed scale; `HALF_UP` / `FLOOR` / `TRUNC`; remainder rule) | **OPEN** | P3.9.3–P3.9.4, P4.11, P4.12 | Finance Lead / Architecture | Signed precision/rounding specification with reconciliation test vectors. |
| `OD-04` | Landed-cost capitalization scope & late voucher cutoff (allocation basis; replay vs period variance) | **OPEN** | P3.9.3, P4.4, P4.12 (`FreightAndHandling` & `DiscountOrRebate` gated by `F01`) | Finance Lead | Signed capitalization & late-voucher cutoff policy + `isRatifiedByOwner: true` & non-empty `ratificationEvidenceRef`. |
| `OD-05` | Free-goods, bonus-stock & supplier-scheme treatment (cost dilution vs zero-cost layer vs deferred rebate claim) | **OPEN** | P3.9.2 (`UNCONFIGURED_POLICY`), P4.4, P4.12 | Business Owner / Finance Lead | Signed scheme/free-goods policy removing `UNCONFIGURED_POLICY` gate via versioned schema update. |
| `OD-06` | Tax recoverability & import FX policy | **OPEN** | P3.9.2, P4.4, P4.12 (`TaxDeclaration` gated by `F01`) | Tax Advisor / Finance Lead | Signed jurisdiction tax recoverability matrix and non-PKR FX conversion policy. |
| `OD-07` | Return cost-reversal policy | **OPEN** | P3.9, P4.9–P4.10, P4.12, P4.13 (`REJECTION_DAMAGE_DISCREPANCY_RATE`) | Finance Lead / Operations | Signed policy defining original-receipt cost vs pool average vs NRV write-down for returns/disputes. |
| `OD-08` | Write-off, expiry, damage & shrinkage accounting | **OPEN** | P3.9, P4.9, P4.12 | Finance Lead / Operations | Signed salvage, write-off, and supplier-claim receivable accounting policy. |
| `OD-09` | Historical restatement & period-close lock policy | **OPEN** | P3.9, P4.12 correction chains | Finance Lead | Signed lock-date and backdated replay vs variance booking policy. |
| `OD-10` | Valuation RBAC & financial-data confidentiality | **OPEN** | P3.9–P3.10, P4.2–P4.13 (`rolePermissionMatrixVerified: false`) | Security / Business Owner | Signed role-to-permission matrix governing unit cost, supplier prices, COGS, and margins (AI permanently denied posting). |

---

## 2. Production, Execution, Integration & Observation Blockers

| Original Blocker ID | Category | Status | Verified Direct Evidence | Owner | Measurable Closure Condition |
|---|---|---|---|---|---|
| `PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID` | Production / Reliability | **OPEN (BLOCKED)** | `server/db/schema/postgres/index.ts` and `sqlite/index.ts` are 9-line `export {};` skeletons. | Platform / Backend Engineering | Shared PostgreSQL schema, migrations, ACID transaction boundaries, and concurrency/crash-recovery tests passing in CI. |
| `PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY` | Production / Reliability | **OPEN (BLOCKED)** | All P4 idempotency checks are caller-supplied / in-memory only. | Backend Engineering | DB-backed unique idempotency ledger with atomic replay handling across restart and concurrent retries. |
| `P3_5_HIGH_01_UNRESOLVED` (`HIGH-01`) | Integration / Reliability | **OPEN (BLOCKED)** | `StockLedgerService.postIssue` uncoordinated with reservation authority (`P3.7.13`, `P3.10.12`). | Inventory / Platform Engineering | Atomic reservation-aware `postIssue` validated under concurrent issue/reservation adversarial tests. |
| `WAREHOUSE_POSTING_DISABLED` | Execution Gate | **OPEN (BLOCKED)** | `src/shared/grnAcceptanceValidators.ts:1093,1113,1116–1117` hardcode `isExecutable: false`, `warehousePostingEnabled: false`, `invokesStockLedgerService: false`. | Engineering Lead / Operations | Lifted only after PostgreSQL ACID, `HIGH-01`, `MW-GAP-10`, and end-to-end accept-and-post crash tests pass. |
| `MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION` | Security / Production | **OPEN (BLOCKED)** | Warehouse grants are caller-supplied allowlists only; no persisted DB grant authority. | Security / Backend Engineering | Server-enforced DB-backed warehouse grant lookup verified by negative cross-warehouse integration tests. |
| `P2_4_MIGRATION_RECONCILIATION_HOLD` | Integration / Governance | **OPEN** | Inherited Phase 1/2 schema reconciliation hold. | Architecture / Data Engineering | Reconciled migration plan & executed parity check against Phase 1/2 schema baseline. |
| `MASTER_INTEGRATION_I1_I14_HOLD` | Integration / Governance | **OPEN** | Inherited hold (`P3.10.12`). | Programme Lead / Architecture | Written sign-off closing all I1–I14 cross-domain integration items. |
| `rolePermissionMatrixVerified: false` | Security / Policy | **OPEN** | Confirmed `false` in all P4 modules; `0` occurrences of `true`. | Security / Business Owner | Approved `OD-10` RBAC matrix enforced server-side with automated negative authorization tests. |
| `OBS-P3713-01` | Integration (Low) | **OPEN** | Type-only import cycle `batchInventory.ts → inventory.ts → warehouse.ts → batchInventory.ts`. | Architecture | Extract shared ID types or verify cycle removal with zero TS/bundler warnings. |
| `OBS-P3713-02` | Test / CI (Medium) | **OPEN** | `package.json` `scripts.test` lists `23 / 109` discovered test files (omits all `12` P4 suites). | Engineering / CI | Expand `scripts.test` (or test glob runner) to execute all `109+` discovered suites in CI and pass cleanly. |
| `OBS-P3713-03` | Integration (Info) | **OPEN** | P3.7.12 engine not wired to HTTP route. | Backend Engineering | Decide explicitly to wire route or retire engine during API integration phase. |
| `SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO` | Integration / Production | **OPEN** | P4.3 explicitly sets `isSupplierMasterAuthority: false`. | Backend / Domain Engineering | Persisted Supplier Master service/schema backing canonical `SupplierId` lifecycle and uniqueness. |
| `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY` | Security / Reliability | **OPEN** | P4.11–P4.13 hardcode `duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY'` and `isGloballyAuthoritativeDuplicateCheck: false`. | Backend Engineering | DB-backed tenant-scoped unique invoice key constraint + cross-batch duplicate tests passing. |
| `NO_PERSISTED_AUDIT_SINK` | Audit / Production | **OPEN (BLOCKED)** | No append-only durable audit storage in repo. | Platform / Security Engineering | Append-only persisted audit log storing actor, tenant, warehouse, timestamp, and immutable payload hash. |
| `NO_INVOICE_PERSISTENCE_SCHEMA` | Production / Execution | **OPEN (BLOCKED)** | Empty DB schema skeletons. | Backend Engineering | Versioned invoice/3-way-match tables & migrations with append-only corrections. |
| `NO_COST_EVIDENCE_PERSISTENCE_SCHEMA` | Production / Execution | **OPEN (BLOCKED)** | Empty DB schema skeletons. | Backend Engineering | Versioned procurement cost-evidence tables & migrations linked to P3.9 snapshots. |
| `NO_AP_OR_GL` | Financial Execution | **OPEN (BLOCKED)** | Out of scope for pure contract stack. | Finance / Platform | Dedicated AP/GL subledger programme after `OD-01`–`OD-10` ratification. |
| `NO_TAX_DETERMINATION_ENGINE` | Financial Execution | **OPEN (BLOCKED)** | Out of scope for pure contract stack. | Tax / Backend Engineering | Ratified `OD-06` rules engine verified against jurisdiction test suite. |
| `NO_SUPPLIER_PAYMENT_AUTHORIZATION` | Financial Execution | **OPEN (BLOCKED)** | Out of scope for pure contract stack. | Finance / Security | Approved payment-authorization workflow with SoD and persistent audit controls. |

---

## 3. Accepted Limitations (Non-Blocking for Pure Contract Closure)

| ID | Original Severity | Disposition | Evidence & Closure / Review Trigger |
|---|---|---|---|
| `P414-F03` | Low | **`VALID — ACCEPTED LIMITATION`** | `src/shared/index.ts` omits P4.2–P4.13 re-exports (29 legacy exports ending at P3.8). Blind `export *` collides on `ReceivingDiscrepancyRecord` and `evaluateReplenishmentRecommendation`. Revisit only if API/UI integration requires curated/aliased barrel exports. |
| `P414-F04` | Low | **`VALID — ACCEPTED LIMITATION`** | 12 `serialize*Deterministically` and 10 `detect*HostileInput` helpers across P4 validators (+7 serializers in P3.10). Revisit during a dedicated shared-utilities refactoring milestone. |
| `NO_GIT_REPO` | Environment | **`NOT VERIFIED`** | Workspace has no `.git` metadata or hash manifest script; run cryptographic protected-path diff checks once in a Git-backed CI repository. |

---

## 4. Closed P4.14 Findings Reference (For History Preservation)

| ID | Original Severity | Final Disposition | Closure Report |
|---|---|---|---|
| `P414-F01` | Medium | **`REMEDIATED`** | `P4.14-R1-MEDIUM-FINDINGS-REMEDIATION-REPORT.md` |
| `P414-F02` | Medium | **`REMEDIATED`** | `P4.14-R1-MEDIUM-FINDINGS-REMEDIATION-REPORT.md` |
| `P414-F05` | Low | **`REMEDIATED`** | `P4.14-R3-F05-REMEDIATION-REPORT.md` |
