/**
 * DISTROVA — P3.10.9 Adversarial Test Suite
 * Distributor-Facing Unified Visibility Design (`p3.10.9.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  DIAGNOSTICS_CONTRACT_VERSION,
  ExceptionCategory,
} from '../src/shared/crossDomainExceptionDiagnostics.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  IntegrationSourceDomain,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import { DOMAIN_DEPENDENCY_GRAPH_VERSION } from '../src/shared/domainDependencyGraph.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from '../src/shared/inventoryReconciliationEnvelope.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { TABA_CONTRACT_VERSION } from '../src/shared/tenantAuthorizationBoundaryAssessment.ts';
import {
  DISTRIBUTOR_ROLES,
  VISIBILITY_CONTRACT_VERSION,
  VISIBILITY_I18N,
  VISIBILITY_LOCALE_DIRECTION,
  VISIBILITY_NON_CLAIMS,
  VISIBILITY_SECTION_ORDER,
  VISIBILITY_UX_SPECS,
  buildUnifiedDistributorVisibility,
  serializeVisibilityDeterministically,
  type RawVisibilityItemInput,
  type VisibilityAuthorizationOptions,
} from '../src/shared/unifiedDistributorVisibility.ts';
import { VCEC_CONTRACT_VERSION } from '../src/shared/valuationCostEvidenceConsistency.ts';
import { WAREHOUSE_PERMISSIONS, type WarehouseId } from '../src/shared/warehouse.ts';
import { WRCC_CONTRACT_VERSION } from '../src/shared/warehouseReservationCustodyConsistency.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = 'WH-A1' as WarehouseId;
const WH_Z9 = 'WH-Z9' as WarehouseId;

function makeAuth(
  overrides: Partial<VisibilityAuthorizationOptions> = {},
): VisibilityAuthorizationOptions {
  const tenantContext: TenantContext = {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
  };
  const principal: AuthPrincipal = {
    actorId: 'actor-owner-01',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['owner'],
    permissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
  };
  const warehouseAccessGrant: WarehouseAccessGrant = {
    status: 'explicit_allowlist',
    tenantId: TENANT_A,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: [WH_A1],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
  return { tenantContext, principal, warehouseAccessGrant, ...overrides };
}

function makeItem(
  overrides: Partial<RawVisibilityItemInput> = {},
): RawVisibilityItemInput {
  return {
    itemRefId: 'item-inv-001',
    sectionId: 'INVENTORY_POSITION_AND_RECONCILIATION',
    sourceDomain: IntegrationSourceDomain.P37Distribution,
    authoritativeModule: 'inventoryReconciliationEnvelope',
    epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
    labelEn: 'On-hand Units',
    labelUr: 'موجودہ یونٹس',
    descriptionEn: 'Verified snapshot quantity.',
    descriptionUr: 'تصدیق شدہ سنیپ شاٹ مقدار۔',
    rawValue: '100.000',
    valueStatus: 'EXPLICIT',
    freshness: 'FRESH',
    completeness: 'COMPLETE',
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    ...overrides,
  };
}

test('valid unified evidence assembly preserves non-claims, P3.10.2–P3.10.8 versions, and deep freeze', () => {
  const items: RawVisibilityItemInput[] = [
    makeItem(),
    makeItem({
      itemRefId: 'item-val-zero',
      sectionId: 'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
      sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
      authoritativeModule: 'inventoryValuationEngine',
      epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
      rawValue: '0.00',
      valueStatus: 'EXPLICIT',
    }),
    makeItem({
      itemRefId: 'item-val-unavail',
      sectionId: 'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
      sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
      authoritativeModule: 'inventoryValuationEngine',
      epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
      rawValue: null,
      valueStatus: 'UNAVAILABLE',
      completeness: 'UNAVAILABLE',
    }),
    makeItem({
      itemRefId: 'item-diag-01',
      sectionId: 'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS',
      sourceDomain: IntegrationSourceDomain.P38Intelligence,
      authoritativeModule: 'crossDomainExceptionDiagnostics',
      epistemicKind: 'DERIVED_SUMMARY',
      severity: 'HIGH',
      sourceStatus: 'INCONSISTENT',
      diagnosticCategory: ExceptionCategory.ValuationCoverage,
      originalFindingRefId: 'diag-001',
      freshness: 'STALE',
      completeness: 'PARTIAL',
    }),
    makeItem({
      itemRefId: 'item-od-01',
      sectionId: 'OWNER_DECISIONS_AND_OPEN_BLOCKERS',
      sourceDomain: IntegrationSourceDomain.P36Warehouse,
      authoritativeModule: 'crossDomainIntegrationContracts',
      epistemicKind: 'UNRESOLVED_OWNER_DECISION',
      valueStatus: 'UNVERIFIED',
    }),
  ];

  const r1 = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-snap-001',
      requestedRole: 'owner',
      locale: 'en',
      items,
    },
    makeAuth(),
  );
  const r2 = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-snap-001',
      requestedRole: 'owner',
      locale: 'en',
      items: [...items].reverse(),
    },
    makeAuth(),
  );

  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'READY');
  assert.equal(r1.contractVersion, VISIBILITY_CONTRACT_VERSION);
  assert.equal(r1.dir, 'ltr');
  assert.equal(r1.roleAssessment.rolePermissionMatrixVerified, false);
  assert.equal(r1.roleAssessment.overallStatus, 'VISIBLE_AUTHORIZED');
  assert.equal(r1.sections.length, VISIBILITY_SECTION_ORDER.length);
  assert.equal(serializeVisibilityDeterministically(r1), serializeVisibilityDeterministically(r2));

  // Verify explicit zero vs unavailable distinction
  const valSec = r1.sections.find((s) => s.sectionId === 'VALUATION_COVERAGE_AND_UNVALUED_STOCK');
  assert.ok(valSec);
  assert.equal(valSec.renderState, 'INCOMPLETE');
  const zeroItem = valSec.items.find((i) => i.itemRefId === 'item-val-zero');
  const unavailItem = valSec.items.find((i) => i.itemRefId === 'item-val-unavail');
  assert.equal(zeroItem?.value.kind, 'EXPLICIT_ZERO');
  assert.equal(unavailItem?.value.kind, 'UNAVAILABLE');
  assert.equal(zeroItem?.executableActionAllowed, false);

  // Verify stale evidence preserved
  const diagSec = r1.sections.find((s) => s.sectionId === 'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS');
  assert.equal(diagSec?.items[0]?.freshness, 'STALE');

  // Verify empty sections marked EMPTY
  const custodySec = r1.sections.find((s) => s.sectionId === 'DISTRIBUTION_AND_CUSTODY_VISIBILITY');
  assert.equal(custodySec?.renderState, 'EMPTY');

  // Non-claims & P3.10.2–P3.10.8 base version pins
  assert.equal(r1.nonClaims.implementsDashboardUi, false);
  assert.equal(r1.nonClaims.exposesHttpApi, false);
  assert.equal(r1.nonClaims.persistsVisibilityState, false);
  assert.equal(r1.nonClaims.inventsRbacPermissions, false);
  assert.equal(r1.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(r1.nonClaims.fabricatesKpisOrTotals, false);
  assert.equal(r1.nonClaims.allowsExecutableActions, false);
  assert.equal(r1.nonClaims.claimsRealTimeData, false);
  assert.equal(r1.nonClaims.mwGap10Resolved, false);
  assert.equal(r1.nonClaims.p35High01Resolved, false);
  assert.equal(r1.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(r1.nonClaims.baseIntegrationContractVersion, CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseDependencyGraphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.equal(r1.nonClaims.baseReconciliationEnvelopeVersion, INVENTORY_RECONCILIATION_ENVELOPE_VERSION);
  assert.equal(r1.nonClaims.baseWrccContractVersion, WRCC_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseVcecContractVersion, VCEC_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseTabaContractVersion, TABA_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseDiagnosticsContractVersion, DIAGNOSTICS_CONTRACT_VERSION);
  assert.ok(r1.openBlockers.includes('MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION'));
  assert.ok(r1.openBlockers.includes('P3_5_HIGH_01_UNRESOLVED'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-01'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-02'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-03'));

  assert.equal(Object.isFrozen(r1), true);
  assert.equal(Object.isFrozen(r1.sections), true);
  assert.equal(Object.isFrozen(VISIBILITY_NON_CLAIMS), true);
});

test('enforces tenant and warehouse isolation, blocks cross-tenant items, and redacts sensitive text', () => {
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456';
  const result = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-iso-001',
      requestedRole: 'manager',
      locale: 'en',
      items: [
        makeItem({
          itemRefId: 'item-evil-tenant',
          tenantId: TENANT_B,
        }),
        makeItem({
          itemRefId: 'item-evil-wh',
          warehouseId: WH_Z9,
        }),
        makeItem({
          itemRefId: 'item-ok-redacted',
          descriptionEn: `Tenant ${TENANT_A} jwt=${fakeJwt} secret=topSecretVal`,
          descriptionUr: `ٹیننٹ ${TENANT_A} jwt=${fakeJwt} secret=topSecretVal`,
        }),
      ],
    },
    makeAuth({ sensitiveValues: ['topSecretVal'] }),
  );

  assert.equal(result.ok, false);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.crossTenantItemsBlocked, 1);
  assert.equal(result.rejectedItems.length, 2);

  const invSec = result.sections.find((s) => s.sectionId === 'INVENTORY_POSITION_AND_RECONCILIATION');
  assert.equal(invSec?.itemCount, 1);
  const kept = invSec?.items[0];
  assert.equal(kept?.redactionApplied, true);
  assert.equal(kept?.description.en.includes(TENANT_A), false);
  assert.equal(kept?.description.en.includes(fakeJwt), false);
  assert.equal(kept?.description.en.includes('topSecretVal'), false);
  assert.equal(kept?.description.ur.includes(TENANT_A), false);
});

test('unverified permissions, unsupported roles, AI actors, and untrusted contexts never grant visibility', () => {
  const missingCtx = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-no-ctx',
      requestedRole: 'owner',
      items: [makeItem()],
    },
    makeAuth({ tenantContext: null }),
  );
  assert.equal(missingCtx.status, 'UNVERIFIED');
  assert.equal(missingCtx.sections.every((s) => s.itemCount === 0), true);

  const missingGrant = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-no-grant',
      requestedRole: 'owner',
      items: [makeItem()],
    },
    makeAuth({ warehouseAccessGrant: null }),
  );
  assert.equal(missingGrant.status, 'UNVERIFIED');
  assert.equal(missingGrant.sections.every((s) => s.itemCount === 0), true);

  const salesman = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-sales',
      requestedRole: 'salesman',
      items: [makeItem()],
    },
    makeAuth(),
  );
  assert.equal(salesman.status, 'UNSUPPORTED');
  assert.equal(
    salesman.roleAssessment.perSectionStatus.VALUATION_COVERAGE_AND_UNVALUED_STOCK,
    'UNSUPPORTED',
  );

  const delivery = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-deliv',
      requestedRole: 'delivery_person',
      items: [makeItem()],
    },
    makeAuth(),
  );
  assert.equal(delivery.status, 'UNSUPPORTED');
  assert.equal(
    delivery.roleAssessment.perSectionStatus.DISTRIBUTION_AND_CUSTODY_VISIBILITY,
    'VISIBLE_AUTHORIZED',
  );
  assert.equal(
    delivery.roleAssessment.perSectionStatus.VALUATION_COVERAGE_AND_UNVALUED_STOCK,
    'UNSUPPORTED',
  );

  const aiActor = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-ai',
      requestedRole: 'owner',
      items: [makeItem()],
    },
    makeAuth({
      principal: {
        actorId: 'ai-01',
        actorKind: ActorKind.AiAgent,
        tenantId: TENANT_A,
        roleIds: ['owner'],
        permissions: [INVENTORY_PERMISSIONS.READ],
      },
    }),
  );
  assert.equal(aiActor.status, 'RESTRICTED');
  assert.equal(aiActor.roleAssessment.overallStatus, 'DENIED');

  const unknownRole = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-unk-role',
      requestedRole: 'super_admin_hack',
      items: [makeItem()],
    },
    makeAuth(),
  );
  assert.equal(unknownRole.status, 'UNSUPPORTED');
});

test('supports loading state, English LTR & Urdu RTL parity, and WCAG UX blueprints', () => {
  const ur = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-ur-load',
      requestedRole: 'owner',
      locale: 'ur',
      isLoading: true,
      items: [],
    },
    makeAuth(),
  );
  assert.equal(ur.locale, 'ur');
  assert.equal(ur.dir, 'rtl');
  assert.equal(ur.sections.every((s) => s.renderState === 'LOADING'), true);

  assert.equal(VISIBILITY_LOCALE_DIRECTION.en, 'ltr');
  assert.equal(VISIBILITY_LOCALE_DIRECTION.ur, 'rtl');
  assert.deepEqual(
    Object.keys(VISIBILITY_I18N.en.sectionTitles).sort(),
    Object.keys(VISIBILITY_I18N.ur.sectionTitles).sort(),
  );
  assert.deepEqual(
    Object.keys(VISIBILITY_I18N.en.roleLabels).sort(),
    [...DISTRIBUTOR_ROLES].sort(),
  );
  assert.deepEqual(
    Object.keys(VISIBILITY_I18N.ur.roleLabels).sort(),
    [...DISTRIBUTOR_ROLES].sort(),
  );
  assert.equal(VISIBILITY_UX_SPECS.length, 6);
  assert.equal(
    VISIBILITY_UX_SPECS.every((s) => s.contrastRequirement === 'WCAG_AA_4_5_1'),
    true,
  );
});

test('fails closed for malformed, prototype-polluted, circular, accessor, and wrong-version inputs', () => {
  assert.equal(
    buildUnifiedDistributorVisibility({
      contractVersion: 'p3.10.9.v999',
      viewSnapshotId: 'bad',
      requestedRole: 'owner',
      items: [],
    }).status,
    'FAIL_CLOSED',
  );

  const polluted = JSON.parse(
    `{"contractVersion":"${VISIBILITY_CONTRACT_VERSION}","viewSnapshotId":"pol","requestedRole":"owner","__proto__":{"a":1},"items":[]}`,
  );
  assert.equal(buildUnifiedDistributorVisibility(polluted, makeAuth()).status, 'FAIL_CLOSED');

  const circ: Record<string, unknown> = {
    contractVersion: VISIBILITY_CONTRACT_VERSION,
    viewSnapshotId: 'circ',
    requestedRole: 'owner',
    items: [],
  };
  circ.self = circ;
  assert.equal(buildUnifiedDistributorVisibility(circ, makeAuth()).status, 'FAIL_CLOSED');

  let called = false;
  const trap: Record<string, unknown> = {
    contractVersion: VISIBILITY_CONTRACT_VERSION,
    viewSnapshotId: 'trap',
    requestedRole: 'owner',
    items: [],
  };
  Object.defineProperty(trap, 'getter', {
    enumerable: true,
    get() {
      called = true;
      return 1;
    },
  });
  const res = buildUnifiedDistributorVisibility(trap, makeAuth());
  assert.equal(called, false);
  assert.equal(res.status, 'FAIL_CLOSED');
});

test('module source maintains strict runtime purity with zero UI/Node/floating-point coercion', () => {
  const srcPath = path.resolve(
    process.cwd(),
    'src/shared/unifiedDistributorVisibility.ts',
  );
  const source = fs.readFileSync(srcPath, 'utf8');
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const forbidden: readonly RegExp[] = [
    /\bDate\.now\s*\(/,
    /\bnew\s+Date\s*\(/,
    /\bMath\.random\s*\(/,
    /\.localeCompare\s*\(/,
    /\bprocess\.env\b/,
    /\bfetch\s*\(/,
    /\bfrom\s+['"]node:/,
    /\bfrom\s+['"]react/,
    /\brequire\s*\(/,
    /\bNumber\s*\(/,
    /\bparseFloat\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
    /\bconsole\./,
  ];
  for (const re of forbidden) {
    assert.equal(re.test(codeOnly), false, `Forbidden runtime construct matched: ${re}`);
  }
});
