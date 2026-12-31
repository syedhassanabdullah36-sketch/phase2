# DISTROVA — F1.24 Secret & Sensitive Data Protection

**Policy:** `docs/secret-protection-policy.json` (`f1.24.v1`)  
**Validator:** `scripts/verify-secret-protection.mjs` (`npm run verify:secrets`)  
**Reused Standards:** `F1.16` (env config validation), `F1.23` (test-data/isolation governance)

## 1. Sensitive-Data Classifications (`5`)
- `PUBLIC` — public docs and non-sensitive static content.
- `INTERNAL` — governance registries, architecture docs, and synthetic test fixtures.
- `CONFIDENTIAL` — proprietary logic and non-public operational metadata.
- `SECRET` — API keys, passwords, signing secrets, private keys, tokens, and DB connection credentials.
- `RESTRICTED_PERSONAL_BUSINESS_DATA` — customer PII, financial records, and real tenant data.

## 2. Lifecycle, Rotation & Incident Response Expectations
- **Identification:** 9 high-confidence local regex rules (`AWS_ACCESS_KEY`, `GOOGLE_API_KEY`, `OPENAI_SK_TOKEN`, `GITHUB_TOKEN`, `SLACK_TOKEN`, `STRIPE_LIVE_KEY`, `PRIVATE_KEY_PEM`, `JWT_LITERAL`, `DB_URL_WITH_CREDS`) plus manual review.
- **Storage & Access:** server-side env injection only; zero `VITE_*` secret exposure; `.env.example` holds empty placeholders only; `.gitignore` enforces `.env*`, `!.env.example`, `*.log`, `node_modules/`, `dist/`.
- **Rotation & Incident Response:** revoke/rotate on suspected exposure, periodically per provider policy, and on owner offboarding. Contain → rotate → assess without printing secret values → record audit entry → re-verify.
- **Honesty:** automated rotation systems, remote KMS/vault integration, and GitHub secret scanning/push protection are **not** implemented or active (`NO_GIT_REPO`, `OD-IR-10`).

## 3. Safe Logging, Errors & Environment Separation
- Never log, copy, print, or expose actual discovered secret values in reports, errors, diagnostics, or test output.
- HTTP errors return sanitized `ApiError` envelopes with zero stack traces or env dumps.
- **Local Dev:** untracked `.env` or safe synthetic placeholders only.
- **CI:** scoped CI secret store injection only (staged workflow currently inactive).
- **Deployment:** hosting-provider secret manager with fail-closed startup validation (`F1.16`).

## 4. Auditable False-Positive Exceptions (`4`)
- `SP-EX-01` (`tests/crossDomainExceptionDiagnostics.test.ts:378`, `JWT_LITERAL`): synthetic 12-char stub signature.
- `SP-EX-02` (`tests/p3.10.10.adversarialIntegration.test.ts:75`, `JWT_LITERAL`): synthetic 12-char stub signature.
- `SP-EX-03` (`tests/unifiedDistributorVisibility.test.ts:225`, `JWT_LITERAL`): synthetic 12-char stub signature.
- `SP-EX-04` (`tests/warehouseWorkforceGovernance.test.ts:564`, `JWT_LITERAL`): synthetic 12-char stub signature.

*(Zero secret or token values are stored or printed anywhere in this policy, validator, or report.)*

## 5. Open Gaps (`SP-GAP-01`–`SP-GAP-06`)
- `SP-GAP-01` (high): No remote Git/GitHub secret scanning or push protection active (`OD-IR-10`).
- `SP-GAP-02` (high): No managed secret vault/KMS or automated credential rotation system.
- `SP-GAP-03` (medium): No entropy-based scanner (Gitleaks/TruffleHog) installed.
- `SP-GAP-04` (medium): 4 pre-existing synthetic `JWT_LITERAL` stubs tracked as auditable exceptions (`SP-EX-01`–`SP-EX-04`).
- `SP-GAP-05` (medium): No centralized runtime log-redaction audit across future third-party SDK loggers.
- `SP-GAP-06` (low): Staged `.github/workflows/governance-check.yml` remains inactive.

## 6. Verification Command
```bash
npm run verify:secrets
```
Integrated into `scripts/verify-architecture.mjs` under rule ID `SECRET_PROTECTION` and registered in `docs/toolchain-command-registry.json`.
