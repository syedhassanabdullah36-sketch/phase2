# DISTROVA — Code Standards & Static Analysis (`f1.15.v1`)

Machine-readable source of truth: `docs/code-standards-static-analysis-policy.json`  
Validator: `npm run verify:quality` (`scripts/verify-code-standards.mjs`), integrated into `scripts/verify-architecture.mjs`.

## 1. Purpose & Tooling Reality
This standard establishes enforceable code-quality checks, severity levels, baseline debt ratchets, and exception governance across DISTROVA using **only already-installed zero-dependency tooling** (Node ESM validators, `tsc --noEmit`, and `.editorconfig`).

- **Installed third-party linters/formatters:** None (`eslint`, `prettier`, `@biomejs/biome`, `oxlint`, `stylelint` are not installed). No new dependencies were added.
- **No mass formatting/refactoring:** Existing code and `F1.14`'s `667` `as unknown as` ratchet are preserved intact.
- **Governance CI:** `.github/workflows/governance-check.yml` remains staged/inactive (`NO_GIT_REPO`, `OD-IR-10`) and already executes `node scripts/verify-architecture.mjs`, which invokes this validator automatically when present.

## 2. Severity Levels
- **`ERROR`**: Blocks `verify:quality` and `verify:architecture` immediately.
- **`WARNING`**: Reports tracked legacy debt ceilings, oversized files, or missing optional AST tooling without claiming clean analysis.
- **`INFORMATION`**: Reports contextual notices (e.g., pending human owner handles, staged CI status).

## 3. Enforced Rules (`SA-01`–`SA-08`)
- **`SA-01` (`ERROR`) Naming & Code Organization** (via `F1.01`/`F1.03`/`F1.05`).
- **`SA-02` (`WARNING`) Readability & Maintainability** (`158` baseline files > `1,000` lines capped by ratchet).
- **`SA-03` (`WARNING`) Complexity & Function Size** (policy/review; AST complexity awaits linter).
- **`SA-04` (`ERROR`) Dead & Unreachable Code** (`noUnusedLocals`/`noUnusedParameters` via `tsc --noEmit`, `0` `debugger`).
- **`SA-05` (`WARNING`) Duplicate Implementation Patterns** (policy/review; automated clone detector absent).
- **`SA-06` (`ERROR`) Unsafe Suppressions & Ignored Errors** (`eval()`/`new Function()`=`0`, `console.log()`=`0`, `debugger`=`0`, lint suppressions capped at `7`, comment-only empty catches capped at `4`).
- **`SA-07` (`ERROR`) Import Ordering & Unused Imports** (unused imports via `tsc --noEmit`; import boundary/cycle checks via `verify:architecture`).
- **`SA-08` (`ERROR`) Consistent Formatting (`.editorconfig`)** (`0` CRLF, `0` tab-indented files, `0` missing final newlines across `396` production TS/TSX files).

## 4. Baseline Debt Ratchet & F1.14 Preservation
- `maxDebuggerStatements: 0`
- `maxEvalOrNewFunction: 0`
- `maxConsoleLogCalls: 0`
- `maxLintSuppressions: 7` (`4` `no-control-regex`, `3` `react-hooks/exhaustive-deps`)
- `maxEmptyCatchBlocks: 4` (comment-only catches in `unitOfWork.ts` and 3 security routers)
- `maxTabIndentedFiles: 0`, `maxMissingFinalNewlineFiles: 0`, `maxCrlfFiles: 0`
- `maxFilesOver1000Lines: 158` (largest: `src/shared/insightLifecycle.ts`, `4,435` lines)
- `maxTodoFixmeMarkers: 0`
- **`f114DoubleAssertionCeiling: 667`** (cross-checked directly against `docs/type-safety-policy.json`).

## 5. Exception Governance & Open Gaps (`SA-GAP-01`–`SA-GAP-06`)
Exceptions require `7` fields (`id`, `ruleId`, `filePath`, `justification`, `scope`, `reviewStatus`, `ownerHandle`), disk-verified `filePath`, valid `ruleId`, and zero fabricated/AI approvals (`0` exceptions registered).

Open gaps: `SA-GAP-01` (no ESLint/Prettier/Biome installed), `SA-GAP-02` (`158` files > `1,000` lines), `SA-GAP-03` (`7` baseline lint suppressions & `4` comment-only empty catches), `SA-GAP-04` (no automated clone detector), `SA-GAP-05` (`667` `as unknown as` ratchet from `F1.14`), and `SA-GAP-06` (CI inactive & owner handles pending under `NO_GIT_REPO`, `OD-IR-10`).
