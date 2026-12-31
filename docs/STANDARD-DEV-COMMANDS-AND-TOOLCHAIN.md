# DISTROVA — Standard Development Commands & Toolchain (F1.17)

Authoritative machine-readable registry: `docs/toolchain-command-registry.json` (`f1.17.v1`).
Automated validator: `node scripts/verify-toolchain.mjs` (`npm run verify:toolchain`), integrated into `scripts/verify-architecture.mjs` under rule ID `TOOLCHAIN`.

## 1. Runtime & Installed Toolchain Compatibility

Verified directly from the workspace runtime:

| Component | Observed Version | Policy / Range | Role |
| --- | --- | --- | --- |
| Node.js | `v22.24.0` | Major `22` (matches CI `node-version: '22'`) | Runtime & `node:test` runner |
| npm | `10.9.9` | Script runner | Runs `package.json` commands; staged CI install |
| Bun | `1.4.5` | Lockfile owner | Owns authoritative `bun.lock` (`OD-IR-08`) |
| TypeScript (`tsc`) | `7.1.2` | `^7.0.2` (`strict: true`, `noEmit: true`) | Type checking (`npm run lint`) |
| `tsx` | `4.23.18` | `^4.21.0` | Runs `server.ts` in dev and `node:test` suites |
| Vite | `8.4.6` | `^8.3.0` | Frontend dev middleware & production build |
| esbuild | `0.25.12` | `^0.25.0` | Bundles `server.ts` → `dist/server.js` |

Module format: ESM (`"type": "module"`). Authoritative lockfile: `bun.lock` (competing `package-lock.json`, `yarn.lock`, and `pnpm-lock.yaml` are prohibited).

**Tools NOT installed (recorded honestly, no false claims):** `eslint`, `prettier`, `biome`, `vitest`, `jest`.

## 2. Canonical Command Categories (27 `package.json` Scripts)

| Category | Commands | Scope |
| --- | --- | --- |
| **Development Startup** | `dev`, `preview` | `local_dev` |
| **Production Build** | `build`, `start`, `clean` *(pre-existing build-output only)* | `ci` / `production_ops` / `local_dev` |
| **TypeScript Checking** | `lint` (`tsc --noEmit`) | `ci` |
| **Lint & Static Analysis** | `verify:types`, `verify:quality` | `verification` |
| **Unit & Integration Tests** | `test` *(23 legacy files, `OBS-P3713-02`)*, `test:start`, `test:p5` | `ci` |
| **Full Test Discovery** | `test:all` (`npm run build && node scripts/run-all-tests.mjs`) | `ci` |
| **Architecture & Governance** | `verify:workspace`, `verify:governance`, `verify:architecture`, `verify:ownership`, `verify:standards`, `verify:interactions`, `verify:internal-apis`, `verify:contracts`, `verify:versioning`, `verify:sync`, `verify:events`, `verify:transactions`, `verify:toolchain` | `verification` |
| **Security & Dependency Checks** | `verify:dependencies`, `verify:env` | `verification` |

All verification and test scripts are deterministic, reproducible, non-destructive, and fail closed with a non-zero exit code on violation.

## 3. Single Developer Verification Workflow

Run in order; stop on the first non-zero exit code:

1. `npm run verify:toolchain` — verify script declarations, tool availability, lockfile hygiene, and absence of unsafe operations.
2. `npm run verify:workspace && npm run verify:governance && npm run verify:standards` — standalone foundation checks.
3. `npm run verify:architecture` — umbrella validator cascading `F1.04` and `F1.06`–`F1.17`.
4. `npm run lint` — strict no-emit TypeScript verification (`tsc --noEmit`).
5. `npm run build` — Vite frontend build + esbuild server bundle (`dist/server.js`).
6. `npm run test:all` — rebuild and dynamically execute every `tests/*.test.ts` file sorted by code-unit order.

## 4. Environment Separation

- **Local Development:** `npm run dev` (`tsx server.ts` with Vite middleware), `npm run preview`, and pre-existing `npm run clean` (`rm -rf dist server.js`, build output only).
- **CI Verification:** `lint`, `build`, test commands, and all 17 `verify:*` validators. Note: `.github/workflows/governance-check.yml` remains staged/inactive under `NO_GIT_REPO` (`OD-IR-10`).
- **Production Operations:** `npm start` (`NODE_ENV=production node dist/server.js`), requiring a prior `npm run build` and validated runtime environment variables.

## 5. Prohibited Unsafe Operations

`scripts/verify-toolchain.mjs` rejects any `package.json` script containing:
- `rm -rf` outside the exact allowlisted pre-existing `clean` script (`rm -rf dist server.js`).
- Destructive git commands (`git reset --hard`, `git clean -fd`, `git push --force` / `-f`).
- Destructive SQL commands (`DROP DATABASE`, `DROP TABLE`, `TRUNCATE TABLE`).
- Remote pipe-to-shell patterns (`curl ... | sh`, `wget ... | bash`).
- Privilege escalation / unsafe flags (`sudo `, `npm audit fix --force`, `NODE_TLS_REJECT_UNAUTHORIZED=0`).
- Any drift in `scripts.test` file count (must stay at `23`, `OBS-P3713-02`) or missing `scripts/run-all-tests.mjs` invocation in `test:all`.

## 6. Known Open Gaps (`TC-GAP-01`–`TC-GAP-06`)

- **`TC-GAP-01` (medium):** `eslint`, `prettier`, and `biome` are not installed (aligns with `SA-GAP-01`).
- **`TC-GAP-02` (medium):** `.github/workflows/governance-check.yml` is staged/inactive (`NO_GIT_REPO`) and invokes `F1.01`–`F1.05` standalone scripts only (though `verify-architecture.mjs` cascades `F1.04` and `F1.06`–`F1.17`).
- **`TC-GAP-03` (medium):** `bun.lock` (`bun 1.4.5`) vs `npm` command duality preserved intentionally under `OD-IR-08`.
- **`TC-GAP-04` (low):** `package.json` does not yet declare an explicit `engines` field.
- **`TC-GAP-05` (low):** `scripts.test` pins `23` legacy files (`OBS-P3713-02`); full discovery uses `npm run test:all`.
- **`TC-GAP-06` (medium):** No automated CVE/SBOM scanner is wired into the local zero-dependency toolchain.
