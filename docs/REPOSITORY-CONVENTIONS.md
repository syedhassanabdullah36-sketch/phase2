# DISTROVA — Repository & Workspace Conventions

**Task Reference:** `F1.01` — Repository & Workspace Foundation  
**Architecture Posture:** Single-package modular monolith (`package.json` at repository root; no nested workspaces)  
**Runtime Baseline:** Node.js `v22.24.0`, npm `10.9.9`, TypeScript `7.0.2`, Vite `8.3.0`, React `19`, Express `4`

---

## 1. Directory Separation

| Path | Responsibility | Rules |
| --- | --- | --- |
| `src/shared/` | Isomorphic contracts, validators, precision helpers (`money.ts`, `quantity.ts`), constants, domain manifests, security guards | Zero Node-only/DB imports; zero `Date.now()`/`Math.random()` in pure contract/validator modules. Do **not** add `P5`–`P11` modules to `src/shared/index.ts` (deep-import only). |
| `src/components/` | React UI components | No direct server/database imports. |
| `src/services/` | Browser API clients | Use `API_BASE_PATH` and shared envelopes. |
| `src/App.tsx`, `src/main.tsx`, `src/index.css` | Frontend SPA entrypoint & Tailwind v4 CSS | Import Tailwind via `@import "tailwindcss";`. |
| `server/` | Express backend (`app.ts`, `config/`, `db/`, `events/`, `middleware/`, `modules/`, `routes/`, `sales/`, `warehouse/`) | Mount domain boundaries via `server/modules/*`; keep `server.ts` as root dev/build entry. |
| `server/db/` | Dual-database configuration skeletons (`postgres` authoritative, `sqlite` offline) and `unitOfWork.ts` | Do not assume live PostgreSQL (`realPostgresVerified = false` until `IR-01` completes). |
| `tests/` | **All** automated `*.test.ts` files | Never place `*.test.ts` inside `src/` or `server/`. Dynamically discovered by `scripts/run-all-tests.mjs`. |
| `scripts/` | Deterministic repository tooling (`run-all-tests.mjs`, `verify-workspace.mjs`) | Zero external dependencies; Node ESM (`.mjs`). |
| `docs/` | Maintained operational/engineering guides (`COMPATIBILITY_NOTES.md`, `REPOSITORY-CONVENTIONS.md`) | Historical phase specs & acceptance reports currently remain at repository root (`WP1-OD-10` pending). |

---

## 2. Single-Package & Configuration Rules

1. **No nested workspaces:** Maintain exactly **one** root `package.json`, **one** `tsconfig.json`, and **one** `vite.config.ts`. Do not add `pnpm-workspace.yaml`, `lerna.json`, `nx.json`, `turbo.json`, `rush.json`, or nested `package.json` files without formal architecture approval.
2. **Path alias parity:** `tsconfig.json` `compilerOptions.paths["@/*"]` (`["./*"]`) and `vite.config.ts` `resolve.alias["@"]` (`path.resolve(__dirname, '.')`) must remain aligned.
3. **TypeScript module rules:** Keep `strict: true`, `noEmit: true`, and `allowImportingTsExtensions: true`. Use explicit `.ts`/`.tsx` extensions in relative imports matching existing modules.
4. **Formatting:** `.editorconfig` standardizes UTF-8, LF line endings, 2-space indentation, final newline, and trailing whitespace trimming (disabled for Markdown).
5. **Environment variables:** Never commit secrets in `.env*`. Every entry in `.env.example` must have an empty value (`KEY=`).

---

## 3. Standard Commands

| Command | Purpose |
| --- | --- |
| `npm run verify:workspace` | Runs `scripts/verify-workspace.mjs` to validate layout, config alignment, conflicts, `.env.example` safety, test hygiene, and preserved boundaries. |
| `npm run lint` | Runs `tsc --noEmit`. |
| `npm run build` | Builds frontend (`vite build`) and bundles Node 22 ESM server (`dist/server.js` via `esbuild`). |
| `npm run test` | Legacy fixed 23-file subset — **intentionally preserved** so `OBS-P3713-02` stays honestly tracked in `tests/domainDependencyGraph.test.ts`. |
| `npm run test:start` | Production bundle startup smoke test (`tests/startup.test.ts`). |
| `npm run test:p5` | P5 contract & reliability test group. |
| `npm run test:all` | Builds and dynamically runs **all** `tests/*.test.ts` files via `scripts/run-all-tests.mjs`. |

---

## 4. Preserved Governance & Safety Boundaries

- **Shared barrel isolation:** `src/shared/index.ts` remains untouched for legacy exports only; `P5`–`P11` contracts use direct deep imports.
- **Exact numeric invariants:** `BigInt` paisa currency (`PAISA_PER_UNIT = 100`) and `QUANTITY_SCALE = 1000`.
- **AI authority:** `AI_AUTHORITY_MODE=advisory_only`; autonomous ledger/stock mutations are prohibited.
- **Active safety locks:** `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, and `OBS-P3713-02` remain intact.

---

## 5. Open Repository Decisions (Not Changed by F1.01)

- **`OD-IR-08` (Lockfile alignment):** `bun.lock` is present without `package-lock.json`. Do not delete or regenerate lockfiles until owner signs off on npm vs. Bun.
- **`OD-IR-10` / `NO_GIT_REPO`:** `.git` is absent in this workspace snapshot. Use SHA-256 baseline diffs for change verification until Git is initialized by the owner.
- **`WP1-OD-10` (Docs location):** Existing phase reports/specs (`*.md`) remain at repository root rather than moving them into `docs/` without approval.
- **`OBS-P3713-02`:** `package.json` `scripts.test` intentionally stays at 23 registered files; use `npm run test:all` (`scripts/run-all-tests.mjs`) for full discovery.
