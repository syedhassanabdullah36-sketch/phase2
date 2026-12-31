# Security Policy — DISTROVA Phase 2

## Reporting a Security Issue

- **Designated Security Contact Channel:** `PENDING_OWNER_ASSIGNMENT` (no verified security inbox or advisory email is configured in this repository snapshot; see `OD-IR-09` / `OD-IR-10`).
- **Private Handling Rule:** Do **not** post live credentials, tenant data, PII, or exploit payloads in public issues or pull requests. Escalate directly to the assigned **Security Owner** / **Repository Owner** once designated.
- **Intake Template:** For non-sensitive security hardening or vulnerability tracking metadata, use `.github/ISSUE_TEMPLATE/security_report.md` without attaching secrets or sensitive data.

## Active Local Security Safeguards

- **Secret & environment hygiene:**
  - `.gitignore` excludes `.env*` while keeping `!.env.example`.
  - `.env.example` must contain empty values only (`KEY=`), enforced locally by `npm run verify:workspace` and `npm run verify:governance`.
  - `npm run verify:governance` checks for stray `.env` / private-key files and insecure CI workflow patterns.
- **Multi-tenant & database posture (honest status):**
  - `server/db/unitOfWork.ts` keeps `realPostgresVerified = false`; live PostgreSQL RLS (`OD-IR-06`) is **not** deployed or verified in this snapshot.
  - Pure P5–P11 TypeScript contract/validator modules use non-cryptographic `fnv1aHex64` consistency fingerprints where documented — do **not** treat them as cryptographic signatures or tamper-proof MACs.
- **AI governance boundary:**
  - `AI_AUTHORITY_MODE=advisory_only` (`src/shared/constants.ts`): AI actors must never approve PRs, bypass RBAC/SoD checks, or execute autonomous financial/stock/ledger mutations.
- **Server-side vs. hosting-dependent security:**
  - Server-side GitHub secret scanning, push protection, Dependabot alerts, branch protection, 2FA/SSO enforcement, and repository RBAC are **NOT active** while this workspace operates in `NO_GIT_REPO` mode (`OD-IR-10`).

## Security-Critical Change Paths

Changes affecting the paths listed in `docs/REPOSITORY-GOVERNANCE.md` §5 Tier A (`src/shared/security*.ts`, `src/shared/*Security*.ts`, `src/shared/tenantAuthorizationBoundaryAssessment.ts`, `server/config/*`, `server/middleware/*`, `server/db/*`, `.env.example`, `.gitignore`, `metadata.json`, `.github/*`, `scripts/*`) require explicit security impact review and Security Owner approval once assigned.
