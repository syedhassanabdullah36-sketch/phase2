# DISTROVA P5 — System Design and Authority Map

**Date:** 2026-12-24  
**Version:** `p5.arch.v1` (design baseline — pure contract target, zero runtime implementation yet)

---

## 1. Layered System Architecture

```mermaid
flowchart TB
  subgraph UP["Existing Shared & P3 Authorities (READ / REUSE ONLY — NO DUPLICATION)"]
    SH["constants.ts | money.ts | quantity.ts | security.ts | events.ts"]
    CAT["catalogue.ts (ProductId, BrandId, CategoryId, PrincipalId, SupplierId)"]
    TAX["catalogueTaxonomy.ts (UnitId, PackagingId)"]
    INV["P3.3–P3.5 Inventory / Batch / FEFO / Reservation"]
    WH["P3.6–P3.7 WarehouseId & WarehouseAccessGrant (MW-GAP-10)"]
    P38["P3.8 Inventory & Planning Intelligence"]
    P39["P3.9 Cost Evidence / Landed Cost / Costing Policy (OD-01–OD-10)"]
    P310["P3.10 Unified Distributor Visibility (EN/UR RTL, Governance Guard)"]
  end

  subgraph P4["Closed P4 Pure Contracts (REFERENCE ONLY — NO DUPLICATION)"]
    P43["P4.3 supplierIdentityContracts (p4.3.v1) — procurement-facing profile"]
    P42["P4.2–P4.11 PO / ASN / GRN / Inspection / Acceptance / Invoice Match"]
    P412["P4.12 Cost Evidence Bridge → P3.9.2"]
    P413["P4.13 Procurement Management Intelligence (12 KPIs, 4-tier summaries)"]
  end

  subgraph P5["P5 Party & Relationship Domain (PURE CONTRACTS, p5.*.v1)"]
    PARTY["Party Core & Canonical PartyId / Legal vs Trading / External Refs"]
    BRANCH["Party Locations, Branches, Depots & Outlets"]
    REL["Independent SupplierRelationship & CustomerRelationship + Lifecycle"]
    CA["Scoped Contacts, Representatives & Addresses (PII-minimized)"]
    VER["Verification Evidence, Duplicate/Conflict Detection & Merge/Split Governance"]
    COMM["Commercial Profile & Term References (No policy invention)"]
    HIST["Immutable Version History & Effective-Dated Snapshots"]
    INTEL["Read-Only Supplier Performance Bridge & Customer Service Intelligence"]
    SYNC["Import / External Mapping / Offline Sync Envelope Contracts"]
    LOC["EN (LTR) / UR (RTL) Search, Normalization & Accessibility Contracts"]
  end

  subgraph FUT["Future Phases & Blocked Infrastructure (OUT OF SCOPE FOR P5)"]
    SALES["Sales Orders / Pricing / Schemes / Credit Execution"]
    DEL["Delivery / Routing / Field Execution / Van Load"]
    FIN["AP / AR / GL / Tax Engine / Payment Authorization"]
    DB["PostgreSQL ACID + SQLite Offline Buffer + Audit Sink + APIs/UI"]
  end

  SH --> P5
  CAT --> P5
  TAX --> P5
  WH --> P5
  P310 --> P5
  P43 -. "bridges canonical SupplierId" .-> REL
  P413 -. "read-only KPI evidence ref" .-> INTEL
  P42 -. "PO/GRN/Invoice refs" .-> REL
  P5 -. "contract references only" .-> SALES
  P5 -. "address/outlet refs" .-> DEL
  P5 -. "tax/term refs (unverified)" .-> FIN
  P5 -. "future persistence target" .-> DB
  P5 -. "never mutates" .- INV
  P5 -. "never mutates" .- P38
  P5 -. "never mutates" .- P39
```

---

## 2. Explicit Domain Authority Map

Every P5 concept has exactly **one** owning authority and explicit non-claims.

| Domain / Responsibility | Owning Authority | P5 Relationship | Explicit Forbidden Actions in P5 |
|---|---|---|---|
| Canonical `PartyId`, Legal Entity, Trading Name, Parent/Branch hierarchy | **P5 Party Core** (`src/shared/party*.ts`) | **OWNS** (contract level; persisted authority blocked on PostgreSQL) | Never duplicates `ProductId`, `WarehouseId`, or creates competing `SupplierId` |
| External Identifier Namespace Mappings (`ERP_VENDOR`, `LEGACY_CUSTOMER`, `PRINCIPAL_CODE`, etc.) | **P5 External Identity Mapping** | **OWNS** (contract level; local-only uniqueness until DB constraint exists) | Never treats external codes as canonical identity or trustworthy authority |
| `SupplierId` reference bridging & procurement-facing profile | **P4.3** (`src/shared/supplierIdentityContracts.ts`) + `catalogue.ts:22` | **BRIDGES** (`PartyId ↔ SupplierId` 1:1 / scoped mapping contract) | Never replaces `SupplierId` type or mutates P4.3 module; preserves `isSupplierMasterAuthority: false` until persisted |
| Supplier Relationship lifecycle & procurement eligibility | **P5 Supplier Relationship** (extending P4.3 lifecycle contract semantics) | **OWNS** relationship-level state & history | Never auto-selects/ranks suppliers or triggers POs |
| Customer Relationship lifecycle & service/order eligibility | **P5 Customer Relationship** (`CustomerId` / `OutletId`) | **OWNS** customer role identity, lifecycle & history | Never approves credit limits, pricing tiers, or live sales orders |
| Contacts, representatives & addresses | **P5 Contact & Address Contracts** | **OWNS** business-channel pointers & address structures | Never stores prohibited personal PII (`DISALLOWED_SUPPLIER_PII_FIELDS` extended) |
| Manual verification evidence & tax/legal declarations | **P5 Verification & Provenance** | **OWNS** internal manual review & evidence-state records | Never claims government/FBR/NTN/legal verification performed |
| Duplicate detection, conflict flags & merge/split governance | **P5 Identity Resolution Governance** | **OWNS** deterministic candidate detection & human-approved lineage | Never auto-merges or auto-splits; AI strictly `AdvisoryOnly` |
| Commercial profile & approved-term references | **P5 Commercial Profile Boundary** | **REFERENCES** P4.2 `CreditTermsEvidence` / P4.4 offers / future sales policies | Never computes prices, discounts, tax, FX, or credit exposure |
| Stock posting & ledger | **P3.3** `StockLedgerService` | **NONE** (out of boundary) | Never invokes posting or duplicates ledger logic |
| Batch & FEFO | **P3.4** `batchInventory.ts` | **NONE** | Never duplicates batch/expiry/FEFO rules |
| Reservations | **P3.5** `inventoryReservation.ts` | **NONE** | Never reserves stock or modifies `HIGH-01` |
| Warehouse identity & access | **P3.6** `warehouse.ts` & `MW-GAP-10` | **REUSES** `WarehouseId`, `WarehouseAccessGrant` | Never creates warehouse entities or bypasses allowlist |
| Inventory intelligence | **P3.8** intelligence modules | **NONE** | Never duplicates demand/stock/expiry intelligence |
| Inventory valuation & cost layers | **P3.9** `costEvidenceContracts.ts` / `costingPolicyArchitecture.ts` | **NONE** | Never calculates valuation, cost layers, or closes `OD-01`–`OD-10` |
| Cross-domain visibility & localization primitives | **P3.10** `unifiedDistributorVisibility.ts` | **REUSES** `VISIBILITY_LOCALE_DIRECTION`, `EvidenceCompletenessState`, `EvidenceFreshnessState` | Never redefines conflicting locale/completeness enums |
| PO / ASN / GRN / Inspection / Acceptance / Invoice Match / Cost Evidence | **P4.2–P4.12** | **REFERENCES** by ID only | Never duplicates procurement workflows or 3-way matching |
| Supplier performance KPIs | **P4.13** (`procurementIntelligenceValidators.ts`) | **BRIDGES** (read-only evidence pointers) | Never recomputes P4.13 KPI formulas with divergent logic |
| Customer relationship / service intelligence | **P5 Customer Intelligence** | **OWNS** (pure read-only advisory summaries) | Never fabricates live baselines, rankings, credit scores, or churn ML |
| Sales / Delivery / AP / AR / GL / Tax / Payments | **Future Phases** | **BOUNDARY ONLY** | Never implements live order/dispatch/invoice/payment engines |

---

## 3. Relationship Independence Rule

```mermaid
flowchart LR
  P["Party (partyId)\nLegal Entity: Acme Traders (Pvt.) Ltd.\nTax Evidence: Unverified NTN"]
  SR["SupplierRelationship (supRelId)\nBridges: SupplierId (catalogue.ts)\nLifecycle: SUSPENDED (quality issue)"]
  CR["CustomerRelationship (custRelId)\nCustomerId / OutletId\nLifecycle: ACTIVE (purchases other SKUs)"]
  BR1["Branch / Depot A (partyLocationId)\nRole: dispatch_depot"]
  BR2["Branch / Outlet B (partyLocationId)\nRole: retail_outlet"]

  P --> SR
  P --> CR
  P --> BR1
  P --> BR2
  SR -. "independent lifecycle,\nhistory & permissions" .- CR
  SR --> BR1
  CR --> BR2
```

- **Proof of Independence:** Suspending or blocking `SupplierRelationship` (`supRelId`) does **NOT** automatically suspend, block, or mutate `CustomerRelationship` (`custRelId`) on the same `Party` (and vice versa). Cross-role contagion requires an explicit human-approved Party-level restriction (`PARTY_HOLD`), never an implicit side effect.
- **Permission Separation:** Provisional permission namespaces distinguish `:party:*`, `:supplier:*` (reusing P4.3 `SUPPLIER_PROVISIONAL_PERMISSIONS`), and `:customer:*` so procurement officers cannot mutate customer relationships and sales staff cannot mutate supplier approval status.

---

## 4. `src/shared/domains.ts` & Export-Boundary Alignment

- **Bounded Domain Placement:** All P5 core party/relationship contracts live under `DomainId.CoreDistribution` (`core-distribution`), read-only customer/supplier intelligence under `DomainId.CommercialIntelligence` / `DomainId.OperationalIntelligence` (`AdvisoryOnly`), import/offline sync envelopes under `DomainId.DigitalOperations`, and audit/RBAC/reconciliation contracts under `DomainId.ControlReliability`.
- **Import / Export Convention (Honoring `P414-F03`):** P5 modules must be **deep-imported** (`src/shared/party*.ts`), **NOT** blindly added via `export *` to `src/shared/index.ts`, preventing collisions with existing legacy barrel exports (matching P3.9, P3.10, and P4.2–P4.13).

---

## 5. Bilingual English (`ltr`) / Urdu (`rtl`) & Search Normalization Design

Reuses `VisibilityLocale` (`'en' | 'ur'`) and `VISIBILITY_LOCALE_DIRECTION` from `src/shared/unifiedDistributorVisibility.ts`:

- **Display names & labels:** Every user-facing P5 entity stores optional bilingual fields (`legalName`, `tradingNameEn`, `tradingNameUr`, `cityEn`, `cityUr`) plus explicit `dir: 'ltr' | 'rtl'` on presentation metadata. Legal names are preserved verbatim in original script (never silently transliterated).
- **Deterministic search normalization (pure contract, zero `.localeCompare()`):**
  - Lowercase ASCII folding, trim/collapse whitespace, strip punctuation delimiters for fuzzy match keys.
  - Arabic/Urdu Unicode normalization rules (explicit lookup map for `ي/ی`, `ك/ک`, `ة/ہ`, diacritics/harakaat stripping, Arabic-Indic digit folding `۰-۹` → `0-9`) without locale-dependent runtime APIs.
  - Phone normalization contract: digits-only canonical E.164-like representation preserving explicit `countryCode` + `isRecycledOrSharedRisk: boolean` — never used as sole canonical identity!
  - Tax ID normalization: strip whitespace/hyphens for comparison key only, preserving raw caller-supplied string and `verificationState: 'UNVERIFIED_EVIDENCE'`.
- **Accessibility contract:** Keyboard/screen-reader label pairs, deterministic ASCII sort keys, explicit `ariaDir` / `lang` hints (`en` / `ur`), and zero reliance on color alone to distinguish `ACTIVE` vs `SUSPENDED` vs `BLOCKED` vs `UNVERIFIED`.
- **Search performance boundary:** Pure contract specifies token/index key shapes and bounded result caps (`MAX_PARTY_SEARCH_RESULTS = 100`); actual trigram/GIN/FTS5 indexing is deferred to PostgreSQL / SQLite infrastructure (`INFRASTRUCTURE_BLOCKED`).

*(End of P5 System Design & Authority Map.)*
