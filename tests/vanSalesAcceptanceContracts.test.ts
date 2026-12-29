/**
 * P9.20 — Final Acceptance & Programme Closure Tests.
 *
 * Verifies:
 * 1. Complete 20-package P9.01–P9.20 acceptance matrix, report files on disk,
 *    and exact alignment with all 17 P9.02–P9.18 real version exports + P9.19.
 * 2. Strict separation between pure-contract readiness (`COMPLETE`) and
 *    operational readiness (`BLOCKED` / `NOT_VERIFIED`), yielding overall
 *    programme classification `PARTIALLY_COMPLETE` while live infra is absent.
 * 3. Protected Phase 2 boundaries (`DELIVERY_LOCK_SUB_TIER === '5.75'`,
 *    `WAREHOUSE_POSTING_DISABLED`, `server/db/unitOfWork.ts` without `5.85`,
 *    zero DB migrations, zero autonomous AI posting authority).
 * 4. Fail-closed rejection of premature operational/production promotion,
 *    false independent-review claims, AI escalation, version drift, missing
 *    or duplicate package entries, and tampered non-claims.
 * 5. Hostile-input guards (own `__proto__`, getter trap without firing,
 *    circular reference), static purity scan, and `src/shared/index.ts` isolation.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  P9_INTEGRATION_COMPATIBILITY_MATRIX,
  P9_PACKAGE_ACCEPTANCE_MATRIX,
  VAN_SALES_ACCEPTANCE_NON_CLAIMS,
  VAN_SALES_ACCEPTANCE_VERSION,
  VanSalesAcceptanceErrorCode,
  asVanAcceptanceRunId,
  type P9PackageAcceptanceEntry,
  type VanSalesAcceptanceNonClaims,
} from '../src/shared/vanSalesAcceptanceContracts.ts';
import {
  buildProgrammeClosureSummary,
  evaluateAcceptancePromotionRequest,
  verifyClosureNonClaimsAndBoundaries,
  verifyPackageAcceptanceMatrix,
} from '../src/shared/vanSalesAcceptanceValidators.ts';

const RUN_ID = asVanAcceptanceRunId('p920-acceptance-run-001');

describe('P9.20 — Final Acceptance & Programme Closure', () => {
  it('verifies complete 20-package matrix, disk reports, P9.19 alignment, and closure summary', () => {
    assert.equal(VAN_SALES_ACCEPTANCE_VERSION, 'p9.20.v1');
    assert.equal(P9_PACKAGE_ACCEPTANCE_MATRIX.length, 20);
    assert.equal(P9_INTEGRATION_COMPATIBILITY_MATRIX.length, 17);
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');

    const root = process.cwd();
    // All 19 prior reports (P9.01–P9.19) must already exist on disk
    for (const entry of P9_PACKAGE_ACCEPTANCE_MATRIX) {
      if (entry.packageCode !== 'P9.20') {
        assert.equal(
          existsSync(path.join(root, entry.reportFile)),
          true,
          `Missing report file on disk: ${entry.reportFile}`,
        );
      }
    }

    const matrixRes = verifyPackageAcceptanceMatrix(P9_PACKAGE_ACCEPTANCE_MATRIX);
    assert.equal(matrixRes.ok, true);

    const summaryRes = buildProgrammeClosureSummary(RUN_ID);
    assert.equal(summaryRes.ok, true);
    if (!summaryRes.ok) return;

    assert.equal(summaryRes.value.totalPackages, 20);
    assert.equal(summaryRes.value.integratedPureContractModules, 17);
    assert.equal(summaryRes.value.pureLayerCompleteCount, 20);
    assert.equal(summaryRes.value.operationalBlockedCount, 19);
    assert.equal(summaryRes.value.operationalNotVerifiedCount, 1);
    assert.equal(summaryRes.value.totalP9PureTestsVerified, 173);
    assert.equal(summaryRes.value.deliveryLockSubTierPreserved, true);
    assert.equal(summaryRes.value.warehousePostingDisabledPreserved, true);
    assert.equal(summaryRes.value.pureLayerClassification, 'COMPLETE');
    assert.equal(summaryRes.value.operationalReadinessClassification, 'BLOCKED');
    assert.equal(summaryRes.value.finalProgrammeClassification, 'PARTIALLY_COMPLETE');
    assert.equal(summaryRes.value.isProductionReady, false);
    assert.equal(summaryRes.value.isIndependentReviewEstablished, false);
    assert.equal(summaryRes.value.aiHasAutonomousPostingAuthority, false);
  });

  it('enforces protected Phase 2 boundaries, lock tier 5.75, and non-claims', () => {
    const valid = verifyClosureNonClaimsAndBoundaries(VAN_SALES_ACCEPTANCE_NON_CLAIMS);
    assert.equal(valid.ok, true);

    const root = process.cwd();
    const uowSrc = readFileSync(path.join(root, 'server/db/unitOfWork.ts'), 'utf8');
    assert.equal(uowSrc.includes('5.85'), false);

    const driftedCases: Array<{
      patch: Partial<VanSalesAcceptanceNonClaims>;
      expectedCode: VanSalesAcceptanceErrorCode;
    }> = [
      {
        patch: { deliveryLockSubTier: '5.85' as unknown as typeof DELIVERY_LOCK_SUB_TIER },
        expectedCode: VanSalesAcceptanceErrorCode.LockSubTierDrift,
      },
      {
        patch: { enablesWarehousePosting: true as unknown as false },
        expectedCode: VanSalesAcceptanceErrorCode.WarehousePostingEnabled,
      },
      {
        patch: { aiHasAutonomousPostingAuthority: true as unknown as false },
        expectedCode: VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden,
      },
      {
        patch: { isProductionReady: true as unknown as false },
        expectedCode: VanSalesAcceptanceErrorCode.FalseProductionReadiness,
      },
      {
        patch: { isIndependentReviewEstablished: true as unknown as false },
        expectedCode: VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim,
      },
      {
        patch: { modifiesPhase2Infrastructure: true as unknown as false },
        expectedCode: VanSalesAcceptanceErrorCode.NonClaimTampering,
      },
    ];

    for (const tc of driftedCases) {
      const res = verifyClosureNonClaimsAndBoundaries({
        ...VAN_SALES_ACCEPTANCE_NON_CLAIMS,
        ...tc.patch,
      });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(res.findings.some((f) => f.code === tc.expectedCode));
    }
  });

  it('rejects missing/duplicate entries, version drift, premature operational completion, and AI escalation', () => {
    // Missing P9.20
    const missingRes = verifyPackageAcceptanceMatrix(
      P9_PACKAGE_ACCEPTANCE_MATRIX.slice(0, 19),
    );
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.ok(
        missingRes.findings.some(
          (f) => f.code === VanSalesAcceptanceErrorCode.MissingPackageEntry,
        ),
      );
    }

    // Duplicate P9.02
    const dupRes = verifyPackageAcceptanceMatrix([
      ...P9_PACKAGE_ACCEPTANCE_MATRIX,
      P9_PACKAGE_ACCEPTANCE_MATRIX[1],
    ]);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) {
      assert.ok(
        dupRes.findings.some(
          (f) => f.code === VanSalesAcceptanceErrorCode.DuplicatePackageEntry,
        ),
      );
    }

    // Mutated version, false operational COMPLETE, false independent review, AI escalation on P9.18
    const mutated: P9PackageAcceptanceEntry[] = P9_PACKAGE_ACCEPTANCE_MATRIX.map((entry) => {
      if (entry.packageCode === 'P9.02') {
        return {
          ...entry,
          contractVersion: 'p9.02.v99',
          operationalClassification: 'COMPLETE',
          independentReviewStatus: 'COMPLETE',
        };
      }
      if (entry.packageCode === 'P9.18') {
        return { ...entry, aiAuthorityLevel: AiAuthorityLevel.None };
      }
      if (entry.packageCode === 'P9.09') {
        return { ...entry, aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly };
      }
      return entry;
    });
    const mutRes = verifyPackageAcceptanceMatrix(mutated);
    assert.equal(mutRes.ok, false);
    if (!mutRes.ok) {
      const codes = new Set(mutRes.findings.map((f) => f.code));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.VersionMismatch));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.FalseOperationalReadiness));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden));
    }
  });

  it('rejects premature promotion requests and hostile inputs without firing getter traps', () => {
    const promo = evaluateAcceptancePromotionRequest({
      packageCode: 'P9.12',
      requestedOperationalClassification: 'COMPLETE',
      requestedProductionReady: true,
      requestedIndependentReviewEstablished: true,
      requestedAiAutonomousPosting: true,
      openBlockerCount: 4,
    });
    assert.equal(promo.ok, false);
    if (!promo.ok) {
      const codes = new Set(promo.findings.map((f) => f.code));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.BlockedCriterionMarkedComplete));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.FalseProductionReadiness));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.FalseIndependentReviewClaim));
      assert.ok(codes.has(VanSalesAcceptanceErrorCode.AiAutonomousAuthorityForbidden));
    }

    // Own __proto__
    const protoObj = {};
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    const protoRes = evaluateAcceptancePromotionRequest(protoObj);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) {
      assert.ok(
        protoRes.findings.some((f) => f.code === VanSalesAcceptanceErrorCode.HostileInput),
      );
    }

    // Getter trap must NOT execute
    let trapFired = false;
    const getterObj = {};
    Object.defineProperty(getterObj, 'requestedProductionReady', {
      enumerable: true,
      get() {
        trapFired = true;
        return false;
      },
    });
    const getterRes = evaluateAcceptancePromotionRequest(getterObj);
    assert.equal(getterRes.ok, false);
    assert.equal(trapFired, false);

    // Circular ref
    const circ: Record<string, unknown> = { packageCode: 'P9.20' };
    circ.self = circ;
    const circRes = evaluateAcceptancePromotionRequest(circ);
    assert.equal(circRes.ok, false);
    if (!circRes.ok) {
      assert.ok(
        circRes.findings.some((f) => f.code === VanSalesAcceptanceErrorCode.HostileInput),
      );
    }
  });

  it('preserves static purity and keeps src/shared/index.ts barrel untouched', () => {
    const root = process.cwd();
    const contractsSrc = readFileSync(
      path.join(root, 'src/shared/vanSalesAcceptanceContracts.ts'),
      'utf8',
    );
    const validatorsSrc = readFileSync(
      path.join(root, 'src/shared/vanSalesAcceptanceValidators.ts'),
      'utf8',
    );
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbiddenPatterns: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const pat of forbiddenPatterns) {
        assert.equal(pat.regex.test(codeOnly), false, `${label} must not contain ${pat.label}`);
      }
    }

    assert.equal(barrelSrc.includes('vanSalesAcceptance'), false);
  });
});
