# DISTROVA — Secure Configuration & Environment Validation (F1.16)

Authoritative machine-readable policy: `docs/environment-config-policy.json` (`f1.16.v1`).
Automated validator: `node scripts/verify-env-config.mjs` (`npm run verify:env`), integrated into `scripts/verify-architecture.mjs` under rule ID `ENV_CONFIG`.

## 1. Environment Classifications

| Classification | `NODE_ENV` | Accepted by `server/config/env.ts` | Purpose | Local Defaults | Strict Secrets / TLS |
| --- | --- | --- | --- | --- | --- |
| `DEVELOPMENT` | `development` | Yes | Local developer runtime with Vite middleware and optional local PostgreSQL or SQLite offline storage. | Allowed | Not enforced |
| `TEST` | `test` | Yes | Automated test suites using synthetic fixtures and isolated temporary paths. | Allowed | Not enforced |
| `STAGING` | `staging` | **No** (`ENV-GAP-01`) | Pre-production verification environment mirroring production rules. | Prohibited | Required (target) |
| `PRODUCTION` | `production` | Yes | Live runtime serving bundled assets via `dist/server.js`. | Prohibited | Required (target; see `ENV-GAP-02`, `ENV-GAP-03`) |

## 2. Configuration Loading Order & Precedence

1. **Runtime `process.env` (highest precedence):** Host- or container-injected variables always override `.env`.
2. **Local `.env` via `import 'dotenv/config'`:** Loaded at the top of `server.ts` for local development only; ignored by `.gitignore` (`.env*`, with `!.env.example`).
3. **Safe non-secret defaults in `server/config/env.ts` (lowest precedence):** Allowed only for non-secret local defaults; secrets must never have hardcoded defaults.

`server.ts` invokes `loadServerEnv(process.env)` **before** mounting Express routes or Vite middleware so invalid configuration fails fast prior to listening on a port. Startup logging emits only `port` and `nodeEnv`.

## 3. Variable Registry (14 Variables: 11 `.env.example` + 3 Runtime/Build)

| Variable | Classification | In `.env.example` | Loaded by `loadServerEnv` | Type | Default | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `AI_AUTHORITY_MODE` | `NON_SECRET_CONFIG` | Yes | Yes | enum (`advisory_only`) | `advisory_only` | `server/config/env.ts` |
| `ALLOWED_ORIGINS` | `PUBLIC_CONFIG` | Yes | Yes | comma-separated HTTP/HTTPS origins | `[]` | `server/config/env.ts` |
| `GEMINI_API_KEY` | `SECRET` | Yes | **No** (`ENV-GAP-02`) | secret string | none | `.env.example` |
| `POSTGRES_DB` | `NON_SECRET_CONFIG` | Yes | Yes | string | `distrova_phase2_dev` | `server/config/env.ts` |
| `POSTGRES_HOST` | `NON_SECRET_CONFIG` | Yes | Yes | hostname | `localhost` | `server/config/env.ts` |
| `POSTGRES_PASSWORD` | `SECRET` | Yes | Yes (`passwordConfigured` only) | secret string | none | `server/config/env.ts` |
| `POSTGRES_PORT` | `NON_SECRET_CONFIG` | Yes | Yes | integer `1..65535` | `5432` | `server/config/env.ts` |
| `POSTGRES_SSL` | `NON_SECRET_CONFIG` | Yes | Yes | boolean (`true/1/false/0`) | `false` | `server/config/env.ts` |
| `POSTGRES_USER` | `NON_SECRET_CONFIG` | Yes | Yes | string | `""` | `server/config/env.ts` |
| `SESSION_SIGNING_SECRET` | `SECRET` | Yes | **No** (`ENV-GAP-02`) | secret string | none | `.env.example` |
| `SQLITE_OFFLINE_PATH` | `NON_SECRET_CONFIG` | Yes | Yes | filesystem path | `./data/distrova-offline.sqlite` | `server/config/env.ts` |
| `NODE_ENV` | `PUBLIC_CONFIG` | No | Yes | enum (`development\|test\|production`) | `development` | `server/config/env.ts` |
| `PORT` | `PUBLIC_CONFIG` | No | Yes | integer `1..65535` | `3000` | `server/config/env.ts` |
| `DISABLE_HMR` | `NON_SECRET_CONFIG` | No | No (build/dev tooling) | boolean flag | `false` | `vite.config.ts` |

Note: `NODE_ENV`, `PORT`, and `DISABLE_HMR` are documented without mutating `.env.example`.

## 4. Secret Handling & Frontend Boundary Rules

- **No secrets in source, logs, or committed env files:** Validator scans `src/`, `server/`, `server.ts`, and `vite.config.ts` for high-confidence API key, private key, and hardcoded PostgreSQL credential URL patterns. Error messages report only `file:line` and rule ID—never matched values.
- **Empty `.env.example` placeholders:** Every `.env.example` entry must remain empty, registered in `variableRegistry`, non-duplicated, and non-deprecated.
- **Zero frontend secret exposure:** `src/` currently reads zero `import.meta.env.*` or `process.env.*` variables. The validator blocks any `process.env.*` reference in `src/`, any `import.meta.env.*` referencing a non-`VITE_` or secret-named variable, and any `vite.config.ts` `define` entry referencing `GEMINI_API_KEY`, `SESSION_SIGNING_SECRET`, or `POSTGRES_PASSWORD`.
- **Boolean-only password exposure:** `loadServerEnv` exposes `postgres.passwordConfigured` and never returns raw `POSTGRES_PASSWORD`.
- **`.gitignore` & stray env hygiene:** `.gitignore` must ignore `.env*` while preserving `!.env.example`, and no live `.env` / `.env.local` / `.env.staging` / `.env.production` files may be present in the workspace root.

## 5. Automated Checks (`scripts/verify-env-config.mjs`)

1. `env_policy_schema`: Validates `policyVersion`, all 4 environments, loading precedence, `frontendSecretExposureAllowed: false`, `variableRegistry`, and `unresolvedGaps`.
2. `env_example_safety`: Ensures `.env.example` exists, all values are empty, no duplicates, no unknown/unregistered keys, no deprecated keys, and complete alignment with `inEnvExample: true` entries.
3. `gitignore_and_env_hygiene`: Verifies `.env*` and `!.env.example` in `.gitignore` and rejects stray root `.env*` files.
4. `frontend_secret_boundary`: Rejects `process.env.*` and unsafe `import.meta.env.*` in `src/`, and prohibited secret keys in `vite.config.ts` `define`.
5. `source_secret_leakage_scan`: Scans source files for API keys, private key headers, and hardcoded DB credential URLs without echoing matches.
6. `server_env_loader_integrity`: Confirms `server/config/env.ts` exports `loadServerEnv`, enforces `AI_AUTHORITY_MODE`, exposes `passwordConfigured` only, throws on invalid input, and is called by `server.ts`.

## 6. Known Open Gaps (`ENV-GAP-01`–`ENV-GAP-06`)

- **`ENV-GAP-01` (medium):** `parseNodeEnv()` in `server/config/env.ts` accepts `development | test | production` only (`staging` not yet accepted).
- **`ENV-GAP-02` (high):** `GEMINI_API_KEY` and `SESSION_SIGNING_SECRET` are declared in `.env.example` but not yet parsed/enforced at startup by `loadServerEnv()`.
- **`ENV-GAP-03` (high):** `POSTGRES_SSL` defaults to `false`, `POSTGRES_HOST` to `'localhost'`, and `POSTGRES_DB` to `'distrova_phase2_dev'` even when `NODE_ENV=production` (`realPostgresVerified=false`, `OD-IR-01..06`).
- **`ENV-GAP-04` (medium):** `ALLOWED_ORIGINS` silently drops `*` entries rather than rejecting them in staging/production, and no encryption-key variable is yet wired.
- **`ENV-GAP-05` (medium):** No centralized secret-manager integration, rotation workflow, or runtime log-redaction middleware exists yet.
- **`ENV-GAP-06` (low):** `.github/workflows/governance-check.yml` remains staged/inactive and human owner handles remain pending under `NO_GIT_REPO` (`OD-IR-10`).
