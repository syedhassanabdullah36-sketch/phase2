# DISTROVA — Module Ownership & Responsibility Contracts

- **Task Reference:** `F1.04` — Module Ownership & Responsibility Contracts
- **Predecessors:** `F1.01`–`F1.03` (`ACCEPTED — PASS`)
- **Executable Registry:** `docs/module-ownership-registry.json` (`f1.04.v1`)
- **Validator Command:** `npm run verify:ownership` (`node scripts/verify-ownership.mjs`, also executed automatically by `npm run verify:architecture` when the registry exists)

> **Honesty Boundary:** Every module record uses `ownerHandle: "PENDING_OWNER_ASSIGNMENT"` because zero named individuals or verified GitHub handles are assigned in this `NO_GIT_REPO` snapshot (`OD-IR-10`). The **20 business domains (`WP1-OD-03`)** do **not** map one-to-one to current code modules; ownership below strictly reflects actual files verified on disk.

---

## 1. Existing Module Coverage Summary (`23` Records — `100%` of `src/` & `server/`)

| Module ID | Paths | Status | Authoritative Data Keys | Owner Handle |
| --- | --- | --- | --- | :---: |
| `mod.core-distribution.boundary` | `server/modules/core-distribution/index.ts` | `BOUNDARY_STUB_501` | — | Pending |
| `mod.commercial-intelligence.boundary` | `server/modules/commercial-intelligence/index.ts` | `BOUNDARY_STUB_501` | — | Pending |
| `mod.operational-intelligence.boundary` | `server/modules/operational-intelligence/index.ts` | `BOUNDARY_STUB_501` | — | Pending |
| `mod.digital-operations.boundary` | `server/modules/digital-operations/index.ts` | `BOUNDARY_STUB_501` | — | Pending |
| `mod.control-reliability.boundary` | `server/modules/control-reliability/index.ts` | `BOUNDARY_STUB_501` | — | Pending |
| `mod.core-distribution.catalogue` | `server/modules/core-distribution/catalogue` | `IMPLEMENTED_IN_MEMORY` | `product_catalogue`, `taxonomy_categories_units_packaging_barcodes` | Pending |
| `mod.core-distribution.inventory` | `server/modules/core-distribution/inventory` | `IMPLEMENTED_IN_MEMORY` | `stock_ledger_posting_and_reversal`, `batch_identity_and_physical_fefo`, `reservation_lifecycle_and_allocation`, `warehouse_identity_and_availability`, `distribution_transfer_and_custody` | Pending |
| `mod.operational-intelligence.inventory-intelligence` | `server/modules/operational-intelligence/intelligenceSecurityRouter.ts` | `READ_ONLY_ROUTER` | — (read-only non-posting) | Pending |
| `mod.operational-intelligence.cost-intelligence` | `server/modules/operational-intelligence/costIntelligenceSecurityRouter.ts` | `READ_ONLY_ROUTER` | — (read-only non-posting) | Pending |
| `mod.server.sales` | `server/sales` | `READ_ONLY_ROUTER_AND_PURE_WORKFLOWS` | `sales_order_workflow_state` (contract-only) | Pending |
| `mod.server.warehouse` | `server/warehouse` | `PURE_GOVERNANCE_MODULES` | — (delegates to stock ledger) | Pending |
| `mod.server.health` | `server/routes` | `INFRASTRUCTURE_ACTIVE` | — | Pending |
| `mod.server.entry` | `server.ts`, `server/app.ts` | `INFRASTRUCTURE_ACTIVE` | — | Pending |
| `mod.server.config` | `server/config` | `INFRASTRUCTURE_ACTIVE` | — | Pending |
| `mod.server.middleware` | `server/middleware` | `INFRASTRUCTURE_ACTIVE` | — | Pending |
| `mod.server.events` | `server/events` | `IMPLEMENTED_IN_MEMORY` | — | Pending |
| `mod.server.db` | `server/db` | `INFRASTRUCTURE_SKELETON` | — (`realPostgresVerified = false`) | Pending |
| `mod.server.modules-root` | `server/modules/index.ts`, `server/modules/boundaryFactory.ts` | `INFRASTRUCTURE_ACTIVE` | — | Pending |
| `mod.client.services` | `src/services` | `UI_CLIENT` | — | Pending |
| `mod.client.components` | `src/components` | `UI_LAYER` | — | Pending |
| `mod.client.app` | `src/App.tsx`, `src/main.tsx`, `src/index.css` | `UI_ENTRY` | — | Pending |
| `mod.shared.core-foundation` | `src/shared/{index,constants,domains,api,events,money,quantity,security*}.ts` | `ISOMORPHIC_CORE_LOCKED` | `canonical_5_domain_manifest`, `money_and_quantity_precision_rules` | Pending |
| `mod.shared.p3-p11-contracts` | `src/shared` (non-core-foundation modules, deep-import only) | `PURE_CONTRACT_ONLY` | `cross_domain_integration_contract_envelope`, `p8_delivery_lock_5_75` | Pending |

---

## 2. Evidenced API Provider / Consumer Relationships (`server/app.ts`)

| Mount Path | Provider Module | Verified Consumer | Status |
| --- | --- | --- | --- |
| `/api/health` | `mod.server.health` | Platform / smoke checks | `PLATFORM_HEALTH_ENDPOINT` |
| `/api/catalogue` | `mod.core-distribution.catalogue` | `src/services/{catalogueClient,taxonomyClient}.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/inventory` | `mod.core-distribution.inventory` | `src/services/inventoryClient.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/warehouses` | `mod.core-distribution.inventory` | `src/services/warehouseClient.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/distribution` | `mod.core-distribution.inventory` | `src/services/distributionClient.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/intelligence` | `mod.operational-intelligence.inventory-intelligence` | `src/services/intelligenceClient.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/cost-intelligence` | `mod.operational-intelligence.cost-intelligence` | `src/services/costIntelligenceClient.ts` | `CONSUMED_BY_CLIENT_SERVICES` |
| `/api/sales-command-centre` | `mod.server.sales` | `src/components/sales-command-centre/SalesCommandCentreView.tsx` | `CONSUMED_DIRECTLY_BY_COMPONENT` |

*(The 5 `/api/v1/<domain>` routes mounted from `DOMAIN_MODULES` return `501` boundary stubs.)*

---

## 3. Unresolved Ownership Gaps (`UO-01` – `UO-08`)

- **`UO-01` (`OD-IR-10`):** Named human owners & GitHub `CODEOWNERS` handles are unassigned (`PENDING_OWNER_ASSIGNMENT`).
- **`UO-02` (`WP1-OD-03`):** Standalone 20-business-domain catalog is absent; no invented 1:1 mapping applied.
- **`UO-03` (`WP1-OD-04`):** Standalone 7-shared-engine catalog is absent.
- **`UO-04` (`P11.02`):** P10's `P11` workforce placeholder naming collision vs. P11 Commercial Intelligence remains unresolved inside P10 (disambiguated in P11 only).
- **`UO-05` (`F1.03`):** `server/sales` and `server/warehouse` sit outside `server/modules/<domain>`.
- **`UO-06` (`OBS-P3713-03`):** `distributionReconciliationRecoveryKpi.ts` is unmounted.
- **`UO-07` (`OD-IR-04`):** `0/25` `tradepilot-ai` files present; `realPostgresVerified = false`.
- **`UO-08` (`OD-IR-03`, `OD-IR-06`, `P6-OD-09`, `MW-GAP-10`):** Production RBAC, IdP, and DB role ownership remain unratified.

All `F1.03` baseline debt (`BE-01`–`BE-04`) and pre-existing type-only integration exceptions (`AE-01`–`AE-08`) are preserved unchanged and cross-validated against `docs/architecture-boundary-policy.json`.
