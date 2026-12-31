# DISTROVA — Repository Governance & Access Control Policy

- **Task Reference:** `F1.02` — Repository Governance & Access Control
- **Predecessor:** `F1.01` — Repository & Workspace Foundation (`ACCEPTED — PASS`)
- **Repository Snapshot Status:** **`NO_GIT_REPO`** (`.git` directory absent; tracked via `IR-00.02` `OD-IR-10`)
- **Hosting Status:** **No active Git hosting connection in this workspace** (branch protection, CODEOWNERS enforcement, and CI required-check gates are **NOT active** until connected by the Repository Administrator).

This policy defines actionable governance, ownership, review, traceability, and security-control rules compatible with the existing single-package modular-monolith repository (`docs/REPOSITORY-CONVENTIONS.md`). **Zero people, teams, GitHub handles, or approvals are invented or assumed.**

---

## 1. Authorized Changes & Role-Based Ownership

Named individuals and GitHub handles are **not yet assigned** in this repository snapshot. Authority is defined strictly by the verified **governance roles** recorded in `IR-00.02-OWNER-AUTHORIZATION-AND-DECISION-REGISTER.md` and `IR-00.03-HANDOFF-AND-NEXT-ACTION-REPORT.md`:

| Role | Scope of Authority | Referenced Decision / Policy IDs |
| --- | --- | --- |
| **Repository Owner / CI Owner (Repository Admin)** | Git repository connection, `.git` baseline, branch protection, CODEOWNERS handle binding, CI required checks, lockfile alignment, `EGRS`/`PEQ`/`BPERF-01`/`I1–I14` artifact disposition | `OD-IR-08`, `OD-IR-10` (`EG-08`, `EG-09`) |
| **Technical Owner / Lead Engineer** | Modular-monolith architecture, TypeScript/Vite/build configs, shared contract boundaries, database stack, migration runner, Tier 0 schema contract | `OD-IR-01`..`04`, `OD-IR-06`, `OD-IR-08`, `OD-IR-10`, `OD-IR-T0` |
| **Security Owner** | Tenant isolation, RLS/RBAC posture, security-critical shared/server modules, secret handling, PII minimization (`INV-PII-01`), audit redaction, security exceptions | `OD-IR-03`, `OD-IR-06`, `OD-IR-09`, `P6-OD-09` |
| **Platform Lead / DevOps (Infrastructure Admin)** | Hosting/networking topology, disposable CI PostgreSQL provisioning, backup/DR infrastructure, secret-manager integration | `OD-IR-01`, `OD-IR-05` |
| **Product Owner** | Product scope, `P2.4` `tradepilot-ai` compatibility decision, roadmap alignment | `OD-IR-04` |
| **Business / Operations / Finance / Legal / HR / Quality Owners** | Domain business policies (separate from infrastructure approvals — never bundled into technical PRs) | `OD-01..10`, `P5-OD-01..13`, `P6-OD-01`, `P6-OD-06..10`, `P7-OD-01..03`, `P8-OD-01..04` |

### Rules for Change Authorization
1. **No self-ratified policy:** Engineering changes may implement fail-closed defaults only; they must never silently ratify open owner decisions (`OD-IR-*`, `OD-*`, `P5-OD-*`, `P6-OD-*`–`P8-OD-*`).
2. **No fabricated ownership:** `.github/CODEOWNERS` ships as a **comment-only governed template** with zero active `@owner` assignments until the Repository Owner binds verified handles after `OD-IR-10`.
3. **AI authority boundary:** Per `AI_AUTHORITY_MODE=advisory_only` (`src/shared/constants.ts`), AI actors may draft/propose code or documentation but are **permanently prohibited** from approving PRs, authorizing owner decisions, changing repository permissions, or mutating protected ledgers/stock autonomously.

---

## 2. Protected Branches & Merge Requirements *(Target Policy — NOT YET ACTIVE)*

Because this workspace has **`NO_GIT_REPO`** and no connected Git hosting provider, **branch protection is NOT active** here. When the Repository Administrator connects the authoritative Git remote (`OD-IR-10`), configure the following controls on the default integration branch (`main` or designated protected branch) and any release branches:

1. **Direct pushes blocked:** Zero direct pushes; all changes arrive via Pull Request (PR).
2. **Force-push & branch deletion blocked:** Permanently disabled on protected branches.
3. **Required status checks (passing before merge):**
   - `node scripts/verify-workspace.mjs` (`npm run verify:workspace`)
   - `node scripts/verify-governance.mjs` (`npm run verify:governance`)
   - `npm run lint` (`tsc --noEmit`)
   - `npm run build` (`vite build && esbuild server.ts`)
   - Relevant automated test suites (`tests/workspaceFoundation.test.ts`, `tests/repositoryGovernance.test.ts`, `tests/domainDependencyGraph.test.ts`, plus domain tests or `npm run test:all`).
4. **Up-to-date branch & conversation resolution:** Require branch to be up to date with base and all review threads resolved before merge.
5. **Signed commits / tags (recommended):** Require signed commits/tags for release baselines once contributor GPG/SSH signing is provisioned by the Repository Owner.
6. **Admin bypass restriction:** Enforce rules for administrators where supported; any emergency break-glass override must be documented in an audit ticket with timestamp, actor, justification, and post-change review.

---

## 3. Pull Request Review & Approval Policy

1. **Independent human review:** Every change to production code, shared contracts, server modules, build configs, scripts, or governance files requires **at least 1 independent human approval** from a reviewer other than the author (addresses the `S20-IND-01` self-review gap).
2. **Two-person / role-specific review for critical paths:** Changes touching Tier A security-critical or protected-boundary paths (§5) require review from the accountable role (Technical Owner and/or Security Owner) once assigned.
3. **Stale approval dismissal:** New commits pushed after approval must dismiss prior approvals on Git hosting.
4. **Zero AI approvals:** Automated bots or AI assistants cannot satisfy required human approval counts.
5. **Draft vs. Ready:** PRs must complete `.github/PULL_REQUEST_TEMPLATE.md` before requesting review.

---

## 4. Change Traceability & Accountability

Every change must preserve verifiable traceability from requirement to artifact:

- **Task & Decision IDs:** Reference the authorized work item (e.g., `F1.02`, `P10.xx`, `IR-xx`) and any applicable decision ID (`OD-IR-*`, `OD-*`, `P5-OD-*`–`P8-OD-*`).
- **Scope fidelity:** State exact files created, modified, and deleted; stop cleanly at the authorized task boundary.
- **Honest verification evidence:** Record exact commands run and actual outcomes (pass/fail counts, warnings, skipped checks, and blockers). Never report unrun or hosting-dependent controls as passing.
- **Interim integrity mode (`NO_GIT_REPO`):** While `.git` is absent (`OD-IR-10`), record pre-change and post-change **SHA-256 baseline diffs** (excluding `node_modules`, `dist`, `.git`) showing unchanged, added, modified, and removed counts, then remove temporary diff manifests from `/tmp`.
- **Target Git mode (post-`OD-IR-10`):** Linear or merge-commit PR history linked to review approvals, commit SHAs, CI run logs, and immutable baseline tags.
- **Historical report immutability:** Prior milestone reports (`P2.4`–`P11.02`, `WP1.01`, `IR-00.*`, `F1.01`, etc.) are historical audit records and must not be silently rewritten.

---

## 5. Sensitive, Protected & Security-Critical File Paths

Changes to any path below are classified as **sensitive / protected** and require explicit justification, targeted verification, and designated-role approval once CODEOWNERS handles are bound:

### Tier A — Security, Tenant Isolation, Safety Locks & Governance Control Plane
- `src/shared/security.ts`, `src/shared/securityTenantIsolationContracts.ts`, `src/shared/tenantAuthorizationBoundaryAssessment.ts`
- `src/shared/partySecurityAuditContracts.ts`, `src/shared/partySecurityAuditValidators.ts`
- `src/shared/territorySecurityContracts.ts`, `src/shared/territorySecurityValidators.ts`
- `src/shared/vanSecurityAssuranceContracts.ts`, `src/shared/vanSecurityAssuranceValidators.ts`
- `server/config/*`, `server/middleware/*`, `server/db/*` (incl. `server/db/unitOfWork.ts` where `realPostgresVerified = false`)
- `.env.example`, `.gitignore`, `metadata.json`
- `.github/*`, `scripts/*`, `docs/REPOSITORY-GOVERNANCE.md`, `SECURITY.md`, `CONTRIBUTING.md`

### Tier B — Architectural Boundaries, Shared Contracts & Locked Baselines
- `src/shared/index.ts` (legacy barrel isolation — zero `P5`–`P11` exports; deep-import only)
- `src/shared/constants.ts` (`DomainId`, `QUANTITY_SCALE = 1000`, `PAISA_PER_UNIT = 100`, `AiAuthorityLevel`)
- `src/shared/domains.ts` (canonical 5-domain manifest)
- `src/shared/deliveryContracts.ts`, `src/shared/delivery*.ts`, `src/shared/proofOfDelivery*.ts` (`DELIVERY_LOCK_SUB_TIER = '5.75'`)
- `src/shared/party*.ts`, `src/shared/outlet*.ts`, `src/shared/customerRelationship*.ts`, `src/shared/supplierRelationship*.ts`
- `server/modules/core-distribution/inventory/*` (`StockLedgerService`, `WAREHOUSE_POSTING_DISABLED`)

### Tier C — Build, Dependencies, Workspace & Test-Gate Configuration
- `package.json` (note: `scripts.test` is locked to 23 files by `OBS-P3713-02` in `tests/domainDependencyGraph.test.ts`)
- `bun.lock` (`OD-IR-08` — do not remove or regenerate without owner decision)
- `tsconfig.json`, `vite.config.ts`, `.editorconfig`
- `tests/domainDependencyGraph.test.ts`, `tests/workspaceFoundation.test.ts`, `tests/repositoryGovernance.test.ts`
- `docs/REPOSITORY-CONVENTIONS.md`

---

## 6. Locally Enforceable vs. Hosting-Dependent Controls Matrix

| Control | Local Status | Hosting Status | Enforcement Mechanism |
| --- | :---: | :---: | --- |
| Workspace layout & single-package integrity | **ACTIVE** | Ready for CI | `npm run verify:workspace` (`scripts/verify-workspace.mjs`) |
| Governance docs, templates, CODEOWNERS hygiene, CI safety, `.env`/secret hygiene | **ACTIVE** | Ready for CI | `npm run verify:governance` (`scripts/verify-governance.mjs`) |
| Positive/negative governance & workspace automated tests | **ACTIVE** | Ready for CI | `tests/workspaceFoundation.test.ts`, `tests/repositoryGovernance.test.ts` |
| Type checking (`tsc --noEmit`) & production build | **ACTIVE** | Ready for CI | `npm run lint`, `npm run build` |
| Legacy 23-file `scripts.test` lock (`OBS-P3713-02`) | **ACTIVE** | Ready for CI | `tests/domainDependencyGraph.test.ts` |
| Pre/post change integrity diff (interim `NO_GIT_REPO`) | **ACTIVE** | Replaced by Git post-`OD-IR-10` | SHA-256 baseline diff per task |
| Branch protection (no direct push, no force-push, no delete) | *N/A locally* | **NOT ACTIVE (`NO_GIT_REPO`)** | Requires Git hosting admin (`OD-IR-10`) |
| Mandatory independent PR review & stale-approval dismissal | *Policy only* | **NOT ACTIVE (`NO_GIT_REPO`)** | Requires Git hosting admin (`OD-IR-10`, `S20-IND-01`) |
| Active `CODEOWNERS` enforcement on PRs | *Comment template only* | **NOT ACTIVE (`NO_GIT_REPO`)** | Requires verified handles + hosting admin (`OD-IR-10`) |
| Automatic CI required status checks on PR merge | *Workflow file staged* | **NOT ACTIVE (`NO_GIT_REPO`)** | `.github/workflows/governance-check.yml` + hosting admin |
| Repository access control / RBAC / 2FA / SSO / audit log | *N/A locally* | **NOT ACTIVE (`NO_GIT_REPO`)** | Requires Git hosting org/repo admin |
| Secret scanning & push protection (server-side) | *Local `.env`/pattern check only* | **NOT ACTIVE (`NO_GIT_REPO`)** | Requires Git hosting security settings |

---

## 7. Preserved Governance Requirements (`EGRS`, `PEQ`, Security & Project Locks)

- **Standalone `EGRS` / `PEQ` / `BPERF-01` / `I1–I14` specs (`OBS-P3713-06`, `WP1-OD-08`):** Confirmed **absent** in this workspace. F1.02 does not fabricate, alter, or waive them; disposition remains with the Repository Owner / Project Owner.
- **Preserved runtime/contract guards:** `src/shared/index.ts` isolation, `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `server/db/unitOfWork.ts` (`realPostgresVerified = false`), `AI_AUTHORITY_MODE=advisory_only`, `BigInt` paisa currency (`PAISA_PER_UNIT = 100`), `QUANTITY_SCALE = 1000`, and `OBS-P3713-02` (`23` files in `scripts.test`).
- **Open owner decisions (unchanged by F1.02):** `OD-IR-01`–`OD-IR-10`, `OD-01`–`OD-10`, `P5-OD-01`–`P5-OD-13`, `P6-OD-01`, `P6-OD-06`–`P6-OD-10`, `P7-OD-01`–`P7-OD-03`, `P8-OD-01`–`P8-OD-04`, `WP1-OD-01`–`WP1-OD-11`, `OBS-P3713-02`, `OBS-P3713-06`, `S20-IND-01`.
