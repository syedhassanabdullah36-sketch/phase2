# DISTROVA — Logging, Metrics & Distributed Tracing

**Policy:** `docs/observability-telemetry-policy.json` (`f1.28.v1`)  
**Predecessors:** F1.27 (Error Handling & Failure Classification), F1.10 (Sync Communication), F1.11 (Async Events)

## Structured Log Schema & Severity Levels

- **Severity levels:** `DEBUG`, `INFO`, `WARN`, `ERROR`, `FATAL`
- **Required fields:** `timestamp` (ISO-8601 UTC), `severity`, `service`, `environment`, `eventName`, `correlationId`, `errorClassification` (aligned with F1.27), and `errorCode`.
- **Redaction & prohibited payloads:** Passwords, tokens, API keys, secrets, authorization headers, cookies, connection strings, and sensitive personal identifiers (`email`, `phone`, `cnic`, `ssn`, `cardNumber`) are redacted to `[REDACTED]`. Unsafe payloads (`reqBody`, `reqHeaders`, `databaseRecord`, `env`, `stack`, `stackTrace`) are omitted as `[OMITTED_UNSAFE_PAYLOAD]`.

## Correlation & Distributed Tracing

- **Implemented:** `server/middleware/requestContext.ts` sanitizes incoming `X-Request-Id` and `X-Correlation-Id` headers against `/^[a-zA-Z0-9._-]{1,128}$/`, falls back to `crypto.randomUUID()`, and echoes both headers on every HTTP response (`26` server files reference correlation/request IDs).
- **Documentation-only (not implemented):** W3C `traceparent` spans, cross-service distributed tracing, and OpenTelemetry SDK export (`OB-GAP-02`).

## Metrics Naming & Cardinality Governance

- **Classifications (all `implemented: false`):** `OPERATION_COUNT`, `LATENCY`, `ERROR_RATE`, `RESOURCE_UTILIZATION`, `QUEUE_JOB_METRICS`.
- **Naming pattern:** `^distrova_[a-z][a-z0-9_]*_(?:total|seconds|bytes|ratio|count|active)$`
- **Cardinality limits:** Maximum `5` labels per metric, maximum estimated cardinality `100`.
- **Prohibited high-cardinality labels:** `userId`, `customerId`, `tenantId`, `orderId`, `transactionId`, `invoiceId`, `requestId`, `correlationId`, `email`, `ip`, `sessionId` (and snake_case equivalents).

## Health, Environment Diagnostics & Honest Runtime Status

- **Implemented probe:** `GET /api/health` (`server/routes/health.ts`).
- **Absent probes:** `/ready`, `/readiness`, `/live`, `/liveness`, `/metrics` (`OB-GAP-07`).
- **Runtime logging inventory:** `3` total `console.*` sites (`server.ts` info/error, `server/middleware/errorHandler.ts` error), `0` unsafe body/header/secret log sites, `0` installed observability packages.
- **Not active / not implemented:** Structured JSON logger middleware, OpenTelemetry, Prometheus exporter, Grafana dashboards, centralized log storage, alerting rules, readiness/liveness probes, and EGRS/PEQ specifications (`OB-GAP-01`–`OB-GAP-08`).

## Verification

Run `npm run verify:observability` (also cascaded by `npm run verify:architecture`).
