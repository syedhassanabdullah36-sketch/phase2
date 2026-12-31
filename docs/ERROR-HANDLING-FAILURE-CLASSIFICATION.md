# DISTROVA — Error Handling & Failure Classification

**Policy:** `docs/error-handling-failure-policy.json` (`f1.27.v1`)  
**Predecessors:** F1.03 (Architecture Boundaries), F1.05 (Engineering Standards), F1.10 (Sync Rules), F1.11 (Event Policies), F1.12 (Transaction Consistency)

## Canonical Failure Taxonomy (`10` Classifications)

| Classification | Wire `ApiErrorCode` (frozen) | HTTP | Severity | Retryability | Recovery Class |
| --- | --- | --- | --- | --- | --- |
| `VALIDATION` | `BAD_REQUEST` | `400` | `LOW` | `false` | `CLIENT_FIX` |
| `AUTHENTICATION` | `UNAUTHORIZED` | `401` | `MEDIUM` | `false` | `REAUTHENTICATE` |
| `AUTHORIZATION` | `FORBIDDEN` | `403` | `MEDIUM` | `false` | `PERMISSION_ESCALATION` |
| `NOT_FOUND` | `NOT_FOUND` | `404` | `LOW` | `false` | `TERMINAL_NOT_FOUND` |
| `CONFLICT` | `CONFLICT` | `409` | `MEDIUM` | `conditional_idempotent_only` | `CONFLICT_RECONCILE` |
| `BUSINESS_RULE` | `CONFLICT` | `409` | `LOW` | `false` | `RULE_SATISFACTION` |
| `DEPENDENCY` | `INTERNAL_ERROR` | `502` | `HIGH` | `conditional_idempotent_only` | `DEPENDENCY_RECOVERY` |
| `TIMEOUT` | `INTERNAL_ERROR` | `504` | `HIGH` | `conditional_idempotent_only` | `TIMEOUT_RETRY_IF_IDEMPOTENT` |
| `RESOURCE_EXHAUSTION` | `BAD_REQUEST` | `413` | `HIGH` | `conditional_idempotent_only` | `BACKPRESSURE_RETRY` |
| `INTERNAL` | `INTERNAL_ERROR` | `500` | `CRITICAL` | `false` | `OPERATOR_INVESTIGATION` |

Existing `ApiError` and `ApiErrorCode` definitions in `src/shared/api.ts` remain **unchanged** to preserve F1.08, F1.09, and F1.20 API contracts.

## Safe HTTP Error Response Contract

All Express API errors flow through `sendError` (`server/middleware/requestContext.ts`) and `globalErrorHandler` (`server/middleware/errorHandler.ts`):
- Required envelope: `{ ok: false, error: { code, message, details? }, meta: { requestId, timestamp, apiVersion, tenantId? } }`.
- Prohibited client disclosures: stack traces (`stack`, `stackTrace`), secrets, passwords, authorization headers, cookies, connection strings, environment values, and internal file paths.
- Correlation headers: `X-Request-Id` and `X-Correlation-Id` are attached on every request and coordinated with future observability work (F1.28).

## Retry, Recovery & Honest Limitations

- No circuit breakers, distributed retry/backoff middleware, background job queue/DLQ, automated saga compensation, distributed tracing, or structured redacted JSON logger exist in the current runtime.
- Retries are permitted only for explicitly idempotent operations on `conditional_idempotent_only` failure classes.
- Existing `23` domain/client/server `*Error` classes are inventoried without mass rewriting.
- `4` pre-existing comment-only empty `catch` blocks (1 connection-release cleanup in `server/db/unitOfWork.ts`, 3 audit-sink failure guards in security routers) are strictly ratcheted under `baselineEmptyCatchAllowlist` (matching F1.15 `emptyCatch=4`); any new or increased empty `catch` fails validation.
- EGRS/PEQ specifications remain unresolved and are intentionally not invented.
- Open gaps are tracked honestly as `EH-GAP-01` through `EH-GAP-07`.

## Verification

Run `npm run verify:error-handling` (also cascaded by `npm run verify:architecture`).
