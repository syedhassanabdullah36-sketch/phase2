import assert from 'node:assert/strict';
import test from 'node:test';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import type { PartyExternalIdRecordId, PartyId, PartyProvenanceRecord } from '../src/shared/partyIdentityContracts.ts';
import {
  MAX_IMPORT_BATCH_ROWS,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
  PARTY_PROVISIONAL_PERMISSIONS,
  PartyImportOfflineErrorCode,
  asExternalMappingEntryId,
  asPartyImportBatchId,
  type ExternalMappingRecord,
} from '../src/shared/partyImportOfflineContracts.ts';
import {
  CSV_TECHNICAL_MAX_COLUMNS,
  PARTY_CSV_IMPORT_PREVIEW_VERSION,
  PARTY_CSV_PREVIEW_INHERITED_BLOCKERS,
  PartyCsvErrorCode,
  type PartyCsvImportPreviewResult,
  type PartyCsvPreviewRequest,
} from '../src/shared/partyCsvImportPreviewContracts.ts';
import {
  parseCsv,
  previewPartyCsvImport,
  validateCsvHeaders,
} from '../src/shared/partyCsvImportPreview.ts';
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
const PARTY_2 = 'party-002' as PartyId;
const EXT_REC_1 = 'ext-rec-001' as PartyExternalIdRecordId;
const EXT_REC_2 = 'ext-rec-002' as PartyExternalIdRecordId;
const ACTOR_W = 'actor-writer-1' as ActorId;
const ACTOR_AI = 'actor-ai-9' as ActorId;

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
    sourceSystem: 'legacy_erp_01',
    sourceRefId: 'csv-preview-test',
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
    rawExternalCode: 'ERP-C-100',
    normalizedExternalCode: 'erp-c-100',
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

function makePreviewRequest(
  csvInput: unknown,
  overrides: Partial<PartyCsvPreviewRequest> = {},
): PartyCsvPreviewRequest {
  return {
    csvInput,
    batchId: asPartyImportBatchId('csv-batch-001'),
    tenantId: TENANT_A,
    sourceSystem: 'legacy_erp_01',
    idempotencyKey: 'csv-idem-batch-001',
    submittedAtIso: '2026-12-24T12:00:00Z',
    actor: makeActor(),
    tenantContext: makeTenant(),
    ...overrides,
  };
}

function assertCountsReconcile(res: PartyCsvImportPreviewResult): void {
  const c = res.counts;
  const sum =
    c.validCandidateCount +
    c.structurallyInvalidCount +
    c.canonicallyInvalidCount +
    c.duplicateCandidateCount +
    c.conflictManualReviewCount +
    c.crossTenantRejectedCount +
    c.unresolvedExternalMappingCount +
    c.ambiguousIdentityOrMappingCount;
  assert.equal(sum, c.processedRowCount, 'Sum of mutually exclusive counts must equal processedRowCount');
  assert.equal(c.processedRowCount, res.rows.length, 'processedRowCount must equal rows.length');
  if (
    res.status === 'PREVIEW_READY' ||
    res.status === 'PREVIEW_REQUIRES_ACTION' ||
    res.status === 'EMPTY_VALID'
  ) {
    assert.equal(c.processedRowCount, c.sourceRecordCount, 'processedRowCount must equal sourceRecordCount');
  }
}

function deepFreeze<T>(obj: T): T {
  if (typeof obj !== 'object' || obj === null) return obj;
  for (const key of Object.getOwnPropertyNames(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return Object.freeze(obj);
}

// ---------------------------------------------------------------------------
// 1. Parser Tests
// ---------------------------------------------------------------------------

test('01. parser handles quoted commas, escaped quotes, embedded LF/CRLF, BOM, empty & trailing fields', () => {
  const bom = '\uFEFF';
  const csv =
    `${bom}id,name,notes,tail\r\n` +
    `1,"Al-Noor, Traders","Says ""hello""\nline2",0\r\n` +
    `2,"Multi\r\nCRLF","",""\n` +
    `3,Plain,,\r\n`;

  const parsed = parseCsv(csv);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.hasUtf8Bom, true);
  assert.equal(parsed.dataRowCount, 3);
  assert.equal(parsed.records.length, 4);

  // Header
  assert.deepEqual(
    parsed.records[0].fields.map((f) => f.value),
    ['id', 'name', 'notes', 'tail'],
  );
  assert.equal(parsed.records[0].startLine, 1);
  assert.equal(parsed.records[0].endLine, 1);

  // Row 1 (spans lines 2-3 because of embedded LF)
  assert.deepEqual(
    parsed.records[1].fields.map((f) => f.value),
    ['1', 'Al-Noor, Traders', 'Says "hello"\nline2', '0'],
  );
  assert.equal(parsed.records[1].recordNumber, 2);
  assert.equal(parsed.records[1].startLine, 2);
  assert.equal(parsed.records[1].endLine, 3);

  // Row 2 (spans lines 4-5 because of embedded CRLF)
  assert.deepEqual(
    parsed.records[2].fields.map((f) => f.value),
    ['2', 'Multi\r\nCRLF', '', ''],
  );
  assert.equal(parsed.records[2].fields[2].wasQuoted, true);
  assert.equal(parsed.records[2].startLine, 4);
  assert.equal(parsed.records[2].endLine, 5);

  // Row 3 (line 6, trailing empty fields preserved)
  assert.deepEqual(
    parsed.records[3].fields.map((f) => f.value),
    ['3', 'Plain', '', ''],
  );
  assert.equal(parsed.records[3].startLine, 6);
  assert.equal(parsed.records[3].endLine, 6);
});

test('02. parser preserves trailing empty field at EOF without newline', () => {
  const parsed = parseCsv('a,b,c\n1,2,');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dataRowCount, 1);
  assert.deepEqual(
    parsed.records[1].fields.map((f) => f.value),
    ['1', '2', ''],
  );

  const quotedTrailing = parseCsv('a,b\n"x",');
  assert.equal(quotedTrailing.ok, true);
  assert.deepEqual(
    quotedTrailing.records[1].fields.map((f) => f.value),
    ['x', ''],
  );
});

test('03. parser rejects unterminated quotes, illegal quote placement, standalone CR, non-strings & empty input', () => {
  // Unterminated quote
  const unterminated = parseCsv('a,b\n"hello,world');
  assert.equal(unterminated.ok, false);
  assert.equal(unterminated.errors[0].code, PartyCsvErrorCode.SyntaxUnterminatedQuote);
  assert.equal(unterminated.errors[0].location?.startLine, 2);

  // Quote inside unquoted field
  const midQuote = parseCsv('a,b\nfoo"bar,baz');
  assert.equal(midQuote.ok, false);
  assert.equal(midQuote.errors[0].code, PartyCsvErrorCode.SyntaxIllegalQuote);
  assert.equal(midQuote.errors[0].location?.startLine, 2);

  // Trailing characters after closing quote
  const afterQuote = parseCsv('a,b\n"foo"bar,baz');
  assert.equal(afterQuote.ok, false);
  assert.equal(afterQuote.errors[0].code, PartyCsvErrorCode.SyntaxIllegalQuote);

  // Standalone CR outside quotes
  const strayCr = parseCsv('a,b\r1,2');
  assert.equal(strayCr.ok, false);
  assert.equal(strayCr.errors[0].code, PartyCsvErrorCode.SyntaxIllegalLineEnding);

  // Standalone CR inside quotes
  const quotedCr = parseCsv('a,b\n"line1\rline2",x');
  assert.equal(quotedCr.ok, false);
  assert.equal(quotedCr.errors[0].code, PartyCsvErrorCode.SyntaxIllegalLineEnding);

  // Empty string & BOM-only
  const emptyRes = parseCsv('');
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.errors[0].code, PartyCsvErrorCode.InputEmpty);

  const bomOnly = parseCsv('\uFEFF');
  assert.equal(bomOnly.ok, false);
  assert.equal(bomOnly.hasUtf8Bom, true);
  assert.equal(bomOnly.errors[0].code, PartyCsvErrorCode.InputEmpty);

  // Non-string inputs rejected safely
  for (const bad of [null, undefined, 42, {}, ['a,b']]) {
    const res = parseCsv(bad);
    assert.equal(res.ok, false);
    assert.equal(res.errors[0].code, PartyCsvErrorCode.InputInvalidType);
  }
});

test('04. parser enforces canonical MAX_IMPORT_BATCH_ROWS and technical bounds safely', () => {
  const header = 'rowId,entityKind,idempotencyKey\n';
  const rows200 = Array.from(
    { length: MAX_IMPORT_BATCH_ROWS },
    (_, i) => `r-${i},party,k-${i}`,
  ).join('\n');
  const ok200 = parseCsv(header + rows200);
  assert.equal(ok200.ok, true);
  assert.equal(ok200.dataRowCount, MAX_IMPORT_BATCH_ROWS);

  const rows201 = `${rows200}\nr-200,party,k-200`;
  const over200 = parseCsv(header + rows201);
  assert.equal(over200.ok, false);
  assert.equal(over200.errors[0].code, PartyCsvErrorCode.InputBatchRowLimitExceeded);

  // Technical input char limit
  const overChars = parseCsv('a,b\n12345,67890', { maxInputChars: 10 });
  assert.equal(overChars.ok, false);
  assert.equal(overChars.errors[0].code, PartyCsvErrorCode.InputLimitExceeded);

  // Technical field char limit
  const overField = parseCsv('a,b\n123456,x', { maxFieldChars: 5 });
  assert.equal(overField.ok, false);
  assert.equal(overField.errors[0].code, PartyCsvErrorCode.InputFieldLimitExceeded);

  // Technical column limit
  const tooManyCols = Array.from({ length: CSV_TECHNICAL_MAX_COLUMNS + 1 }, (_, i) => `c${i}`).join(',');
  const overCols = parseCsv(tooManyCols);
  assert.equal(overCols.ok, false);
  assert.equal(overCols.errors[0].code, PartyCsvErrorCode.InputColumnLimitExceeded);

  // Invalid parseOptions rejected safely
  const badOpt = parseCsv('a\n1', { maxDataRows: 0 });
  assert.equal(badOpt.ok, false);
  assert.equal(badOpt.errors[0].code, PartyCsvErrorCode.InputInvalidOptions);
});

// ---------------------------------------------------------------------------
// 2. Empty / Header-Only / Header Validation Tests
// ---------------------------------------------------------------------------

test('05. header-only CSV returns EMPTY_VALID distinguishable from malformed input and action-required previews', () => {
  const res = previewPartyCsvImport(
    makePreviewRequest('\uFEFFrowId,entityKind,idempotencyKey,legalNameEn\r\n'),
  );
  assert.equal(res.status, 'EMPTY_VALID');
  assert.equal(res.hasUtf8Bom, true);
  assert.equal(res.counts.sourceRecordCount, 0);
  assert.equal(res.counts.processedRowCount, 0);
  assert.equal(res.rows.length, 0);
  assertCountsReconcile(res);
  assert.ok(
    res.unresolvedPolicies.some((p) => p.code === 'HEADER_POLICY_UNSPECIFIED'),
  );
  assert.ok(
    res.unresolvedPolicies.some((p) => p.code === 'HEADER_NORMALIZATION_POLICY_UNSPECIFIED'),
  );
  assert.ok(
    res.unresolvedPolicies.some((p) => p.code === 'P5_OD_05_COMMIT_POLICY_UNRESOLVED'),
  );
});

test('06. detects duplicate headers, empty headers, missing required headers, unexpected headers & forbidden keys', () => {
  // Exact duplicate header
  const dupRes = previewPartyCsvImport(makePreviewRequest('rowId,legalNameEn,rowId\nr1,Alpha,r1'));
  assert.equal(dupRes.status, 'FAILED_HEADER');
  assert.ok(dupRes.errors.some((e) => e.code === PartyCsvErrorCode.HeaderDuplicate));

  // Duplicate header after caller-supplied normalizer (e.g. case-folding + trim)
  const normParsed = parseCsv('RowId, rowid \nr1,r2');
  assert.equal(normParsed.ok, true);
  const normHeader = validateCsvHeaders(normParsed.records[0], {
    normalizer: (h) => h.trim().toLowerCase(),
  });
  assert.equal(normHeader.ok, false);
  assert.ok(normHeader.errors.some((e) => e.code === PartyCsvErrorCode.HeaderDuplicate));

  // Missing required & unexpected headers (reject mode)
  const policyRes = previewPartyCsvImport(
    makePreviewRequest('rowId,unexpectedCol\nr1,val', {
      headerPolicy: {
        requiredHeaders: ['rowId', 'entityKind'],
        allowedHeaders: ['rowId', 'entityKind'],
        unexpectedHeaderPolicy: 'reject',
      },
    }),
  );
  assert.equal(policyRes.status, 'FAILED_HEADER');
  assert.ok(policyRes.errors.some((e) => e.code === PartyCsvErrorCode.HeaderMissingRequired));
  assert.ok(policyRes.errors.some((e) => e.code === PartyCsvErrorCode.HeaderUnexpected));

  // Unexpected header preserved when explicitly allowed by caller policy
  const preserveRes = previewPartyCsvImport(
    makePreviewRequest('rowId,entityKind,idempotencyKey,extraNote\nr1,party,k1,hello', {
      headerPolicy: {
        requiredHeaders: ['rowId', 'entityKind', 'idempotencyKey'],
        allowedHeaders: ['rowId', 'entityKind', 'idempotencyKey'],
        unexpectedHeaderPolicy: 'preserve_in_payload',
      },
    }),
  );
  assert.equal(preserveRes.status, 'PREVIEW_READY');
  assert.equal(preserveRes.rows[0].normalizedValues?.payload.extraNote, 'hello');
  assert.ok(preserveRes.errors.some((e) => e.code === PartyCsvErrorCode.HeaderUnexpected && e.severity === 'WARNING'));

  // Empty header
  const emptyHdr = previewPartyCsvImport(makePreviewRequest('rowId,,entityKind\nr1,x,party'));
  assert.equal(emptyHdr.status, 'FAILED_HEADER');
  assert.ok(emptyHdr.errors.some((e) => e.code === PartyCsvErrorCode.HeaderEmpty));

  // Prototype pollution header rejected safely without mutating Object.prototype
  const protoHdr = previewPartyCsvImport(makePreviewRequest('rowId,__proto__,entityKind\nr1,bad,party'));
  assert.equal(protoHdr.status, 'FAILED_HEADER');
  assert.ok(protoHdr.errors.some((e) => e.code === PartyCsvErrorCode.HeaderForbiddenKey));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

// ---------------------------------------------------------------------------
// 3. Row Structure & Source Row-Number Accuracy Tests
// ---------------------------------------------------------------------------

test('07. isolates unequal row widths, blank data lines & preserves exact multi-line source row numbers', () => {
  const csv =
    'rowId,entityKind,idempotencyKey,notes\n' +
    'r-1,party,k-1,"line1\nline2"\n' +       // lines 2-3 (valid)
    'r-2,party\n' +                           // line 4 (too short)
    '\n' +                                    // line 5 (blank line -> width 1 != 4)
    'r-3,party,k-3,ok,extra\n' +              // line 6 (too wide)
    'r-4,party,k-4,final\n';                  // line 7 (valid)

  const res = previewPartyCsvImport(makePreviewRequest(csv));
  assert.equal(res.status, 'PREVIEW_REQUIRES_ACTION');
  assert.equal(res.counts.sourceRecordCount, 5);
  assert.equal(res.counts.validCandidateCount, 2);
  assert.equal(res.counts.structurallyInvalidCount, 3);
  assertCountsReconcile(res);

  assert.equal(res.rows[0].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[0].sourceLocation.startLine, 2);
  assert.equal(res.rows[0].sourceLocation.endLine, 3);

  assert.equal(res.rows[1].classification, 'STRUCTURALLY_INVALID');
  assert.equal(res.rows[1].sourceLocation.startLine, 4);
  assert.equal(res.rows[1].issues[0].code, PartyCsvErrorCode.RowWidthMismatch);

  assert.equal(res.rows[2].classification, 'STRUCTURALLY_INVALID');
  assert.equal(res.rows[2].sourceLocation.startLine, 5);

  assert.equal(res.rows[3].classification, 'STRUCTURALLY_INVALID');
  assert.equal(res.rows[3].sourceLocation.startLine, 6);
  assert.equal(res.rows[3].rawFields.length, 5); // extra field preserved, never discarded

  assert.equal(res.rows[4].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[4].sourceLocation.startLine, 7);
});

// ---------------------------------------------------------------------------
// 4. Canonical P5.16 Validation, Zero/Empty Semantics & Auth Fail-Closed Tests
// ---------------------------------------------------------------------------

test('08. reuses P5.16 validators for PII, deferred address_master, bad checksum, cross-tenant, stale version & explicit zero', () => {
  const csv =
    'rowId,tenantId,entityKind,idempotencyKey,baseVersion,currentAuthoritativeVersion,payloadChecksum,legalNameEn\n' +
    `r-valid,${TENANT_A},party,k-valid,0,0,,Alpha Traders\n` +
    `r-addr,${TENANT_A},address_master,k-addr,0,,,Lahore\n` +
    `r-badhash,${TENANT_A},party,k-hash,0,,${'a'.repeat(64)},Gamma\n` +
    `r-stale,${TENANT_A},party,k-stale,1,4,,Delta\n` +
    `r-foreign,${TENANT_B},party,k-foreign,0,,,ForeignCo\n` +
    `r-badint,${TENANT_A},party,k-badint,1.5,,,Eps\n` +
    `r-emptyreq,${TENANT_A},party,,0,,,Zeta\n`;

  const res = previewPartyCsvImport(
    makePreviewRequest(csv, {
      headerPolicy: { requiredValueHeaders: ['legalNameEn'] },
    }),
  );

  assert.equal(res.status, 'PREVIEW_REQUIRES_ACTION');
  assertCountsReconcile(res);

  // Row 0: explicit "0" preserved as numeric 0 and raw string "0"
  assert.equal(res.rows[0].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[0].rawValues.baseVersion, '0');
  assert.equal(res.rows[0].normalizedValues?.baseVersion, 0);
  assert.equal(res.rows[0].normalizedValues?.currentAuthoritativeVersion, 0);

  // Row 1: address_master rejected by P5.16 WSB-F05
  assert.equal(res.rows[1].classification, 'CANONICALLY_INVALID');
  assert.ok(
    res.rows[1].issues.some((i) => i.code === PartyImportOfflineErrorCode.AddressMasterScopeDeferred),
  );

  // Row 2: tampered checksum rejected by P5.16
  assert.equal(res.rows[2].classification, 'CANONICALLY_INVALID');
  assert.ok(
    res.rows[2].issues.some((i) => i.code === PartyImportOfflineErrorCode.ChecksumMismatch),
  );

  // Row 3: stale version escalated to manual review by P5.16 (never silent overwrite)
  assert.equal(res.rows[3].classification, 'CONFLICT_MANUAL_REVIEW');
  assert.equal(res.rows[3].canonicalClassification, 'CONFLICT_MANUAL_REVIEW');

  // Row 4: cross-tenant rejected without echoing foreign tenant ID
  assert.equal(res.rows[4].classification, 'CROSS_TENANT_REJECTED');
  assert.equal(
    res.rows[4].issues.some((i) => i.message.includes(TENANT_B)),
    false,
  );

  // Row 5: non-integer baseVersion rejected
  assert.equal(res.rows[5].classification, 'CANONICALLY_INVALID');
  assert.ok(
    res.rows[5].issues.some((i) => i.code === PartyCsvErrorCode.FieldInvalidInteger),
  );

  // Row 6: empty idempotencyKey rejected
  assert.equal(res.rows[6].classification, 'CANONICALLY_INVALID');
  assert.ok(
    res.rows[6].issues.some((i) => i.code === PartyCsvErrorCode.FieldRequiredEmpty),
  );

  // Dedicated PII column check: P5.16 scanHostileInput rejects disallowed PII keys
  const piiRes = previewPartyCsvImport(
    makePreviewRequest(
      'rowId,entityKind,idempotencyKey,cnic,legalNameEn\n' +
        'r-pii,party,k-pii,35202-0000000-0,Beta\n',
    ),
  );
  assert.equal(piiRes.status, 'PREVIEW_REQUIRES_ACTION');
  assertCountsReconcile(piiRes);
  assert.equal(piiRes.rows[0].classification, 'CANONICALLY_INVALID');
  assert.ok(
    piiRes.rows[0].issues.some((i) => i.code === PartyImportOfflineErrorCode.DisallowedPiiField),
  );
});

test('09. fails closed for untrusted tenant context, AI actors & missing provisional permissions', () => {
  const csv = 'rowId,entityKind,idempotencyKey,legalNameEn\nr-1,party,k-1,Alpha';

  const untrusted = previewPartyCsvImport(
    makePreviewRequest(csv, { tenantContext: makeTenant({ source: 'header_unverified' }) }),
  );
  assert.equal(untrusted.status, 'FAILED_INPUT');
  assert.equal(untrusted.errors[0].code, PartyCsvErrorCode.InputAuthOrTenantRejected);

  const aiActor = previewPartyCsvImport(
    makePreviewRequest(csv, { actor: makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }) }),
  );
  assert.equal(aiActor.status, 'FAILED_INPUT');
  assert.equal(aiActor.errors[0].code, PartyCsvErrorCode.InputAuthOrTenantRejected);

  const readOnly = previewPartyCsvImport(
    makePreviewRequest(csv, { actor: makeActor({ permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ] }) }),
  );
  assert.equal(readOnly.status, 'FAILED_INPUT');
  assert.equal(readOnly.errors[0].code, PartyCsvErrorCode.InputAuthOrTenantRejected);
});

// ---------------------------------------------------------------------------
// 5. Duplicates, Conflicting Identifiers & External Mapping Resolution Tests
// ---------------------------------------------------------------------------

test('10. exact duplicate rows quarantine via P5.16 while conflicting external identifiers stay ambiguous without picking a winner', () => {
  const csv =
    'rowId,entityKind,idempotencyKey,existingPartyId,existingExternalRefKey,legalNameEn\n' +
    `r-dup-1,party,k-dup,${PARTY_1},erp:DUP-EXACT,Same Co\n` +
    `r-dup-2,party,k-dup-2,${PARTY_1},erp:DUP-EXACT,Same Co\n` +
    `r-conf-1,party,k-conf-1,${PARTY_1},erp:CONFLICT,First Name\n` +
    `r-conf-2,party,k-conf-2,${PARTY_1},erp:CONFLICT,Second Name\n` +
    `r-ext-prior,party,k-prior,${PARTY_1},erp:ALREADY-EXISTS,Existing Co\n`;

  const res = previewPartyCsvImport(
    makePreviewRequest(csv, {
      existingExternalRefKeys: ['erp:ALREADY-EXISTS'],
    }),
  );

  assert.equal(res.status, 'PREVIEW_REQUIRES_ACTION');
  assertCountsReconcile(res);

  // Exact intra-batch duplicate: P5.16 marks 2nd row DUPLICATE_QUARANTINED -> DUPLICATE_CANDIDATE
  assert.equal(res.rows[0].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[1].classification, 'DUPLICATE_CANDIDATE');
  assert.equal(res.rows[1].canonicalClassification, 'DUPLICATE_QUARANTINED');

  // Conflicting external identifier (same key, different payload): BOTH rows ambiguous, NO winner chosen!
  assert.equal(res.rows[2].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.equal(res.rows[3].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.ok(
    res.rows[2].issues.some((i) => i.code === PartyCsvErrorCode.IntraBatchIdentityConflict),
  );
  assert.ok(
    res.rows[3].issues.some((i) => i.code === PartyCsvErrorCode.IntraBatchIdentityConflict),
  );

  // Prior external ref key collision
  assert.equal(res.rows[4].classification, 'DUPLICATE_CANDIDATE');
  assert.equal(res.rows[4].canonicalAssessment?.duplicateReason, 'DUPLICATE_EXTERNAL_REF_KEY');
});

test('11. distinguishes resolved-unverified, unresolved, ambiguous, conflicted, rejected & party-mismatched external mappings', () => {
  const validMap = makeMapping({
    mappingId: asExternalMappingEntryId('map-ok'),
    rawExternalCode: 'OK-1',
    normalizedExternalCode: 'ok-1',
    partyId: PARTY_1,
  });
  const mismatchMap = makeMapping({
    mappingId: asExternalMappingEntryId('map-mismatch'),
    rawExternalCode: 'MISMATCH-1',
    normalizedExternalCode: 'mismatch-1',
    partyId: PARTY_1,
  });
  const ambMapA = makeMapping({
    mappingId: asExternalMappingEntryId('map-amb-a'),
    externalIdRecordId: EXT_REC_1,
    rawExternalCode: 'AMB-1',
    normalizedExternalCode: 'amb-1',
    partyId: PARTY_1,
  });
  const ambMapB = makeMapping({
    mappingId: asExternalMappingEntryId('map-amb-b'),
    externalIdRecordId: EXT_REC_2,
    rawExternalCode: 'AMB-1',
    normalizedExternalCode: 'amb-1',
    partyId: PARTY_2,
  });
  const conflictedMap = makeMapping({
    mappingId: asExternalMappingEntryId('map-conf'),
    rawExternalCode: 'CONF-1',
    normalizedExternalCode: 'conf-1',
    verificationState: 'CONFLICTED',
  });
  const rejectedMap = makeMapping({
    mappingId: asExternalMappingEntryId('map-rej'),
    rawExternalCode: 'REJ-1',
    normalizedExternalCode: 'rej-1',
    verificationState: 'REJECTED',
  });
  const foreignMap = makeMapping({
    mappingId: asExternalMappingEntryId('map-foreign'),
    tenantId: TENANT_B,
    rawExternalCode: 'FOREIGN-1',
    normalizedExternalCode: 'foreign-1',
  });

  const csv =
    'rowId,entityKind,idempotencyKey,sourceSystem,identifierType,rawExternalCode,existingPartyId\n' +
    `r-ok,party,k-1,legacy_erp_01,erp_customer_code,OK-1,${PARTY_1}\n` +
    'r-missing,party,k-2,legacy_erp_01,erp_customer_code,MISSING-1,\n' +
    'r-amb,party,k-3,legacy_erp_01,erp_customer_code,AMB-1,\n' +
    'r-conf,party,k-4,legacy_erp_01,erp_customer_code,CONF-1,\n' +
    'r-rej,party,k-5,legacy_erp_01,erp_customer_code,REJ-1,\n' +
    `r-mismatch,party,k-6,legacy_erp_01,erp_customer_code,MISMATCH-1,${PARTY_2}\n` +
    'r-foreign-map,party,k-7,legacy_erp_01,erp_customer_code,FOREIGN-1,\n';

  const res = previewPartyCsvImport(
    makePreviewRequest(csv, {
      externalMappings: [
        validMap,
        mismatchMap,
        ambMapA,
        ambMapB,
        conflictedMap,
        rejectedMap,
        foreignMap,
      ],
    }),
  );

  assert.equal(res.status, 'PREVIEW_REQUIRES_ACTION');
  assertCountsReconcile(res);

  // Valid single unverified mapping (does not claim authoritative verification)
  assert.equal(res.rows[0].classification, 'VALID_CANDIDATE');
  assert.equal(res.rows[0].mappingResolution.status, 'RESOLVED_UNVERIFIED_MAPPING');
  assert.deepEqual(res.rows[0].mappingResolution.matchedMappingIds, ['map-ok']);

  // Missing mapping -> unresolved
  assert.equal(res.rows[1].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.ok(res.rows[1].issues.some((i) => i.code === PartyCsvErrorCode.MappingUnresolved));

  // Multiple mappings -> ambiguous (never auto-resolved)
  assert.equal(res.rows[2].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.ok(res.rows[2].issues.some((i) => i.code === PartyCsvErrorCode.MappingAmbiguous));
  assert.deepEqual(res.rows[2].mappingResolution.matchedPartyIds, [PARTY_1, PARTY_2]);

  // CONFLICTED mapping -> ambiguous
  assert.equal(res.rows[3].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.ok(res.rows[3].issues.some((i) => i.code === PartyCsvErrorCode.MappingConflicted));

  // REJECTED mapping -> unresolved
  assert.equal(res.rows[4].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.ok(res.rows[4].issues.some((i) => i.code === PartyCsvErrorCode.MappingNotUsable));

  // Party ID mismatch between row & mapping -> ambiguous (no canonical ID reassignment)
  assert.equal(res.rows[5].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.ok(res.rows[5].issues.some((i) => i.code === PartyCsvErrorCode.MappingPartyConflict));

  // Cross-tenant mapping excluded by P5.16 validateExternalMappingRecord -> cannot resolve row
  assert.equal(res.rows[6].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.ok(res.errors.some((e) => e.code === PartyCsvErrorCode.MappingRegistryInvalid));

  // Same external code claimed by two different Party IDs inside one CSV -> BOTH stay ambiguous
  const sameCodeConflict = previewPartyCsvImport(
    makePreviewRequest(
      'rowId,entityKind,idempotencyKey,sourceSystem,identifierType,rawExternalCode,existingPartyId\n' +
        `r-a,party,k-a,legacy_erp_01,erp_customer_code,OK-1,${PARTY_1}\n` +
        `r-b,party,k-b,legacy_erp_01,erp_customer_code,OK-1,${PARTY_2}\n`,
      { externalMappings: [validMap] },
    ),
  );
  assert.equal(sameCodeConflict.rows[0].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.equal(sameCodeConflict.rows[1].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');

  // Also test missing registry when row has external code & no partyId
  const noRegRes = previewPartyCsvImport(
    makePreviewRequest(
      'rowId,entityKind,idempotencyKey,rawExternalCode\nr-1,party,k-1,ERP-999',
    ),
  );
  assert.equal(noRegRes.rows[0].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.ok(
    noRegRes.unresolvedPolicies.some(
      (p) => p.code === 'EXTERNAL_MAPPING_AUTHORITY_UNAVAILABLE',
    ),
  );
});

// ---------------------------------------------------------------------------
// 6. Determinism, Immutability, Non-Claims & Preserved Blockers Tests
// ---------------------------------------------------------------------------

test('12. 10x identical execution produces byte-identical output, never mutates frozen input, and preserves all blockers', () => {
  const req = deepFreeze(
    makePreviewRequest(
      'rowId,entityKind,idempotencyKey,legalNameEn,city\n' +
        'r-2,party,k-2,"Zeta, Ltd",Karachi\n' +
        'r-1,party,k-1,"Alpha ""Co""",Lahore\n',
      {
        headerPolicy: {
          requiredHeaders: ['rowId', 'entityKind', 'idempotencyKey'],
        },
        externalMappings: [makeMapping()],
      },
    ),
  );

  const baseline = previewPartyCsvImport(req);
  const baselineJson = JSON.stringify(baseline);

  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(previewPartyCsvImport(req)), baselineJson);
  }

  // Input order strictly preserved (r-2 before r-1)
  assert.equal(baseline.rows[0].normalizedValues?.rowId, 'r-2');
  assert.equal(baseline.rows[1].normalizedValues?.rowId, 'r-1');
  assert.equal(baseline.status, 'PREVIEW_READY');
  assertCountsReconcile(baseline);

  // Versions & non-claims integrity
  assert.equal(baseline.contractVersion, PARTY_CSV_IMPORT_PREVIEW_VERSION);
  assert.equal(baseline.p516ContractVersion, PARTY_IMPORT_OFFLINE_CONTRACT_VERSION);
  assert.equal(baseline.nonClaims.isPreviewOnly, true);
  assert.equal(baseline.nonClaims.isPersistent, false);
  assert.equal(baseline.nonClaims.isPartyCreatedOrModified, false);
  assert.equal(baseline.nonClaims.isCanonicalIdReassigned, false);
  assert.equal(baseline.nonClaims.isAutoMergeEnabled, false);
  assert.equal(baseline.nonClaims.isProductionReady, false);
  assert.equal(baseline.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(baseline.nonClaims.commitPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(baseline.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.ok(PARTY_CSV_PREVIEW_INHERITED_BLOCKERS.includes('P5-OD-05'));
  assert.ok(PARTY_CSV_PREVIEW_INHERITED_BLOCKERS.includes('P5-OD-08'));
  assert.ok(PARTY_CSV_PREVIEW_INHERITED_BLOCKERS.includes('P5-OD-09'));
  assert.ok(PARTY_CSV_PREVIEW_INHERITED_BLOCKERS.includes('WSB-F05'));
  assert.ok(PARTY_CSV_PREVIEW_INHERITED_BLOCKERS.includes('NO_PERSISTED_AUDIT_SINK'));
  assert.equal(Object.isFrozen(baseline), true);
  assert.equal(Object.isFrozen(baseline.rows), true);
  assert.equal(Object.isFrozen(baseline.nonClaims), true);
});

// ---------------------------------------------------------------------------
// 7. REM-01 Remediation Regression Tests (EXT-CSV-01 / 02 / FRESH-CSV-03 / 04)
// ---------------------------------------------------------------------------

test('13. EXT-CSV-01a/b/c: raw external reference values never leak in diagnostics or mappingResolution.referenceKey', () => {
  const secretNoReg = 'SECRET-CNIC-35202-1234567-1';
  const secretMissing = 'SECRET-UNMATCHED-42101-9999999-3';
  const secretDup = 'SECRET-DUP-99999';

  // EXT-CSV-01a: no registry provided
  const r1a = previewPartyCsvImport(
    makePreviewRequest(
      `rowId,tenantId,entityKind,idempotencyKey,sourceSystem,rawExternalCode,displayName\n` +
        `r1,${TENANT_A},party,idem-1,erp,${secretNoReg},Acme\n`,
    ),
  );
  assert.equal(r1a.status, 'PREVIEW_REQUIRES_ACTION');
  assert.equal(r1a.rows[0].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.equal(JSON.stringify(r1a.rows[0].issues).includes(secretNoReg), false);
  assert.equal(JSON.stringify(r1a.rows[0].mappingResolution).includes(secretNoReg), false);
  assert.match(r1a.rows[0].mappingResolution.referenceKey ?? '', /^\[REDACTED_EXTERNAL_REF:[0-9a-f]{12}\]$/);
  assertCountsReconcile(r1a);

  // Deterministic fingerprint parity across repeated runs
  const r1aRepeat = previewPartyCsvImport(
    makePreviewRequest(
      `rowId,tenantId,entityKind,idempotencyKey,sourceSystem,rawExternalCode,displayName\n` +
        `r1,${TENANT_A},party,idem-1,erp,${secretNoReg},Acme\n`,
    ),
  );
  assert.equal(
    r1aRepeat.rows[0].mappingResolution.referenceKey,
    r1a.rows[0].mappingResolution.referenceKey,
  );

  // EXT-CSV-01b: empty registry (NO_MATCHING_EXTERNAL_MAPPING)
  const r1b = previewPartyCsvImport(
    makePreviewRequest(
      `rowId,tenantId,entityKind,idempotencyKey,sourceSystem,rawExternalCode,displayName\n` +
        `r1,${TENANT_A},party,idem-1,erp,${secretMissing},Acme\n`,
      { externalMappings: [] },
    ),
  );
  assert.equal(r1b.rows[0].classification, 'UNRESOLVED_EXTERNAL_MAPPING');
  assert.equal(JSON.stringify(r1b.rows[0].issues).includes(secretMissing), false);
  assert.equal(JSON.stringify(r1b.rows[0].mappingResolution).includes(secretMissing), false);
  assert.match(r1b.rows[0].mappingResolution.referenceKey ?? '', /^\[REDACTED_EXTERNAL_REF:[0-9a-f]{12}\]$/);
  assert.notEqual(
    r1b.rows[0].mappingResolution.referenceKey,
    r1a.rows[0].mappingResolution.referenceKey,
  );

  // EXT-CSV-01c: ambiguous multiple mappings
  const r1c = previewPartyCsvImport(
    makePreviewRequest(
      `rowId,tenantId,entityKind,idempotencyKey,sourceSystem,rawExternalCode,displayName\n` +
        `r1,${TENANT_A},party,idem-1,erp,${secretDup},Acme\n`,
      {
        externalMappings: [
          makeMapping({
            mappingId: asExternalMappingEntryId('m-dup-1'),
            externalIdRecordId: EXT_REC_1,
            partyId: PARTY_1,
            sourceSystem: 'erp',
            rawExternalCode: secretDup,
            normalizedExternalCode: secretDup.toLowerCase(),
          }),
          makeMapping({
            mappingId: asExternalMappingEntryId('m-dup-2'),
            externalIdRecordId: EXT_REC_2,
            partyId: PARTY_2,
            sourceSystem: 'erp',
            rawExternalCode: secretDup,
            normalizedExternalCode: secretDup.toLowerCase(),
          }),
        ],
      },
    ),
  );
  assert.equal(r1c.rows[0].classification, 'AMBIGUOUS_IDENTITY_OR_MAPPING');
  assert.ok(r1c.rows[0].issues.some((i) => i.code === PartyCsvErrorCode.MappingAmbiguous && i.message.includes('2 mapping records')));
  assert.equal(JSON.stringify(r1c.rows[0].issues).includes(secretDup), false);
  assert.equal(JSON.stringify(r1c.rows[0].mappingResolution).includes(secretDup), false);
  assert.match(r1c.rows[0].mappingResolution.referenceKey ?? '', /^\[REDACTED_EXTERNAL_REF:[0-9a-f]{12}\]$/);
});

test('14. EXT-CSV-02/02b-f: columnMapping rejects throwing getters, null/string/array/malformed overrides, and runs before EMPTY_VALID', () => {
  const validCsv =
    `rowId,tenantId,entityKind,idempotencyKey,displayName\n` +
    `r1,${TENANT_A},party,idem-1,Acme\n`;
  const emptyCsv = `rowId,tenantId,entityKind,idempotencyKey,displayName\n`;

  const getterMap = {};
  let getterInvoked = false;
  Object.defineProperty(getterMap, 'rowId', {
    enumerable: true,
    get() {
      getterInvoked = true;
      throw new Error('REPRO_COLMAP_GETTER_BOOM');
    },
  });

  // EXT-CSV-02: throwing getter on known key
  const rGetter = previewPartyCsvImport(
    makePreviewRequest(validCsv, { columnMapping: getterMap as never }),
  );
  assert.equal(rGetter.status, 'FAILED_INPUT');
  assert.equal(getterInvoked, false);
  assert.equal(rGetter.errors[0].field, 'columnMapping');

  // Throwing getter on unknown key
  const unknownGetterMap = {};
  Object.defineProperty(unknownGetterMap, 'extraTrap', {
    enumerable: true,
    get() {
      getterInvoked = true;
      throw new Error('REPRO_UNKNOWN_COLMAP_BOOM');
    },
  });
  const rUnknownGetter = previewPartyCsvImport(
    makePreviewRequest(validCsv, { columnMapping: unknownGetterMap as never }),
  );
  assert.equal(rUnknownGetter.status, 'FAILED_INPUT');
  assert.equal(getterInvoked, false);

  // EXT-CSV-02b/c/d/e: null, primitive, array, non-string, blank, prototype-key overrides
  const invalidMappings: Array<{ label: string; value: unknown; expectedField: string }> = [
    { label: 'null', value: null, expectedField: 'columnMapping' },
    { label: 'string', value: 'not-an-object', expectedField: 'columnMapping' },
    { label: 'array', value: [], expectedField: 'columnMapping' },
    { label: 'number override', value: { rowId: 123 }, expectedField: 'columnMapping.rowId' },
    { label: 'blank override', value: { rowId: '   ' }, expectedField: 'columnMapping.rowId' },
    { label: 'proto override', value: { rowId: '__proto__' }, expectedField: 'columnMapping.rowId' },
  ];
  for (const tc of invalidMappings) {
    const res = previewPartyCsvImport(
      makePreviewRequest(validCsv, { columnMapping: tc.value as never }),
    );
    assert.equal(res.status, 'FAILED_INPUT', `Expected FAILED_INPUT for columnMapping=${tc.label}`);
    assert.equal(res.errors[0].field, tc.expectedField, `Unexpected error field for ${tc.label}`);
  }

  // EXT-CSV-02f: empty (header-only) CSV must NOT bypass columnMapping validation
  const rEmptyGetter = previewPartyCsvImport(
    makePreviewRequest(emptyCsv, { columnMapping: getterMap as never }),
  );
  assert.equal(rEmptyGetter.status, 'FAILED_INPUT');
  assert.equal(getterInvoked, false);

  const rEmptyNull = previewPartyCsvImport(
    makePreviewRequest(emptyCsv, { columnMapping: null as never }),
  );
  assert.equal(rEmptyNull.status, 'FAILED_INPUT');

  // Positive regression: valid custom columnMapping still maps cleanly
  const rValidCustom = previewPartyCsvImport(
    makePreviewRequest(
      `ext_row,org_id,kind,idem,displayName\n` +
        `custom-1,${TENANT_A},party,k-custom-1,Al-Noor\n`,
      {
        columnMapping: {
          rowId: 'ext_row',
          tenantId: 'org_id',
          entityKind: 'kind',
          idempotencyKey: 'idem',
        },
      },
    ),
  );
  assert.equal(rValidCustom.status, 'PREVIEW_READY');
  assert.equal(rValidCustom.rows[0].normalizedValues?.rowId, 'custom-1');
  assert.equal(rValidCustom.rows[0].normalizedValues?.idempotencyKey, 'k-custom-1');
  assertCountsReconcile(rValidCustom);
});

test('15. FRESH-CSV-03/04: array element throwing getters & oversized sparse arrays fail closed in headerPolicy and externalMappings', () => {
  const validCsv =
    `rowId,tenantId,entityKind,idempotencyKey,displayName\n` +
    `r1,${TENANT_A},party,idem-1,Acme\n`;
  const emptyCsv = `rowId,tenantId,entityKind,idempotencyKey,displayName\n`;
  let getterInvoked = false;

  const makeTrapArray = (): string[] => {
    const arr: string[] = [];
    Object.defineProperty(arr, '0', {
      enumerable: true,
      get() {
        getterInvoked = true;
        throw new Error('ARRAY_ELEMENT_GETTER_BOOM');
      },
    });
    arr.length = 1;
    return arr;
  };

  // FRESH-CSV-03: headerPolicy.requiredValueHeaders element getter (data CSV & empty CSV)
  const rReqVal = previewPartyCsvImport(
    makePreviewRequest(validCsv, { headerPolicy: { requiredValueHeaders: makeTrapArray() } }),
  );
  assert.equal(rReqVal.status, 'FAILED_INPUT');
  assert.equal(rReqVal.errors[0].field, 'headerPolicy.requiredValueHeaders');
  assert.equal(getterInvoked, false);

  const rReqValEmpty = previewPartyCsvImport(
    makePreviewRequest(emptyCsv, { headerPolicy: { requiredValueHeaders: makeTrapArray() } }),
  );
  assert.equal(rReqValEmpty.status, 'FAILED_INPUT');
  assert.equal(getterInvoked, false);

  // Non-array requiredValueHeaders
  const rReqValNotArr = previewPartyCsvImport(
    makePreviewRequest(validCsv, { headerPolicy: { requiredValueHeaders: 'rowId' as never } }),
  );
  assert.equal(rReqValNotArr.status, 'FAILED_INPUT');
  assert.equal(rReqValNotArr.errors[0].field, 'headerPolicy.requiredValueHeaders');

  // headerPolicy.requiredHeaders & allowedHeaders element getters
  const rReqHdr = previewPartyCsvImport(
    makePreviewRequest(validCsv, { headerPolicy: { requiredHeaders: makeTrapArray() } }),
  );
  assert.equal(rReqHdr.status, 'FAILED_HEADER');
  assert.equal(rReqHdr.errors[0].field, 'headerPolicy.requiredHeaders');
  assert.equal(getterInvoked, false);

  const rAllowedHdr = previewPartyCsvImport(
    makePreviewRequest(validCsv, { headerPolicy: { allowedHeaders: makeTrapArray() } }),
  );
  assert.equal(rAllowedHdr.status, 'FAILED_HEADER');
  assert.equal(rAllowedHdr.errors[0].field, 'headerPolicy.allowedHeaders');
  assert.equal(getterInvoked, false);

  // FRESH-CSV-04: externalMappings element getter (data CSV & empty CSV)
  const rExtMap = previewPartyCsvImport(
    makePreviewRequest(validCsv, { externalMappings: makeTrapArray() as never }),
  );
  assert.equal(rExtMap.status, 'FAILED_INPUT');
  assert.equal(rExtMap.errors[0].code, PartyCsvErrorCode.MappingRegistryInvalid);
  assert.equal(rExtMap.errors[0].field, 'externalMappings');
  assert.equal(getterInvoked, false);

  const rExtMapEmpty = previewPartyCsvImport(
    makePreviewRequest(emptyCsv, { externalMappings: makeTrapArray() as never }),
  );
  assert.equal(rExtMapEmpty.status, 'FAILED_INPUT');
  assert.equal(getterInvoked, false);

  // Bounded sparse array check (never iterates 1,000,000,000 holes)
  const hugeSparse: unknown[] = [];
  hugeSparse.length = 1_000_000_000;
  const rHugeMap = previewPartyCsvImport(
    makePreviewRequest(validCsv, { externalMappings: hugeSparse as never }),
  );
  assert.equal(rHugeMap.status, 'FAILED_INPUT');
  assert.equal(rHugeMap.errors[0].code, PartyCsvErrorCode.MappingRegistryInvalid);

  const rHugeReqVal = previewPartyCsvImport(
    makePreviewRequest(validCsv, { headerPolicy: { requiredValueHeaders: hugeSparse as never } }),
  );
  assert.equal(rHugeReqVal.status, 'FAILED_INPUT');
  assert.equal(rHugeReqVal.errors[0].field, 'headerPolicy.requiredValueHeaders');
});

