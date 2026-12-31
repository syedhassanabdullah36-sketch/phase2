# Contributing to DISTROVA Phase 2

Before making changes, read:
- `docs/REPOSITORY-CONVENTIONS.md` (layout, single-package rules, commands)
- `docs/REPOSITORY-GOVERNANCE.md` (authorization, review, sensitive paths, and open decisions)
- `SECURITY.md` (secret handling, AI authority boundary, security-critical paths)

## Repository Status Note

This workspace snapshot currently operates in **`NO_GIT_REPO`** mode (`OD-IR-10`). Git hosting controls (branch protection, mandatory PR review, active `CODEOWNERS` enforcement, CI merge gates) are **not active** here until the Repository Administrator connects the authoritative Git repository.

## Required Workflow

1. **Stay within authorized scope:** Reference the task/work-package ID (e.g., `F1.02`, `P10.xx`) and any linked decision ID (`OD-IR-*`, `OD-*`, `P5-OD-*`–`P8-OD-*`). Do not start subsequent tasks or ratify open owner decisions silently.
2. **Preserve protected boundaries:** Check Tier A/B/C sensitive paths in `docs/REPOSITORY-GOVERNANCE.md`. Do not modify:
   - `src/shared/index.ts` (legacy barrel only — deep-import `P5`–`P11`)
   - `DELIVERY_LOCK_SUB_TIER = '5.75'` (`src/shared/deliveryContracts.ts`)
   - `WAREHOUSE_POSTING_DISABLED` guard
   - `server/db/unitOfWork.ts` (`realPostgresVerified = false`)
   - `package.json` `scripts.test` (`23`-file lock per `OBS-P3713-02`)
   - `bun.lock` (`OD-IR-08` pending owner decision)
3. **Zero secrets & zero fabricated ownership:** Never commit `.env` files, API keys, tokens, credentials, or private keys. Keep `.env.example` empty-valued (`KEY=`). Do not add unverified handles or placeholder names to `.github/CODEOWNERS`.
4. **Formatting & placement:** Follow `.editorconfig` (UTF-8, LF, 2-space indent). Place all `*.test.ts` files inside `tests/`. Keep a single root `package.json`, `tsconfig.json`, and `vite.config.ts`.
5. **Run local verification before submitting:**
   ```bash
   npm run verify:workspace
   npm run verify:governance
   npm run lint
   npm run build
   npx tsx --test tests/workspaceFoundation.test.ts tests/repositoryGovernance.test.ts tests/domainDependencyGraph.test.ts
   ```
   For broad cross-module changes, run `npm run test:all`.
6. **Traceability:** Complete `.github/PULL_REQUEST_TEMPLATE.md` when using Git hosting. While `NO_GIT_REPO` persists, record a SHA-256 baseline diff (added/modified/removed counts) in the task report.
7. **Independent human review:** All changes require review by an independent human reviewer (not the author). AI assistants may draft changes but **cannot** approve or authorize merges (`AI_AUTHORITY_MODE=advisory_only`).
