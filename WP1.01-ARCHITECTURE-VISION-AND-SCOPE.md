# WP1.01 — Architecture Vision & Scope

- **Project:** DISTROVA — Distributor Business Operating System (DBOS)
- **Work Package:** WP1 — Architecture Foundation
- **Task:** WP1.01 — Architecture Vision & Scope
- **Version:** `wp1.01.v1`
- **Date:** 2026-12-29
- **Document Status:** `DRAFT — PENDING OWNER REVIEW & APPROVAL` *(zero owner approvals assumed or claimed)*
- **Task Mode:** Architecture planning and documentation only (zero application code, schemas, APIs, frontend, backend, or infrastructure changes)

> **Evidence & Source-of-Truth Notice:**  
> This specification strictly separates **verified repository evidence** from **task-brief context** and **proposed interpretation**. Several authoritative baseline artifacts referenced by this task brief are **not present** in this repository snapshot (root `/app/applet`, no `.git` repository):
> 1. No standalone master catalog enumerating the **20 business domains** or **7 shared platform engines** exists in the repository.
> 2. No standalone **DBOS** charter document exists in the repository (`metadata.json` uses the label `"Next-Generation Intelligent Distribution ERP"`).
> 3. No **pharmaceutical-distribution** specification exists in the repository (existing docs focus primarily on FMCG distribution).
> 4. No existing **owner-signed approval** exists for any business policy or infrastructure decision (`OD-IR-01..10`, `OD-01..10`, `P5-OD-01..13`, `P6-OD-01..10`, `P7-OD-01..03`, `P8-OD-01..04`).
>
> Where authoritative specifications are missing, gaps are explicitly recorded rather than invented or silently resolved.

---

## A. Executive Architecture Vision

### A.1 What DISTROVA Is
- **Verified repository definition:** DISTROVA (`src/shared/constants.ts:6`, `metadata.json:2–3`) is a modular-monolith platform foundation for a **"Next-Generation Intelligent Distribution ERP"**, organized around five Phase 2 bounded domain containers (`src/shared/domains.ts:39–140`): Core Distribution Operations, Commercial Intelligence, Operational Intelligence, Digital Operations, and Control & Reliability.
- **Task-brief framing (external to repo docs):** The WP1.01 brief positions DISTROVA as a **Distributor Business Operating System (DBOS)** intended to unify core distribution operations, financial control, field execution, and governed analytical intelligence for distribution enterprises. *(Tracked as `WP1-OD-01` until ratified by the project owner.)*

### A.2 Why the System Is Being Developed
Evidence across existing repository charters and architecture reports (`P5-ARCHITECTURE-AND-READINESS-REPORT.md`, `P7.02`, `P9.01`, `docs/COMPATIBILITY_NOTES.md`) indicates distributors need a single, auditable, tenant-isolated system that eliminates fragmented records across:
- Duplicate supplier/customer/outlet identities (solved conceptually via single `Party` with independent role-scoped relationships).
- Unreconciled physical stock, batch/expiry tracking, warehouse locations, reservations, and vehicle-loaded stock.
- Disconnected field sales, van sales, delivery execution, proof of delivery, returns, and cash collection evidence.
- Manual pricing, credit exposure checks, margin tracking, and replenishment guesswork without reliable data provenance.
- Weak offline resilience and uncontrolled automation risk in day-to-day operational environments.

### A.3 Intended Business Value
- **Accountable end-to-end operations:** Traceable operational records connecting procurement, warehouse custody, sales orders, deliveries/van sales, returns, and settlement evidence.
- **Financial & quantity integrity:** Exact deterministic integer/fixed-point arithmetic (`BigInt` minor-unit currency and `QUANTITY_SCALE = 1000` quantities — verified in `src/shared/constants.ts` and `docs/COMPATIBILITY_NOTES.md`) eliminating rounding drift.
- **Controlled intelligence:** Advisory-only analytics and recommendations (`AiAuthorityLevel.AdvisoryOnly` for intelligence boundaries; `AiAuthorityLevel.None` for core transactional ledgers) requiring explicit human confirmation before any operational action.
- **Multi-tenant security & auditability:** Fail-closed tenant isolation, segregation of duties (SoD), idempotent command handling, and immutable audit provenance as core architectural invariants.

### A.4 Long-Term Architectural Direction
- **Modular monolith with explicit domain ownership** — one authoritative owner per record/ledger (zero duplicate competing ledgers across domains), strict acyclic dependencies, and deep-import isolation for shared contracts (`docs/COMPATIBILITY_NOTES.md`, `P9.01`, `P11-COMMERCIAL-INTELLIGENCE-ARCHITECTURE-V1.1.md`).
- **Dual-database architectural intent (currently skeletons only):** Authoritative server-side relational database (designated PostgreSQL) paired with offline-capable edge buffer (designated SQLite/client queue — engine choice pending owner approval in `IR-00.02`).
- **Progressive, gated delivery:** Move from verified pure contract/governance layers through approved infrastructure foundations (`IR-01`), unified persistence/ACID transactions, authenticated APIs, operational UI, and verified external integrations — never treating contract layers as production ready.

---

## B. Business Objectives

| # | Objective | Scope & Intended Outcome | Current Repo Evidence / Maturity |
| --- | --- | --- | --- |
| 1 | **Business Operations Management** | Unify master identities (parties, customers, outlets, suppliers, products/packaging/barcodes), workflows, and exception handling across distribution operations. | Verified domain contracts across `P3.1–P3.2`, `P5`, `P7`, `P8`, `P9`, `P10` (primarily contract/in-memory; no live PostgreSQL persistence). |
| 2 | **Financial Visibility & Profitability** | Track exact monetary values, landed costs, inventory valuation, COGS, gross margin, invoicing governance, and profitability signals with clear estimated-vs-actual separation. | Verified pure calculation/contract layers (`P3.9`, `P4.11–P4.12`, `P6.08`, `P6.15`, `P10.21`); accounting/GL policies remain open (`OD-01..10`, `P6-OD-04/05`). |
| 3 | **Operational Control** | Enforce role-based access control, segregation of duties, approval gates, idempotency, tamper-evident/deterministic evidence provenance, and reconciliation controls. | Verified in-memory/contract guards (`src/shared/security.ts`, `P5`–`P10` governance); live IdP, RLS, durable audit, and `MW-GAP-10` remain blocked/unavailable. |
| 4 | **Inventory & Warehouse Management** | Maintain sole stock-ledger authority, batch/expiry/FEFO traceability, reservations, multi-warehouse custody, receiving, putaway, picking, transfers, cycle counts, and reverse logistics. | Verified pure/in-memory modules (`P3.3–P3.7`, `P7.01–P7.20`); posting blocked by `WAREHOUSE_POSTING_DISABLED`, `HIGH-01`, and missing ACID DB. |
| 5 | **Sales & Distribution Management** | Orchestrate sales orders, pricing/schemes, fulfilment, delivery planning/execution, proof of delivery, van sales, territory/beat coverage, and field visit accountability. | Verified pure contracts/validators/engines (`P6`, `P8`, `P9`, `P10`); zero live production persistence or external map/provider integrations. |
| 6 | **Credit & Recovery Management** | Support credit exposure evaluation, ageing/holds, payment/cash collection evidence, COD settlement reconciliation, and recovery workflows without inventing unratified financial policy. | Partial pure/contract foundation (`P6.09`, `P8.14–P8.15`, `P9.12`, `P9.17`); live receipt/Khata/AR posting service is **absent** (`P8-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md:43`). |
| 7 | **Business Intelligence & AI-Assisted Decisions** | Deliver read-only, provenance-backed analytics, demand/stock-health/expiry insights, commercial intelligence, and advisory-only recommendations under strict human-in-the-loop governance. | Verified pure layers (`P3.8`, `P3.9.9`, `P4.13`, `P9.18`, `P10.20–P10.21`, `P11.01–P11.02`); `AiAuthorityLevel.AdvisoryOnly` / `None` enforced; live BI/LLM runtime absent. |
| 8 | **Business Optimization & Sustainable Growth** | Enable territory coverage optimization, market-opportunity assessment, replenishment/transfer advisory, cost-to-serve visibility, and scalable multi-tenant platform growth. | Pure advisory contracts exist (`P3.7.4`, `P10.16`, `P10.20–P10.21`); optimization providers, live data pipelines, and production benchmarks are absent. |

---

## C. Target Industries

### C.1 Initial Focus — FMCG Distribution
- **Evidence status:** **Verified extensively in repository docs** (`P3.9.1`, `P4.1`, `P4.4`, `P5`, `P7.01`, `P7.02`, `P9.01`).
- **Characteristic operational needs observed in repo:** High-velocity SKUs, multi-level packaging (`unit`/`pack`/`carton`/`case`), barcodes, batch/expiry and FEFO rotation, promotional schemes/free goods/tiered discounts, multi-warehouse or depot custody, van/route sales, cash/COD collections, returns/damage quarantine, and intermittent offline field connectivity.
- **Scale note (repo observation, not locked limit):** `P7.02` references small/medium FMCG distributors with 1–3 warehouses and 5–20 employees as an operational design context; broader enterprise scaling targets remain open (`WP1-OD-05`).

### C.2 Initial Focus — Pharmaceutical Distribution
- **Evidence status:** **Task-brief requirement; zero dedicated pharma specs found in repository.** *(Tracked as `WP1-OD-02`.)*
- **Architectural relevance (proposed interpretation, non-regulatory):** Pharmaceutical distribution conceptually shares many core mechanics already modeled generically in DISTROVA (strict batch/lot traceability, expiry and minimum-shelf-life FEFO rules, quarantine/recall/damage disposition buckets, chain-of-custody handovers, and reverse-logistics inspection).
- **Important limitation:** Specialized pharmaceutical capabilities (e.g., cold-chain telemetry, controlled-substance workflows, serialization/track-and-trace, licensed-customer eligibility rules, recall orchestration) are **not** specified in the current repository and **must not** be assumed implemented. Any regulatory obligations for specific jurisdictions must be supplied and approved separately by qualified legal/regulatory owners (`WP1-OD-02`).

### C.3 Future Extensibility — Other Distribution Industries
- **Architectural intent:** Because core primitives (tenant isolation, party/outlet identity, exact quantity/currency math, stock ledger, custody, pricing/credit policies, workflows, read-only analytics) are designed as domain-bounded contracts rather than hard-coded industry scripts, DISTROVA is positioned to extend to additional wholesale/distribution verticals (e.g., consumer durables, electronics, hardware, agro-inputs, or foodservice) via configuration, policy modules, and domain extensions rather than core rewrites.
- **Constraint:** No non-FMCG/non-pharma vertical is in scope for initial implementation, and no jurisdiction-specific regulatory obligations are invented in this specification.

---

## D. Target Users and Stakeholders

Roles below represent business stakeholder categories and operational user classes (provisional until canonical RBAC matrix `P5-OD-01` / `P6-OD-09` and employee identity authority `P8-OD-04` are ratified):

| User / Stakeholder Category | Primary Business Interest & Interaction | Core Domains Touched |
| --- | --- | --- |
| **Business Owners / Principals (Executive)** | Overall profitability, cash flow, working capital, credit risk, operational integrity, strategic approvals, and policy ratification. | All domains; Executive/BI views; policy & exception approvals. |
| **Operations / General Managers** | Day-to-day throughput, SLA compliance, territory/beat coverage, exception resolution, staffing/assignment oversight, and reconciliation sign-off. | Core Distribution, Operational & Commercial Intelligence, Approvals. |
| **Finance & Accounts Staff** | Invoicing, tax/costing compliance, inventory valuation, COGS/margins, AR/AP reconciliation, COD/van settlement verification, and credit overrides. | Procurement matching, Valuation/Costing, Sales/Invoicing, Credit/Settlement, BI. |
| **Sales Team (Managers, Order Bookers, Van Sales Reps)** | Customer visits, order capture, scheme/pricing visibility, credit status checks, route/beat execution, mobile/offline operation, and returns initiation. | Party/Outlet refs, Sales Orders, Van Sales, Territory/Beat/Field Visits. |
| **Procurement Staff** | Demand-informed purchase planning, supplier offers/schemes, PO drafting/revision, ASN tracking, GRN verification, and supplier invoice matching. | Procurement, Supplier Master, Warehouse Receiving, Cost Evidence. |
| **Warehouse Staff (Managers, Receiving, Pickers, Packers, QC)** | Goods receiving, inspection/quarantine, putaway, FEFO picking, packing, staging/dispatch handover, transfers, cycle counting, and return inspection. | Multi-Warehouse, Inventory Ledger/Batches/Reservations, Transfers. |
| **Delivery Staff (Drivers, Dispatchers, Helpers)** | Trip manifests, custody handover, stop-level execution, proof of delivery (POD), partial/failed/rescheduled stops, return pickups, and cash handover. | Delivery Execution, Van Fleet/Loading, POD, Cash Collection Evidence. |
| **Credit & Recovery Staff** | Exposure monitoring, overdue ageing review, follow-up/recovery scheduling, collection recording, cheque/payment tracking, and escalation of defaults. | Credit Engine, Collection Evidence, Future AR/Khata/Recovery modules. |
| **Operational / Support & Admin Staff** | Master-data stewardship, import/onboarding validation, tenant/user provisioning, exception triage, audit review, and system health monitoring. | Party/Catalogue Governance, Control & Reliability, Digital Ops. |
| **Security, Compliance & Platform Engineers** | Tenant isolation, RBAC/SoD enforcement, backup/DR, offline sync reliability, schema/migration governance, and integration operations. | Control & Reliability, Digital Operations, Infrastructure Foundation. |

---

## E. System Scope

### E.1 High-Level Responsibilities of DISTROVA
DISTROVA is responsible for providing a unified, tenant-isolated, auditable operational and analytical platform covering:
1. Canonical master data governance (parties, customers, outlets, suppliers, products, packaging, units, barcodes, locations).
2. Procurement, receiving, quality inspection, and invoice-matching workflows.
3. Authoritative stock ledger, batch/expiry/FEFO, reservations, multi-warehouse custody, transfers, and reverse logistics.
4. Sales order capture, deterministic pricing/schemes, credit evaluation, fulfilment planning, and document governance.
5. Delivery orchestration, POD evidence, van sales, fleet/crew operational records, and territory/beat/field-visit coverage.
6. Collection evidence, stock/cash variance reconciliation, and governed exception/approval workflows.
7. Offline-capable operational capture metadata and idempotent sync/replay contracts.
8. Read-only operational and commercial intelligence with strict provenance and advisory-only AI boundaries.
9. Platform controls for tenant isolation, RBAC/SoD, auditability, error classification, and operational observability.

### E.2 Accounting for the Established 20 Business Domains (Unaltered — Source Gap Documented)

> **Critical Integrity Note:** No canonical specification listing the **20 business domains** exists in this repository snapshot. To avoid silently altering, redesigning, or inventing business domains, all 20 slots (`BD-01`–`BD-20`) are preserved explicitly below and cross-referenced **only** to verified repository evidence where direct matches exist. Final 1-to-1 domain titles and ownership boundaries require the owner's approved Business Blueprint (`WP1-OD-03`).

| Slot | Repo-Verified Capability / Workstream Mapping (Cross-Reference Only) | Existing Phase 2 Top-Level Container (`src/shared/domains.ts`) | Status vs. Approved 20-Domain Blueprint |
| --- | --- | --- | --- |
| `BD-01`–`BD-20` *(slot allocation pending)* | Verified repo workstreams currently cover: **(1)** Product Catalogue, Taxonomy, Units, Packaging & Barcodes (`P3.1–P3.2`); **(2)** Inventory Core, Stock Ledger & Balance Projections (`P3.3`); **(3)** Batch, FEFO & Expiry Lifecycle (`P3.4`); **(4)** Inventory Reservations & Commitments (`P3.5`); **(5)** Multi-Warehouse & Stock Locations/Custody (`P3.6`, `P3.7.3`, `P7`); **(6)** Replenishment & Transfer Planning (`P3.7.2`, `P3.7.4`); **(7)** Inventory Intelligence (`P3.8`); **(8)** Valuation, Landed Cost, COGS & Margin (`P3.9`); **(9)** Procurement, PO, ASN, GRN & 3-Way Match (`P4`); **(10)** Party, Customer, Supplier & Outlet Identity (`P5`); **(11)** Sales Orders, Pricing, Credit, Fulfilment & Invoice Governance (`P6`); **(12)** Delivery Execution, Trips, POD & Reverse Logistics (`P8`); **(13)** Van Sales & Mobile Route Distribution (`P9`); **(14)** Territory, Beat, Market Coverage & Field Sales (`P10`); **(15)** Commercial Intelligence Foundation & Identity (`P11.01–P11.02`). | All map inside the **5 existing top-level containers** (`core-distribution`, `commercial-intelligence`, `operational-intelligence`, `digital-operations`, `control-reliability`). | **`PENDING_APPROVED_BUSINESS_BLUEPRINT`** — Exact canonical names and numbering of all 20 business domains (`BD-01` through `BD-20`) are **not** present in this repo snapshot and must not be fabricated. |

*Notice on explicit repo absences relevant to the 20-domain blueprint:* Full General Ledger/Financial Accounting, Payroll/HR/Canonical Employee Identity (colliding label `P11` in P10), live AR/Khata/Payment Posting, Customer Support/CRM beyond `P5` relationships, and specialized Pharmaceutical Compliance modules do **not** have canonical implementations in this repository snapshot.

### E.3 Accounting for the Established 7 Shared Platform Engines (Unaltered — Source Gap Documented)

> **Critical Integrity Note:** No canonical specification listing the exact **7 shared platform engines** exists in this repository snapshot. Slots `SPE-01`–`SPE-07` are preserved below alongside verified cross-cutting platform capabilities already present in the codebase. Zero engines are invented, renamed, or redesigned (`WP1-OD-04`).

| Slot | Repo-Verified Cross-Cutting Platform Capability (Evidence Only) | Exact Repo Evidence | Status vs. Approved 7-Engine Blueprint |
| --- | --- | --- | --- |
| `SPE-01`–`SPE-07` *(slot allocation pending)* | Verified shared technical primitives observed in repo: **(a)** Security, Auth Guard, Tenant Isolation & RBAC/SoD (`src/shared/security.ts`, `evaluateGovernanceGuard`); **(b)** Transaction / Unit-of-Work & Lock-Tier Coordination (`server/db/unitOfWork.ts`, `realPostgresVerified: false`); **(c)** Deterministic Precision Math (paisa `BigInt`, `QUANTITY_SCALE = 1000`, `src/shared/money.ts`, `src/shared/quantity.ts`); **(d)** Events, Outbox & Offline Sync Envelope Contracts (`src/shared/events.ts`, `P6.16`/`P7.16`/`P8.16`/`P9.15`/`P10.15`); **(e)** Idempotency, Concurrency & Optimistic Locking Contracts (per-module; no durable DB table); **(f)** Audit Evidence & Provenance Envelopes (per-module; `NO_PERSISTED_AUDIT_SINK`); **(g)** AI Governance & Read-Only Advisory Boundary (`AiAuthorityLevel`, `src/shared/domains.ts`). | `src/shared/*`, `server/db/unitOfWork.ts`, `docs/COMPATIBILITY_NOTES.md`, `P8-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md` | **`PENDING_APPROVED_BUSINESS_BLUEPRINT`** — Canonical 7-engine names, contracts, and boundaries must be confirmed from the approved master blueprint without assuming the 7 observed capabilities above are an exact 1:1 match. |

### E.4 Relationship to the Existing 5 Phase 2 Top-Level Domain Containers
Existing `src/shared/domains.ts` defines exactly 5 top-level module containers (`DomainId`):
1. `core-distribution` (`NO_AI`, `queued_idempotent`)
2. `commercial-intelligence` (`ADVISORY_AI`, `read_cache_only`)
3. `operational-intelligence` (`ADVISORY_AI`, `read_cache_only`)
4. `digital-operations` (`NO_AI`, `queued_idempotent`)
5. `control-reliability` (`NO_AI`, `authoritative_only`)

WP1.01 preserves these 5 containers intact and notes that how the **20 business domains** and **7 shared platform engines** map onto these 5 top-level module containers must be specified in subsequent WP1 architecture packages once the authoritative blueprint is attached (`WP1-OD-03`, `WP1-OD-04`).

---

## F. System Boundaries

### F.1 Responsibilities Owned by DISTROVA (Internal Boundary)
- Authoritative business identity, relationship, and master data records within each tenant boundary.
- Operational workflow state machines, custody records, reservations, stock ledger entries, order/fulfilment records, delivery/van-sales execution evidence, and reconciliation records.
- Tenant isolation, RBAC/SoD policy evaluation, approval evidence, idempotency enforcement, and audit-event generation.
- Deterministic precision arithmetic, pricing/credit evaluation rules (under owner-approved policies), and valuation calculation logic.
- Read-only operational/commercial analytics, KPI definitions, provenance tracking, and advisory-only recommendation outputs.
- Offline synchronization queues, conflict detection, and safe replay orchestration (once runtime storage is approved/provisioned).

### F.2 Responsibilities Delegated to External Systems (External Boundary)
- Banking settlement, clearing, interbank transfers, and merchant payment authorization/processing.
- Official tax-authority registration, e-invoicing validation/fiscal clearance, and statutory tax filing portals.
- Principal/manufacturer upstream ERP systems, factory production, and external supply-chain networks.
- Telecommunications delivery of SMS, WhatsApp, email, push notifications, and OTP transport.
- External mapping, geocoding, road-network routing, and live traffic calculation services.
- Cloud infrastructure hosting, managed database engines, object storage, KMS/secret management, and external IdP/SSO infrastructure (where delegated).
- External statutory accounting/tax-filing packages, payroll/HRIS platforms, or external BI warehouses when adopted by the distributor.

### F.3 Internal vs. External Boundary Diagram

```text
+-------------------------------------------------------------------------+
|                   DISTROVA (Internal System Boundary)                   |
|                                                                         |
|  [Master Data & Identities]  [Core Distribution Operations]             |
|  [Inventory / Warehouse]     [Sales / Delivery / Van Sales / Field]     |
|  [Credit / Collection Evid.] [Commercial & Operational Intelligence]    |
|  [Control, Security, Audit]  [Offline Sync & Integration Contracts]     |
+------------------------------------+------------------------------------+
                                     |  (Governed Contracts / Adapters —
                                     |   TBD in later architecture work)
+------------------------------------v------------------------------------+
|              External Context & Third-Party Dependencies                |
|                                                                         |
|  [Banks & Payment Rails]   [Tax / Fiscal Authorities]   [Principals]    |
|  [Suppliers & Customers]   [Messaging / Notification]   [Maps / GIS]    |
|  [External ERP / Acc.]     [IdP / Object Storage / Infra Providers]     |
+-------------------------------------------------------------------------+
```

### F.4 High-Level Third-Party Dependency Categories (Unselected / Non-Binding)
- Relational database hosting & backup/PITR services (`OD-IR-01` pending).
- Identity provider (IdP) / authentication service (`MW-GAP-10` pending).
- Immutable object storage for POD/documents/evidence (`G-OBJ` pending).
- Offline client storage engine (`G-OFF` pending).
- Mapping / geocoding / route intelligence provider (referenced conceptually by `P10.16`, no adapter built).
- Messaging gateway (SMS / email / WhatsApp — no integration built).
- Optional AI/LLM inference provider (strictly advisory-only behind server-side boundary; `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` declared in `metadata.json`, no autonomous transaction authority).

### F.5 Areas Requiring Later Architectural Specification
- Mapping of the canonical 20 business domains and 7 shared platform engines to module/service boundaries.
- Logical/physical database schemas, single migration track, and RLS enforcement (`OD-IR-02..06`, `P2.4` reconciliation).
- Authentication, token revocation, RBAC/SoD policy ratification, and per-warehouse access grants (`MW-GAP-10`, `P5-OD-01`, `P6-OD-09`).
- API style, versioning, error/pagination contracts, and external integration adapter architecture.
- Offline sync transport, conflict-resolution SLAs, and unification across `P6.16`/`P7.16`/`P8.16`/`P9.15`/`P10.15`.
- Deployment topology, DR/RPO/RTO targets, observability, SLOs, and security compliance controls.
- Pharmaceutical-specific domain extensions and regulatory compliance model (if required).
- Resolution of the `P11` naming collision between Commercial Intelligence (`p11.01.v1`/`p11.02.v1`) and P10's workforce/employee identity placeholder (`P10_DOMAIN_OWNERSHIP_MATRIX.P11`).

---

## G. In-Scope and Out-of-Scope

| Capability / Area | Classification | Rationale & Evidence |
| --- | --- | --- |
| Core FMCG distribution workflows (catalogue, inventory, batch/FEFO, warehouse, procurement, party identity, orders, delivery, van sales, territory/beats) | **In-Scope (Core Product)** | Established across `P3`–`P10` contracts/specs; primary target vertical. |
| Tenant isolation, RBAC/SoD, approvals, audit provenance, idempotency, reconciliation controls | **In-Scope (Core Product)** | Mandatory architectural invariants across `src/shared/domains.ts`, `P5`–`P10`, `IR-00.02`. |
| Deterministic pricing, schemes, credit evaluation, collection evidence, costing/valuation/margin analytics | **In-Scope (Core Product — policy-gated)** | Pure contract/engine layers exist; business rules await owner ratification (`OD-01..10`, `P6-OD-01..10`). |
| Read-only operational & commercial intelligence with advisory-only AI outputs | **In-Scope (Core Product — advisory only)** | `src/shared/domains.ts` explicitly enforces `AiAuthorityLevel.AdvisoryOnly` and human confirmation. |
| Offline-capable field/warehouse execution & conflict-aware sync | **In-Scope (Core Product — infra pending)** | Explicit domain intent (`DigitalOperations`, `P6.16`–`P10.15`); live durable storage pending `G-OFF`. |
| Pharmaceutical distribution operational extensions (e.g., cold chain, recalls, serialization, licensing) | **Potential Future Capability / Pending Spec** | Initial industry focus per WP1.01 brief, but **zero** pharma-specific specs exist in repo today (`WP1-OD-02`). |
| Additional non-FMCG/non-pharma distribution verticals | **Potential Future Capability** | Architectural extensibility goal; excluded from initial build scope. |
| Full autonomous AI transaction execution (auto-posting ledger, auto-approving credit/stock/discounts) | **Not Part of the Product** | Explicitly prohibited by `src/shared/constants.ts:40` and `src/shared/domains.ts:25–37`. |
| Manufacturing / factory floor MES, raw-material BOM production planning | **Not Part of the Product** | DISTROVA targets distributors, not manufacturers/principals. |
| Direct banking/payment settlement clearing & card processing | **Capability Requiring External Integration** | Delegated to banks and licensed payment providers. |
| Official government tax filing / statutory e-invoicing authority portal | **Capability Requiring External Integration** | DISTROVA prepares governed documents only; statutory acceptance belongs to tax authorities (`P6-OD-04` open). |
| SMS / WhatsApp / Email / OTP telecom delivery | **Capability Requiring External Integration** | Delegated to external messaging providers. |
| Live GPS map tiles, geocoding, traffic, and route optimization APIs | **Capability Requiring External Integration** | Abstracted by `P10.16` contract; no live provider wired. |
| Full HRIS / Payroll / Statutory Employee Tax & Attendance suite | **Potential Future Capability / External Integration** | Repo lacks canonical employee identity (`P8-OD-04`, `P10` placeholder collision); full payroll/HR is outside verified distribution core. |
| External principal/manufacturer EDI/DMS portals & third-party ERP connectors | **Capability Requiring External Integration** | Potential integration adapters; none confirmed or built. |
| Full statutory double-entry general ledger / external audit certification software | **Potential Future Capability / External Integration** | Only inventory valuation, costing, invoice governance, and operational evidence exist; full GL accounting system is unresolved (`WP1-OD-06`). |
| Consumer B2C marketplace / public e-commerce storefront | **Not Part of the Product** *(unless later added by owner)* | Absent from repo docs; DISTROVA focuses on B2B distribution operations. |

---

## H. Stakeholders and External Actors (Context Candidates — Not Confirmed Integrations)

The actors below represent **architectural context candidates** only. None represent a confirmed, contracted, or implemented third-party integration in this repository snapshot.

| External Actor / System | Role / Interaction Context | Relationship Status |
| --- | --- | --- |
| **Banks & Financial Institutions** | Deposit verification, bank transfer reconciliation, cheque clearing, credit facilities, and settlement confirmation. | Context candidate (not integrated). |
| **Payment Service Providers / Digital Wallets** | Electronic invoice/COD collections, QR/transfer confirmations, and payment-status webhooks. | Context candidate (not integrated). |
| **Suppliers & Vendors** | Purchase orders, commercial offers/schemes, advance shipping notices (ASN), physical deliveries, supplier invoices, and returns/claims. | Core business actor (modeled via `P4`/`P5` contracts; no live EDI/portal integration). |
| **Manufacturers / Principals** | Brand-owner price lists, trade schemes, batch/recall notices, secondary-sales reporting, and claim reimbursements. | Context candidate (no live principal/DMS integration). |
| **Retail Customers / Outlets / Sub-Distributors** | Orders, deliveries, invoices, returns, credit terms, payments, and outlet location/relationship management. | Core business actor (modeled via `P5`/`P6`/`P8`/`P9`/`P10` contracts; no B2B self-service portal built). |
| **Tax & Fiscal Authorities** | Statutory tax registration verification, invoice reporting/e-invoicing, withholding rules, and fiscal compliance submissions. | Context candidate (e.g., `P6-OD-04` references FBR e-invoicing as an open owner question; not integrated or approved). |
| **Messaging & Notification Services** | Order/delivery confirmations, payment receipts, OTPs, and operational/exception alerts (SMS, email, WhatsApp, push). | Context candidate (not integrated). |
| **Mapping, Geocoding & Routing Providers** | Address geocoding, distance/ETA estimation, map visualization, and route sequencing hints. | Context candidate (`P10.16` provider abstraction only; no live adapter). |
| **External Business Platforms (Accounting / ERP / BI / HRIS)** | Downstream GL export, principal DMS feeds, external BI/data warehouses, or canonical employee directory feeds. | Context candidate (not integrated). |
| **Cloud Infrastructure, IdP & Storage Providers** | Managed database, runtime hosting, secrets/KMS, authentication/SSO, and immutable document/POD object storage. | Context candidate (`IR-00.02` pending approval). |

---

## I. Assumptions and Open Decisions Register

> **Governance Rule:** **Zero** items below are approved by WP1.01. Every assumption remains unratified until explicitly signed off by the accountable project owner.

### I.1 New WP1.01 Architecture Vision & Scope Gaps / Open Decisions

| Item ID | Description | Why It Matters | Evidence Available | Status | Required Decision / Owner |
| --- | --- | --- | --- | --- | --- |
| `WP1-OD-01` | Reconcile product positioning title: `"Distributor Business Operating System (DBOS)"` (WP1.01 brief) vs. `"Next-Generation Intelligent Distribution ERP"` (`metadata.json`). | Aligns charter terminology, stakeholder expectations, and documentation branding. | `metadata.json:2–3`; WP1.01 user brief. | `OPEN` | Project / Product Owner |
| `WP1-OD-02` | Supply pharmaceutical-distribution requirements and any applicable jurisdictional regulatory scope (e.g., cold chain, lot recall, serialization, controlled goods, licensing). | Initial industry focus includes pharma, but repo contains **zero** pharma-specific specs. | Grep of `*.md` / `docs/*.md` = 0 pharma references. | `OPEN` | Product Owner + Qualified Regulatory/Legal Owner |
| `WP1-OD-03` | Supply the canonical approved **20 Business Domains** blueprint and approve mapping onto the 5 existing Phase 2 containers (`src/shared/domains.ts`). | Prevents inventing, duplicating, omitting, or silently redesigning business domains. | `src/shared/domains.ts` has 5 containers; repo has `P3`–`P11.02` workstreams but no 20-domain master list. | `BLOCKING` *(for domain decomposition work)* | Project / Architecture Owner |
| `WP1-OD-04` | Supply the canonical approved **7 Shared Platform Engines** blueprint and verify alignment with existing shared modules (`security.ts`, `unitOfWork.ts`, `money.ts`, `quantity.ts`, `events.ts`, etc.). | Prevents building competing shared engines or misclassifying module ownership. | Verified technical primitives exist across `src/shared/*` and `server/db/unitOfWork.ts`, but no 7-engine master list exists. | `BLOCKING` *(for platform engine architecture)* | Project / Architecture Owner |
| `WP1-OD-05` | Define target tenant scale, warehouse/SKU/order volumes, concurrency, and multi-region/residency targets (beyond `P7.02`'s SMB FMCG design context). | Drives DB sizing, partitioning, caching, offline sync, and DR architecture. | `P7.02:6` cites 1–3 warehouses / 5–20 employees; no global NFR SLA doc exists. | `OPEN` | Business Owner + Technical Lead |
| `WP1-OD-06` | Decide whether DISTROVA owns full double-entry General Ledger / statutory accounting or integrates with external accounting software (and scope of Khata/AR). | Defines financial system-of-record boundary and avoids duplicating accounting engines. | Repo has costing/valuation/invoice governance only; Khata/GL posting absent (`INTEGRATION-I1:82`, `P8-FINAL:43`). | `OPEN` | Finance / Business Owner |
| `WP1-OD-07` | Resolve the **P11 naming collision**: Commercial Intelligence (`p11.01.v1`/`p11.02.v1`, `P11_COMMERCIAL_INTELLIGENCE`) vs. P10's unresolved workforce/employee placeholder (`P10_DOMAIN_OWNERSHIP_MATRIX.P11`). | Prevents cross-domain contract ambiguity and broken ownership maps. | `P10CrossDomainIntegrationContracts.ts:313–324`; `P11.01`/`P11.02` reports. | `OPEN` | Architecture Owner |
| `WP1-OD-08` | Supply standalone approved external roadmap docs referenced across prior reports (`BPERF-01`, `I1–I14`, `EGRS`, `PEQ`, P11 V1.1 `BC-03..26` & `P11.03–P11.30`, and 25 `tradepilot-ai` files from `P2.4`). | Removes missing-authority gaps across infrastructure, integration, and commercial intelligence roadmaps. | `INTEGRATION-I1:26–32`, `P11-COMMERCIAL-INTELLIGENCE-ARCHITECTURE-V1.1.md`, `P2.4`. | `OPEN` | Project Owner |
| `WP1-OD-09` | Confirm target initial market/jurisdiction(s) and currency/tax localization scope (non-PKR currency linked to `OD-06` / `P5-OD-13`). | Existing repo docs default to PKR/paisa and reference Pakistani FMCG context without formal multi-country mandate. | `src/shared/constants.ts`, `P5`, `P8`, `P9.01`, `IR-00.02`. | `OPEN` | Business / Finance Owner |
| `WP1-OD-10` | Establish canonical repository architecture documentation location (`/` root vs. `docs/`) and authoritative Git VCS baseline (`NO_GIT_REPO`). | Restores formal PR review, change traceability, and clean document organization. | `.git` absent; `docs/` has only `COMPATIBILITY_NOTES.md`, while 200+ specs/reports sit in repo root. | `OPEN` | Repository / Technical Owner |
| `WP1-OD-11` | Confirm whether B2C storefront/marketplace, manufacturing/MES, and full HR/payroll remain permanently out of scope. | Protects product boundary from scope creep during WP1–WPx. | Absent from repo docs; proposed as out-of-scope in §G. | `OPEN` | Product Owner |

### I.2 Preserved Existing Open Decision Registers (Referenced — Not Duplicated or Modified)

| Register | Scope | Recorded Status | Source |
| --- | --- | --- | --- |
| `OD-IR-01` – `OD-IR-10` | Infrastructure stack (PG version, driver/ORM, single migration runner, `P2.4` reconciliation, CI DB, RLS, backup/DR, lockfile, data governance, Git baseline) | `PENDING OWNER APPROVAL` | `IR-00.02-OWNER-AUTHORIZATION-AND-DECISION-REGISTER.md` |
| `OD-01` – `OD-10` | P3/P4 costing method, landed cost, tax recoverability, non-PKR currency, valuation cutover, procurement policy | `OPEN` | `IR-00.02` §3.1 |
| `P5-OD-01` – `P5-OD-13` | Party/customer RBAC, PII exceptions, deactivation, credit/AR policy, partial import, retention, tax verification, KPI baselines, aggregation | `OPEN` | `IR-00.02` §3.2 |
| `P6-OD-01` – `P6-OD-10` | Stock deduction timing, credit limits, price tiers/schemes, GST/FBR e-invoicing, invoice numbering, partial fulfilment, returns, COD/POS, RBAC/SoD, offline SLA | `UNRESOLVED` | `P6-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md` §2 |
| `P7-OD-01` – `P7-OD-03` | Warehouse location metadata on P3.3, min shelf life/FEFO override, variance approval thresholds | `OPEN` | `IR-00.02` §3.3 |
| `P8-OD-01` – `P8-OD-04` | POD evidence/retention, driver cash variance SLA, post-dispatch cancellation/reattempt, canonical driver/employee identity source | `OPEN` | `IR-00.02` §3.3 |

### I.3 Key Working Assumptions (Unratified)
- **`WP1-A-01`** *(Unratified)*: DISTROVA serves multi-tenant B2B distribution operators rather than single-tenant custom deployments (`src/shared/domains.ts`, `IR-00.02`).
- **`WP1-A-02`** *(Unratified)*: Exact `BigInt` minor-unit money and scaled integer quantities (`QUANTITY_SCALE = 1000`) remain mandatory platform invariants (`src/shared/constants.ts`, `docs/COMPATIBILITY_NOTES.md`).
- **`WP1-A-03`** *(Unratified)*: AI components remain strictly advisory-only (`AiAuthorityLevel.AdvisoryOnly` / `None`) and never execute autonomous financial or stock mutations (`src/shared/domains.ts`).
- **`WP1-A-04`** *(Unratified)*: Existing `P3`–`P11.02` contracts represent valid architectural inputs to reconcile against—not finalized production systems (`P6`/`P7`/`P8`/`P10`/`P11` reports).

---

## J. Traceability Matrix

| WP1.01 Section | Primary Verified Source Documents Inspected | Verified Evidence vs. Proposed Interpretation |
| --- | --- | --- |
| **A. Executive Vision** | `metadata.json`, `src/shared/constants.ts`, `src/shared/domains.ts`, `docs/COMPATIBILITY_NOTES.md` | *Verified:* Platform name, modular monolith, 5 Phase 2 domain containers, AI boundary, dual-DB roles, exact precision. *Proposed/External:* DBOS label from WP1.01 brief (`WP1-OD-01`). |
| **B. Business Objectives** | `P6-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md`, `P7-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md`, `P8-FINAL-ACCEPTANCE-AND-READINESS-MATRIX.md`, `P9.01-VAN-SALES-DOMAIN-CHARTER.md`, `P10-COMPREHENSIVE-IMPLEMENTATION-AND-COMPLETION-AUDIT.md`, `P11.01` & `P11.02` reports | *Verified:* Coverage and actual maturity (contracts/in-memory vs. absent live persistence/APIs/AR posting). |
| **C. Target Industries** | Targeted grep across `*.md` & `docs/*.md` (`FMCG`, `pharma`, `pharmaceutical`); `P7.02`, `P9.01`, `P4.1`, `P4.4`, `P3.9.1` | *Verified:* Extensive FMCG references (incl. SMB context). *Gap:* Zero pharma-specific docs found (`WP1-OD-02`). |
| **D. Target Users & Stakeholders** | `src/shared/domains.ts`, `P6-FINAL`, `P7-FINAL`, `P8-FINAL`, `P9.01`, `P10` audit | *Verified:* Operational roles implied by modules & provisional RBAC. *Unratified:* Final role/RBAC matrix (`P5-OD-01`, `P6-OD-09`). |
| **E. System Scope (20 Domains & 7 Engines)** | `src/shared/domains.ts`, `src/shared/constants.ts`, `INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`, `P6`/`P7`/`P8`/`P10` matrices, `P11-COMMERCIAL-INTELLIGENCE-ARCHITECTURE-V1.1.md` | *Verified:* 5 top-level containers + `P3`–`P11.02` workstreams + shared technical primitives. *Gap:* Exact 20-domain and 7-engine master catalogs absent (`WP1-OD-03`, `WP1-OD-04`). |
| **F. System Boundaries** | `docs/COMPATIBILITY_NOTES.md`, `IR-00.02-OWNER-AUTHORIZATION-AND-DECISION-REGISTER.md`, `P8-FINAL`, `P9.01`, `P10` audit, `P11` V1.1 baseline | *Verified:* Internal authority rules, `realPostgresVerified: false`, `WAREHOUSE_POSTING_DISABLED`, `MW-GAP-10`, absent integrations. |
| **G. In-Scope & Out-of-Scope** | `src/shared/constants.ts`, `src/shared/domains.ts`, `INTEGRATION-I1`, `P6`/`P7`/`P8`/`P10` matrices, `P11.02` report | *Verified:* AI mutation ban, absent live GL/payroll/banking/tax/e-commerce. *Proposed:* Classification of future vs. external-integration vs. excluded items (`WP1-OD-06`, `WP1-OD-11`). |
| **H. External Actors** | `P4.1`, `P6-FINAL` (`P6-OD-04`), `P8-FINAL`, `P9.01`, `P10` audit (`P10.16`), `IR-00.02` | *Verified:* Referenced conceptually as open decisions/abstractions; **zero** live external integrations confirmed. |
| **I. Assumptions & Open Decisions** | `IR-00.02-OWNER-AUTHORIZATION-AND-DECISION-REGISTER.md`, `INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`, `P6-FINAL`, `P11.01`/`P11.02` | *Verified:* All listed prior owner decisions remain `OPEN`/`UNRESOLVED`/`PENDING`. *New:* `WP1-OD-01`–`WP1-OD-11` and `WP1-A-01`–`WP1-A-04`. |

---

## K. Documentation Location & Repository Constraints Note

- **Established documentation location:** All existing phase charters, architecture specifications, acceptance matrices, and reports (>200 `.md` files, including `P9.01-VAN-SALES-DOMAIN-CHARTER.md`, `P11-COMMERCIAL-INTELLIGENCE-ARCHITECTURE-V1.1.md`, and `INTEGRATION-I1-MASTER-SCOPE-AND-DEPENDENCY-REPORT.md`) live at the repository root (`/`). The `docs/` directory contains only `COMPATIBILITY_NOTES.md`.
- **Saved path:** `/WP1.01-ARCHITECTURE-VISION-AND-SCOPE.md` (no directory restructuring performed; formal location standardization logged as `WP1-OD-10`).
- **Execution boundary confirmation:** Zero application code, tests, database schemas, migrations, APIs, frontend, backend, or existing files were modified. Stopped after WP1.01; WP1.02 has **not** been started.
