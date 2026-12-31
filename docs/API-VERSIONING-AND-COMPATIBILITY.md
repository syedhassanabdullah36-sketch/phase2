# DISTROVA — API Versioning & Backward Compatibility

- **Task Reference:** `F1.09` — API Versioning & Backward Compatibility
- **Predecessors:** `F1.01`–`F1.08` (`ACCEPTED — PASS`)
- **Machine-Readable Policy & Registry:** `docs/api-versioning-compatibility.json` (`f1.09.v1`)
- **Validator Command:** `npm run verify:versioning` (`node scripts/verify-api-versioning.mjs`, also executed automatically by `npm run verify:architecture` when the file exists)

> **Evidence Boundary:** All `20` version entries (`SC-01`–`SC-20`) are marked `STATIC_EVIDENCE_ONLY`. Zero deployed API versions, consumer adoption numbers, or runtime compatibility claims are invented.

---

## 1. Surface-Specific Versioning Strategies (`3`)

| Surface | Strategy | Evidenced Version | Breaking Change Rule |
| --- | --- | --- | --- |
| **`EXTERNAL_REST_API`** (`5` schemas) | URL path versioning (partial) + `ApiMeta.apiVersion` | `v1` (`API_VERSION`) | Add `/api/v2/*` or new endpoint; keep `v1` intact through deprecation lifecycle. |
| **`INTERNAL_APPLICATION_INTERFACE`** (`10` schemas) | Co-deployed TypeScript contracts | `UNVERSIONED_IN_PROCESS` | Update all in-repo F1.04 consumers atomically with `BREAKING_CONTRACT` approval (`F1.05`). |
| **`ASYNCHRONOUS_EVENT_CONTRACT`** (`5` schemas) | Integer `schemaVersion` envelope field | `1` *(contract integer)* | Increment `schemaVersion` and provide dual-read/upcasters once durable consumers exist (`OD-IR-03`/`T0`). |

### Mounted REST Path Reality (`10` Verified Mounts)
- **URL-versioned (`2`):** `/api/v1/foundation`, `/api/v1/<domain>` boundary stubs.
- **Unversioned path with `meta.apiVersion: 'v1'` (`8`):** `/api/health`, `/api/catalogue`, `/api/inventory`, `/api/warehouses`, `/api/distribution`, `/api/intelligence`, `/api/cost-intelligence`, `/api/sales-command-centre`.

---

## 2. Compatibility Classifications & Deprecation Lifecycle

- **Classifications (`4`):** `BACKWARD_COMPATIBLE`, `FORWARD_COMPATIBLE`, `CONDITIONALLY_COMPATIBLE`, `BREAKING_CHANGE`.
- **Change Matrix:** Covers adding, changing, removing, and deprecating **fields**, **methods/exports**, **endpoints**, and **event properties**.
- **Lifecycle:** `ACTIVE` → `DEPRECATED` *(requires notice & replacement target)* → `MIGRATION_WINDOW` *(requires migration guide & consumer list; exact SLA pending owner)* → `RETIRED` *(requires zero-consumer retirement evidence & `BREAKING_CONTRACT` approval)*.
- **Snapshot Comparison:** `compareContractSnapshots(baseline, candidate)` (also callable via `node scripts/verify-api-versioning.mjs --baseline <file>`) detects removed schemas, removed exported symbols, surface changes, and downgraded versions.

---

## 3. Open Gaps (`VG-01`–`VG-06`)

1. **`VG-01`:** `8` mounted REST paths omit `/v1/` in the URL path.
2. **`VG-02`:** No deployed multi-version client adoption or telemetry exists in-repo.
3. **`VG-03`:** Compatibility evidence is static only (`STATIC_EVIDENCE_ONLY`), with no runtime consumer-driven contract tests.
4. **`VG-04`:** `NO_GIT_REPO` prevents automatic PR baseline snapshot diffing.
5. **`VG-05`:** No durable event version registry, upcasters, or wired subscribers (`OD-IR-03`/`T0`).
6. **`VG-06`:** Deprecation SLA timelines and `20/20` human owner handles remain pending (`OD-IR-10`).
