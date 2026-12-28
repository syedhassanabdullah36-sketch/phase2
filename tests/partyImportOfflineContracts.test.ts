import assert from 'node:assert/strict';
import test from 'node:test';
import { AiAuthorityLevel, DatabaseRole, DomainId } from '../src/shared/constants.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
  type SyncEnvelope,
} from '../src/shared/events.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type {
  ContactId,
  PartyContactAssociationId,
} from '../src/shared/partyContactContracts.ts';
import type { DuplicateCandidateId } from '../src/shared/partyGovernanceResolutionContracts.ts';
import {
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyExternalIdRecordId,
  type PartyId,
  type PartyProvenanceRecord,
} from '../src/shared/partyIdentityContracts.ts';
import {
  MAX_IMPORT_BATCH_ROWS,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
  PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  PartyImportOfflineErrorCode,
  asExternalMappingEntryId,
  asOfflineSyncRecordId,
  asPartyImportBatchId,
  asPartyImportRowId,
  type ExternalMappingRecord,
  type PartyImportBatchRecord,
  type PartyImportEntityKind,
  type PartyImportRowInput,
  type PartySyncPayload,
} from '../src/shared/partyImportOfflineContracts.ts';
import {
  evaluatePartyImportBatch,
  validateExternalMappingRecord,
  validatePartySyncEnvelope,
} from '../src/shared/partyImportOfflineValidators.ts';
import { computeCanonicalPayloadSha256Hex } from '../src/shared/partyRelationshipHistoryValidators.ts';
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
const TENANT_B = 'tenant-beta-2' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const CONTACT_1 = 'contact-001' as ContactId;
const ASSOC_1 = 'assoc-001' as PartyContactAssociationId;
const OUTLET_1 = 'outlet-001' as OutletId;
const DUP_1 = 'dup-cand-001' as DuplicateCandidateId;
const EXT_REC_1 = 'ext-rec-001' as PartyExternalIdRecordId;
const ACTOR_W = 'actor-writer-1' as ActorId;
const ACTOR_AI = 'actor-ai-9' as ActorId;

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
    actorId: ACTOR_W,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['distributor_admin'],
    permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ, PARTY_PROVISIONAL_PERMISSIONS.WRITE],
    ...overrides,
  };
}

function makeProv(): PartyProvenanceRecord {
  return {
    sourceSystem: 'distrova_p5_16_test',
    sourceRefId: 'import-src-01',
    createdBy: ACTOR_W,
    createdAtIso: '2026-12-24T10:00:00Z',
    updatedBy: ACTOR_W,
    updatedAtIso: '2026-12-24T10:00:00Z',
    isCallerSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  };
}

function makeMapping(overrides: Partial<ExternalMappingRecord> = {}): ExternalMappingRecord {
  return {
    mappingId: asExternalMappingEntryId('map-001'),
    externalIdRecordId: EXT_REC_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    sourceSystem: 'legacy_erp_01',
    identifierType: 'erp_customer_code',
    rawExternalCode: 'ERP-CUST-1001',
    normalizedExternalCode: 'erp-cust-1001',
    verificationState: 'UNVERIFIED_SUBMITTED',
    effectiveFromIso: '2026-12-01T00:00:00Z',
    effectiveUntilIso: null,
    isCanonicalIdentity: false,
    isGloballyUnique: false,
    isExternalAuthorityVerified: false,
    provenance: makeProv(),
    ...overrides,
  };
}

function makeRow(overrides: Partial<PartyImportRowInput> = {}): PartyImportRowInput {
  const payload = overrides.payload ?? { legalNameEn: 'Al-Noor Traders', code: 'C-101' };
  const payloadChecksum = overrides.payloadChecksum ?? sha256(payload);
  return {
    rowId: asPartyImportRowId('row-001'),
    rowIndex: 0,
    tenantId: TENANT_A,
    entityKind: 'party',
    idempotencyKey: 'idem-row-001',
    payloadChecksum,
    baseVersion: 1,
    currentAuthoritativeVersion: 1,
    existingPartyId: PARTY_1,
    existingExternalRefKey: 'erp:C-101',
    existingDuplicateCandidateId: null,
    contactId: null,
    contactAssociationId: null,
    outletId: null,
    payload,
    ...overrides,
  };
}

function makeBatch(
  rows: readonly PartyImportRowInput[],
  overrides: Partial<PartyImportBatchRecord> = {},
): PartyImportBatchRecord {
  const base: PartyImportBatchRecord = {
    batchId: asPartyImportBatchId('batch-001'),
    tenantId: TENANT_A,
    sourceSystem: 'legacy_erp_01',
    idempotencyKey: 'idem-batch-001',
    batchChecksum: '0'.repeat(64),
    submittedByActorId: ACTOR_W,
    submittedByActorKind: ActorKind.HumanUser,
    submittedAtIso: '2026-12-24T12:00:00Z',
    requestedCommitMode: 'unspecified',
    claimsCommitPolicyRatified: false,
    rows,
    nonClaims: PARTY_IMPORT_OFFLINE_NON_CLAIMS,
    ...overrides,
  };
  if (overrides.batchChecksum !== undefined) {
    return base;
  }
  const fp = {
    batchId: base.batchId,
    tenantId: base.tenantId,
    sourceSystem: base.sourceSystem,
    idempotencyKey: base.idempotencyKey,
    rowChecksums: base.rows.map((r) => ({
      rowId: r.rowId,
      rowIndex: r.rowIndex,
      idempotencyKey: r.idempotencyKey,
      payloadChecksum: r.payloadChecksum,
    })),
  };
  return { ...base, batchChecksum: sha256(fp) };
}

function makeSyncEnvelope(
  overrides: Partial<SyncEnvelope<PartySyncPayload>> = {},
): SyncEnvelope<PartySyncPayload> {
  const payload: PartySyncPayload = overrides.payload ?? {
    syncRecordId: asOfflineSyncRecordId('sync-001'),
    entityKind: 'outlet_ref',
    partyId: PARTY_1,
    contactId: CONTACT_1,
    outletId: OUTLET_1,
    externalMappingRef: 'erp:OUT-1',
    duplicateCandidateId: null,
    data: { note: 'offline capture' },
  };
  return {
    operationId: 'op-001',
    idempotencyKey: 'idem-sync-001',
    tenantId: TENANT_A,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
    domain: DomainId.DigitalOperations,
    actionType: 'party.import.sync',
    baseVersion: 2,
    clientOccurredAt: '2026-12-24T11:30:00Z',
    payloadChecksum: overrides.payloadChecksum ?? sha256(payload),
    conflictPolicy: SyncConflictPolicy.ManualReview,
    state: SyncOperationState.QueuedForUpload,
    payload,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Adversarial Tests
// ---------------------------------------------------------------------------

test('01. validates ExternalMappingRecord, PartyImportBatch & SyncEnvelope with P5R-F12 SHA-256 and 10x determinism', () => {
  const mapRes = validateExternalMappingRecord(makeMapping(), makeTenant(), makeActor());
  assert.equal(mapRes.valid, true);
  assert.equal(mapRes.contractVersion, PARTY_IMPORT_OFFLINE_CONTRACT_VERSION);
  assert.equal(mapRes.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(mapRes.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(mapRes.nonClaims.isDurableIdempotency, false);
  assert.equal(mapRes.nonClaims.isAddressMasterIncluded, false);

  const rowA = makeRow({
    rowId: asPartyImportRowId('row-a'),
    rowIndex: 0,
    entityKind: 'contact_association',
    contactId: CONTACT_1,
    contactAssociationId: ASSOC_1,
    idempotencyKey: 'idem-a',
    existingExternalRefKey: 'erp:A',
  });
  const rowB = makeRow({
    rowId: asPartyImportRowId('row-b'),
    rowIndex: 1,
    entityKind: 'outlet_ref',
    outletId: OUTLET_1,
    idempotencyKey: 'idem-b',
    existingExternalRefKey: 'erp:B',
  });
  const batch = makeBatch([rowB, rowA]);
  const req = {
    batch,
    priorBatchKeys: [],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  };

  const baseline = JSON.stringify(evaluatePartyImportBatch(req));
  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(evaluatePartyImportBatch(req)), baseline);
  }
  const parsed = evaluatePartyImportBatch(req);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.value?.validCandidateCount, 2);
  assert.equal(parsed.value?.commitPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(parsed.value?.effectiveCommitAuthorized, false);
  assert.equal(parsed.value?.rowAssessments[0].rowId, 'row-a');
  assert.equal(parsed.value?.rowAssessments[1].rowId, 'row-b');
});

test('02. SyncEnvelope replay returns REPLAY_NO_OP for same key+checksum and rejects REPLAY_PAYLOAD_MISMATCH', () => {
  const env = makeSyncEnvelope();
  const noopRes = validatePartySyncEnvelope({
    envelope: env,
    priorKeys: [
      { idempotencyKey: env.idempotencyKey, payloadChecksum: env.payloadChecksum, tenantId: TENANT_A },
    ],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(noopRes.valid, true);
  assert.equal(noopRes.value?.replayOutcome, 'REPLAY_NO_OP');
  assert.equal(noopRes.value?.resultingState, SyncOperationState.AppliedAuthoritative);
  assert.equal(noopRes.value?.isDurableIdempotency, false);

  const mismatchRes = validatePartySyncEnvelope({
    envelope: env,
    priorKeys: [
      { idempotencyKey: env.idempotencyKey, payloadChecksum: 'f'.repeat(64), tenantId: TENANT_A },
    ],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(mismatchRes.valid, false);
  assert.ok(
    mismatchRes.findings.some((f) => f.code === PartyImportOfflineErrorCode.ReplayPayloadMismatch),
  );

  // Cross-tenant idempotency key collision fails closed
  const crossTenantKey = validatePartySyncEnvelope({
    envelope: env,
    priorKeys: [
      { idempotencyKey: env.idempotencyKey, payloadChecksum: env.payloadChecksum, tenantId: TENANT_B },
    ],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(crossTenantKey.valid, false);
  assert.ok(
    crossTenantKey.findings.some((f) => f.code === PartyImportOfflineErrorCode.TenantMismatch),
  );
});

test('03. SyncEnvelope escalates stale baseVersion & conflicts to manual review and forbids silent overwrite', () => {
  const env = makeSyncEnvelope({ baseVersion: 1 });
  const conflictRes = validatePartySyncEnvelope({
    envelope: env,
    priorKeys: [],
    currentAuthoritativeVersion: 5,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(conflictRes.valid, true);
  assert.equal(conflictRes.value?.replayOutcome, 'CONFLICT_ESCALATED_MANUAL_REVIEW');
  assert.equal(conflictRes.value?.resultingState, SyncOperationState.ConflictManualReview);
  assert.equal(conflictRes.value?.isSilentOverwritePerformed, false);

  const silentRes = validatePartySyncEnvelope({
    envelope: env,
    priorKeys: [],
    currentAuthoritativeVersion: 5,
    hasExistingConflict: true,
    claimsSilentOverwrite: true,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(silentRes.valid, false);
  assert.ok(
    silentRes.findings.some((f) => f.code === PartyImportOfflineErrorCode.SilentOverwriteForbidden),
  );

  // Wrong domain/databaseRole rejected
  const wrongDomain = validatePartySyncEnvelope({
    envelope: makeSyncEnvelope({ domain: DomainId.OperationalIntelligence }),
    priorKeys: [],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(wrongDomain.valid, false);
  assert.ok(
    wrongDomain.findings.some((f) => f.code === PartyImportOfflineErrorCode.InvalidDomainOrDatabaseRole),
  );
});

test('04. PartyImportBatch isolates partial row failures, quarantines duplicates, escalates conflicts & blocks cross-tenant rows', () => {
  const validRow = makeRow({
    rowId: asPartyImportRowId('r-1-valid'),
    rowIndex: 0,
    idempotencyKey: 'k-1',
    existingExternalRefKey: 'erp:1',
  });
  const badChecksumRow = makeRow({
    rowId: asPartyImportRowId('r-2-bad-hash'),
    rowIndex: 1,
    idempotencyKey: 'k-2',
    existingExternalRefKey: 'erp:2',
    payloadChecksum: 'a'.repeat(64),
  });
  const dupExtRow = makeRow({
    rowId: asPartyImportRowId('r-3-dup-ext'),
    rowIndex: 2,
    idempotencyKey: 'k-3',
    existingExternalRefKey: 'erp:EXISTING',
  });
  const dupCandRow = makeRow({
    rowId: asPartyImportRowId('r-4-dup-p511'),
    rowIndex: 3,
    idempotencyKey: 'k-4',
    existingExternalRefKey: 'erp:4',
    existingDuplicateCandidateId: DUP_1,
  });
  const conflictRow = makeRow({
    rowId: asPartyImportRowId('r-5-conflict'),
    rowIndex: 4,
    idempotencyKey: 'k-5',
    existingExternalRefKey: 'erp:5',
    baseVersion: 1,
    currentAuthoritativeVersion: 3,
  });
  const crossTenantRow = makeRow({
    rowId: asPartyImportRowId('r-6-cross-tenant'),
    rowIndex: 5,
    tenantId: TENANT_B,
    idempotencyKey: 'k-6',
    existingExternalRefKey: 'erp:6',
  });

  const batch = makeBatch([
    validRow,
    badChecksumRow,
    dupExtRow,
    dupCandRow,
    conflictRow,
    crossTenantRow,
  ]);
  const res = evaluatePartyImportBatch({
    batch,
    priorBatchKeys: [],
    existingExternalRefKeys: ['erp:EXISTING'],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });

  assert.equal(res.valid, true);
  assert.equal(res.value?.totalRows, 6);
  assert.equal(res.value?.validCandidateCount, 1);
  assert.equal(res.value?.invalidQuarantinedCount, 1);
  assert.equal(res.value?.duplicateQuarantinedCount, 2);
  assert.equal(res.value?.conflictManualReviewCount, 1);
  assert.equal(res.value?.crossTenantRejectedCount, 1);
  assert.equal(res.value?.commitPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(res.value?.effectiveCommitAuthorized, false);

  const byId = new Map(res.value?.rowAssessments.map((r) => [r.rowId, r]));
  assert.equal(byId.get(validRow.rowId)?.classification, 'VALID_CANDIDATE');
  assert.equal(byId.get(badChecksumRow.rowId)?.classification, 'INVALID_QUARANTINED');
  assert.equal(byId.get(dupExtRow.rowId)?.duplicateReason, 'DUPLICATE_EXTERNAL_REF_KEY');
  assert.equal(byId.get(dupCandRow.rowId)?.duplicateReason, 'LINKED_P511_DUPLICATE_CANDIDATE');
  assert.equal(byId.get(conflictRow.rowId)?.classification, 'CONFLICT_MANUAL_REVIEW');
  assert.equal(byId.get(crossTenantRow.rowId)?.classification, 'CROSS_TENANT_REJECTED');
  // Foreign tenant ID must not be echoed in cross-tenant error message
  assert.equal(
    byId.get(crossTenantRow.rowId)?.findings[0].message.includes(TENANT_B),
    false,
  );
});

test('05. enforces batch replay (REPLAY_NO_OP / MISMATCH), MAX_IMPORT_BATCH_ROWS cap, tampered checksum & P5-OD-05 gate', () => {
  const row = makeRow();
  const batch = makeBatch([row]);

  const noop = evaluatePartyImportBatch({
    batch,
    priorBatchKeys: [
      { idempotencyKey: batch.idempotencyKey, payloadChecksum: batch.batchChecksum, tenantId: TENANT_A },
    ],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(noop.valid, true);
  assert.equal(noop.value?.batchReplayOutcome, 'REPLAY_NO_OP');

  const mismatch = evaluatePartyImportBatch({
    batch,
    priorBatchKeys: [
      { idempotencyKey: batch.idempotencyKey, payloadChecksum: 'b'.repeat(64), tenantId: TENANT_A },
    ],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.findings.some((f) => f.code === PartyImportOfflineErrorCode.ReplayPayloadMismatch));

  // Exceeds MAX_IMPORT_BATCH_ROWS
  const oversizedRows = Array.from({ length: MAX_IMPORT_BATCH_ROWS + 1 }, (_, i) =>
    makeRow({
      rowId: asPartyImportRowId(`row-${i}`),
      rowIndex: i,
      idempotencyKey: `idem-${i}`,
      existingExternalRefKey: `erp:${i}`,
    }),
  );
  const oversizedRes = evaluatePartyImportBatch({
    batch: makeBatch(oversizedRows),
    priorBatchKeys: [],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(oversizedRes.valid, false);
  assert.ok(
    oversizedRes.findings.some((f) => f.code === PartyImportOfflineErrorCode.CollectionLimitExceeded),
  );

  // P5-OD-05 claimed ratified
  const claimedPolicy = evaluatePartyImportBatch({
    batch: makeBatch([row], { claimsCommitPolicyRatified: true }),
    priorBatchKeys: [],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(claimedPolicy.valid, false);
  assert.ok(
    claimedPolicy.findings.some((f) => f.code === PartyImportOfflineErrorCode.PolicyUnresolved),
  );
});

test('06. denies header_unverified, AI actors, missing perms, deferred Address Master, external-verification claims, PII & hostile objects', () => {
  // header_unverified
  const untrusted = validateExternalMappingRecord(
    makeMapping(),
    makeTenant({ source: 'header_unverified' }),
    makeActor(),
  );
  assert.equal(untrusted.valid, false);
  assert.ok(
    untrusted.findings.some((f) => f.code === PartyImportOfflineErrorCode.UntrustedTenantContext),
  );

  // AI actor denied
  const aiRes = validatePartySyncEnvelope({
    envelope: makeSyncEnvelope(),
    priorKeys: [],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenant(),
  });
  assert.equal(aiRes.valid, false);
  assert.ok(aiRes.findings.some((f) => f.code === PartyImportOfflineErrorCode.AiActorDenied));

  // Missing permission
  const noPerm = validateExternalMappingRecord(
    makeMapping(),
    makeTenant(),
    makeActor({ permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ] }),
  );
  assert.equal(noPerm.valid, false);
  assert.ok(noPerm.findings.some((f) => f.code === PartyImportOfflineErrorCode.PermissionDenied));

  // Claimed external verification on mapping
  const extClaim = validateExternalMappingRecord(
    makeMapping({ isExternalAuthorityVerified: true as unknown as false }),
    makeTenant(),
    makeActor(),
  );
  assert.equal(extClaim.valid, false);
  assert.ok(
    extClaim.findings.some((f) => f.code === PartyImportOfflineErrorCode.ExternalAuthorityClaimForbidden),
  );

  // Deferred Address Master (WSB-F05)
  const addrEnv = makeSyncEnvelope({
    payload: {
      syncRecordId: asOfflineSyncRecordId('sync-addr'),
      entityKind: 'address_master' as unknown as PartyImportEntityKind,
      partyId: PARTY_1,
      contactId: null,
      outletId: null,
      externalMappingRef: null,
      duplicateCandidateId: null,
      data: { city: 'Lahore' },
    },
  });
  const addrRes = validatePartySyncEnvelope({
    envelope: addrEnv,
    priorKeys: [],
    currentAuthoritativeVersion: 2,
    hasExistingConflict: false,
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(addrRes.valid, false);
  assert.ok(
    addrRes.findings.some((f) => f.code === PartyImportOfflineErrorCode.AddressMasterScopeDeferred),
  );

  // Disallowed PII, __proto__, getter accessor & circular ref isolated inside batch rows
  const protoPayload: Record<string, unknown> = { ok: true };
  Object.defineProperty(protoPayload, '__proto__', { value: { polluted: true }, enumerable: true });
  const getterPayload: Record<string, unknown> = {};
  Object.defineProperty(getterPayload, 'trap', {
    get() {
      throw new Error('should not execute getter');
    },
    enumerable: true,
  });
  const piiRow = makeRow({
    rowId: asPartyImportRowId('r-pii'),
    rowIndex: 0,
    idempotencyKey: 'k-pii',
    payload: { cnic: '35202-0000000-0' },
  });
  const protoRow = makeRow({
    rowId: asPartyImportRowId('r-proto'),
    rowIndex: 1,
    idempotencyKey: 'k-proto',
    payload: protoPayload,
    payloadChecksum: 'c'.repeat(64),
  });
  const getterRow = makeRow({
    rowId: asPartyImportRowId('r-getter'),
    rowIndex: 2,
    idempotencyKey: 'k-getter',
    payload: getterPayload,
    payloadChecksum: 'd'.repeat(64),
  });
  const circPayload: Record<string, unknown> = { name: 'loop' };
  circPayload.self = circPayload;
  const circRow = makeRow({
    rowId: asPartyImportRowId('r-circ'),
    rowIndex: 3,
    idempotencyKey: 'k-circ',
    payload: circPayload,
    payloadChecksum: 'e'.repeat(64),
  });

  const hostileBatch = evaluatePartyImportBatch({
    batch: makeBatch([piiRow, protoRow, getterRow, circRow]),
    priorBatchKeys: [],
    existingExternalRefKeys: [],
    existingRowIdempotencyKeys: [],
    actor: makeActor(),
    tenantContext: makeTenant(),
  });
  assert.equal(hostileBatch.valid, true);
  assert.equal(hostileBatch.value?.invalidQuarantinedCount, 4);
  const allCodes = hostileBatch.value?.rowAssessments.flatMap((r) => r.findings.map((f) => f.code)) ?? [];
  assert.ok(allCodes.includes(PartyImportOfflineErrorCode.DisallowedPiiField));
  assert.ok(allCodes.includes(PartyImportOfflineErrorCode.PrototypePollutionKey));
  assert.ok(allCodes.includes(PartyImportOfflineErrorCode.AccessorPropertyForbidden));
  assert.ok(allCodes.includes(PartyImportOfflineErrorCode.CircularReference));
});

test('19. rejects mixed-case and uppercase disallowed PII keys independently (REM-05C / S20-PII-01)', () => {
  const mixedCaseKeys: ReadonlyArray<readonly [string, string]> = [
    ['CNIC', '35202-0000000-0'],
    ['PersonalPhone', '+92-300-0000000'],
    ['HomeAddress', '123 Example St'],
  ];
  for (let i = 0; i < mixedCaseKeys.length; i += 1) {
    const [key, value] = mixedCaseKeys[i];
    const row = makeRow({
      rowId: asPartyImportRowId(`r-pii-case-${i}`),
      rowIndex: i,
      idempotencyKey: `k-pii-case-${i}`,
      payload: { [key]: value },
    });
    const res = evaluatePartyImportBatch({
      batch: makeBatch([row]),
      priorBatchKeys: [],
      existingExternalRefKeys: [],
      existingRowIdempotencyKeys: [],
      actor: makeActor(),
      tenantContext: makeTenant(),
    });
    assert.equal(res.valid, true);
    assert.equal(res.value?.invalidQuarantinedCount, 1);
    const findings = res.value?.rowAssessments[0]?.findings ?? [];
    assert.ok(
      findings.some(
        (f) => f.code === PartyImportOfflineErrorCode.DisallowedPiiField && f.severity === 'CRITICAL',
      ),
      `Expected DisallowedPiiField (CRITICAL) for key "${key}"`,
    );
  }
});

