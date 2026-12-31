# DISTROVA — Architecture Boundaries & Dependency Enforcement Policy

- **Task Reference:** `F1.03` — Architecture Boundary & Dependency Enforcement
- **Predecessors:** `F1.01` (`ACCEPTED — PASS`), `F1.02` (`ACCEPTED — PASS — Local Governance Layer`)
- **Executable Policy Manifest:** `docs/architecture-boundary-policy.json` (`f1.03.v1`)
- **Validator Command:** `npm run verify:architecture` (`node scripts/verify-architecture.mjs`)

This policy enforces the **existing** DISTROVA single-package modular-monolith architecture verified directly from source code (`src/`, `server/`, `server.ts`, `src/shared/domains.ts`, `src/shared/domainDependencyGraph.ts`). It does **not** invent new domains, rewrite application imports, or silently suppress pre-existing violations.

---

## 1. Verified Layer & Bounded-Domain Map

| Layer / Boundary | Actual Repository Paths | Permitted Outbound Dependencies |
| --- | --- | --- |
| **Shared Contracts (`src/shared`)** | `src/shared/*.ts` | Only other `src/shared/*.ts` modules (zero Node built-ins, zero server/UI imports). Legacy `src/shared/index.ts` remains frozen at 29 exports (`P5`–`P11` deep-import only). |
| **UI Components (`src/components`)** | `src/components/**/*.{ts,tsx}` | `src/shared/*`, `src/services/*`, other `src/components/*`, browser/React packages. |
| **API Clients (`src/services`)** | `src/services/*.ts` | `src/shared/*`, other `src/services/*`, browser APIs. |
| **SPA Entry (`src/app`)** | `src/App.tsx`, `src/main.tsx` | `src/components/*`, `src/services/*`, `src/shared/*`, CSS entry. |
| **Server Entry (`server/entry`)** | `server.ts`, `server/app.ts` | `server/config/*`, `server/middleware/*`, `server/events/*`, `server/routes/*`, `server/modules/*`, `server/sales/*`, `server/warehouse/*`, `src/shared/*`. |
| **Server Infrastructure** | `server/config/*`, `server/middleware/*`, `server/events/*`, `server/routes/*` | `src/shared/*`, server config/middleware (no client imports). |
| **Database Layer (`server/db`)** | `server/db/*.ts` | `src/shared/*`, other `server/db/*` (no runtime imports of `server/modules/*`; `AE-05` type-only registered). |
| **Bounded Domain Modules (`server/modules/<domain>`)** | `core-distribution`, `commercial-intelligence`, `operational-intelligence`, `digital-operations`, `control-reliability` | `src/shared/*`, `server/middleware/*`, `server/events/*`, `server/modules/boundaryFactory.ts`, own domain files. **Zero** cross-domain runtime imports; type-only resolver reuse requires explicit registration (`AE-01..04`). |
| **Sales & Warehouse Layers** | `server/sales/*`, `server/warehouse/*` | `src/shared/*`, `server/db/*`, `server/middleware/*`, own layer files. **Zero** runtime imports of `server/modules/*`; type-only reuse requires explicit registration (`AE-06..08`). |

*(Note: P3.10.3's pure contract-level graph validator in `src/shared/domainDependencyGraph.ts` remains preserved untouched; F1.03 complements it with static filesystem enforcement across all TypeScript/TSX modules.)*

---

## 2. Enforced Rules (`AB-01` – `AB-13`)

| Rule ID | Enforcement | Requirement |
| --- | :---: | --- |
| `AB-01` | Fail on new | `src/shared` must not import `server/*`, `src/components/*`, `src/services/*`, or `src/app` (runtime or type-only). |
| `AB-02` | Fail on new | Client layers (`src/components`, `src/services`, `src/app`) must not import `server/*` (runtime or type-only). |
| `AB-03` | Fail always | `server/*` must not import client layers (`src/components`, `src/services`, `src/app`). |
| `AB-04` | Fail always | `src/*` must not import Node.js built-in modules (`node:*`, `fs`, `path`, `crypto`, `child_process`, etc.). |
| `AB-05` | Fail always | `src/services` must not reverse-import `src/components` or `src/app`. |
| `AB-06` | Fail always | `server/modules/<domainA>/*` must not runtime-import `server/modules/<domainB>/*`. |
| `AB-07` | Fail on unregistered | Cross-domain type-only imports between `server/modules/*` must be registered in `approvedExceptions`. |
| `AB-08` | Fail always | `src/shared/index.ts` must preserve exact 29 legacy exports (preventing accidental barrel pollution). |
| `AB-09` | Fail always | Zero runtime circular dependencies across `src/` and `server/`. |
| `AB-10` | Fail on new | Zero new type-only circular dependencies across `src/` and `server/` (only `OBS-P3713-01` baseline debt tracked). |
| `AB-11` | Fail always | No `require(...)` or unapproved runtime dynamic `import('...')` bypasses in `src/` or `server/` (type-position `import('...').Type` allowed). |
| `AB-12` | Fail always | No unresolved internal relative or `@/` imports in `src/` or `server/` (CSS side-effect imports excluded). |
| `AB-13` | Fail on unregistered | `server/db`, `server/sales`, and `server/warehouse` must not runtime-import `server/modules/*`; type-only reuse must be registered in `approvedExceptions`. |

---

## 3. Pre-Existing Baseline Debt (Reported Honestly — NOT Suppressed Silently)

Every run of `npm run verify:architecture` explicitly prints all **4** pre-existing baseline violations (`status: OPEN_BASELINE_DEBT` / `OPEN_UNRESOLVED_NON_RUNTIME`). None were modified by F1.03, and **any new violation fails closed (`exit 1`)**:

1. **`BE-01` (`AB-01`, type-only):** `src/shared/warehouseLocationVisibilityContracts.ts:22` → `server/modules/core-distribution/inventory/warehouseProjection.ts` (`ProjectedWarehousePositionRecord`). *Remediation:* Extract DTO type into `src/shared/`.
2. **`BE-02` (`AB-02`, type-only):** `src/components/sales-command-centre/SalesCommandCentreView.tsx:17` → `server/sales/salesCommandCentre.ts`. *Remediation:* Move read-model types into `src/shared/`.
3. **`BE-03` (`AB-02`, type-only):** `src/components/sales-command-centre/SalesCommandCentreView.tsx:18` → `server/sales/salesCommandCentreRouter.ts`. *Remediation:* Move payload DTO type into `src/shared/`.
4. **`BE-04` (`AB-10`, type-only, `OBS-P3713-01`):** `src/shared/batchInventory.ts` ↔ `src/shared/inventory.ts` ↔ `src/shared/warehouse.ts` (`inventory.ts:50` uses `import type`; erased at runtime).

---

## 4. Registered Pre-Existing Type-Only Integration Exceptions (`AE-01` – `AE-08`)

All 8 exceptions are **type-only** (`import type`, zero runtime coupling) and carry owner role `PENDING_OWNER_ASSIGNMENT` (no fabricated people or approvals):

- **`AE-01`–`AE-04` (`AB-07`):** `server/modules/operational-intelligence/{costIntelligenceSecurityRouter,intelligenceSecurityRouter}.ts` reuse `PrincipalResolver` and `WarehouseAccessResolver` types from `server/modules/core-distribution/{catalogue/router,inventory/warehouseRouter}.ts`.
- **`AE-05` (`AB-13`):** `server/db/unitOfWork.ts:18` reuses `LedgerLockKey` type from `server/modules/core-distribution/inventory/repository.ts`.
- **`AE-06` (`AB-13`):** `server/sales/salesCommandCentreRouter.ts:30` reuses `PrincipalResolver` type from `server/modules/core-distribution/catalogue/router.ts`.
- **`AE-07` (`AB-13`):** `server/warehouse/locationInventoryVisibility.ts:19` reuses `ProjectedWarehousePositionRecord` type from `server/modules/core-distribution/inventory/warehouseProjection.ts`.
- **`AE-08` (`AB-13`):** `server/warehouse/reliabilityFoundation.ts:70` reuses `LedgerLockKey` type from `server/modules/core-distribution/inventory/repository.ts`.

---

## 5. CI Readiness Note

`npm run verify:architecture` runs locally with zero external dependencies and is ready to be added to `.github/workflows/governance-check.yml` once `OD-IR-10` connects Git hosting (F1.02's workflow file was kept unmodified by F1.03).
