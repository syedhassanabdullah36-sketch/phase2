import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { SupplierId } from '../src/shared/catalogue.ts';
import { DatabaseRole, DomainId } from '../src/shared/constants.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
  type SyncEnvelope,
} from '../src/shared/events.ts';
import { parsePaisaFromMajor, type PaisaAmount } from '../src/shared/money.ts';
import {
  P5CrossDomainCompatErrorCode,
  validateP3CustomerIdReference,
  validateSupplierPartyLinkCompatibility,
  verifyBigIntPaisaCompatibility,
  verifyCrossDomainAuthorityInventory,
  verifyCrossDomainSyncEnvelopeParity,
} from '../src/shared/p5CrossDomainCompatibility.ts';
import {
  parseCsv,
  previewPartyCsvImport,
  validateCsvHeaders,
} from '../src/shared/partyCsvImportPreview.ts';
import {
  MAX_IMPORT_PRIOR_KEYS,
  PartyCsvErrorCode,
  type PartyCsvPreviewRequest,
} from '../src/shared/partyCsvImportPreviewContracts.ts';
import {
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyAuditEventId,
  type PartyId,
  type PartyRoleLinkId,
  type PartyRoleReference,
} from '../src/shared/partyIdentityContracts.ts';
import {
  asPartyImportBatchId,
  type ExternalMappingRecord,
} from '../src/shared/partyImportOfflineContracts.ts';
import { computeCanonicalPayloadSha256Hex } from '../src/shared/partyRelationshipHistoryValidators.ts';
import {
  PARTY_SECURITY_AUDIT_NON_CLAIMS,
  PartySecurityAuditErrorCode,
  type PartyAuditEventEnvelope,
} from '../src/shared/partySecurityAuditContracts.ts';
import {
  auditPrivacyBoundaryFields,
  evaluateProvisionalPartyRbac,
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

const TENANT_A = 'tenant-s19-alpha' as TenantId;
const TENANT_B = 'tenant-s19-beta' as TenantId;
const PARTY_1 = 'party-s19-001' as PartyId;
const PARTY_2 = 'party-s19-002' as PartyId;
const SUP_1 = 'sup-s19-001' as SupplierId;
const CUST_1 = 'cust-s19-001' as CustomerId;
const ACTOR_H = 'actor-s19-human' as ActorId;
const ACTOR_AI = 'actor-s19-ai' as ActorId;

function sha256(value: unknown): string {
  const res = computeCanonicalPayloadSha256Hex(value);
  assert.equal(res.ok, true);
  return res.hash;
}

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
    actorId: ACTOR_H,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['s19-tester'],
    permissions: [
      PARTY_PROVISIONAL_PERMISSIONS.READ,
      PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      PARTY_PROVISIONAL_PERMISSIONS.MERGE_APPROVE,
    ],
    ...overrides,
  };
}

function makeCsvReq(overrides: Partial<PartyCsvPreviewRequest> = {}): PartyCsvPreviewRequest {
  return {
    csvInput:
      'rowId,tenantId,entityKind,idempotencyKey,baseVersion,currentAuthoritativeVersion,existingPartyId,legalName\n' +
      `r1,${TENANT_A},party,idem-r1,1,1,${PARTY_1},"Alpha Traders"\n`,
    batchId: asPartyImportBatchId('batch-s19-001'),
    tenantId: TENANT_A,
    sourceSystem: 'erp_s19',
    idempotencyKey: 'idem-batch-s19-001',
    submittedAtIso: '2026-12-24T12:00:00Z',
    actor: makeActor(),
    tenantContext: makeTenant(),
    ...overrides,
  };
}

function makeAuditEnv(overrides: Partial<PartyAuditEventEnvelope> = {}): PartyAuditEventEnvelope {
  const base: PartyAuditEventEnvelope = {
    eventId: 'evt-s19-001' as PartyAuditEventId,
    tenantId: TENANT_A,
    domain: DomainId.CoreDistribution,
    scope: 'duplicate_governance',
    actionVerb: 'party.merge_approve',
    subjectPartyId: PARTY_1,
    subjectEntityId: 'prop-s19-1',
    correlationId: 'corr-s19-1',
    idempotencyKey: 'idem-evt-s19-1',
    actorId: ACTOR_H,
    actorKind: ActorKind.HumanUser,
    occurredAtIso: '2026-12-24T12:00:00Z',
    isStateMutating: true,
    outcome: 'ALLOWED_CONTRACT_ONLY',
    reasonCode: 'MERGE_REVIEWED',
    redactedSummary: 'Contract-only merge approval event validated.',
    metadata: { proposalVersion: 2 },
    payloadChecksum: '0'.repeat(64),
    auditPersistenceRequired: true,
    deliveryStatus: 'EMITTED_CONTRACT_ONLY',
    isPersistedAuditRecord: false,
    nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
    ...overrides,
  };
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
  return { ...base, payloadChecksum: sha256(fp) };
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  for (const key of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value);
    }
  }
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------
// S19-01: Audit rule parity prevents spoofed isStateMutating: false bypass
// ---------------------------------------------------------------------------

test('01. S19-01 rejects spoofed isStateMutating: false & auditPersistenceRequired: false on mutating actionVerb', () => {
  const spoofedHuman = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnv({
      actionVerb: 'party.merge_approve',
      isStateMutating: false,
      auditPersistenceRequired: false,
    }),
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(spoofedHuman.valid, false);
  assert.ok(spoofedHuman.findings.some((f) => f.code === PartySecurityAuditErrorCode.MalformedInput));
  assert.ok(
    spoofedHuman.findings.some(
      (f) => f.code === PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
    ),
  );

  const spoofedAi = validatePartyAuditEventEnvelope({
    envelope: makeAuditEnv({
      actionVerb: 'party.merge_approve',
      isStateMutating: false,
      auditPersistenceRequired: false,
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
    }),
    actor: makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenant(),
  });
  assert.equal(spoofedAi.valid, false);
  assert.ok(
    spoofedAi.findings.some((f) => f.code === PartySecurityAuditErrorCode.AiAuthorityForbidden),
  );
});

// ---------------------------------------------------------------------------
// S19-02: evaluateProvisionalPartyRbac handles non-array permissions & getters
// ---------------------------------------------------------------------------

test('02. S19-02 evaluateProvisionalPartyRbac fails closed on non-array permissions and getter traps without throwing', () => {
  const badPerms = evaluateProvisionalPartyRbac({
    verb: 'party.read',
    principal: { ...makeActor(), permissions: null as unknown as AuthPrincipal['permissions'] },
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
  });
  assert.equal(badPerms.allowedContractOnly, false);
  assert.ok(badPerms.denialCodes.includes(PartySecurityAuditErrorCode.PermissionDenied));

  let getterTriggered = false;
  const trappedTenant = { isolationMode: 'strict_row_scoped', source: 'auth_token' } as unknown as TenantContext;
  Object.defineProperty(trappedTenant, 'tenantId', {
    enumerable: true,
    get: () => {
      getterTriggered = true;
      throw new Error('BOOM_TENANT');
    },
  });
  const resTenant = evaluateProvisionalPartyRbac({
    verb: 'party.read',
    principal: makeActor(),
    tenantContext: trappedTenant,
    targetTenantId: TENANT_A,
  });
  assert.equal(resTenant.allowedContractOnly, false);
  assert.equal(getterTriggered, false);
  assert.ok(resTenant.denialCodes.includes(PartySecurityAuditErrorCode.UntrustedTenantContext));

  let principalGetterTriggered = false;
  const trappedPrincipal = { ...makeActor() } as unknown as AuthPrincipal;
  Object.defineProperty(trappedPrincipal, 'permissions', {
    enumerable: true,
    get: () => {
      principalGetterTriggered = true;
      throw new Error('BOOM_PRINCIPAL');
    },
  });
  const resPrincipal = evaluateProvisionalPartyRbac({
    verb: 'party.read',
    principal: trappedPrincipal,
    tenantContext: makeTenant(),
    targetTenantId: TENANT_A,
  });
  assert.equal(resPrincipal.allowedContractOnly, false);
  assert.equal(principalGetterTriggered, false);
  assert.ok(resPrincipal.denialCodes.includes(PartySecurityAuditErrorCode.PermissionDenied));
});

// ---------------------------------------------------------------------------
// S19-03: previewPartyCsvImport strict auth_token allowlist on empty CSV
// ---------------------------------------------------------------------------

test('03. S19-03 previewPartyCsvImport rejects spoofed or missing tenantContext.source even on header-only CSV', () => {
  const headerOnlyCsv = 'rowId,tenantId,entityKind\n';
  for (const badSource of ['spoofed_source', '', undefined, null]) {
    const res = previewPartyCsvImport(
      makeCsvReq({
        csvInput: headerOnlyCsv,
        tenantContext: {
          tenantId: TENANT_A,
          isolationMode: 'strict_row_scoped',
          source: badSource as TenantContext['source'],
        },
      }),
    );
    assert.equal(res.status, 'FAILED_INPUT');
    assert.equal(res.errors[0]?.code, PartyCsvErrorCode.InputAuthOrTenantRejected);
  }
});

// ---------------------------------------------------------------------------
// S19-04: parseStrictNonNegInt suppresses raw cell PII/secrets in errors
// ---------------------------------------------------------------------------

test('04. S19-04 integer validation errors suppress raw cell PII and secrets', () => {
  const secretCell = '35202-1234567-1';
  const res = previewPartyCsvImport(
    makeCsvReq({
      csvInput:
        'rowId,tenantId,entityKind,idempotencyKey,baseVersion,currentAuthoritativeVersion,existingPartyId,legalName\n' +
        `r1,${TENANT_A},party,idem-r1,${secretCell},1,${PARTY_1},"Alpha Traders"\n`,
    }),
  );
  assert.equal(res.rows[0].classification, 'CANONICALLY_INVALID');
  const intErr = res.rows[0].issues.find((i) => i.code === PartyCsvErrorCode.FieldInvalidInteger);
  assert.ok(intErr);
  assert.equal(intErr.message.includes(secretCell), false);
  assert.equal(auditPrivacyBoundaryFields(intErr.message).clean, true);
});

// ---------------------------------------------------------------------------
// S19-05: Header normalizer throws, malformed record, getters & externalMappings cap
// ---------------------------------------------------------------------------

test('05. S19-05 CSV preview and header validator fail closed on throwing normalizer, getters, malformed headerRecord, and oversized externalMappings', () => {
  const badRecord = validateCsvHeaders(null as unknown as Parameters<typeof validateCsvHeaders>[0]);
  assert.equal(badRecord.ok, false);

  const parsed = parseCsv('rowId,legalName\nr1,Acme\n');
  assert.equal(parsed.ok, true);
  const throwingNorm = validateCsvHeaders(parsed.records[0], {
    normalizer: () => {
      throw new Error('normalizer boom');
    },
  });
  assert.equal(throwingNorm.ok, false);
  assert.ok(throwingNorm.errors.some((e) => e.code === PartyCsvErrorCode.InputInvalidOptions));

  const nonStringNorm = validateCsvHeaders(parsed.records[0], {
    normalizer: (() => 123) as unknown as (h: string) => string,
  });
  assert.equal(nonStringNorm.ok, false);

  let reqGetterTriggered = false;
  const trappedReq = { ...makeCsvReq() } as unknown as PartyCsvPreviewRequest;
  Object.defineProperty(trappedReq, 'csvInput', {
    enumerable: true,
    get: () => {
      reqGetterTriggered = true;
      throw new Error('BOOM_REQ');
    },
  });
  const reqRes = previewPartyCsvImport(trappedReq);
  assert.equal(reqRes.status, 'FAILED_INPUT');
  assert.equal(reqGetterTriggered, false);

  const oversizedMappings = new Array(MAX_IMPORT_PRIOR_KEYS + 1).fill(null) as unknown as ExternalMappingRecord[];
  const mapRes = previewPartyCsvImport(makeCsvReq({ externalMappings: oversizedMappings }));
  assert.equal(mapRes.status, 'FAILED_INPUT');
  assert.equal(mapRes.errors[0]?.code, PartyCsvErrorCode.MappingRegistryInvalid);
});

// ---------------------------------------------------------------------------
// S19-06: Session 18 cross-domain compat getter/accessor resistance
// ---------------------------------------------------------------------------

test('06. S19-06 cross-domain compatibility rejects own accessor properties without invoking getters', () => {
  let triggered = false;
  const trappedTenant = { isolationMode: 'strict_row_scoped', source: 'auth_token' } as unknown as TenantContext;
  Object.defineProperty(trappedTenant, 'tenantId', {
    enumerable: true,
    get: () => {
      triggered = true;
      throw new Error('BOOM_COMPAT_TENANT');
    },
  });
  const resCust = validateP3CustomerIdReference(CUST_1, [], trappedTenant, makeActor());
  assert.equal(resCust.valid, false);
  assert.equal(triggered, false);
  assert.equal(resCust.findings[0]?.code, P5CrossDomainCompatErrorCode.UntrustedTenantContext);

  const trappedRef = {
    linkId: 'l-trap' as PartyRoleLinkId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'supplier',
    isRelationshipLifecycleAuthority: false,
  } as unknown as PartyRoleReference;
  Object.defineProperty(trappedRef, 'supplierId', {
    enumerable: true,
    get: () => {
      triggered = true;
      throw new Error('BOOM_COMPAT_REF');
    },
  });
  const resSup = validateSupplierPartyLinkCompatibility(SUP_1, [trappedRef], makeTenant(), makeActor());
  assert.equal(resSup.valid, false);
  assert.equal(triggered, false);
  assert.equal(resSup.findings[0]?.code, P5CrossDomainCompatErrorCode.MalformedInput);

  const trappedEnv = {
    domain: DomainId.DigitalOperations,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
  } as unknown as SyncEnvelope<unknown>;
  Object.defineProperty(trappedEnv, 'payloadChecksum', {
    enumerable: true,
    get: () => {
      triggered = true;
      throw new Error('BOOM_COMPAT_ENV');
    },
  });
  const resEnv = verifyCrossDomainSyncEnvelopeParity(trappedEnv, DomainId.DigitalOperations);
  assert.equal(resEnv.valid, false);
  assert.equal(triggered, false);
  assert.equal(resEnv.findings[0]?.code, P5CrossDomainCompatErrorCode.MalformedInput);
});

// ---------------------------------------------------------------------------
// Failure Isolation & Count Reconciliation Across Mixed Batch
// ---------------------------------------------------------------------------

test('07. failure isolation keeps valid rows intact while reconciling all 8 mutually exclusive counts', () => {
  const csv = [
    'rowId,tenantId,entityKind,idempotencyKey,baseVersion,currentAuthoritativeVersion,existingPartyId,legalName',
    `r-valid,${TENANT_A},party,idem-valid,1,1,${PARTY_1},"Valid Co"`,
    `r-bad-width,${TENANT_A},party,idem-width`, // too few columns -> STRUCTURALLY_INVALID
    `r-bad-int,${TENANT_A},party,idem-int,abc,1,${PARTY_1},"Bad Int Co"`, // CANONICALLY_INVALID
    `r-xtenant,${TENANT_B},party,idem-xt,1,1,${PARTY_2},"Foreign Co"`, // CROSS_TENANT_REJECTED
    `r-conflict-a,${TENANT_A},party,idem-same,1,1,${PARTY_1},"Conflict One"`, // AMBIGUOUS_IDENTITY_OR_MAPPING
    `r-conflict-b,${TENANT_A},party,idem-same,1,1,${PARTY_2},"Conflict Two"`, // AMBIGUOUS_IDENTITY_OR_MAPPING
  ].join('\n');

  const res = previewPartyCsvImport(makeCsvReq({ csvInput: csv }));
  assert.equal(res.status, 'PREVIEW_REQUIRES_ACTION');
  assert.equal(res.rows.length, 6);
  assert.equal(res.rows[0].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[1].classification, 'STRUCTURALLY_INVALID');
  assert.equal(res.rows[2].classification, 'CANONICALLY_INVALID');
  assert.equal(res.rows[3].classification, 'CROSS_TENANT_REJECTED');
  assert.equal(res.rows[4].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.equal(res.rows[5].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');

  const c = res.counts;
  const total =
    c.validCandidateCount +
    c.structurallyInvalidCount +
    c.canonicallyInvalidCount +
    c.duplicateCandidateCount +
    c.conflictManualReviewCount +
    c.crossTenantRejectedCount +
    c.unresolvedExternalMappingCount +
    c.ambiguousIdentityOrMappingCount;
  assert.equal(total, c.processedRowCount);
  assert.equal(c.processedRowCount, c.sourceRecordCount);
  assert.equal(c.sourceRecordCount, 6);
});

// ---------------------------------------------------------------------------
// 10x Determinism, Order Preservation & Deep-Freeze Immutability
// ---------------------------------------------------------------------------

test('08. enforces 10x deterministic output and deep-frozen input/output immutability', () => {
  const req = deepFreeze(makeCsvReq());
  const baseline = JSON.stringify(previewPartyCsvImport(req));
  for (let i = 0; i < 10; i += 1) {
    const run = previewPartyCsvImport(req);
    assert.equal(JSON.stringify(run), baseline);
    assert.equal(Object.isFrozen(run), true);
    assert.equal(Object.isFrozen(run.counts), true);
    assert.equal(Object.isFrozen(run.rows), true);
  }

  const invBase = JSON.stringify(verifyCrossDomainAuthorityInventory());
  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(verifyCrossDomainAuthorityInventory()), invBase);
  }
});

// ---------------------------------------------------------------------------
// Hostile Structural Safety: Prototype Pollution, Circular, Deep Nesting
// ---------------------------------------------------------------------------

test('09. neutralizes prototype-pollution keys, circular references, and deeply nested payloads', () => {
  const hostile = Object.create(null) as Record<string, unknown>;
  Object.defineProperty(hostile, '__proto__', { value: { polluted: true }, enumerable: true });
  Object.defineProperty(hostile, 'constructor', { value: 'evil', enumerable: true });
  Object.defineProperty(hostile, 'prototype', { value: 'evil', enumerable: true });
  hostile.self = hostile;

  let deep: Record<string, unknown> = { leaf: '0300-1234567' };
  for (let i = 0; i < 18; i += 1) {
    deep = { child: deep };
  }
  hostile.deep = deep;

  const redacted = redactSensitivePayload(hostile);
  assert.equal(redacted.blockedPrototypeKeyCount, 3);
  assert.equal(redacted.truncatedForSafety, true);

  const sweep = auditPrivacyBoundaryFields(hostile);
  assert.equal(sweep.clean, false);
  assert.equal(sweep.prototypeKeyCount, 3);
  assert.ok(sweep.findings.some((f) => f.code === PartySecurityAuditErrorCode.CircularReference));
  assert.ok(
    sweep.findings.some((f) => f.code === PartySecurityAuditErrorCode.DepthOrNodeLimitExceeded),
  );
});

// ---------------------------------------------------------------------------
// BigInt Boundary & Key-Order-Independent SHA-256 Stress
// ---------------------------------------------------------------------------

test('10. enforces extreme BigInt paisa precision, float/NaN/Infinity rejection, and canonical SHA-256 key-order stability', () => {
  const huge = parsePaisaFromMajor('99999999999999999999.99');
  const hugeCheck = verifyBigIntPaisaCompatibility(huge);
  assert.equal(hugeCheck.valid, true);
  assert.equal(hugeCheck.value?.exactIntegerString, '9999999999999999999999');

  const negZero = verifyBigIntPaisaCompatibility('-0.00');
  assert.equal(negZero.valid, true);
  assert.equal(negZero.value?.amount, 0n);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0.1, '1.234', 'abc']) {
    const res = verifyBigIntPaisaCompatibility(bad as unknown as PaisaAmount);
    assert.equal(res.valid, false);
  }

  // Canonical SHA-256 must be identical regardless of property insertion order
  assert.equal(sha256({ b: 2, a: { d: 4, c: 3 } }), sha256({ a: { c: 3, d: 4 }, b: 2 }));
  assert.notEqual(sha256({ a: 1 }), sha256({ a: 2 }));

  const upperHashRes = verifyCrossDomainSyncEnvelopeParity(
    {
      operationId: 'op-1',
      idempotencyKey: 'idem-1',
      tenantId: TENANT_A,
      originDatabase: DatabaseRole.Offline,
      targetDatabase: DatabaseRole.Authoritative,
      domain: DomainId.DigitalOperations,
      actionType: 'party.sync',
      baseVersion: 0,
      clientOccurredAt: '2026-12-24T12:00:00Z',
      payloadChecksum: 'A'.repeat(64),
      conflictPolicy: SyncConflictPolicy.IdempotentReplay,
      state: SyncOperationState.PendingLocal,
      payload: {},
    },
    DomainId.DigitalOperations,
  );
  assert.equal(upperHashRes.valid, false);
  assert.ok(
    upperHashRes.findings.some((f) => f.code === P5CrossDomainCompatErrorCode.InvalidSyncChecksum),
  );
});

// ---------------------------------------------------------------------------
// Bilingual English/Urdu RTL & Quoted CSV Edge Cases
// ---------------------------------------------------------------------------

test('11. preserves UTF-8 BOM, CRLF, embedded commas/newlines/escaped quotes, and Urdu RTL text intact', () => {
  const bomCsv =
    '\uFEFFrowId,tenantId,entityKind,idempotencyKey,baseVersion,currentAuthoritativeVersion,existingPartyId,legalName,nameUr\r\n' +
    `r-ur,${TENANT_A},party,idem-ur,1,1,${PARTY_1},"Al-Noor, ""Main""\r\nTraders","النور ٹریڈرز"\r\n`;
  const res = previewPartyCsvImport(makeCsvReq({ csvInput: bomCsv }));
  assert.equal(res.hasUtf8Bom, true);
  assert.equal(res.status, 'PREVIEW_READY');
  assert.equal(res.rows[0].normalizedValues?.payload.legalName, 'Al-Noor, "Main"\r\nTraders');
  assert.equal(res.rows[0].normalizedValues?.payload.nameUr, 'النور ٹریڈرز');
  assert.equal(res.rows[0].sourceLocation.startLine, 2);
  assert.equal(res.rows[0].sourceLocation.endLine, 3);
});

// ---------------------------------------------------------------------------
// Static Runtime Hygiene Scan Across All P5 Shared Modules
// ---------------------------------------------------------------------------

test('12. static runtime hygiene scan verifies zero forbidden runtime APIs or ?? 0n across all P5 shared modules', () => {
  const sharedDir = path.resolve(process.cwd(), 'src/shared');
  const p5Files = fs
    .readdirSync(sharedDir)
    .filter(
      (f) =>
        f.endsWith('.ts') &&
        (f.startsWith('party') ||
          f.startsWith('outletIdentity') ||
          f.startsWith('relationshipLifecycle') ||
          f.startsWith('supplierRelationship') ||
          f === 'p5CrossDomainCompatibility.ts'),
    )
    .sort();

  assert.ok(p5Files.length >= 15);

  const forbidden = /\b(node:|process\.env|Date\.now|new\s+Date|Math\.random|fetch|localStorage|sessionStorage|parseFloat)\b|\.localeCompare\b|\?\?\s*0n\b|from\s+['"](?:fs|crypto|http|https|path)['"]/;
  const violations: string[] = [];

  for (const file of p5Files) {
    const src = fs.readFileSync(path.join(sharedDir, file), 'utf8');
    // Strip block and single-line comments to inspect executable code only
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const match = forbidden.exec(codeOnly);
    if (match) {
      violations.push(`${file}: ${match[0]}`);
    }
  }

  assert.deepEqual(violations, []);
});
