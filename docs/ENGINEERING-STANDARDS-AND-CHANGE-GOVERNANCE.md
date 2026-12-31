# DISTROVA — Engineering Standards & Change Governance

- **Task Reference:** `F1.05` — Engineering Standards & Change Governance
- **Predecessors:** `F1.01`–`F1.04` (`ACCEPTED — PASS`)
- **Machine-Readable Policy:** `docs/engineering-standards-policy.json` (`f1.05.v1`)
- **Validator Command:** `npm run verify:standards` (`node scripts/verify-standards.mjs`)
- **Hosting Enforcement Status:** **NOT active** (`NO_GIT_REPO` / `OD-IR-10` — checks run locally and are staged in `.github/workflows/governance-check.yml`).

---

## 1. Core Engineering Standards (`STD-01` – `STD-06`)

| ID | Area | Enforceable Standard |
| --- | --- | --- |
| **`STD-01`** | Naming, Structure & Maintainability | Single-package modular monolith (`docs/REPOSITORY-CONVENTIONS.md`), explicit `.ts`/`.tsx` relative extensions, strict TS, aligned `@/*` alias, and all `*.test.ts` strictly in `tests/`. |
| **`STD-02`** | Error Handling & Validation | Fail closed on invalid/untrusted input, zero empty `catch {}` blocks, and sanitized API error envelopes. |
| **`STD-03`** | Type Safety & Prohibited Unsafe Patterns | Zero `eval()`, `new Function()`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, explicit `: any` / `as any`, `dangerouslySetInnerHTML`, `.innerHTML =`, `.outerHTML =`, or `document.write()` inside `src/` and `server/`. |
| **`STD-04`** | Documentation & Comments | Concise module header invariants and explicit non-claims; do not silently rewrite historical phase specs/reports. |
| **`STD-05`** | Logging & Sensitive Data | Zero `console.log()` in `src/` and `server/` (sanctioned startup/error logging remains only in `server.ts` and `server/middleware/errorHandler.ts`). Never commit secrets, tokens, or PII; `.env.example` stays empty-valued. |
| **`STD-06`** | Test Expectations | Include focused positive and negative tests in `tests/` matching the change class; run `npm run test:all` for broad changes; preserve `OBS-P3713-02` (`23`-file legacy `scripts.test` lock). |

---

## 2. Change Classification & Required Controls

All **five** classes prohibit AI approval (`aiCanApprove: false`) and keep formal approvals **`PENDING_OWNER_ASSIGNMENT`** until real authorized owners are bound (`OD-IR-10`):

| Change Class | Risk | Required Checks | Min Independent Human Approvals | Target Approver Role(s) |
| --- | :---: | --- | :---: | --- |
| **`routine`** | Low | `verify:workspace`, `verify:governance`, `verify:standards`, `lint` | `1` | Peer Engineer (independent human) |
| **`architectural`** | High | All 5 `verify:*`, `lint`, `build` | `1` | Technical Owner; Repository/CI Owner (for `.github/`/lockfile) |
| **`security-sensitive`** | Critical | All 5 `verify:*`, `lint`, `build` | `2` | Security Owner + Technical Owner |
| **`data-model`** | Critical | All 5 `verify:*`, `lint`, `build`, `test:all` | `2` | Technical Owner + Security Owner (for RLS/roles) |
| **`breaking-contract`** | Critical | All 5 `verify:*`, `lint`, `build`, `test:all` | `2` | Technical Owner + Product / Domain Owner |

Full path patterns, required evidence, and compatibility checks live in `docs/engineering-standards-policy.json`.

---

## 3. Preserved Deliverables & Unresolved Dependencies

- **Preserved untouched:** `F1.01`–`F1.04` policies/validators, `AB-01`–`AB-13`, `BE-01`–`BE-04`, `AE-01`–`AE-08`, `OBS-P3713-02`, `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `realPostgresVerified = false`, and `AI_AUTHORITY_MODE=advisory_only`.
- **Unresolved external specs & owner items (nothing invented):** Standalone **`EGRS`** and **`PEQ`** specifications remain absent (`OBS-P3713-06` / `WP1-OD-08`); **`NO_GIT_REPO`** (`OD-IR-10`) blocks hosting-level merge enforcement; `23/23` owner handles remain **`PENDING_OWNER_ASSIGNMENT`** (`UO-01`); `OD-IR-08` lockfile alignment remains open.
