import assert from 'node:assert/strict';
import test from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { previewPartyCsvImport } from '../src/shared/partyCsvImportPreview.ts';
import { asPartyImportBatchId } from '../src/shared/partyImportOfflineContracts.ts';
import type { PartyAuditEventId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { computeCanonicalPayloadSha256Hex } from '../src/shared/partyRelationshipHistoryValidators.ts';
import {
  CUSTOMER_PROVISIONAL_PERMISSIONS,
  PARTY_PROVISIONAL_PERMISSIONS,
  PARTY_SECURITY_AUDIT_CONTRACT_VERSION,
  PARTY_SECURITY_AUDIT_NON_CLAIMS,
  PARTY_SECURITY_INHERITED_BLOCKERS,
  PartySecurityAuditErrorCode,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  type PartyAuditEventEnvelope,
  type PartyProvisionalActionVerb,
} from '../src/shared/partySecurityAuditContracts.ts';
import {
  PARTY_PROVISIONAL_ACTION_RULES,
  auditPrivacyBoundaryFields,
  evaluateProvisionalPartyRbac,
  redactDiagnosticMessage,
  redactSensitivePayload,
  validatePartyAuditEventEnvelope,
} from '../src/shared/partySecurityAuditValidators.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha-1' as TenantId;
const TENANT_B = 'tenant-beta-secret-9' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const FOREIGN_PARTY = 'party-foreign-888' as PartyId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-9' as ActorId;
const EVENT_1 = 'audit-evt-001' as PartyAuditEventId;

function makeTenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makeActor(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['distributor_admin'],
    permissions: [
      ...Object.values(PARTY_PROVISIONAL_PERMISSIONS),
      ...Object.values(SUPPLIER_PROVISIONAL_PERMISSIONS),
      ...Object.values(CUSTOMER_PROVISIONAL_PERMISSIONS),
    ],
    ...overrides,
  };
}

function makeAuditEnvelope(
  overrides: Partial<PartyAuditEventEnvelope> = {},
): PartyAuditEventEnvelope {
  const base: Omit<PartyAuditEventEnvelope, 'payloadChecksum'> = {
    eventId: EVENT_1,
    tenantId: TENANT_A,
    domain: DomainId.ControlReliability,
    scope: 'party',
    actionVerb: 'party.activate',
    subjectPartyId: PARTY_1,
    subjectEntityId: PARTY_1,
    correlationId: 'corr-001',
    idempotencyKey: 'idem-001',
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    occurredAtIso: '2026-12-24T12:00:00Z',
    isStateMutating: true,
    outcome: 'ALLOWED_CONTRACT_ONLY',
    reasonCode: 'MANUAL_REVIEW_APPROVED',
    redactedSummary: 'Party activation contract validated on 2026-12-24T12:00:00Z.',
    metadata: {
      previousStatus: 'pending_review',
      nextStatus: 'active',
      version: 2,
    },
    auditPersistenceRequired: true,
    deliveryStatus: 'EMITTED_CONTRACT_ONLY',
    isPersistedAuditRecord: false,
    nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
    ...overrides,
  };
  if (overrides.payloadChecksum !== undefined) {
    return { ...base, payloadChecksum: overrides.payloadChecksum };
  }
  const fp = {
    eventId: base.eventId,
    tenantId: base.tenantId,
    domain: base.domain,
    scope: base.scope,
    actionVerb: base.actionVerb,
    subjectPartyId: base.subjectPartyId,
    subjectEntityId: base.subjectEntityId,
    correlationId: base.correlationId,
    idempotencyKey: base.idempotencyKey,
    actorId: base.actorId,
    actorKind: base.actorKind,
    occurredAtIso: base.occurredAtIso,
    isStateMutating: base.isStateMutating,
    outcome: base.outcome,
    reasonCode: base.reasonCode,
    redactedSummary: base.redactedSummary,
    metadata: base.metadata,
  };
  const hashRes = computeCanonicalPayloadSha256Hex(fp);
  assert.equal(hashRes.ok, true);
  return { ...base, payloadChecksum: hashRes.hash };
}

function deepFreeze<T>(obj: T): T {
  if (typeof obj !== 'object' || obj === null) return obj;
  for (const key of Object.getOwnPropertyNames(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return Object.freeze(obj);
}

// ---------------------------------------------------------------------------
// 1. Tenant, Auth, NO_AI & Provisional RBAC Matrix Tests
// ---------------------------------------------------------------------------

test('01. denies untrusted header_unverified tenant context and cross-tenant requests with zero foreign leakage', () => {
  const untrustedRbac = evaluateProvisionalPartyRbac({
    verb: 'party.read',
    principal: makeActor(),
    tenantContext: makeTenant({ source: 'header_unverified' }),
    targetTenantId: TENANT_A,
  });
  assert.equal(untrustedRbac.allowedContractOnly, false);
  assert.equal(untrustedRbac.canExecuteLiveMutation, false);
  assert.ok(untrustedRbac.denialCodes.includes(PartySecurityAuditErrorCode.UntrustedTenantContext));

  const untrustedAudit = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope(),
    actor: makeActor(),
    tenantContext: makeTenant({ source: 'header_unverified' }),
  });
  assert.equal(untrustedAudit.valid, false);
  assert.ok(
    untrustedAudit.findings.some((f) => f.code === PartySecurityAuditErrorCode.UntrustedTenantContext),
  );

  // Cross-tenant RBAC denial MUST NOT echo foreign tenantId
  const crossRbac = evaluateProvisionalPartyRbac({
    verb: 'party.write',
    principal: makeActor(),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_B,
  });
  assert.equal(crossRbac.allowedContractOnly, false);
  assert.ok(crossRbac.denialCodes.includes(PartySecurityAuditErrorCode.TenantMismatch));
  assert.equal(JSON.stringify(crossRbac).includes(TENANT_B), false);

  // Cross-tenant Audit envelope denial MUST NOT echo foreign tenantId
  const crossAudit = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope({ tenantId: TENANT_B }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(crossAudit.valid, false);
  assert.equal(JSON.stringify(crossAudit).includes(TENANT_B), false);
});

test('02. blocks AI actors across ALL verbs in PARTY_PROVISIONAL_ACTION_RULES (NO_AI parity)', () => {
  const allVerbs = Object.keys(PARTY_PROVISIONAL_ACTION_RULES) as PartyProvisionalActionVerb[];
  assert.ok(allVerbs.length >= 30);

  for (const verb of allVerbs) {
    const res = evaluateProvisionalPartyRbac({
      verb,
      principal: makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      tenantContext: makeTenant(),
      targetTenantId: TENANT_A,
      submitterActorId: ACTOR_SUBMIT,
    });
    assert.equal(res.allowedContractOnly, false, `AI must be blocked for verb "${verb}"`);
    assert.equal(res.canExecuteLiveMutation, false);
    assert.ok(
      res.denialCodes.includes(PartySecurityAuditErrorCode.AiAuthorityForbidden),
      `Expected AiAuthorityForbidden for verb "${verb}"`,
    );
    assert.equal(res.rolePermissionMatrixVerified, false);
  }
});

test('03. enforces namespace segregation (cross-namespace escalation) and Segregation of Duties (SoD)', () => {
  // Customer permission attempting Supplier activation -> CrossNamespaceEscalation
  const custToSup = evaluateProvisionalPartyRbac({
    verb: 'supplier.activate',
    principal: makeActor({ permissions: [CUSTOMER_PROVISIONAL_PERMISSIONS.WRITE] }),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
    submitterActorId: ACTOR_SUBMIT,
  });
  assert.equal(custToSup.allowedContractOnly, false);
  assert.ok(custToSup.denialCodes.includes(PartySecurityAuditErrorCode.CrossNamespaceEscalation));

  // Supplier permission attempting Party merge approval -> CrossNamespaceEscalation
  const supToParty = evaluateProvisionalPartyRbac({
    verb: 'party.merge_approve',
    principal: makeActor({ permissions: [SUPPLIER_PROVISIONAL_PERMISSIONS.ACTIVATE] }),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
    submitterActorId: ACTOR_SUBMIT,
  });
  assert.equal(supToParty.allowedContractOnly, false);
  assert.ok(supToParty.denialCodes.includes(PartySecurityAuditErrorCode.CrossNamespaceEscalation));

  // Empty permissions -> PermissionDenied
  const noPerm = evaluateProvisionalPartyRbac({
    verb: 'party.read',
    principal: makeActor({ permissions: [] }),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
  });
  assert.equal(noPerm.allowedContractOnly, false);
  assert.ok(noPerm.denialCodes.includes(PartySecurityAuditErrorCode.PermissionDenied));

  // SoD violation: same actor submits and approves
  const sameActorSod = evaluateProvisionalPartyRbac({
    verb: 'party.activate',
    principal: makeActor({ actorId: ACTOR_SUBMIT }),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
    submitterActorId: ACTOR_SUBMIT,
  });
  assert.equal(sameActorSod.allowedContractOnly, false);
  assert.ok(sameActorSod.denialCodes.includes(PartySecurityAuditErrorCode.SegregationOfDutiesViolation));

  // SoD violation: missing submitterActorId
  const missingSod = evaluateProvisionalPartyRbac({
    verb: 'party.merge_approve',
    principal: makeActor(),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
  });
  assert.equal(missingSod.allowedContractOnly, false);
  assert.ok(missingSod.denialCodes.includes(PartySecurityAuditErrorCode.SegregationOfDutiesViolation));

  // Authorized contract-only still keeps canExecuteLiveMutation: false and surfaces audit sink warning
  const okContract = evaluateProvisionalPartyRbac({
    verb: 'party.activate',
    principal: makeActor(),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
    submitterActorId: ACTOR_SUBMIT,
  });
  assert.equal(okContract.allowedContractOnly, true);
  assert.equal(okContract.canExecuteLiveMutation, false);
  assert.equal(okContract.auditPersistenceRequired, true);
  assert.equal(okContract.rolePermissionMatrixVerified, false);
  assert.equal(okContract.isAuthorizationEnforced, false);
  assert.ok(
    okContract.findings.some(
      (f) => f.code === PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
    ),
  );
});

// ---------------------------------------------------------------------------
// 2. Consolidated PartyAuditEventEnvelope Tests
// ---------------------------------------------------------------------------

test('04. validates PartyAuditEventEnvelope checksum, auditPersistenceRequired fail-closed flag, and contract-only honesty', () => {
  const validEnv = makeAuditEnvelope();
  const ok = validatePartyAuditEventEnvelope({
    envelope: validEnv,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.canExecuteLiveMutation, false);
  assert.equal(ok.value?.auditPersistenceRequired, true);
  assert.equal(ok.value?.isPersistedAuditRecord, false);
  assert.equal(ok.value?.deliveryStatus, 'EMITTED_CONTRACT_ONLY');
  assert.equal(ok.contractVersion, PARTY_SECURITY_AUDIT_CONTRACT_VERSION);
  assert.equal(ok.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(ok.nonClaims.rolePermissionMatrixVerified, false);

  // Tampered checksum rejected
  const badHash = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope({ payloadChecksum: 'f'.repeat(64) }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(badHash.valid, false);
  assert.ok(badHash.findings.some((f) => f.code === PartySecurityAuditErrorCode.ChecksumMismatch));

  // Mutating envelope claiming auditPersistenceRequired: false rejected fail-closed
  const noPersist = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope({ auditPersistenceRequired: false }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(noPersist.valid, false);
  assert.ok(
    noPersist.findings.some(
      (f) => f.code === PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
    ),
  );

  // Claiming persisted audit record rejected
  const fakePersisted = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope({ isPersistedAuditRecord: true as unknown as false }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(fakePersisted.valid, false);
  assert.ok(
    fakePersisted.findings.some(
      (f) => f.code === PartySecurityAuditErrorCode.ClaimedPersistedAuditForbidden,
    ),
  );

  // Invalid domain (AdvisoryOnly domain rejected for NO_AI audit envelopes)
  const badDomain = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnvelope({ domain: DomainId.CommercialIntelligence as unknown as DomainId.ControlReliability }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(badDomain.valid, false);
  assert.ok(badDomain.findings.some((f) => f.code === PartySecurityAuditErrorCode.InvalidDomainGovernance));

  // Audit envelope containing raw CNIC / foreign ID rejected without echoing raw values
  const leakyCnic = '35202-1234567-1';
  const leakyEnv = makeAuditEnvelope({
    redactedSummary: `Failed for CNIC ${leakyCnic} in ${TENANT_B}`,
    metadata: { CNIC: leakyCnic },
  });
  const leakyRes = validatePartyAuditEventEnvelope({
    envelope: leakyEnv,
    actor: makeActor(),
    tenantContext: makeTenant(),
    forbiddenForeignIds: [TENANT_B],
  });
  assert.equal(leakyRes.valid, false);
  const serialized = JSON.stringify(leakyRes);
  assert.equal(serialized.includes(leakyCnic), false, 'Raw CNIC must never appear in findings');
  assert.equal(serialized.includes(TENANT_B), false, 'Foreign tenant ID must never appear in findings');
});

// ---------------------------------------------------------------------------
// 3. Redaction Projector & Privacy-Boundary Sweep Tests
// ---------------------------------------------------------------------------

test('05. redactSensitivePayload scrubs mixed-case PII, tax IDs, phone, email, Bearer tokens, prices & foreign IDs without breaking timestamps/checksums', () => {
  const checksum = 'a'.repeat(64);
  const rawPayload = {
    partyId: PARTY_1,
    timestamp: '2026-12-24T12:00:00Z',
    checksum,
    CNIC: '35202-9876543-1',
    PersonalPhone: '+92 300 1234567',
    ntn: '1234567-8',
    rawExternalCode: 'ERP-SECRET-01',
    unitPricePaisa: '45000',
    message: `Denied for ${TENANT_B} email=alice@example.com phone=+92-300-7654321 NTN: 7654321-0 Bearer eyJhbGciOiJIUzI1NiJ9.abc`,
  };

  const res = redactSensitivePayload<Record<string, unknown>>(rawPayload, {
    forbiddenForeignIds: [TENANT_B],
  });

  assert.equal(res.projected.partyId, PARTY_1);
  assert.equal(res.projected.timestamp, '2026-12-24T12:00:00Z');
  assert.equal(res.projected.checksum, checksum);
  assert.equal(res.projected.CNIC, '[REDACTED]');
  assert.equal(res.projected.PersonalPhone, '[REDACTED]');
  assert.equal(res.projected.ntn, '[REDACTED]');
  assert.equal(res.projected.rawExternalCode, '[REDACTED]');
  assert.equal(res.projected.unitPricePaisa, '[REDACTED]');

  const msg = String(res.projected.message);
  assert.equal(msg.includes(TENANT_B), false);
  assert.equal(msg.includes('alice@example.com'), false);
  assert.equal(msg.includes('7654321'), false);
  assert.equal(msg.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.ok(res.redactedKeyCount >= 5);
  assert.ok(res.redactedForeignRefCount >= 1);
  assert.ok(res.redactedPatternCount >= 3);

  // Diagnostic string redactor
  const scrubbedMsg = redactDiagnosticMessage(
    `Error on ${FOREIGN_PARTY}: CNIC 35202-1111111-1, call 0300-1234567`,
    { forbiddenForeignIds: [FOREIGN_PARTY] },
  );
  assert.equal(scrubbedMsg.includes(FOREIGN_PARTY), false);
  assert.equal(scrubbedMsg.includes('35202-1111111-1'), false);
  assert.equal(scrubbedMsg.includes('0300-1234567'), false);

  // Opt-in price visibility only when explicitly authorized
  const priceAllowed = redactSensitivePayload<Record<string, unknown>>(
    { unitPricePaisa: '45000', CNIC: '35202-9876543-1' },
    { allowPriceFields: true },
  );
  assert.equal(priceAllowed.projected.unitPricePaisa, '45000');
  assert.equal(priceAllowed.projected.CNIC, '[REDACTED]');
});

test('06. auditPrivacyBoundaryFields detects hostile keys, throwing getters, circular refs & mixed-case PII without echoing raw values', () => {
  const hostile: Record<string, unknown> = {
    safeField: 'hello',
    CNIC: '35202-5555555-5',
    PersonalPhone: '+92 321 9998888',
    note: `leaked ${TENANT_B}`,
  };
  Object.defineProperty(hostile, '__proto__', { value: { evil: true }, enumerable: true });
  Object.defineProperty(hostile, 'trap', {
    get() {
      throw new Error('getter must never execute');
    },
    enumerable: true,
  });
  hostile.self = hostile;

  const sweep = auditPrivacyBoundaryFields(hostile, {
    forbiddenForeignIds: [TENANT_B],
  });
  assert.equal(sweep.clean, false);
  assert.equal(sweep.disallowedPiiKeyCount, 2);
  assert.equal(sweep.prototypeKeyCount, 1);
  assert.equal(sweep.accessorCount, 1);
  assert.equal(sweep.foreignLeakCount, 1);
  const json = JSON.stringify(sweep);
  assert.equal(json.includes('35202-5555555-5'), false);
  assert.equal(json.includes('9998888'), false);
  assert.equal(json.includes(TENANT_B), false);

  // Also test redaction projector safely blocks hostile objects without invoking getter
  const projected = redactSensitivePayload(hostile, { forbiddenForeignIds: [TENANT_B] });
  assert.equal(projected.blockedPrototypeKeyCount, 1);
  assert.equal(projected.blockedAccessorCount, 1);
  assert.equal(projected.truncatedForSafety, true);
});

// ---------------------------------------------------------------------------
// 4. P5.17 CSV Preview Integration, Determinism & Blocker Preservation Tests
// ---------------------------------------------------------------------------

test('07. P5.17 CSV preview projected through redaction projector emits zero raw PII or foreign IDs', () => {
  const preview = previewPartyCsvImport({
    csvInput:
      'rowId,tenantId,entityKind,idempotencyKey,cnic,rawExternalCode,legalNameEn\n' +
      `r-1,${TENANT_A},party,k-1,35202-4444444-4,ERP-999,Alpha\n` +
      `r-2,${TENANT_B},party,k-2,35202-3333333-3,ERP-888,Beta\n`,
    batchId: asPartyImportBatchId('sec-csv-001'),
    tenantId: TENANT_A,
    sourceSystem: 'legacy_erp_01',
    idempotencyKey: 'sec-idem-001',
    submittedAtIso: '2026-12-24T12:00:00Z',
    actor: makeActor(),
    tenantContext: makeTenant(),
  });

  const redacted = redactSensitivePayload(preview, {
    forbiddenForeignIds: [TENANT_B],
  });
  const afterSweep = auditPrivacyBoundaryFields(redacted.projected, {
    forbiddenForeignIds: [TENANT_B],
  });

  const serialized = JSON.stringify(redacted.projected);
  assert.equal(serialized.includes('35202-4444444-4'), false);
  assert.equal(serialized.includes('35202-3333333-3'), false);
  assert.equal(serialized.includes('ERP-999'), false);
  assert.equal(serialized.includes('ERP-888'), false);
  assert.equal(serialized.includes(TENANT_B), false);
  assert.equal(afterSweep.foreignLeakCount, 0);
  assert.equal(afterSweep.sensitivePatternCount, 0);
});

test('08. 10x deterministic execution, frozen-input immutability & all inherited blockers preserved', () => {
  const rbacReq = deepFreeze({
    verb: 'party.activate' as const,
    principal: makeActor(),
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
    submitterActorId: ACTOR_SUBMIT,
  });
  const envReq = deepFreeze({
    envelope: makeAuditEnvelope(),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });

  const rbacBase = JSON.stringify(evaluateProvisionalPartyRbac(rbacReq));
  const envBase = JSON.stringify(validatePartyAuditEventEnvelope(envReq));

  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(evaluateProvisionalPartyRbac(rbacReq)), rbacBase);
    assert.equal(JSON.stringify(validatePartyAuditEventEnvelope(envReq)), envBase);
  }

  for (const blocker of [
    'P5-OD-05',
    'P5-OD-08',
    'P5-OD-09',
    'SESSION_15_NOT_READY',
    'P5R-F03',
    'P5R-F04',
    'WSB-F05',
    'WSB-F06',
    'WSB-V2-OBS-01',
    'WSB-V2-OBS-02',
    'OD-01..OD-10',
    'PRODUCTION_BLOCKER_A',
    'PRODUCTION_BLOCKER_B',
    'NO_PERSISTED_AUDIT_SINK',
  ]) {
    assert.ok(PARTY_SECURITY_INHERITED_BLOCKERS.includes(blocker as never), `Missing blocker ${blocker}`);
  }
  assert.equal(PARTY_SECURITY_AUDIT_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(PARTY_SECURITY_AUDIT_NON_CLAIMS.isProductionReady, false);
});
