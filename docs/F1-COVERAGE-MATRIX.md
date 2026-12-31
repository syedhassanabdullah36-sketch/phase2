# DISTROVA — Consolidated F1.01–F1.29 Coverage Matrix

Canonical orchestrator: `npm run f1:verify` (`scripts/run-f1-acceptance.mjs`)  
Machine-readable source: `docs/f1-acceptance-manifest.json`  
Stop boundary: **`F1.30` complete; `F2` has NOT been started.**

| Phase | Title | Command | Validator | Policy / Registry | Test Suite | Integration Mode | Report |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F1.01 | Repository & Workspace Foundation | `verify:workspace` | `scripts/verify-workspace.mjs` | — | `tests/workspaceFoundation.test.ts` | standalone | `F1.01-REPOSITORY-AND-WORKSPACE-FOUNDATION-REPORT.md` |
| F1.02 | Repository Governance & Access Control | `verify:governance` | `scripts/verify-governance.mjs` | — | `tests/repositoryGovernance.test.ts` | standalone | `F1.02-REPOSITORY-GOVERNANCE-AND-ACCESS-CONTROL-REPORT.md` |
| F1.03 | Architecture Boundary & Dependency Enforcement | `verify:architecture` | `scripts/verify-architecture.mjs` | `docs/architecture-boundary-policy.json` | `tests/architectureBoundaries.test.ts` | umbrella | `F1.03-ARCHITECTURE-BOUNDARY-AND-DEPENDENCY-ENFORCEMENT-REPORT.md` |
| F1.04 | Module Ownership & Responsibility Contracts | `verify:ownership` | `scripts/verify-ownership.mjs` | `docs/module-ownership-registry.json` | `tests/moduleOwnership.test.ts` | cascaded | `F1.04-MODULE-OWNERSHIP-AND-RESPONSIBILITY-CONTRACTS-REPORT.md` |
| F1.05 | Engineering Standards & Change Governance | `verify:standards` | `scripts/verify-standards.mjs` | `docs/engineering-standards-policy.json` | `tests/engineeringStandards.test.ts` | standalone | `F1.05-ENGINEERING-STANDARDS-AND-CHANGE-GOVERNANCE-REPORT.md` |
| F1.06 | Module Interaction & Dependency Architecture | `verify:interactions` | `scripts/verify-interactions.mjs` | `docs/module-interaction-contracts.json` | `tests/moduleInteractions.test.ts` | cascaded | `F1.06-MODULE-INTERACTION-AND-DEPENDENCY-ARCHITECTURE-REPORT.md` |
| F1.07 | Internal API Design Standards | `verify:internal-apis` | `scripts/verify-internal-apis.mjs` | `docs/internal-api-standards.json` | `tests/internalApiStandards.test.ts` | cascaded | `F1.07-INTERNAL-API-DESIGN-STANDARDS-REPORT.md` |
| F1.08 | API Contract & Schema Governance | `verify:contracts` | `scripts/verify-api-contracts.mjs` | `docs/api-contract-governance.json` | `tests/apiContractGovernance.test.ts` | cascaded | `F1.08-API-CONTRACT-AND-SCHEMA-GOVERNANCE-REPORT.md` |
| F1.09 | API Versioning & Compatibility | `verify:versioning` | `scripts/verify-api-versioning.mjs` | `docs/api-versioning-compatibility.json` | `tests/apiVersioning.test.ts` | cascaded | `F1.09-API-VERSIONING-AND-COMPATIBILITY-REPORT.md` |
| F1.10 | Synchronous Communication Standards | `verify:sync` | `scripts/verify-sync-communication.mjs` | `docs/sync-communication-standards.json` | `tests/syncCommunication.test.ts` | cascaded | `F1.10-SYNCHRONOUS-COMMUNICATION-STANDARDS-REPORT.md` |
| F1.11 | Asynchronous Events & Messaging Standards | `verify:events` | `scripts/verify-async-events.mjs` | `docs/async-events-standards.json` | `tests/asyncEvents.test.ts` | cascaded | `F1.11-ASYNCHRONOUS-EVENTS-AND-MESSAGING-STANDARDS-REPORT.md` |
| F1.12 | Cross-Module Transaction & Data Consistency | `verify:transactions` | `scripts/verify-transactions.mjs` | `docs/transaction-consistency-standards.json` | `tests/transactions.test.ts` | cascaded | `F1.12-CROSS-MODULE-TRANSACTION-AND-DATA-CONSISTENCY-REPORT.md` |
| F1.13 | Package & Dependency Governance | `verify:dependencies` | `scripts/verify-dependencies.mjs` | `docs/dependency-governance-policy.json` | `tests/dependencies.test.ts` | cascaded | `F1.13-PACKAGE-AND-DEPENDENCY-GOVERNANCE-REPORT.md` |
| F1.14 | TypeScript & Type Safety | `verify:types` | `scripts/verify-type-safety.mjs` | `docs/type-safety-policy.json` | `tests/typeSafety.test.ts` | cascaded | `F1.14-TYPESCRIPT-AND-TYPE-SAFETY-REPORT.md` |
| F1.15 | Code Standards & Static Analysis | `verify:quality` | `scripts/verify-code-standards.mjs` | `docs/code-standards-static-analysis-policy.json` | `tests/codeStandards.test.ts` | cascaded | `F1.15-CODE-STANDARDS-AND-STATIC-ANALYSIS-REPORT.md` |
| F1.16 | Secure Configuration & Environment | `verify:env` | `scripts/verify-env-config.mjs` | `docs/environment-config-policy.json` | `tests/envConfig.test.ts` | cascaded | `F1.16-SECURE-CONFIGURATION-AND-ENVIRONMENT-REPORT.md` |
| F1.17 | Standard Dev Commands & Toolchain | `verify:toolchain` | `scripts/verify-toolchain.mjs` | `docs/toolchain-command-registry.json` | `tests/toolchain.test.ts` | cascaded | `F1.17-STANDARD-DEV-COMMANDS-AND-TOOLCHAIN-REPORT.md` |
| F1.18 | Unit Testing Infrastructure | `verify:unit-testing` | `scripts/verify-unit-testing.mjs` | `docs/unit-testing-policy.json` | `tests/unitTesting.test.ts` | cascaded | `F1.18-UNIT-TESTING-INFRASTRUCTURE-REPORT.md` |
| F1.19 | Integration Testing Infrastructure | `verify:integration-testing` | `scripts/verify-integration-testing.mjs` | `docs/integration-testing-policy.json` | `tests/integrationTesting.test.ts` | cascaded | `F1.19-INTEGRATION-TESTING-INFRASTRUCTURE-REPORT.md` |
| F1.20 | API Contract Testing Infrastructure | `verify:contract-tests` | `scripts/verify-api-contract-testing.mjs` | `docs/api-contract-testing-policy.json` | `tests/apiContractTesting.test.ts` | cascaded | `F1.20-API-CONTRACT-TESTING-INFRASTRUCTURE-REPORT.md` |
| F1.21 | E2E & Critical Workflow Testing | `verify:e2e` | `scripts/verify-e2e-testing.mjs` | `docs/e2e-testing-policy.json` | `tests/e2eTesting.test.ts` | cascaded | `F1.21-E2E-WORKFLOW-TESTING-REPORT.md` |
| F1.22 | Regression & Negative Testing | `verify:regression` | `scripts/verify-regression-testing.mjs` | `docs/regression-negative-testing-policy.json` | `tests/regressionNegativeTesting.test.ts` | cascaded | `F1.22-REGRESSION-NEGATIVE-TESTING-REPORT.md` |
| F1.23 | Test Data & Test Isolation Governance | `verify:test-data` | `scripts/verify-test-data-isolation.mjs` | `docs/test-data-isolation-policy.json` | `tests/testDataIsolation.test.ts` | cascaded | `F1.23-TEST-DATA-ISOLATION-REPORT.md` |
| F1.24 | Secret & Sensitive Data Protection | `verify:secrets` | `scripts/verify-secret-protection.mjs` | `docs/secret-protection-policy.json` | `tests/secretProtection.test.ts` | cascaded | `F1.24-SECRET-SENSITIVE-DATA-PROTECTION-REPORT.md` |
| F1.25 | Dependency Vulnerability & License Controls | `verify:dep-security` | `scripts/verify-dependency-security.mjs` | `docs/dependency-security-license-policy.json` | `tests/dependencySecurity.test.ts` | cascaded | `F1.25-DEPENDENCY-VULNERABILITY-LICENSE-CONTROLS-REPORT.md` |
| F1.26 | SBOM, Build Provenance & Artifact Integrity | `verify:supply-chain` | `scripts/verify-supply-chain.mjs` | `docs/supply-chain-integrity-policy.json` | `tests/supplyChain.test.ts` | cascaded | `F1.26-SBOM-PROVENANCE-ARTIFACT-INTEGRITY-REPORT.md` |
| F1.27 | Error Handling & Failure Classification | `verify:error-handling` | `scripts/verify-error-handling.mjs` | `docs/error-handling-failure-policy.json` | `tests/errorHandling.test.ts` | cascaded | `F1.27-ERROR-HANDLING-FAILURE-CLASSIFICATION-REPORT.md` |
| F1.28 | Logging, Metrics & Distributed Tracing | `verify:observability` | `scripts/verify-observability.mjs` | `docs/observability-telemetry-policy.json` | `tests/observability.test.ts` | cascaded | `F1.28-LOGGING-METRICS-TRACING-REPORT.md` |
| F1.29 | CI Quality Gates & Automated Verification | `verify:ci-gates` | `scripts/verify-ci-gates.mjs` | `docs/ci-quality-gates-policy.json` | `tests/ciQualityGates.test.ts` | cascaded | `F1.29-CI-QUALITY-GATES-REPORT.md` |

## Integration Topology Summary

- **Total `verify:*` validators:** `29` (`1` umbrella + `25` cascaded inside `scripts/verify-architecture.mjs` + `3` standalone)
- **Disconnected validators:** `0`
- **Missing reports:** `0` (`29/29` present)
- **Canonical orchestrator:** `npm run f1:verify` (`scripts/run-f1-acceptance.mjs`)
- **Predecessor acceptance:** Preserved as reported (`ACCEPTED / PASS (agent-reported)`), not silently redefined.
