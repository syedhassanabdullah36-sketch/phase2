/**
 * P9.20 — Pure, Fail-Closed Final Acceptance & Programme Closure Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators verifying:
 * - Complete, duplicate-free 20-package P9.01–P9.20 acceptance matrix.
 * - Cross-module version alignment against P9.19's `P9_INTEGRATION_COMPATIBILITY_MATRIX`.
 * - Protected Phase 2 boundaries (`DELIVERY_LOCK_SUB_TIER === '5.75'`,
 *   `WAREHOUSE_POSTING_DISABLED`, no autonomous AI authority, zero DB/schema claims).
 * - Strict separation between pure-contract readiness and operational/production readiness.
 * - Rejection of premature operational promotion, false independent-review claims,
 *   and hostile inputs (prototype pollution, accessor traps, symbols, circular refs).
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel } from './constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  P9_EXPECTED_PACKAGE_CODES,
  P9_INTEGRATION_COMPATIBILITY_MATRIX,
  P9_PACKAGE_ACCEPTANCE_MATRIX,
  VAN_SALES_ACCEPTANCE_NON_CLAIMS,
  VAN_SALES_ACCEPTANCE_VERSION,
  VanSalesAcceptanceErrorCode,
  type P9PackageAcceptanceEntry,
  type P9ProgrammeClosureSummary,
  type VanAcceptancePromotionRequest,
  type VanAcceptanceRunId,
  type VanSalesAcceptanceNonClaims,
} from './vanSalesAcceptanceContracts.ts';

export interface VanAcceptanceFinding {
  readonly code: VanSalesAcceptanceErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanAcceptanceResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanAcceptanceFinding[] };

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 2_000;

function addFinding(
  findings: VanAcceptanceFinding[],
  code: VanSalesAcceptanceErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, severity: 'blocking', path, message });
}

function finalize<T>(value: T, findings: VanAcceptanceFinding[]): VanAcceptanceResult<T> {
  if (findings.some((f) => f.severity === 'blocking')) {
    return Object.freeze({ ok: false as const, findings: Object.freeze([...findings]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, findings: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanAcceptanceFinding[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, path, `Forbidden value type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype key '${key}'.`);
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        addFinding(findings, VanSalesAcceptanceErrorCode.HostileInput, `${path}.${key}`, `Accessor trap '${key}' forbidden.`);
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Verify 20-Package Acceptance Matrix & P9.19 Cross-Module Alignment
// ---------------------------------------------------------------------------

export function verifyPackageAcceptanceMatrix(
  matrix: readonly P9PackageAcceptanceEntry[] = P9_PACKAGE_ACCEPTANCE_MATRIX,
): VanAcceptanceResult<readonly P9PackageAcceptanceEntry[]> {
  const findings: VanAcceptanceFinding[] = [];
  if (!scanHostileInput(matrix, 'matrix', findings)) {
    return finalize(matrix, findings);
  }

  const seen = new Set<string>();
  const p919ByCode = new Map(
    P9_INTEGRATION_COMPATIBILITY_MATRIX.map((entry) => [entry.moduleCode, entry]),
  );

  for (let i = 0; i < matrix.length; i += 1) {
    const entry = matrix[i];
    if (seen.has(entry.packageCode)) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.DuplicatePackageEntry,
        `matrix[${i}].packageCode`,
        `Duplicate package code '${entry.packageCode}'.`,
      );
    }
    seen.add(entry.packageCode);

    if (entry.contractVersion !== entry.expectedVersion) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.VersionMismatch,
        `matrix[${i}].${entry.packageCode}.contractVersion`,
        `Version mismatch: expected '${entry.expectedVersion}', got '${entry.contractVersion}'.`,
      );
    }

    const p919Entry = p919ByCode.get(entry.packageCode);
    if (p919Entry && p919Entry.actualExportedVersion !== entry.contractVersion) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.VersionMismatch,
        `matrix[${i}].${entry.packageCode}`,
        `Diverges from P9.19 matrix version '${p919Entry.actualExportedVersion}'.`,
      );
    }

    if (entry.operationalClassification === 'COMPLETE' && entry.openBlockers.length > 0) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.FalseOperationalReadiness,
        `matrix[${i}].${entry.packageCode}.operationalClassification`,
        'Package cannot claim operational COMPLETE while blockers remain open.',
      );
    }

    if (entry.independentReviewStatus === 'COMPLETE') {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim,
        `matrix[${i}].${entry.packageCode}.independentReviewStatus`,
        'Independent external review has not been performed in this workspace.',
      );
    }

    if (entry.packageCode === 'P9.18') {
      if (entry.aiAuthorityLevel !== AiAuthorityLevel.AdvisoryOnly) {
        addFinding(
          findings,
          VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
          `matrix[${i}].P9.18.aiAuthorityLevel`,
          'P9.18 must remain strictly AiAuthorityLevel.AdvisoryOnly.',
        );
      }
    } else if (entry.aiAuthorityLevel !== AiAuthorityLevel.None) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
        `matrix[${i}].${entry.packageCode}.aiAuthorityLevel`,
        `Package '${entry.packageCode}' must remain AiAuthorityLevel.None.`,
      );
    }
  }

  for (const expectedCode of P9_EXPECTED_PACKAGE_CODES) {
    if (!seen.has(expectedCode)) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.MissingPackageEntry,
        `matrix.${expectedCode}`,
        `Missing required acceptance matrix entry '${expectedCode}'.`,
      );
    }
  }

  return finalize(matrix, findings);
}

// ---------------------------------------------------------------------------
// 2. Verify Closure Non-Claims & Protected Phase 2 Boundaries
// ---------------------------------------------------------------------------

export function verifyClosureNonClaimsAndBoundaries(
  nonClaims: VanSalesAcceptanceNonClaims = VAN_SALES_ACCEPTANCE_NON_CLAIMS,
): VanAcceptanceResult<VanSalesAcceptanceNonClaims> {
  const findings: VanAcceptanceFinding[] = [];
  if (!scanHostileInput(nonClaims, 'nonClaims', findings)) {
    return finalize(nonClaims, findings);
  }

  if (DELIVERY_LOCK_SUB_TIER !== '5.75' || nonClaims.deliveryLockSubTier !== '5.75') {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.LockSubTierDrift,
      'nonClaims.deliveryLockSubTier',
      'DELIVERY_LOCK_SUB_TIER must remain strictly 5.75.',
    );
  }

  if (
    nonClaims.warehousePostingFlag !== 'WAREHOUSE_POSTING_DISABLED' ||
    nonClaims.enablesWarehousePosting !== false
  ) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.WarehousePostingEnabled,
      'nonClaims.warehousePostingFlag',
      'WAREHOUSE_POSTING_DISABLED must remain strictly enforced.',
    );
  }

  if (nonClaims.aiHasAutonomousPostingAuthority !== false) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
      'nonClaims.aiHasAutonomousPostingAuthority',
      'AI must never hold autonomous posting authority.',
    );
  }

  if (nonClaims.biAiAuthorityLevel !== AiAuthorityLevel.AdvisoryOnly) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
      'nonClaims.biAiAuthorityLevel',
      'BI AI authority must remain strictly AdvisoryOnly.',
    );
  }

  if (nonClaims.isProductionReady !== false || nonClaims.isOperationalAcceptanceGranted !== false) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.FalseProductionReadiness,
      'nonClaims.isProductionReady',
      'Pure-contract acceptance must never claim production or operational readiness.',
    );
  }

  if (nonClaims.isIndependentReviewEstablished !== false) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim,
      'nonClaims.isIndependentReviewEstablished',
      'Independent review must remain false without external reviewer evidence.',
    );
  }

  const immutableFalseKeys = [
    'isPersisted',
    'modifiesPhase2Infrastructure',
    'modifiesDeliveryLockSubTier',
    'introducesDbSchemasOrMigrations',
    'startsFollowOnProgramme',
    'autoCommitsToGit',
  ] as const;

  for (const key of immutableFalseKeys) {
    if (nonClaims[key] !== false) {
      addFinding(
        findings,
        VanSalesAcceptanceErrorCode.NonClaimTampering,
        `nonClaims.${key}`,
        `Non-claim invariant '${key}' must remain strictly false.`,
      );
    }
  }

  return finalize(nonClaims, findings);
}

// ---------------------------------------------------------------------------
// 3. Guard Against Premature Promotion / Over-Claiming
// ---------------------------------------------------------------------------

export function evaluateAcceptancePromotionRequest(
  request: unknown,
): VanAcceptanceResult<never> {
  const findings: VanAcceptanceFinding[] = [];
  if (!scanHostileInput(request, 'promotion', findings)) {
    return finalize(null as never, findings);
  }
  if (!isRecord(request)) {
    addFinding(findings, VanSalesAcceptanceErrorCode.MalformedInput, 'promotion', 'Request must be an object.');
    return finalize(null as never, findings);
  }

  const req = request as unknown as VanAcceptancePromotionRequest;
  if (req.requestedOperationalClassification === 'COMPLETE' && req.openBlockerCount > 0) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.BlockedCriterionMarkedComplete,
      'promotion.requestedOperationalClassification',
      `Cannot mark '${String(req.packageCode)}' operationally COMPLETE with ${req.openBlockerCount} open blocker(s).`,
    );
  }
  if (req.requestedProductionReady === true) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.FalseProductionReadiness,
      'promotion.requestedProductionReady',
      'Pure-contract test pass cannot promote programme to production ready.',
    );
  }
  if (req.requestedIndependentReviewEstablished === true) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim,
      'promotion.requestedIndependentReviewEstablished',
      'Cannot claim independent review established without external review provenance.',
    );
  }
  if (req.requestedAiAutonomousPosting === true) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
      'promotion.requestedAiAutonomousPosting',
      'Autonomous AI posting authority is strictly forbidden.',
    );
  }

  if (findings.length === 0) {
    addFinding(
      findings,
      VanSalesAcceptanceErrorCode.ProtectedBoundaryViolation,
      'promotion',
      'Pure P9.20 closure layer does not execute live status promotions.',
    );
  }

  return finalize(null as never, findings);
}

// ---------------------------------------------------------------------------
// 4. Deterministic Programme Closure Summary Builder
// ---------------------------------------------------------------------------

export function buildProgrammeClosureSummary(
  runId: VanAcceptanceRunId,
  matrix: readonly P9PackageAcceptanceEntry[] = P9_PACKAGE_ACCEPTANCE_MATRIX,
  nonClaims: VanSalesAcceptanceNonClaims = VAN_SALES_ACCEPTANCE_NON_CLAIMS,
): VanAcceptanceResult<P9ProgrammeClosureSummary> {
  const findings: VanAcceptanceFinding[] = [];
  const matrixRes = verifyPackageAcceptanceMatrix(matrix);
  if (!matrixRes.ok) {
    findings.push(...matrixRes.findings);
  }
  const ncRes = verifyClosureNonClaimsAndBoundaries(nonClaims);
  if (!ncRes.ok) {
    findings.push(...ncRes.findings);
  }

  let pureLayerCompleteCount = 0;
  let operationalBlockedCount = 0;
  let operationalNotVerifiedCount = 0;
  let totalP9PureTestsVerified = 0;

  for (const entry of matrix) {
    if (entry.pureLayerClassification === 'COMPLETE') pureLayerCompleteCount += 1;
    if (entry.operationalClassification === 'BLOCKED') operationalBlockedCount += 1;
    if (entry.operationalClassification === 'NOT_VERIFIED') operationalNotVerifiedCount += 1;
    if (entry.verifiedTestCount !== null) totalP9PureTestsVerified += entry.verifiedTestCount;
  }

  if (findings.length > 0) {
    return finalize(null as unknown as P9ProgrammeClosureSummary, findings);
  }

  return finalize(
    Object.freeze({
      contractVersion: VAN_SALES_ACCEPTANCE_VERSION,
      runId,
      totalPackages: matrix.length,
      integratedPureContractModules: P9_INTEGRATION_COMPATIBILITY_MATRIX.length,
      pureLayerCompleteCount,
      operationalBlockedCount,
      operationalNotVerifiedCount,
      totalP9PureTestsVerified,
      deliveryLockSubTierPreserved: DELIVERY_LOCK_SUB_TIER === '5.75',
      warehousePostingDisabledPreserved:
        nonClaims.warehousePostingFlag === 'WAREHOUSE_POSTING_DISABLED' &&
        nonClaims.enablesWarehousePosting === false,
      pureLayerClassification: 'COMPLETE' as const,
      operationalReadinessClassification: 'BLOCKED' as const,
      finalProgrammeClassification: 'PARTIALLY_COMPLETE' as const,
      isProductionReady: false as const,
      isIndependentReviewEstablished: false as const,
      aiHasAutonomousPostingAuthority: false as const,
      authorityNonClaims: nonClaims,
    }),
    findings,
  );
}
