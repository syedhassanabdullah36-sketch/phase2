# DISTROVA Phase 2 — Compatibility & Foundation Notes

## P2.1 Foundation Repair Summary
- **Production Startup Path Fixed (`dist/server.js`)**: Node.js 22 native strip-only TypeScript execution rejects `enum` syntax (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`). Rather than rewriting the shared P1 contracts (`src/shared/*`), `npm run build` now compiles the frontend via Vite and bundles `server.ts` into pure ESM JavaScript at `dist/server.js` using the already-installed `esbuild`. `npm run start` runs `NODE_ENV=production node dist/server.js`.
  - *Cross-platform note*: On Windows `cmd.exe`, pass `NODE_ENV=production` using `set` or PowerShell `$env:NODE_ENV="production"` before running `node dist/server.js`.
- **Environment Validation Hardened**: `server/config/env.ts` now enforces strict unsigned integer checks for `PORT` / `POSTGRES_PORT`, fails closed on invalid `NODE_ENV`, validates `ALLOWED_ORIGINS` entries as strict `http:`/`https:` origins without paths/queries/hashes (while still stripping wildcard `*`), rejects empty/null-byte `SQLITE_OFFLINE_PATH`, and requires `AI_AUTHORITY_MODE=advisory_only`.
- **Live Dependency Reporting**: `CompatibilityView.tsx` no longer uses a hardcoded dependency list. `/api/v1/foundation` reads `package.json` and resolved `node_modules/*/package.json` versions read-only, and explicitly reports uninstalled ORM/database packages (`drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`, `better-sqlite3`, `@types/better-sqlite3`, `sql.js`, `@libsql/client`, `postgres`).
- **Startup Regression Coverage**: Added `tests/startup.test.ts` (`npm run test:start`) spawning the real `dist/server.js` bundle under plain `node` with `NODE_ENV=production` and verifying `/api/health`, `/api/v1/foundation`, SPA `/`, and `501` domain boundaries.

## Architecture Decisions
- **Modular Monolith with Explicit Domain Boundaries**: Five bounded domains are registered under `server/modules/*` and described canonically in `src/shared/domains.ts`. Each module owns its route prefix, event namespace, RBAC permission prefix, offline sync posture, and AI governance classification.
- **Isomorphic Shared Contracts (`src/shared/*`)**: Both frontend (React 19 + Vite) and backend (Node.js + Express) import identical precision helpers, API envelopes, event envelopes, and security guard types.
- **Deterministic Numeric Precision**:
  - Monetary values use branded `bigint` values in **paisa** (`1.00` major unit = `100n` paisa). Decimal string parsing rejects inputs exceeding 2 decimal places and avoids floating-point conversion.
  - Quantities use branded `bigint` values scaled by `QUANTITY_SCALE = 1000` (`1.000` unit = `1000n`).
  - Allocation uses largest-remainder integer division with index tie-breaking so allocated shares always sum exactly to the input total.
- **AI Authority Boundary**: `AI_AUTHORITY_MODE` is strictly validated as `advisory_only`. The shared RBAC guard (`evaluateGovernanceGuard`) denies any state-mutating request originating from an `ai_agent` actor regardless of permission list.
- **Dual-Database Roles (Skeletons Only)**:
  - PostgreSQL (`server/db/drizzle.postgres.config.ts`) is designated authoritative.
  - SQLite (`server/db/drizzle.sqlite.config.ts`) is designated offline buffer.
  - Neither schema directory defines invented tables, and no live DB connection is attempted or claimed.

## Unresolved Main-Project Compatibility Requirements
Original DISTROVA reference files are **not present** in this workspace. All items below remain unresolved until the main-project files (with secrets redacted) are supplied for reconciliation:
1. **Dependencies & scripts**: Exact `package.json` and lockfile versions (`package-lock.json` / `bun.lock` / `pnpm-lock.yaml`).
2. **Drizzle & database layer**: Pinned versions of `drizzle-orm`, `drizzle-kit`, PostgreSQL driver (`pg` / `@types/pg` / `postgres`), SQLite driver (`better-sqlite3`, `sql.js`, `node:sqlite`, or `@libsql/client`), `drizzle.config.ts`, and migration journal layout (`meta/_journal.json`).
3. **PostgreSQL schema conventions**: Existing tables, primary-key strategy (`uuid` / `serial` / `bigserial` / `text`), tenant-ID column name/type, timestamps, soft-delete flags, and foreign-key naming.
4. **Environment variable names**: Whether main DISTROVA uses `POSTGRES_*`, `SQL_*`, or `DATABASE_URL` (and exact SQLite path variable name).
5. **Auth, RBAC & tenant isolation**: Authentication provider/middleware, session/JWT claims structure, role and permission code format, and row-level scoping / PostgreSQL RLS rules.
6. **API & event contracts**: Existing Express response/error JSON envelopes, pagination params, `Idempotency-Key` header/table behavior, and event bus / outbox schema.
7. **Precision & offline-sync implementations**: Existing paisa rounding/serialization rules, `QUANTITY_SCALE = 1000` helpers, and offline SQLite sync queue / conflict-resolution logic.

## Environment Limitations
- No live PostgreSQL server or provisioned SQLite driver is attached in this workspace.
- `/api/health` and the UI explicitly report `not_connected_unverified` for both engines.
- ORM and database drivers remain intentionally uninstalled until exact versions from the main DISTROVA project are confirmed.
