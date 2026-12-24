/**
 * DISTROVA — P3.10.7 Adversarial Test Suite
 * Tenant & Authorization Boundary Assessment (`p3.10.7.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  IntegrationSourceDomain,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import { DOMAIN_DEPENDENCY_GRAPH_VERSION } from '../src/shared/domainDependencyGraph.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from '../src/shared/inventoryReconciliationEnvelope.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  TABA_CONTRACT_VERSION,
  TABA_NON_CLAIMS,
  TABA_STATUS_PRECEDENCE,
  TabaFindingCode,
  assessTenantAuthorizationBoundaries,
  serializeTabaResultDeterministically,
  type RawTabaAssessmentInput,
  type TabaAssessmentOptions,
} from '../src/shared/tenantAuthorizationBoundaryAssessment.ts';
import { VCEC_CONTRACT_VERSION } from '../src/shared/valuationCostEvidenceConsistency.ts';
import { WRCC_CONTRACT_VERSION } from '../src/shared/warehouseReservationCustodyConsistency.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = 'WH-A1' as WarehouseId;
const WH_A2 = 'WH-A2' as WarehouseId;
const WH_UNAUTH = 'WH-Z9' as WarehouseId;
const REF_TIME = '2026-12-20T12:00:00.000Z';
const FRESH_TIME = '2026-12-20T11:55:00.000Z';
const STALE_TIME = '2026-12-19T00:00:00.000Z';
const FUTURE_TIME = '2026-12-21T00:00:00.000Z';

function makeTenantContext(
  overrides: Partial<TenantContext> = {},
): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'actor-ops-01',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: [`${DomainId.CoreDistribution}:inventory.read`],
    ...overrides,
  };
}

function makeExplicitGrant(
  overrides: Partial<Extract<WarehouseAccessGrant, { status: 'explicit_allowlist' }>> = {},
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId: TENANT_A,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: [WH_A1, WH_A2],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
    ...overrides,
  };
}

function makeUnavailableGrant(tenantId = TENANT_A): WarehouseAccessGrant {
  return {
    status: 'unavailable',
    tenantId,
    source: 'unconfigured',
    allowedWarehouseIds: [],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeValidInput(
  overrides: Partial<RawTabaAssessmentInput> = {},
): RawTabaAssessmentInput {
  return {
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: 'taba-case-001',
    requestedWarehouseIds: [WH_A1],
    domainEvidence: [
      {
        sourceRefId: 'wh-rec-001',
        domain: IntegrationSourceDomain.P36Warehouse,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        trustClaim: 'auth_token',
        observedAt: FRESH_TIME,
        isComplete: true,
      },
      {
        sourceRefId: 'dist-rec-001',
        domain: IntegrationSourceDomain.P37Distribution,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        custodianTenantId: TENANT_A,
        custodianKind: 'assigned_driver',
        trustClaim: 'auth_token',
        observedAt: FRESH_TIME,
        isComplete: true,
      },
      {
        sourceRefId: 'intel-rec-001',
        domain: IntegrationSourceDomain.P38Intelligence,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        trustClaim: 'auth_token',
        observedAt: FRESH_TIME,
        isComplete: true,
      },
      {
        sourceRefId: 'cost-rec-001',
        domain: IntegrationSourceDomain.P39CostIntelligence,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        trustClaim: 'auth_token',
        observedAt: FRESH_TIME,
        isComplete: true,
      },
    ],
    grantRecords: [
      {
        grantId: 'grant-a1',
        tenantId: TENANT_A,
        status: 'explicit_allowlist',
        allowedWarehouseIds: [WH_A1, WH_A2],
        observedAt: FRESH_TIME,
        isComplete: true,
      },
    ],
    ...overrides,
  };
}

function makeValidOptions(
  overrides: Partial<TabaAssessmentOptions> = {},
): TabaAssessmentOptions {
  return {
    tenantContext: makeTenantContext(),
    principal: makePrincipal(),
    warehouseAccessGrant: makeExplicitGrant(),
    referenceTime: REF_TIME,
    maxAgeMs: 60 * 60 * 1000,
    ...overrides,
  };
}

test('valid same-tenant assessment returns PASS, deep-frozen, deterministic, preserves non-claims', () => {
  const input = makeValidInput();
  const options = makeValidOptions();

  const r1 = assessTenantAuthorizationBoundaries(input, options);
  const r2 = assessTenantAuthorizationBoundaries(input, options);

  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'PASS');
  assert.equal(r1.contractVersion, TABA_CONTRACT_VERSION);
  assert.equal(r1.contextTrustClass, 'SERVER_VERIFIED_AUTH_TOKEN');
  assert.equal(r1.findings.length, 0);
  assert.deepEqual(TABA_STATUS_PRECEDENCE, ['FAIL', 'UNVERIFIED', 'UNSUPPORTED', 'INCOMPLETE', 'PASS']);

  assert.equal(r1.nonClaims.replacesAuthenticationEngine, false);
  assert.equal(r1.nonClaims.replacesAuthorizationOrRbacEngine, false);
  assert.equal(r1.nonClaims.activatesPolicyOrRbac, false);
  assert.equal(r1.nonClaims.mwGap10Resolved, false);
  assert.equal(r1.nonClaims.p35High01Resolved, false);
  assert.equal(r1.nonClaims.persistsAuditSink, false);
  assert.equal(r1.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(r1.nonClaims.isPersisted, false);
  assert.equal(r1.nonClaims.warehousePostingEnabled, false);
  assert.equal(r1.nonClaims.baseIntegrationContractVersion, CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseDependencyGraphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.equal(r1.nonClaims.baseReconciliationEnvelopeVersion, INVENTORY_RECONCILIATION_ENVELOPE_VERSION);
  assert.equal(r1.nonClaims.baseWrccContractVersion, WRCC_CONTRACT_VERSION);
  assert.equal(r1.nonClaims.baseVcecContractVersion, VCEC_CONTRACT_VERSION);

  assert.ok(r1.openBlockers.includes('MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION'));
  assert.ok(r1.openBlockers.includes('P3_5_HIGH_01_UNRESOLVED'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-01'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-02'));
  assert.ok(r1.observations.some((o) => o.id === 'OBS-P3713-03'));

  assert.equal(Object.isFrozen(r1), true);
  assert.equal(Object.isFrozen(r1.boundarySummary), true);
  assert.equal(Object.isFrozen(r1.findings), true);
  assert.equal(Object.isFrozen(TABA_NON_CLAIMS), true);

  assert.equal(
    serializeTabaResultDeterministically(r1),
    serializeTabaResultDeterministically(r2),
  );
});

test('tenant spoofing, unverified headers, missing context, caller trust claim, and escalation fail closed', () => {
  // Missing TenantContext
  const missing = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ tenantContext: null }),
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'FAIL');
  assert.equal(missing.contextTrustClass, 'MISSING');
  assert.ok(missing.findings.some((f) => f.code === TabaFindingCode.MissingTenantContext));

  // header_unverified context
  const headerCtx = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ tenantContext: makeTenantContext({ source: 'header_unverified' }) }),
  );
  assert.equal(headerCtx.status, 'FAIL');
  assert.equal(headerCtx.contextTrustClass, 'HEADER_UNVERIFIED');
  assert.ok(headerCtx.findings.some((f) => f.code === TabaFindingCode.UntrustedTenantContext));

  // Spoofed header tenant ID (redacted in diagnostic text)
  const spoofed = assessTenantAuthorizationBoundaries(
    makeValidInput({ claimedHeaderTenantId: TENANT_B }),
    makeValidOptions(),
  );
  assert.equal(spoofed.status, 'FAIL');
  const spoofFinding = spoofed.findings.find(
    (f) => f.code === TabaFindingCode.TenantIdSpoofingDetected,
  );
  assert.ok(spoofFinding);
  assert.equal(spoofFinding.reason.includes(TENANT_B), false);
  assert.equal(spoofFinding.reason.includes(TENANT_A), false);

  // Caller-asserted trusted context + privilege escalation claim
  const callerTrust = assessTenantAuthorizationBoundaries(
    makeValidInput({
      callerAssertedTrustedContext: true,
      claimsPrivilegeEscalation: true,
    }),
    makeValidOptions(),
  );
  assert.equal(callerTrust.status, 'FAIL');
  assert.equal(callerTrust.boundarySummary.privilegeAndAuthorityIntegrity, 'FAIL');
  assert.ok(callerTrust.findings.some((f) => f.code === TabaFindingCode.CallerControlledContextClaim));
  assert.ok(callerTrust.findings.some((f) => f.code === TabaFindingCode.UnsupportedPrivilegeEscalation));
});

test('cross-tenant evidence injection, actor/principal conflict, and AI agent escalation fail closed', () => {
  const crossTenant = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'cost-evil-01',
          domain: IntegrationSourceDomain.P39CostIntelligence,
          tenantId: TENANT_B,
          warehouseId: WH_A1,
          trustClaim: 'header_unverified',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(crossTenant.status, 'FAIL');
  const inj = crossTenant.findings.find(
    (f) => f.code === TabaFindingCode.CrossTenantEvidenceInjection,
  );
  assert.ok(inj);
  assert.equal(inj.reason.includes(TENANT_B), false);
  assert.ok(crossTenant.findings.some((f) => f.code === TabaFindingCode.UntrustedTenantContext));

  const conflict = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ principal: makePrincipal({ tenantId: TENANT_B }) }),
  );
  assert.equal(conflict.status, 'FAIL');
  assert.ok(conflict.findings.some((f) => f.code === TabaFindingCode.ActorTenantConflict));

  const aiEscalation = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({
      principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    }),
  );
  assert.equal(aiEscalation.status, 'FAIL');
  assert.ok(aiEscalation.findings.some((f) => f.code === TabaFindingCode.AiPrivilegeEscalationAttempt));
});

test('MW-GAP-10 warehouse grant missing, unavailable, forged, escalated, mismatched, duplicate, and conflicting', () => {
  // Missing grant -> UNVERIFIED (never PASS)
  const missingGrant = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ warehouseAccessGrant: null }),
  );
  assert.equal(missingGrant.ok, false);
  assert.equal(missingGrant.status, 'UNVERIFIED');
  assert.ok(missingGrant.findings.some((f) => f.code === TabaFindingCode.MissingWarehouseAuthorization));

  // Unavailable grant -> UNVERIFIED
  const unavail = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ warehouseAccessGrant: makeUnavailableGrant() }),
  );
  assert.equal(unavail.ok, false);
  assert.equal(unavail.status, 'UNVERIFIED');
  assert.ok(unavail.findings.some((f) => f.code === TabaFindingCode.WarehouseAccessUnavailable));

  // Forged grant provenance flags -> FAIL
  const forged = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({
      warehouseAccessGrant: {
        ...makeExplicitGrant(),
        isPersisted: true as unknown as false,
      },
    }),
  );
  assert.equal(forged.status, 'FAIL');
  assert.ok(forged.findings.some((f) => f.code === TabaFindingCode.MalformedInput));

  // Warehouse scope escalation & grant tenant mismatch
  const escalated = assessTenantAuthorizationBoundaries(
    makeValidInput({ requestedWarehouseIds: [WH_UNAUTH] }),
    makeValidOptions(),
  );
  assert.equal(escalated.status, 'FAIL');
  assert.ok(escalated.findings.some((f) => f.code === TabaFindingCode.WarehouseScopeEscalation));

  const grantMismatch = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ warehouseAccessGrant: makeExplicitGrant({ tenantId: TENANT_B }) }),
  );
  assert.equal(grantMismatch.status, 'FAIL');
  assert.ok(grantMismatch.findings.some((f) => f.code === TabaFindingCode.WarehouseGrantTenantMismatch));

  // Duplicate grant -> INCOMPLETE
  const dup = assessTenantAuthorizationBoundaries(
    makeValidInput({
      grantRecords: [
        {
          grantId: 'g-1',
          tenantId: TENANT_A,
          status: 'explicit_allowlist',
          allowedWarehouseIds: [WH_A1],
          observedAt: FRESH_TIME,
          isComplete: true,
        },
        {
          grantId: 'g-1',
          tenantId: TENANT_A,
          status: 'explicit_allowlist',
          allowedWarehouseIds: [WH_A1],
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 'INCOMPLETE');
  assert.ok(dup.findings.some((f) => f.code === TabaFindingCode.DuplicateAuthorizationGrant));

  // Conflicting duplicate grant -> FAIL
  const conflictGrant = assessTenantAuthorizationBoundaries(
    makeValidInput({
      grantRecords: [
        {
          grantId: 'g-1',
          tenantId: TENANT_A,
          status: 'explicit_allowlist',
          allowedWarehouseIds: [WH_A1],
          observedAt: FRESH_TIME,
          isComplete: true,
        },
        {
          grantId: 'g-1',
          tenantId: TENANT_A,
          status: 'explicit_allowlist',
          allowedWarehouseIds: [WH_A1, WH_UNAUTH],
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(conflictGrant.status, 'FAIL');
  assert.ok(conflictGrant.findings.some((f) => f.code === TabaFindingCode.ConflictingAuthorizationGrant));

  // Malformed grantRecord entry does not throw
  const malformedGrantRec = assessTenantAuthorizationBoundaries(
    makeValidInput({
      grantRecords: [
        {
          grantId: 'bad grant!',
          tenantId: TENANT_A,
          status: 'explicit_allowlist',
          allowedWarehouseIds: [WH_A1],
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(malformedGrantRec.status, 'FAIL');
  assert.ok(malformedGrantRec.findings.some((f) => f.code === TabaFindingCode.MalformedInput));
});

test('P3.5 missing warehouseId yields UNSUPPORTED; cross-tenant custody, vehicle custodian, and replacesAuthority fail', () => {
  const missingWh = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'res-001',
          domain: IntegrationSourceDomain.P35Reservation,
          tenantId: TENANT_A,
          warehouseId: null,
          trustClaim: 'auth_token',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(missingWh.ok, false);
  assert.equal(missingWh.status, 'UNSUPPORTED');
  assert.ok(missingWh.findings.some((f) => f.code === TabaFindingCode.MissingReservationWarehouseId));

  const badCustody = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'cust-001',
          domain: IntegrationSourceDomain.P37Distribution,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          custodianTenantId: TENANT_B,
          custodianKind: 'vehicle',
          replacesAuthority: true,
          trustClaim: 'auth_token',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(badCustody.status, 'FAIL');
  assert.ok(badCustody.findings.some((f) => f.code === TabaFindingCode.CrossTenantCustodyReference));
  assert.ok(badCustody.findings.some((f) => f.code === TabaFindingCode.VehicleOwnershipAssumption));
  assert.ok(badCustody.findings.some((f) => f.code === TabaFindingCode.UnauthorizedAuthorityReplacement));
});

test('freshness, completeness, malformed/prototype-polluted/circular/accessor inputs fail closed', () => {
  const stale = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'ev-stale',
          domain: IntegrationSourceDomain.P36Warehouse,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          trustClaim: 'auth_token',
          observedAt: STALE_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(stale.status, 'UNVERIFIED');
  assert.ok(stale.findings.some((f) => f.code === TabaFindingCode.StaleAuthorizationEvidence));

  const future = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'ev-future',
          domain: IntegrationSourceDomain.P36Warehouse,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          trustClaim: 'auth_token',
          observedAt: FUTURE_TIME,
          isComplete: true,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(future.status, 'FAIL');
  assert.ok(future.findings.some((f) => f.code === TabaFindingCode.FutureDatedAuthorizationEvidence));

  const incomplete = assessTenantAuthorizationBoundaries(
    makeValidInput({
      domainEvidence: [
        {
          sourceRefId: 'ev-inc',
          domain: IntegrationSourceDomain.P36Warehouse,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          trustClaim: 'auth_token',
          observedAt: FRESH_TIME,
          isComplete: false,
        },
      ],
    }),
    makeValidOptions(),
  );
  assert.equal(incomplete.status, 'INCOMPLETE');
  assert.ok(incomplete.findings.some((f) => f.code === TabaFindingCode.IncompleteAuthorizationEvidence));

  // Missing principal yields UNVERIFIED
  const noPrincipal = assessTenantAuthorizationBoundaries(
    makeValidInput(),
    makeValidOptions({ principal: null }),
  );
  assert.equal(noPrincipal.status, 'UNVERIFIED');
  assert.equal(noPrincipal.boundarySummary.actorAndPrincipalBinding, 'UNVERIFIED');

  // Prototype pollution key
  const polluted = JSON.parse(
    `{"contractVersion":"${TABA_CONTRACT_VERSION}","assessmentId":"taba-pol","__proto__":{"admin":true},"domainEvidence":[]}`,
  );
  const pollRes = assessTenantAuthorizationBoundaries(polluted, makeValidOptions());
  assert.equal(pollRes.status, 'FAIL');
  assert.ok(pollRes.findings.some((f) => f.code === TabaFindingCode.PrototypePollutionKey));

  // Circular object
  const circular: Record<string, unknown> = {
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: 'taba-circ',
    domainEvidence: [],
  };
  circular.self = circular;
  const circRes = assessTenantAuthorizationBoundaries(circular, makeValidOptions());
  assert.equal(circRes.status, 'FAIL');
  assert.ok(circRes.findings.some((f) => f.code === TabaFindingCode.UnsafeObjectStructure));

  // Accessor getter (must not execute)
  let getterCalled = false;
  const withGetter: Record<string, unknown> = {
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: 'taba-get',
    domainEvidence: [],
  };
  Object.defineProperty(withGetter, 'trap', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'boom';
    },
  });
  const getterRes = assessTenantAuthorizationBoundaries(withGetter, makeValidOptions());
  assert.equal(getterCalled, false);
  assert.equal(getterRes.status, 'FAIL');
  assert.ok(getterRes.findings.some((f) => f.code === TabaFindingCode.UnsafeObjectStructure));
});

test('module source maintains strict runtime purity', () => {
  const srcPath = path.resolve(
    process.cwd(),
    'src/shared/tenantAuthorizationBoundaryAssessment.ts',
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
    /\brequire\s*\(/,
    /\bsetTimeout\s*\(/,
    /\bsetInterval\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
  ];
  for (const re of forbidden) {
    assert.equal(re.test(codeOnly), false, `Forbidden runtime construct matched: ${re}`);
  }
});
