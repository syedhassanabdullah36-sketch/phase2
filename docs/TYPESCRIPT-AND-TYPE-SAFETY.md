# DISTROVA — TypeScript & Type Safety Enforcement (`f1.14.v1`)

Machine-readable source of truth: `docs/type-safety-policy.json`  
Validator: `npm run verify:types` (`scripts/verify-type-safety.mjs`), integrated into `scripts/verify-architecture.mjs`.

## 1. Purpose & Honesty Boundary
This policy establishes enforceable TypeScript compiler requirements, unsafe-pattern detection, baseline debt ratchets, and controlled exception governance across DISTROVA without mass-converting application code, adding dependencies, or weakening `tsconfig.json`.

**Static vs. runtime boundary:** TypeScript types, branded types, and assertions are completely erased at runtime and **must never** be treated as runtime security. External inputs (HTTP bodies, query strings, headers, `JSON.parse`, env vars, DB rows, event payloads) require runtime validation before narrowing.

## 2. Compiler Configuration (`tsconfig.json`)
- **Required strict options (`7`, all verified `true`/`"force"`):**
  - `strict: true`
  - `noUnusedLocals: true`
  - `noUnusedParameters: true`
  - `noFallthroughCasesInSwitch: true`
  - `isolatedModules: true`
  - `moduleDetection: "force"`
  - `noEmit: true`
- **Recommended hardening not yet enabled (`4`, documented without silent change):**
  - `noUncheckedIndexedAccess`
  - `exactOptionalPropertyTypes`
  - `noImplicitOverride`
  - `noPropertyAccessFromIndexSignature`
- **Tracked relaxed options (`2`):** `allowJs: true`, `skipLibCheck: true`.

## 3. Enforced Rules (`TS-01`–`TS-09`)
- **`TS-01` Strict Compiler Baseline** (automated).
- **`TS-02` Zero explicit `any`, `as any`, `Function`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`** in production code (`src/`, `server/`, `server.ts`).
- **`TS-03` Controlled Double Assertion Ratchet:** Pre-existing `667` `as unknown as` lines in production code (`src/shared`: `619`, `server/modules`: `35`, `server/sales`: `7`, `server/warehouse`: `6`) are capped; net-new occurrences fail validation.
- **`TS-04` Unknown Data & Runtime Boundary Validation.**
- **`TS-05` Null & Undefined Handling** (never silently coerce missing money/quantity to `0`).
- **`TS-06` Explicit Function Inputs & Return Types** (aligned with `F1.07`).
- **`TS-07` Exhaustive Union & Enum Handling.**
- **`TS-08` Generic & Reusable Type Contracts.**
- **`TS-09` External Data & API Boundary Typing** (aligned with `F1.08`).

## 4. Controlled Exception Governance
Any future exception in `exceptionGovernance.exceptions` must provide all `8` required fields (`id`, `ruleId`, `filePath`, `justification`, `scope`, `reviewStatus`, `expiryOrReviewDate`, `ownerHandle`), point to an existing file on disk, and carry a valid non-placeholder, non-AI `ownerHandle` (or `PENDING_OWNER_ASSIGNMENT` if `PENDING_OWNER_REVIEW`). Currently `0` exceptions are registered.

## 5. Observed Baseline Debt & Open Gaps (`TS-GAP-01`–`TS-GAP-06`)
- **Production (`396` `.ts`/`.tsx` files):** `explicitAny: 0`, `asAny: 0`, `functionType: 0`, `tsIgnore: 0`, `tsExpectError: 0`, `tsNoCheck: 0`, `doubleAssertions: 667`.
- **Tests (`230` `.ts`/`.tsx` files, informational):** `explicitAny: 12`, `tsIgnore: 1`, `doubleAssertions: 384`.
- Open gaps track the `4` unenabled compiler hardening flags, the `667` baseline double assertions, `allowJs`/`skipLibCheck`, runtime validation gap (`F1.08 CG-GAP-01`), test-suite debt, and `OD-IR-10` pending owner handles (`NO_GIT_REPO`).
