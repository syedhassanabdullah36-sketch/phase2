# DISTROVA — Package & Dependency Governance (`f1.13.v1`)

Machine-readable source of truth: `docs/dependency-governance-policy.json`  
Validator: `npm run verify:dependencies` (`scripts/verify-dependencies.mjs`), integrated into `scripts/verify-architecture.mjs`.

## 1. Purpose & Constraints Preserved
This policy enforces dependency classifications, approved manifest baselines, prohibited package/spec rules, license checks, lockfile consistency, and supply-chain controls across DISTROVA without adding, upgrading, downgrading, or removing any packages.

- `package.json` manifests (`9` `dependencies`, `9` `devDependencies`, `0` `optionalDependencies`) and `bun.lock` (`68,303` bytes, `292` package entries) remain **intact**.
- `OD-IR-08` remains open — `package-lock.json` is **not** generated and `bun.lock` is **not** replaced without an evidence-based owner decision.
- `scripts.test` remains locked at `23` files (`OBS-P3713-02`), and `NO_GIT_REPO` / `PENDING_OWNER_ASSIGNMENT` (`OD-IR-10`) remain honestly disclosed.

## 2. Dependency Classifications
- **`PRODUCTION` (`dependencies`, `9`):** `@google/genai`, `@tailwindcss/vite`, `@vitejs/plugin-react`, `lucide-react`, `react`, `react-dom`, `vite`, `express`, `dotenv`.
- **`DEVELOPMENT` (`devDependencies`, `9`):** `@types/node`, `@types/react`, `@types/react-dom`, `autoprefixer`, `esbuild`, `tailwindcss`, `tsx`, `typescript`, `@types/express`.
- **`OPTIONAL` (`optionalDependencies`, `0`):** None declared.
- **`PROHIBITED`:** Known-deprecated/high-risk packages (`request`, `node-uuid`, `colors`, `faker`, `event-stream`, `left-pad`, `lodash.template`, `eval`, `vm2`) and unsafe specifiers (`*`, `latest`, `next`, `canary`, `>=0.0.0`, `http(s)://`, `git+`, `github:`, `file:`, `link:`).

## 3. Change Control & Approval Requirements
Every dependency change (`add`, `upgrade`, `remove`, `replace`) requires owner approval (`PENDING_OWNER_ASSIGNMENT` under `OD-IR-10`), `F1.05` change classification, and verifiable evidence:
- **Add:** Functional necessity proof, license check, maintenance/advisory screening, lockfile plan, and updating `approvedDirectManifest`.
- **Upgrade:** Changelog review (breaking-change assessment), lockfile diff, and passing build/lint/tests/validators.
- **Remove:** Repository-wide usage proof and explicit approval (no silent removals).
- **Replace:** Security/license/API comparison plus migration and rollback plan.

## 4. Core Governance Policies
- **Version Pinning & Semver:** Wildcard, dist-tag, URL, git, `file:`, and `link:` specs are blocked. All `18` existing packages keep their baseline `^` caret specs to avoid silent manifest churn.
- **Lockfile Alignment (`OD-IR-08`):** `bun.lock` (`lockfileVersion: 2`, `configVersion: 1`, `292` package entries) matches `18/18` declared specs in `package.json`. Competing unsanctioned lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) are flagged unless `OD-IR-08` is formally decided.
- **Direct vs. Transitive:** Application code may only import direct dependencies declared in `package.json`. Zero `overrides`/`resolutions` exist.
- **Duplicate & Unused Packages:** Duplicate direct packages across `dependencies` and `devDependencies` are forbidden (`0` present). `@google/genai` and `autoprefixer` are honestly tracked as unreferenced and retained pending owner decision.
- **License Restrictions:** Allowed permissive OSI licenses: `MIT`, `Apache-2.0`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `Unlicense`. All `18/18` installed direct packages satisfy this policy (`MIT`, `Apache-2.0`, `ISC`, `BSD-2-Clause`). Strong copyleft requires explicit sign-off.
- **Supply Chain & Provenance:** Integrity hashes in lockfile required; remote registry/CI CVE scanning is not yet automated (`NO_GIT_REPO`, `OD-IR-10`).
- **Unauthorized Install Prevention:** Any unlisted direct package, version drift from `approvedDirectManifest`, or prohibited spec fails `npm run verify:dependencies` and `npm run verify:architecture`.

## 5. Open Gaps & Risks (`DEP-GAP-01`–`DEP-GAP-06`)
- `DEP-GAP-01`: Package manager & lockfile alignment undecided (`OD-IR-08`).
- `DEP-GAP-02`: No `engines` or `packageManager` field pinned in `package.json`.
- `DEP-GAP-03`: All `18` direct packages use `^` caret ranges rather than exact pins.
- `DEP-GAP-04`: Unreferenced packages (`@google/genai`, `autoprefixer`) retained pending owner approval.
- `DEP-GAP-05`: Build-time plugins (`@tailwindcss/vite`, `@vitejs/plugin-react`, `vite`) sit in `dependencies`.
- `DEP-GAP-06`: No automated CI CVE/provenance scanning, remote Git hosting, or named human owners (`OD-IR-10`).
