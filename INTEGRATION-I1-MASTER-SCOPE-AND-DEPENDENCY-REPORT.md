# DISTROVA — INTEGRATION PHASE
## I1: Master Integration Scope & Dependency Reconciliation Report

**Date:** 2026-12-20  
**Mode:** Strictly Read-Only (zero source, test, schema, configuration, migration, or baseline changes)  
**Deliverable:** `INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`  
**I2 Execution Readiness Recommendation:** **`BLOCKED — AWAITING AUTHORITATIVE I1–I14 / BPERF-01 ROADMAP`**

---

## 1. Executive Summary

This read-only reconciliation audited the current `/app/applet` workspace to recover the authoritative **Master Integration Phase `I1–I14` roadmap** and **`BPERF-01`** specification, assess verified cross-module integration status across all requested domains, preserve every open critical blocker, and establish I2 readiness.

**Primary Finding — Missing Authoritative Roadmap (`BLOCKED`):**
- **Neither `BPERF-01` nor any Integration Phase `I1–I14` master roadmap definition exists anywhere in `/app/applet`.**
- Searches across all Markdown reports (`*.md`), `docs/`, `src/`, `server/`, and `tests/` (excluding `node_modules`, `dist`, `.git`, and `bun.lock`) confirmed **zero occurrences** of `BPERF-01`, `I5`–`I14`, `I1–I14`, `Integration Phase`, `master integration`, `Khata`, or standalone `EGRS`/`PEQ` specification documents.
- In accordance with I1 governance rules, **no titles, objectives, scope boundaries, acceptance criteria, or dependency edges have been fabricated for `I2–I14`.**
- Existing **subsystem integration tracks** (`P3.4-I1–I4` and `P3.5-I1–I4`) are strictly scoped to their respective modules and are explicitly distinguished from the master Integration Phase `I1–I14`.

---

## 2. Roadmap Recovery Audit & Distinction from Subsystem Tracks

### 2.1 Recovery Status of Authoritative Reference Artifacts
| Authoritative Artifact | Search Scope Executed | Presence in `/app/applet` | Status |
| --- | --- | --- | --- |
| **`BPERF-01` roadmap & scope** | Full repo grep (`*.md`, `src/`, `server/`, `tests/`, `docs/`) | Absent (0 matches) | **`MISSING AUTHORITY`** |
| **Master Integration Phase `I1–I14` definitions** | Full repo grep (`\bI(10|11|12|13|14|[5-9])\b`, `Integration Phase`, `I1–I14`, `master.*integration`) | Absent (0 matches; only `I1` from current prompt) | **`MISSING AUTHORITY`** |
| **Standalone `EGRS` / `PEQ` contract & blocker registers** | Full repo grep (`\bEGRS\b`, `\bPEQ\b`) + root/`docs/` listing | No dedicated files; cited only as "untouched" references in `P3.5-I4:78`, `P3.6.3:78`, `P3.6.4:68`, `P3.6.7:127` | **`MISSING AUTHORITY`** |
| **25 original DISTROVA (`tradepilot-ai`) reference files** | `P2.4-COMPATIBILITY-RECONCILIATION-REPORT.md` + `server/db/`, `src/`, `package.json` | `0/25` files present (`P2.4` verdict: **`BLOCKED`**) | **`MISSING AUTHORITY`** |
| **No Git history available** | Prior reports (`P3.4-I4:32`) | `.git` not present in workspace; integrity tracked via report SHA-256 hashes | **`UNAVAILABLE`** |

### 2.2 Master Integration Phase (`I1–I14`) vs. Earlier Subsystem Integration Tracks
| Track | Scope | Existing Workspace Evidence | Final Track Verdict |
| --- | --- | --- | --- |
| **P3.4 Integration Track (`P3.4-I1`–`P3.4-I4`)** | Subsystem-only audit, reproduction, remediation (`M01`, `M02`), and verification for Batch/FEFO/Expiry | `P3.4-I1` through `P3.4-I4` reports | **`PASS WITH QUALIFICATIONS`** (`P3.4-I4`) |
| **P3.5 Integration Track (`P3.5-I1`–`P3.5-I4`)** | Subsystem-only inspection, defect reproduction, remediation (`HIGH-02`, `MEDIUM-01/02/03`), and verification for Reservations | `P3.5-I1` through `P3.5-I4` reports | **`PASS WITH QUALIFICATIONS`** *(production commitment `BLOCKED`)* |
| **P3.6 Acceptance (`P3.6.9`)** | Subsystem-only E2E verification of Multi-Warehouse registry, read-only projections & planning previews | `P3.6.9-MULTI-WAREHOUSE-FINAL-INTEGRATION-AND-ACCEPTANCE-REPORT.md` | **`CLOSED WITH QUALIFICATIONS`** / Production **`NOT READY`** |
| **Master Integration Phase (`I1–I14`)** | Cross-platform / cross-module DISTROVA integration roadmap | **Only `I1` (this prompt) exists in session; `I2–I14` absent from workspace** | **`BLOCKED`** *(awaiting owner specification)* |

*Note: `P3.4-I1–I4` and `P3.5-I1–I4` must **not** be renamed, merged, or repurposed as master Integration Phase `I1–I4`.*

---

## 3. Recovered `I1–I14` Roadmap & Dependency Matrix

Because `BPERF-01` and the original `I2–I14` specifications cannot be recovered from `/app/applet`, only **`I1`** has a verified original definition (from the current user request). All other rows (`I2–I14`) explicitly record missing authority rather than inventing scope.

| ID | Original Title | Objective & Boundaries | Modules / Interfaces | Existing Evidence | Required Integration Work | Dependencies & Blockers | Focused Acceptance / Regression Tests | Exit Criteria / Stop Conditions | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **I1** | Master Integration Scope & Dependency Reconciliation | Recover authoritative `I1–I14` roadmap, verify cross-module integration status, preserve blockers, define execution dependencies (read-only) | All listed workspace reports, `server/app.ts`, `server/modules/*`, `src/shared/*`, `package.json` | This report (`INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`) + `P2.4`, `P3.2.8`, `P3.3.6`, `P3.4-I4`, `P3.5-I4`, `P3.6.1–P3.6.9` | Complete report & request missing `BPERF-01` / `I2–I14` / `EGRS` / `PEQ` / `P2.4` authoritative documents from owner | None to perform read-only audit; **missing authority blocks I2** | Read-only grep, file inspection, report cross-checks (no edits, no DB/live ops) | Report created; zero source/test/config edits; stop before I2 | **`VERIFIED`** *(read-only deliverable; recovery result is `MISSING AUTHORITY` for `I2–I14`)* |
| **I2** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | **Owner clarification required** before scoping or starting | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | Do **not** start until approved definition is supplied | **`UNVERIFIED`** |
| **I3** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I4** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I5** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I6** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I7** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I8** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I9** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I10** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I11** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I12** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I13** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |
| **I14** | *UNRECOVERED — Missing Authority* | *Cannot be determined without `BPERF-01` / original I1–I14 roadmap* | *UNVERIFIED* | None in workspace | Owner clarification required | Requires original `BPERF-01` / `I1–I14` definition | *UNVERIFIED* | *UNVERIFIED* | **`UNVERIFIED`** |

---

## 4. Evidence-Based Cross-Module Integration Assessment

Statuses below reflect **verified end-to-end integration evidence** in `/app/applet` (unit/in-memory success alone is not classified as full production `VERIFIED`).

| Domain / Boundary | Status | Verified Implementation & Exact Evidence Paths | Key Tests / Reports | Remaining Integration Gaps |
| --- | --- | --- | --- | --- |
| **1. Product & Inventory Catalogue (`P3.1–P3.2`)** | **`PARTIALLY VERIFIED`** | `server/app.ts:114-173` mounts `createCatalogueRouter` + `createTaxonomyRouter` at `/api/catalogue`; `CatalogueView` (5 tabs); `defaultPackagingRepo.getProductBaseUnitId` wired into `StockLedgerService` (`server/app.ts:187-198`) as `packaging_anchor` | `P3.2.8-UI-INTEGRATION-REPORT.md`; `51/51` P3.1/P3.2 tests (per `P3.6.9`) | In-memory only; default `401` (no production auth); `ProductRecord` lacks `baseUnitId`; `ProductFormPanel` category dropdown decoupled; `GS1_128` syntactic only; `NO_BROWSER_BINARY` |
| **2. Purchasing & GRN** | **`NOT INTEGRATED`** | No purchasing, supplier, PO, or GRN modules/routes/contracts/UI exist in `server/`, `src/`, or `tests/`. `coreDistributionModule` (`server/modules/core-distribution/index.ts`) is a `501` boundary stub (`boundaryFactory.ts:24-37`). Only historical/future references exist (`0005_stage_c_purchase_costing_columns` in `P2.4:80`; GRN comments in `P3.3.1:21`, `P3.6.1:160`) | Directory audit + targeted grep | Entire domain absent in Phase 2 workspace; original `tradepilot-ai` schemas unrecovered (`P2.4` `BLOCKED`) |
| **3. Batch & FEFO (`P3.4`, `P3.4-I1–I4`)** | **`PARTIALLY VERIFIED`** | `createInventoryRouter` mounted at `/api/inventory` (`server/app.ts:216-225`); `batchProjectionService`, `fefoAllocation`, `expiryIntelligence`, `InventoryBatchesPanel` (`M01`, `M02` fixed in `P3.4-I4`) | `P3.4-I4`, `P3.4.8`; included in `144/144` P3.3–P3.5 tests (per `P3.6.9`) | No `POST /batches` route; quarantine/release/`availability-transfers` blocked (`501`); 6 unresolved P3.4.1 business policies; in-memory non-MVCC reads; no live auth; no browser QA |
| **4. Stock Ledger & Projections (`P3.3`)** | **`PARTIALLY VERIFIED`** | Sole posting authority `StockLedgerService` + `StockBalanceProjectionService` mounted at `/api/inventory` (`server/app.ts:176-225`); `InventoryView` (4 tabs post-P3.4.8) | `P3.3.6`, `P3.5-I4`, `P3.6.9`; included in `144/144` tests | **`HIGH-01`** open (`postIssue` deducts reserved stock); **Blocker A** (no PG ACID); **Blocker B** (no read-only `getIdempotencyRecord`); **`WAREHOUSE_POSTING_DISABLED`** guard active; non-atomic projection sync; inherited `:` header regex mismatch (`src/shared/catalogue.ts:213` vs `server/middleware/requestContext.ts:11`) |
| **5. Reservations & Commitments (`P3.5`, `P3.5-I1–I4`)** | **`BLOCKED`** *(in-memory core verified; API/UI/production blocked)* | Domain services exist under `server/modules/core-distribution/inventory/` (`reservationAllocation.ts`, `reservationRepository.ts`, `reservationLifecycleService.ts`, `reservationLedgerCoordinator.ts`, `reservationReliability.ts`); `P3.5-I4` verified `HIGH-02`, `MEDIUM-01/02/03` fixed | `P3.5.8`, `P3.5-I4` (`5/5` probes + `144/144` repo tests) | Zero mutating reservation API or UI routes; default coordinator returns `blocked_no_atomic_transaction`; **`HIGH-01`**, **Blocker A**, **Blocker B** open; no first-class `warehouseId` on `ReservationIdentity`/`ReservationAllocationIdentity`; `P4 = TTL_OFF`; no pre-`Active` status; `MEDIUM-01` caller-clock fallback & `MEDIUM-02` pre-I3 link qualifications; `LOW-01` (`partialReservationAllowed`) |
| **6. Multi-Warehouse Management (`P3.6.1–P3.6.9`)** | **`PARTIALLY VERIFIED`** *(read-only & planning only; mutating/prod `BLOCKED`)* | `createWarehouseRouter` mounted at `/api/warehouses` (`server/app.ts:241-256`, 7 endpoints); `src/services/warehouseClient.ts`; `src/components/warehouses/*` (`WarehousesView`, 3 tabs) | `P3.6.7`, `P3.6.8`, `P3.6.9` (`58/58` warehouse tests, `266/266` total incl. 3 probes) | **`WAREHOUSE_POSTING_DISABLED`**; **`MW-GAP-10`** (`resolveWarehouseAccess` defaults to `403`); `initialWarehouseStatus` unconfigured (`501`); 15 lifecycle/posting/transfer/van routes absent (`404`); `P3.6.9-OBS-01`/`OBS-02`; unresolved P3.6 policies; no live browser QA; no PG/RLS |
| **7. Sales, Orders & Delivery** | **`NOT INTEGRATED`** | Zero sales, order, dispatch, delivery, or van-inventory modules/routes/contracts/UI exist. Domain routers for `core-distribution`, `commercial-intelligence`, `operational-intelligence`, `digital-operations` are `501` boundary stubs (`server/modules/*/index.ts`) | Directory audit + `server/modules/boundaryFactory.ts` | Entire domain absent in Phase 2 workspace; depends on `P2.4` reconciliation and approved `HIGH-01` / warehouse / reservation posting architecture |
| **8. Returns & Financial / Khata Workflows** | **`NOT INTEGRATED`** | Zero sales/purchase returns, credit notes, invoicing, payments, AR/AP, or Khata modules/routes/contracts/UI exist. Only foundational precision math exists (`src/shared/money.ts`, BigInt paisa) | Directory audit + targeted grep (`Khata`: 0 matches) | Entire domain absent in Phase 2 workspace; requires original `tradepilot-ai` financial/Khata contracts & schema reconciliation |
| **9. Authentication, Tenant Isolation & RBAC** | **`BLOCKED`** | `evaluateGovernanceGuard` (`src/shared/security.ts`) + fail-closed DI resolvers (`resolvePrincipal` → `401`, `resolveWarehouseAccess` → `403 WAREHOUSE_ACCESS_UNAVAILABLE`, `TENANT_MISMATCH` → `403`) verified across isolated test harnesses | `tests/warehouseApi.test.ts`, `P3.6.7`, `P3.6.9`, `P2.4` | No production auth middleware (JWT/scrypt/Firebase/session), no `token_version`/`revoked_auth_tokens`, no rate limiting, no PG RLS (`0009–0011`), no durable warehouse-RBAC grant store (`MW-GAP-10`) |
| **10. APIs, Frontend & Persistence** | **`PARTIALLY VERIFIED`** *(APIs/UI in dev/test; Persistence `BLOCKED`)* | Express app (`server/app.ts`) mounts `/api/health`, `/api/v1/foundation`, `/api/catalogue`, `/api/inventory`, `/api/warehouses`, plus 5 `501` domain boundary stubs; React 19 SPA (`src/App.tsx`); Node 22 ESM bundle (`dist/server.js`) | `npm run build`, `tsc --noEmit`, `tests/startup.test.ts`, `P3.6.9` (`263/263` repo tests + `3/3` probes) | **Persistence `BLOCKED`:** zero SQL/ORM deps in `package.json` (`pg`, `postgres`, `drizzle-orm`, `drizzle-kit`, `prisma` absent); `server/db/` skeletons only; unreconciled dual migration tracks (`P2.4`: `0000–0003` vs `0001–0011`, missing `0009–0011` RLS); **CI script gap:** `package.json` `scripts.test` lists only 23 of the 38 test files in `tests/` (omits 7 P3.5, 7 P3.6, and `startup.test.ts`); no live browser QA |

---

## 5. Preserved Critical Blocker Register (Zero Closures / Zero Bypasses)

All previously identified blockers and qualifications remain **strictly `OPEN` / `BLOCKED`**:

| Blocker ID | Description | Source Evidence | Status | Downstream Impact |
| --- | --- | --- | --- | --- |
| **`HIGH-01`** | Uncoordinated direct `StockLedgerService.postIssue` can deduct stock held by active reservations (reproduced: `balanceAfter: '4000'` < `activeReservedQty: '6000'`) | `P3.5-I4 §2`, `P3.6.9 Probe 3`, `service.ts` | **`OPEN`** | Blocks reservation-safe stock issue, live order fulfillment, and production multi-warehouse issue posting |
| **Production Blocker A** | No shared PostgreSQL ACID transaction support spanning ledger, warehouse, reservation, and projection stores; zero SQL/ORM dependencies in `package.json` | `P3.5-I4 §3`, `P3.6.9 §E`, `package.json` | **`OPEN` / `BLOCKED`** | Blocks durable atomic stock posting, reservation commitment, inter-warehouse transfers, and safe deactivation |
| **Production Blocker B** | Authoritative read-only `StockLedgerRepository.getIdempotencyRecord` missing outside `LedgerTransactionSession` (`runInTransaction`) | `P3.5-I4 §3`, `P3.6.9 Probe 3`, `repository.ts:133` | **`OPEN` / `BLOCKED`** | Blocks authoritative read-only recovery verification for unknown ledger outcomes |
| **`WAREHOUSE_POSTING_DISABLED`** | Active guard inside P3.3 `StockLedgerService` rejecting warehouse-attributed stock posting and reversal | `P3.6.4`, `P3.6.7`, `P3.6.9 Probe 3` | **`ACTIVE / BLOCKED`** | Keeps all warehouse-attributed inventory mutation disabled |
| **`MW-GAP-10`** | `AuthPrincipal` lacks per-warehouse access grants and no durable warehouse-RBAC store exists (`resolveWarehouseAccess` defaults to `403`) | `P3.6.1:83`, `P3.6.7 §4`, `P3.6.9 §C` | **`OPEN` / `BLOCKED`** | Blocks production warehouse authorization & multi-warehouse API exposure |
| **`P2.4` Reference & Migration Gap** | `0/25` original `tradepilot-ai` files present; dual migration tracks unreconciled (`0000–0003` vs `0001–0011`, Stage 6 RLS `0009–0011` absent from Drizzle journal) | `P2.4 §1, §4, §5` | **`BLOCKED`** | Blocks DB consolidation, auth/JWT/RLS wiring, offline sync parity, and purchasing/sales/Khata integration |
| **Unresolved P3.6 Policies** | Code normalization/uniqueness; initial lifecycle status (`501`); deactivation/reactivation rules; default warehouse & legacy stock/reservation migration mapping; automatic warehouse selection; cross-warehouse reservation splitting; DB `NULL` uniqueness semantics (`>=15` vs partial indexes); expiry boundary alignment (`on_or_after` vs `after`); inter-warehouse transfers & van inventory | `P3.6.1 §9`, `P3.6.9 §E` | **`OPEN`** | Blocks warehouse lifecycle mutations, transfers, automatic selection, and legacy migration |
| **Unresolved P3.4.1 & P3.5 Policies** | 6 P3.4.1 expiry/quarantine/batch policies (`P3.4.8 §9`); `P4 = TTL_OFF`, missing pre-`Active` status, `MEDIUM-01` caller clock fallback, `MEDIUM-02` legacy links without `authorizedActorId`, `LOW-01` `partialReservationAllowed` | `P3.4.8 §9`, `P3.5-I4 §6` | **`OPEN`** | Blocks quarantine/release, auto-expiry, and policy-defaulted reservation workflows |
| **EGRS / PEQ Qualifications** | Preserved untouched per prior reports; **authoritative EGRS/PEQ specifications themselves are absent from `/app/applet`** | `P3.5-I4:78`, `P3.6.3:78`, `P3.6.4:68`, `P3.6.7:127` | **`UNVERIFIED` / PRESERVED** | Blocks asserting EGRS/PEQ compliance beyond non-modification |
| **Live Browser QA & CI Script Gaps** | No Chromium/Playwright/jsdom binary in environment (`NO_BROWSER_BINARY`); `package.json` `scripts.test` omits 15 of 38 test files (P3.5, P3.6, `startup.test.ts`); inherited `:` header regex mismatch (`catalogue.ts:213` vs `requestContext.ts:11`) | `P3.3.6 §2, §6`, `P3.4.8 §4`, `P3.6.9 §D`, `package.json:13` | **`OPEN`** | Qualifications remain on UI/E2E acceptance and default `npm test` coverage |

---

## 6. Evidence-Based Architectural Dependency Graph (Observed Codebase Reality)

*(This graph reflects **observed architectural prerequisites** from existing reports and source code — it is **NOT** a substitute for the missing original `I1–I14` ordering.)*

```text
[Missing Authority Inputs Required First]
  ├── BPERF-01 & Original I1–I14 Roadmap Specification
  ├── Standalone EGRS / PEQ Contracts & Blocker Register
  └── 25 Missing tradepilot-ai Files (P2.4)
          │
          ▼
[Foundation Prerequisites — Production-Blocked Today]
  ├── Single Authoritative DB Schema & Migration Track (0000–0003 + 0009–0011 RLS)
  ├── Production Auth, JWT Revocation, Rate Limiting & Durable RBAC (MW-GAP-10)
  ├── Production Blocker A (Shared PostgreSQL ACID Tx + SELECT ... FOR UPDATE + Outbox)
  └── Production Blocker B (Read-Only StockLedgerRepository.getIdempotencyRecord)
          │
          ▼
[Inventory & Warehouse Mutation Unblock Gates]
  ├── Owner Policy Decisions (P3.4.1 [6], P3.5, P3.6 [lifecycle, legacy mapping, splitting, expiry])
  ├── HIGH-01 Remediation (Reservation-Aware postIssue under Shared ACID Tx)
  └── WAREHOUSE_POSTING_DISABLED Removal Gate + Warehouse Reservation Identity
          │
          ▼
[Currently Absent Business Domains (NOT INTEGRATED)]
  ├── Purchasing & GRN ──► Stock Ledger (Receipts + Batch Legs + Warehouse Attribution)
  ├── Sales, Orders & Delivery ──► Availability / Reservations / FEFO / Stock Issues
  └── Returns & Financial / Khata ──► Reversals / Adjustments / Money (BigInt paisa) Ledgers
          │
          ▼
[End-to-End Verification & Operational Readiness]
  ├── Durable PostgreSQL Concurrency, Crash Recovery & RLS Verification
  ├── Live Browser E2E QA (Playwright/Chromium) + Full CI `scripts.test` Inclusion
  └── Formal EGRS / PEQ Acceptance & Production Cutover Sign-Off
```

---

## 7. Workstreams Safe to Proceed vs. Requiring Prior Authority / Remediation

| Category | Scope | Why |
| --- | --- | --- |
| **Safe to Proceed Immediately (Read-Only / Low-Risk Governance)** | Supplying missing `BPERF-01`, `I1–I14`, `EGRS/PEQ`, and `P2.4` files; approving unresolved P3.4.1 / P3.5 / P3.6 policies; adding missing test files to `package.json` `scripts.test` (in a separately authorized PR) | Zero risk of fabricating roadmap or bypassing production safety gates |
| **Requires Missing Roadmap Authority First** | **Master Integration Phase `I2–I14`** execution, scoping, and sequencing | Original definitions are absent from `/app/applet`; cannot invent them |
| **Requires Architectural Remediation & Policy Approval** | Removing `WAREHOUSE_POSTING_DISABLED`, fixing `HIGH-01`, implementing Blockers A & B, resolving `MW-GAP-10`, wiring live auth/RLS, reconciling `P2.4` migrations, and implementing Purchasing/GRN, Sales/Orders/Delivery, Returns, or Khata | All blocked on missing reference contracts, DB/ORM stack, ACID transactions, auth/RBAC, and owner policies |

---

## 8. Evidence Gaps & Unresolved Decisions Requiring Owner Input

To unblock `I2` cleanly without fabrication, please provide or confirm:
1. **The authoritative `BPERF-01` document and original Master Integration Phase `I1–I14` specification** (exact titles, objectives, scope boundaries, ordering, dependencies, and acceptance criteria).
2. **Standalone `EGRS` / `PEQ` contract and blocker-register documents** (if they govern `I1–I14` exit criteria).
3. **The 25 exported `tradepilot-ai` reference files** required to unblock `P2.4` (DB schema, migrations `0000–0003` vs `0001–0011`, auth/RBAC, offline sync, API router, and `money-quantity.ts`).
4. **Target database & auth environment** (PostgreSQL version `>=15` vs `<15`, single authoritative migration runner, production auth/JWT/Firebase provider, durable warehouse-RBAC store).
5. **Owner policy decisions** for `HIGH-01` (unconditional deny vs explicit human override), P3.6 lifecycle/migration/splitting/expiry alignment, P3.4.1's 6 unresolved policies, and P3.5 `TTL` / pre-`Active` lifecycle rules.

---

## 9. Recommended Execution Readiness for `I2`

**Recommendation: `BLOCKED — DO NOT START I2`**

- **Why:** `I2`'s exact original title, objective, scope, dependencies, and acceptance criteria do not exist in `/app/applet`. Proceeding without them would require inventing roadmap requirements, violating I1 governance rules.
- **Unblock Condition:** Once the owner supplies the authoritative `BPERF-01` / `I1–I14` specification (and clarifies whether `I2` is read-only/contract-level or requires `P2.4` / DB / auth prerequisites), re-run a targeted dependency check and explicitly authorize `I2`.

---

## 10. Governance Compliance Confirmation
- **Source / test / schema / config / migration files modified:** **`0`** (strictly read-only session)
- **New report artifact created:** **`1`** (`INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`)
- **Production DB / live inventory operations executed:** **`0`**
- **Baseline refreshed:** **No**
- **Blockers silently closed or bypassed:** **`0`**
- **Fabricated `I2–I14` titles, requirements, or `PASS` results:** **`0`**
- **Stop condition met:** I1 is complete. **`I2` has NOT been started.**
