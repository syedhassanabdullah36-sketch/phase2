# P8 — Open Issues & Infrastructure Blockers

**Programme Verdict:** **`PARTIALLY READY`** (Contracts complete; **NOT READY** for live operations or production.)  
**Preserved Safeguards:** `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`, deep-import isolation (`src/shared/index.ts` untouched).

---

## 1. Open Code / Contract Findings

| ID | Severity | Area | Summary | Required Resolution |
| --- | :---: | --- | --- | --- |
| `P8.19-F04` | **MEDIUM** | Cross-Module Cash Variance Sign | P8.14 defines `discrepancyDeltaPaisa = verified - declared` (shortfall `< 0n`), while P8.15 & P8.17 define `variance = declared - verified` (shortage `> 0n`). | Add an explicit adapter inversion (`p815_or_p817 = -p814`) when wiring live cross-module pipelines, or version a unified canonical helper in a future breaking release. |
| `P8.19-F05` | **LOW** | Static Purity Note | `Math.floor((reportingAsOfMs - updatedMs) / 1000)` in `src/shared/deliveryCommandCentreAnalytics.ts` converts ms delta to integer seconds (non-monetary, deterministic). | Accepted as non-defect; no action required. |

*(All other P8.19 defects — `P8.19-F01` HIGH, `P8.19-F02` MEDIUM, `P8.19-F03` MEDIUM — are remediated and covered by fresh regression tests.)*

---

## 2. Live Infrastructure Blockers (All Open)

1. **`RC-DB-01` — No live PostgreSQL / SQLite driver or schema:** `server/db/schema/postgres/index.ts` and `server/db/schema/sqlite/index.ts` are empty stubs; zero DB drivers in `package.json`.
2. **`P3_5_HIGH_01` — Disjoint stock & reservation transactions:** Upstream P3 requirement before delivery/warehouse posting can be enabled.
3. **`WAREHOUSE_POSTING_DISABLED`:** Deliberately active until upstream P3/P7/DB prerequisites pass independent verification.
4. **`MW-GAP-10` — Unwired server auth & warehouse access resolver:** Must verify `TenantContext` (`auth_token`) and resource allowlists on every server route.
5. **`RC-IDEM-01` — No cross-process durable idempotency table:** Required for safe retries, replay, and concurrent mutation handling.
6. **`NO_PERSISTED_AUDIT_SINK`:** Required for tamper-evident, append-only audit & transactional outbox persistence.
7. **`NO_DURABLE_APPROVAL_STORE`:** Required to durably persist P8.18 approval proposals, immutable decision histories, and dual-control states.
8. **`NO_DURABLE_OFFLINE_QUEUE`:** Required for crash-safe offline delivery capture, replay ordering, and checkpoint recovery.
9. **`NO_OBJECT_STORAGE_FOR_POD_EVIDENCE`:** Required for immutable, access-controlled binary storage of POD photos/signatures.
10. **`NO_P6_PAYMENT_RECEIPT_POSTING_SERVICE`:** No canonical P6 `PaymentReceipt`, AR, or Khata posting service exists in `server/sales/`.
11. **`NO_LIVE_EMPLOYEE_DIRECTORY_OR_CANONICAL_P5_EMPLOYEE_ID`:** No canonical P5 `EmployeeId` exists; P8 references security `ActorId` only.
12. **No live telemetry / maps providers:** GPS, ETA, and distance providers remain strictly `'unavailable'`.
13. **No production observability, backups, or DR:** No metrics, tracing, alerting, backup automation, restore drills, or load testing.
14. **Repository hygiene note:** `bun.lock` is present on disk from the imported snapshot alongside npm usage; reconcile lockfile ownership during CI/deployment hardening.

---

## 3. Unresolved Owner-Policy & Governance Decisions

| Policy ID | Domain | Decision Needed |
| --- | --- | --- |
| `P6-OD-01` | P6 / P3 | Stock deduction timing |
| `P6-OD-06` | P6 | Partial fulfilment & split invoicing rules |
| `P6-OD-07` | P6 / P7 | Return window, inspection & credit-note policy |
| `P6-OD-08` | P6 / P8 | COD collection & settlement authority rules |
| `P6-OD-09` | P6 / P7 / P8 | Final RBAC & SoD thresholds (ratify provisional permissions) |
| `P6-OD-10` | P6 / P7 / P8 | Offline staleness & conflict-resolution SLA |
| `P7-OD-01` | P7 / P3 | Optional location metadata on P3.3 |
| `P7-OD-02` | P7 | Minimum remaining shelf life & FEFO override rules |
| `P7-OD-03` | P7 | Variance approval thresholds |
| `P8-OD-01` | P8 | POD evidence requirements & retention policy |
| `P8-OD-02` | P8 | Driver cash variance tolerance & escalation SLA |
| `P8-OD-03` | P8 | Post-dispatch cancellation & reattempt policy |
| `P8-OD-04` | P8 / P5 | Canonical driver/employee identity source of truth |

---

## 4. External Independent-Review Limitations

- All P8.01–P8.20 assurance checks ran inside the same workspace environment without live databases, network-isolated clients, production IdPs, or independent third-party penetration testing.
- Before any production rollout, complete the infrastructure blockers above, ratify all open policy decisions, execute load/concurrency benchmarks against real PostgreSQL transactions, and commission an external security and integration review.
