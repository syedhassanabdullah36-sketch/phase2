# P11 — Commercial Intelligence Architecture Specification (V1.1 Baseline)

**Document Status:** `REPOSITORY_BASELINE_SPEC — EXTERNAL_V1_1_SOURCE_INCOMPLETE`  
**Host Domain:** `DomainId.CommercialIntelligence` (`'commercial-intelligence'`)  
**Canonical Namespace:** `p11.commercial_intelligence`  
**Disambiguated Domain Key:** `P11_COMMERCIAL_INTELLIGENCE`  
**Implemented Pure Contract Packages:** `P11.01` (`p11.01.v1`), `P11.02` (`p11.02.v1`)

> **Honesty & Source-of-Truth Notice:**  
> Inspection of the DISTROVA Phase 2 repository confirmed that **no standalone approved "P11 Commercial Intelligence V1.1" document** containing the canonical titles of all 26 bounded components or packages `P11.03–P11.30` exists in this repository snapshot.  
> Accordingly, this specification documents **every verified boundary, ownership rule, layer structure, naming resolution, and package (`P11.01`, `P11.02`)**, and explicitly marks unprovided component and package titles as `PENDING_APPROVED_V1_1_SOURCE` rather than inventing unapproved names.

---

## 1. Mission & Ownership Boundaries

From the verified repository manifest (`src/shared/domains.ts:61–79`, `src/shared/constants.ts:32`, and `server/modules/commercial-intelligence/index.ts`):

- **Mission:** Provide a read-only analytical intelligence boundary covering pricing recommendations, margin signals, assortment analysis, and demand planning outputs consumed from authoritative upstream operational domains.
- **Host Domain ID:** `DomainId.CommercialIntelligence` (`'commercial-intelligence'`).
- **Route Prefix (boundary stub only):** `/api/v1/commercial-intelligence` (`server/modules/commercial-intelligence/index.ts` remains a 7-line `501` boundary stub).
- **Event Namespace:** `commercial.intelligence`.
- **RBAC Prefix:** `commercial-intelligence:`.
- **Offline Sync Posture:** `'read_cache_only'`.
- **AI Authority Posture:**
  - Domain manifest (`src/shared/domains.ts`): `AiAuthorityLevel.AdvisoryOnly` (advisory only, `canMutateLedger: false`, `canBypassApproval: false`, `requiresHumanConfirmation: true`).
  - Pure contract layers `p11.01.v1` and `p11.02.v1`: `AiAuthorityLevel.None` (zero recommendation or AI logic implemented).
- **Core Boundary Rules:**
  1. Consumes read-only analytical facts and immutable event references from authoritative operational systems.
  2. Never mutates operational ledgers, orders, inventory, deliveries, van-sales settlements, or territory/beat plans.
  3. Never duplicates P5–P10 canonical entity ownership or invents missing operational capabilities.
  4. Never modifies P10 or claims ownership of P10's unresolved workforce/employee identity placeholder.

---

## 2. P11 / P10 Naming Collision Resolution

Repository inspection identified an existing label collision:

| Domain | Repo Evidence | Label Used | Canonical Disambiguated Key | Namespace / Prefixes |
| --- | --- | --- | --- | --- |
| **Commercial Intelligence** | `src/shared/constants.ts:32`, `src/shared/domains.ts:61–79`, `p11.01.v1`, `p11.02.v1` | `P11` | `P11_COMMERCIAL_INTELLIGENCE` | `p11.commercial_intelligence` (`cif_`, `cid_`, `cim_`, `cis_`, `cir_`, `cisrc_`, `cidef_`, `civer_`, `cifp_`, `cisys_`, `cievt_`, `cient_`, `cireg_`, `cicap_`, `ciifp_`) |
| **Workforce / Employee Identity Placeholder** | `src/shared/p10CrossDomainIntegrationContracts.ts:313–324` (`P10_DOMAIN_OWNERSHIP_MATRIX.P11`), `src/shared/workforceCapacityContracts.ts:8–11`, `src/shared/territoryAssignmentContracts.ts:12–15` | `P11` (`hasCanonicalContractInRepo: false`) | `P10_EXTERNAL_WORKFORCE_IDENTITY_PLACEHOLDER` (external reference label used by P11.02 without editing P10) | Unresolved — no canonical contract module exists in this repo snapshot |

**Resolution Contract (`P11_DOMAIN_COLLISION_RESOLUTION` in `p11.02.v1`):**
- Zero P10 files are modified.
- P11 Commercial Intelligence claims **zero** authority over `employee_identity`, `employment_status`, or `employee_lifecycle` (`p11ClaimsWorkforceOrEmployeeAuthority: false`).
- All P11.02 source-system identities, namespaces, and branded identifiers use distinct `p11.commercial_intelligence` / `ci*` prefixes that do not collide with P10 (`ter_`, `ievt_`, `ilnk_`, `ifp_`, `satr_`, `welg_`, etc.).

---

## 3. Five Architecture Layers

The P11 Commercial Intelligence architecture is structured across five logical layers. Only pure TypeScript contracts within **Layer 1** (`P11.01`) and **Layer 2** (`P11.02`) are implemented in this repository snapshot.

| Layer | Name / Scope | Current Repo Status | Responsibility |
| --- | --- | --- | --- |
| **L1** | Domain Foundation & Shared Invariants | `P11.01` pure contracts implemented (`p11.01.v1`) | Tenant-scoped IDs, provenance standards, analytical time semantics, version metadata, error/result envelopes, non-claims ledger. |
| **L2** | Canonical Analytical Identity & Source Registry | `P11.02` pure contracts implemented (`p11.02.v1`) | Source-system identities, canonical record/event references, canonical analytical entity identity, uniqueness/compatibility, source registry, capability unavailability semantics. |
| **L3** | Analytical Modeling, Metrics & Semantics | `NOT_IMPLEMENTED` (`PENDING_APPROVED_V1_1_SOURCE`) | Target boundary for canonical dimensions, facts, metrics, aggregation semantics, and reproducible snapshot contracts once the approved V1.1 spec is supplied. |
| **L4** | Commercial Intelligence & Advisory Outputs | `NOT_IMPLEMENTED` (`PENDING_APPROVED_V1_1_SOURCE`) | Target boundary for advisory-only pricing/margin/assortment/demand insights requiring explicit human confirmation. |
| **L5** | Governance, Security, Persistence, API & UI | `STUB_ONLY` (`server/modules/commercial-intelligence/index.ts` 7-line `501` stub) | Target boundary for security/privacy enforcement, persistence adapters, APIs, jobs, and UI. Not implemented; no DB/migrations/UI exist. |

---

## 4. Twenty-Six Bounded Components (Traceability Ledger)

The approved standalone V1.1 component catalog is **not present in this repository snapshot**. No component titles are fabricated below. Each slot preserves traceability for the 26-component architecture baseline until the approved V1.1 source document is supplied.

| Slot | Layer | Repo Status | Verified / Source-of-Truth Title |
| --- | --- | --- | --- |
| `BC-01` | L1 | `PARTIAL_PURE_CONTRACT` | Domain Foundation & Shared Invariants (`p11.01.v1` scope; canonical V1.1 title pending confirmation) |
| `BC-02` | L2 | `PARTIAL_PURE_CONTRACT` | Canonical Analytical Identity & Source Registry (`p11.02.v1` scope; canonical V1.1 title pending confirmation) |
| `BC-03` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-04` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-05` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-06` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-07` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-08` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-09` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-10` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-11` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-12` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-13` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-14` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-15` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-16` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-17` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-18` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-19` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-20` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-21` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-22` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-23` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-24` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-25` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |
| `BC-26` | L1–L5 | `PENDING_APPROVED_V1_1_SOURCE` | *Title withheld — approved V1.1 source document absent from repo* |

---

## 5. Complete P11.01–P11.30 Package Roadmap (30 Slots)

Only `P11.01` and `P11.02` have authorized package specifications provided in this session. `P11.03–P11.30` names are **not fabricated** and remain `PENDING_APPROVED_V1_1_SOURCE`.

| Package | Version | Exact Package Name | Layer | Status |
| --- | --- | --- | --- | --- |
| `P11.01` | `p11.01.v1` | Domain Foundation & Shared Invariants | L1 | `COMPLETE_PURE_CONTRACT_LAYER` |
| `P11.02` | `p11.02.v1` | Canonical Analytical Identity & Source Registry | L2 | `COMPLETE_PURE_CONTRACT_LAYER` |
| `P11.03` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.04` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.05` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.06` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.07` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.08` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.09` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.10` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.11` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.12` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.13` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.14` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.15` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.16` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.17` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.18` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.19` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.20` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.21` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.22` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.23` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.24` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.25` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.26` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.27` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.28` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.29` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |
| `P11.30` | — | `PENDING_APPROVED_V1_1_SOURCE` | TBD | `NOT_STARTED` |

---

## 6. Dependencies & Implementation Sequence

```text
Authoritative Operational Domains (P5–P10, read-only) + Approved External Sources
        │
        ▼
P11.01 (p11.01.v1) — Domain Foundation & Shared Invariants  [L1 — Complete (Pure Contracts)]
        │
        ▼
P11.02 (p11.02.v1) — Canonical Analytical Identity & Source Registry  [L2 — Complete (Pure Contracts)]
        │
        ▼
P11.03–P11.30 — [GATED: Require approved V1.1 component & package specification]
```

**Hard Sequencing Rule:** No downstream P11 package (`P11.03+`) may bypass `P11.01` tenant/provenance/time invariants or `P11.02` canonical identity/source-registry contracts.

---

## 7. P5–P10 Operational Ownership Boundaries

P11 is strictly a **`READ_ONLY_CONSUMER`** (`p11MayMutate: false`). Upstream domains retain sole authoritative ownership:

| Source System | Canonical Source Domain Key | Verified Contract Version Pin(s) in Repo | Authoritative Operational Scope | P11 Access Mode |
| --- | --- | --- | --- | --- |
| `P5` | `P5_PARTY_IDENTITY` | `p5.2.v1`, `p5.10.v1` | Party, customer, outlet, and supplier identity & relationships | `READ_ONLY_CONSUMER` |
| `P6` | `P6_SALES_ORDERS` | `p6.02.v1` | Sales orders, pricing, credit, invoices, returns, commercial outcomes | `READ_ONLY_CONSUMER` |
| `P7` | `P7_WAREHOUSE_OPERATIONS` | `p7.06.v1` | Warehouse workflows, receiving, putaway, picking, transfers, stock visibility | `READ_ONLY_CONSUMER` |
| `P8` | `P8_DELIVERY_EXECUTION` | `p8.03.v1` (lock `5.75`) | Delivery planning, trips, proof of delivery, returns, reconciliation | `READ_ONLY_CONSUMER` |
| `P9` | `P9_VAN_SALES` | `p9.02.v1` | Van fleet, loading, mobile sales, cash collection, returns, settlement | `READ_ONLY_CONSUMER` |
| `P10` | `P10_FIELD_SALES_TERRITORY` | `p10.01.v1`, `p10.18.v1`, `p10.20.v1`–`p10.23.v1` | Territory hierarchy, beats, daily/published plans, field visits, route intelligence, field KPIs | `READ_ONLY_CONSUMER` |
| `EXTERNAL_DECLARED` | `EXTERNAL_APPROVED` | Explicit registered version required | Approved external feeds (never authoritative for internal P5–P10 records) | `READ_ONLY_CONSUMER` |

*(Note: `P4` procurement contract version `p4.2.v1` is also pinned in `p11.01.v1` as a repository baseline reference; `P4` is not directly modeled as a mutation target or owned domain in P11.)*

---

## 8. P11 Read-Only Analytical Responsibility

- P11 creates canonical analytical identities referencing operational records by `(tenantId, sourceSystem, sourceRecordId, externalEntityId)` — never copying authoritative operational write ownership.
- Missing source capabilities or absent upstream modules (e.g., live PostgreSQL persistence, event brokers, canonical workforce/employee directory) MUST be explicitly represented as `UNAVAILABLE`, `UNSUPPORTED`, `NOT_IMPLEMENTED`, or `UNKNOWN`, never fabricated as `AVAILABLE`.
- Deterministic fingerprints (`cifp_`, `ciifp_`) are FNV-1a-derived non-cryptographic consistency tags and do **not** provide cryptographic integrity, signing, or tamper-proof guarantees.

---

## 9. Known Unresolved Dependencies & Limitations

1. **Approved V1.1 Architecture Source Missing:** Exact titles, boundaries, and acceptance criteria for `BC-03..BC-26` and `P11.03–P11.30` must be imported from the approved external P11 Commercial Intelligence V1.1 specification before starting `P11.03`.
2. **P10 Workforce Placeholder Label Collision:** `P10_DOMAIN_OWNERSHIP_MATRIX.P11` remains unrenamed in P10 (untouched by P11.01/P11.02) and has `hasCanonicalContractInRepo: false`. Formal governance should assign a distinct canonical phase/domain ID to Workforce/Employee Identity.
3. **No Live Infrastructure:** No PostgreSQL migrations (`migrations/` absent), `server/db/unitOfWork.ts` keeps `realPostgresVerified = false`, `server/modules/commercial-intelligence/index.ts` is a `501` boundary stub, and no UI/API/workers/event consumers exist.
4. **No Cryptographic Integrity:** Live signing, HMAC/SHA-256 content addressing, and KMS-backed verification are out of scope for pure contract layers.
5. **Not Production Ready:** Neither `P11.01` nor `P11.02` is production ready.
