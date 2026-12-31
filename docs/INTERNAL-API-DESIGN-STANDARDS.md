# DISTROVA — Internal API Design Standards

- **Task Reference:** `F1.07` — Internal API Design Standards
- **Predecessors:** `F1.01`–`F1.06` (`ACCEPTED — PASS`)
- **Machine-Readable Policy:** `docs/internal-api-standards.json` (`f1.07.v1`)
- **Validator Command:** `npm run verify:internal-apis` (`node scripts/verify-internal-apis.mjs`, also executed automatically by `npm run verify:architecture` when the policy file exists)

> **Evidence Boundary:** Grounded exclusively in `F1.03` (`AB-01`–`AB-13`, `AE-01`–`AE-08`, `BE-01`–`BE-04`), `F1.04` (`23` modules), `F1.06` (`41` interactions), and verified source exports. Zero business APIs are invented and no proposed interfaces are claimed as implemented.

---

## 1. Three Distinct Communication Surfaces

| Surface | Transport | Canonical Locations | Failure Contract |
| --- | --- | --- | --- |
| **`INTERNAL_APPLICATION_INTERFACE`** | In-process TypeScript | `server/modules/*`, `server/middleware/`, `server/routes/`, `src/shared/` | Explicit typed `null`/union return or sanitized domain error; never coerce missing data to `0`. |
| **`EXTERNAL_REST_API`** | HTTP JSON (`/api/*`) | `src/shared/api.ts`, `server/app.ts`, `server/middleware/{requestContext,errorHandler}.ts` | `ApiResponse<TData>` (`ApiSuccess`/`ApiError`), `ApiErrorCode`, `meta.requestId`, fail-closed `400`/`401`/`403`/`404`/`405`/`413`/`501`/`500`. |
| **`ASYNCHRONOUS_EVENT_CONTRACT`** | In-memory `DomainEventBus` | `src/shared/events.ts`, `server/events/eventBus.ts` | Idempotency dedupe (`MAX_SEEN_KEYS = 5000`); publish-side only (`0` subscribers wired; durable outbox pending `OD-IR-03`/`T0`). |

---

## 2. Core Standards (`IAS-01`–`IAS-10`)

1. **`IAS-01` Ownership & Provider/Consumer Responsibilities:** Every internal interface maps to one `F1.04` owner module and traces to `F1.06` interactions. Providers fail closed; consumers never mutate provider internals.
2. **`IAS-02` Explicit Input/Output Types:** Explicit TypeScript DTO/option types (`readonly` where practical); zero `any` or `@ts-*` suppressions (`F1.05 STD-03`).
3. **`IAS-03` Request & Tenant Context Propagation:** `attachRequestContext` attaches `requestId`, `correlationId`, optional `idempotencyKey`, and header-derived `TenantContext` (`source: 'header_unverified'` until verified auth runs).
4. **`IAS-04` Authentication & Authorization:** Protected routers require injected `PrincipalResolver` / `WarehouseAccessResolver` and fail closed (`401`/`403`/`501`); AI/intelligence modules remain `AI_AUTHORITY_MODE=advisory_only`.
5. **`IAS-05` Boundary Validation:** Validate tokens/headers/payloads at module boundaries (`SAFE_ID_PATTERN`, `express.json({ limit: '100kb' })`, `requireTenantContext`, `requireIdempotencyKey`).
6. **`IAS-06` Typed Success & Failure Results:** REST uses `ApiSuccess<TData>` / `ApiError`; event publishing uses `PublishResult`; internal lookups distinguish missing (`null`/unavailable) from `0`.
7. **`IAS-07` Error Classification & Propagation:** Map HTTP failures to `ApiErrorCode` through `sendError` and `globalErrorHandler` with sanitized responses and zero stack-trace leakage.
8. **`IAS-08` Timeout & Cancellation:** `src/services/taxonomyClient.ts` uses `AbortController` cancellation; broader fetch/server resolver timeout budgets remain open (`IG-03`).
9. **`IAS-09` Encapsulation & Prohibited Access:** Enforce `AB-01`–`AB-13`; zero reverse imports (`shared`→`server`, `services`→`components`, `server`→`client`) and zero cross-domain runtime coupling. `AE-01`–`AE-08` and `BE-01`–`BE-04` remain explicitly tracked.
10. **`IAS-10` Naming, Location, Documentation & Discoverability:** `create<Name>Router`, `<Name>Resolver`, `<Name>Repository`, `<Name>AuditSink`; shared isomorphic contracts in `src/shared/`; indexed in `docs/internal-api-standards.json`.

---

## 3. Verified Interface Inventory & Open Gaps

- **`22` verified interfaces (`IF-01`–`IF-22`):** Traceable directly to `F1.04` owner modules, `F1.06` interaction IDs, disk source files, and exported symbols, covering all `8/8` `F1.03` approved exceptions (`AE-01`–`AE-08`).
- **Owner handles:** `22/22` marked `PENDING_OWNER_ASSIGNMENT` (`OD-IR-10`).
- **Open gaps (`IG-01`–`IG-06`):** Internal-location shared auth types (`AE-01`–`AE-08`), lack of uniform in-process `Result<T, E>` union, missing standardized server/client timeout & `AbortSignal` budgets, non-durable `DomainEventBus` with `0` subscribers (`OD-IR-03`/`T0`), unmounted `OBS-P3713-03` & unverified PostgreSQL adapter (`OD-IR-01..06`), and pending owner handles under `NO_GIT_REPO` (`OD-IR-10`).
