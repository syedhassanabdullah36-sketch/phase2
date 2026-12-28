/**
 * DISTROVA — P5.17: Deterministic CSV Import Preview Engine.
 *
 * Schema Version: `p5.17.v1`
 * Pure pipeline:
 *   CSV Input → Structural Parsing → Header Validation → Row Extraction
 *   → Canonical Validation (P5.16) → Classification → Deterministic Preview
 *
 * PURE, DETERMINISTIC, DATABASE-AGNOSTIC, BROWSER-SAFE:
 * - Zero `node:*`, zero `fs`, zero `process.env`, zero `Date.now`, zero `new Date`,
 *   zero `Math.random`, zero `.localeCompare`, zero `fetch`, zero hidden mutable state.
 * - Zero mutation of caller-owned input or shared contract objects.
 * - Reuses P5.16 `evaluatePartyImportBatch`, `validateExternalMappingRecord`,
 *   `PARTY_IMPORT_OFFLINE_NON_CLAIMS`, and P5.13 `computeCanonicalPayloadSha256Hex`.
 * - Non-persistent preview ONLY: zero Party creation, update, merge, or DB writes.
 */

import {
  CSV_TECHNICAL_MAX_COLUMNS,
  CSV_TECHNICAL_MAX_FIELD_CHARS,
  CSV_TECHNICAL_MAX_INPUT_CHARS,
  MAX_IMPORT_BATCH_ROWS,
  MAX_IMPORT_PRIOR_KEYS,
  PARTY_CSV_IMPORT_PREVIEW_NON_CLAIMS,
  PARTY_CSV_IMPORT_PREVIEW_VERSION,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
  PartyCsvErrorCode,
  type CsvHeaderPolicy,
  type CsvHeaderValidationResult,
  type CsvParseOptions,
  type CsvParseResult,
  type ParsedCsvField,
  type ParsedCsvRecord,
  type PartyCsvColumnMapping,
  type PartyCsvError,
  type PartyCsvImportPreviewResult,
  type PartyCsvMappingResolution,
  type PartyCsvNormalizedRowValues,
  type PartyCsvPolicyIndicator,
  type PartyCsvPreviewCounts,
  type PartyCsvPreviewRequest,
  type PartyCsvPreviewRowClassification,
  type PartyCsvPreviewRowOutcome,
  type PartyCsvPreviewStatus,
  type PartyCsvSourceLocation,
} from './partyCsvImportPreviewContracts.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type {
  ContactId,
  PartyContactAssociationId,
} from './partyContactContracts.ts';
import type { DuplicateCandidateId } from './partyGovernanceResolutionContracts.ts';
import type {
  PartyExternalIdentifierType,
  PartyId,
} from './partyIdentityContracts.ts';
import {
  PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  asPartyImportRowId,
  type ExternalMappingRecord,
  type PartyImportBatchAssessment,
  type PartyImportBatchRecord,
  type PartyImportEntityKind,
  type PartyImportOfflineFinding,
  type PartyImportRowAssessment,
  type PartyImportRowClassification,
  type PartyImportRowInput,
} from './partyImportOfflineContracts.ts';
import {
  evaluatePartyImportBatch,
  validateExternalMappingRecord,
} from './partyImportOfflineValidators.ts';
import { computeCanonicalPayloadSha256Hex } from './partyRelationshipHistoryValidators.ts';
import { ActorKind, type TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Constants & Safe Internal Helpers
// ---------------------------------------------------------------------------

const UTF8_BOM_CHAR_CODE = 0xfeff;
const STRICT_NON_NEGATIVE_INT_PATTERN = /^\d+$/;

const FORBIDDEN_HEADER_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DEFAULT_COLUMN_MAPPING: Readonly<Required<PartyCsvColumnMapping>> = Object.freeze({
  rowId: 'rowId',
  tenantId: 'tenantId',
  entityKind: 'entityKind',
  idempotencyKey: 'idempotencyKey',
  payloadChecksum: 'payloadChecksum',
  baseVersion: 'baseVersion',
  currentAuthoritativeVersion: 'currentAuthoritativeVersion',
  existingPartyId: 'existingPartyId',
  existingExternalRefKey: 'existingExternalRefKey',
  existingDuplicateCandidateId: 'existingDuplicateCandidateId',
  contactId: 'contactId',
  contactAssociationId: 'contactAssociationId',
  outletId: 'outletId',
  sourceSystem: 'sourceSystem',
  identifierType: 'identifierType',
  rawExternalCode: 'rawExternalCode',
});

const POLICY_P5_OD_05: PartyCsvPolicyIndicator = Object.freeze({
  code: 'P5_OD_05_COMMIT_POLICY_UNRESOLVED',
  status: 'UNRESOLVED_POLICY_REQUIRED',
  message: 'P5-OD-05 (partial-import commit mode) remains UNRESOLVED_POLICY_REQUIRED.',
});

const POLICY_TECHNICAL_LIMITS: PartyCsvPolicyIndicator = Object.freeze({
  code: 'CSV_SIZE_AND_COLUMN_LIMITS_TECHNICAL_ONLY',
  status: 'TECHNICAL_SAFEGUARD_APPLIED',
  message:
    'P5.16 does not specify raw CSV character, column, or field length limits; non-policy technical safeguards are applied.',
});

const POLICY_HEADER_UNSPECIFIED: PartyCsvPolicyIndicator = Object.freeze({
  code: 'HEADER_POLICY_UNSPECIFIED',
  status: 'UNRESOLVED_POLICY_REQUIRED',
  message:
    'No headerPolicy was supplied and P5.16 does not define canonical CSV required/allowed columns.',
});

const POLICY_HEADER_NORM_UNSPECIFIED: PartyCsvPolicyIndicator = Object.freeze({
  code: 'HEADER_NORMALIZATION_POLICY_UNSPECIFIED',
  status: 'UNRESOLVED_POLICY_REQUIRED',
  message:
    'P5.16 does not define CSV header normalization; exact identity matching is used without trimming or case-folding.',
});

const POLICY_DUP_PRECEDENCE: PartyCsvPolicyIndicator = Object.freeze({
  code: 'DUPLICATE_PRECEDENCE_POLICY_UNSPECIFIED',
  status: 'UNRESOLVED_POLICY_REQUIRED',
  message:
    'P5.16 does not define duplicate conflict winner precedence; conflicting rows remain unresolved without auto-merge.',
});

const POLICY_MAPPING_AUTHORITY_UNAVAILABLE: PartyCsvPolicyIndicator = Object.freeze({
  code: 'EXTERNAL_MAPPING_AUTHORITY_UNAVAILABLE',
  status: 'UNRESOLVED_POLICY_REQUIRED',
  message:
    'No validated ExternalMappingRecord registry was provided; external references cannot be resolved to a valid identity.',
});

function makeError(
  code: PartyCsvError['code'],
  category: PartyCsvError['category'],
  severity: PartyCsvError['severity'],
  field: string | null,
  message: string,
  location: PartyCsvSourceLocation | null,
): PartyCsvError {
  return Object.freeze({ code, category, severity, field, message, location });
}

function deepFreeze<T>(value: T, seen: Set<unknown> = new Set()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.getOwnPropertyNames(value);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(value, keys[i]);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function defineSafeProp<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwnAccessor(obj: unknown): boolean {
  if (!isPlainObject(obj)) {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  const keys = Object.getOwnPropertyNames(rec);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(rec, keys[i]);
    if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
      return true;
    }
  }
  return false;
}

function readOwnDataArrayElements(
  value: unknown,
  maxLength?: number,
):
  | { readonly ok: true; readonly values: readonly unknown[] }
  | {
      readonly ok: false;
      readonly reason: 'NOT_ARRAY' | 'ACCESSOR_ELEMENT' | 'TOO_LARGE';
    } {
  if (!Array.isArray(value)) {
    return { ok: false, reason: 'NOT_ARRAY' };
  }
  if (maxLength !== undefined && value.length > maxLength) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  const values: unknown[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(value, String(i));
    if (!desc) {
      // Sparse hole: refuse if an inherited property/getter exists on the index
      if (i in value) {
        return { ok: false, reason: 'ACCESSOR_ELEMENT' };
      }
      values.push(undefined);
      continue;
    }
    if (typeof desc.get === 'function' || typeof desc.set === 'function') {
      return { ok: false, reason: 'ACCESSOR_ELEMENT' };
    }
    values.push(desc.value);
  }
  return { ok: true, values };
}

function redactExternalReferenceKey(referenceKey: string | null): string | null {
  if (referenceKey === null) {
    return null;
  }
  const hashRes = computeCanonicalPayloadSha256Hex({ ref: referenceKey });
  if (hashRes.ok) {
    return `[REDACTED_EXTERNAL_REF:${hashRes.hash.slice(0, 12)}]`;
  }
  return '[REDACTED_EXTERNAL_REF]';
}

function resolveSafeColumnMapping(
  rawColumnMapping: unknown,
):
  | { readonly ok: true; readonly mapping: Required<PartyCsvColumnMapping> }
  | { readonly ok: false; readonly field: string; readonly message: string } {
  const resolved: Record<string, string> = { ...DEFAULT_COLUMN_MAPPING };
  if (rawColumnMapping === undefined) {
    return {
      ok: true,
      mapping: resolved as unknown as Required<PartyCsvColumnMapping>,
    };
  }
  if (!isPlainObject(rawColumnMapping) || hasOwnAccessor(rawColumnMapping)) {
    return {
      ok: false,
      field: 'columnMapping',
      message: 'columnMapping must be a plain data object without accessor properties.',
    };
  }
  const allowedKeys = Object.keys(DEFAULT_COLUMN_MAPPING);
  for (let i = 0; i < allowedKeys.length; i += 1) {
    const key = allowedKeys[i];
    const desc = Object.getOwnPropertyDescriptor(rawColumnMapping, key);
    if (!desc || desc.value === undefined) {
      continue;
    }
    if (typeof desc.value !== 'string' || desc.value.trim().length === 0) {
      return {
        ok: false,
        field: `columnMapping.${key}`,
        message: `Column mapping override for "${key}" must be a non-empty string.`,
      };
    }
    if (FORBIDDEN_HEADER_KEYS.has(desc.value)) {
      return {
        ok: false,
        field: `columnMapping.${key}`,
        message: `Column mapping override for "${key}" cannot use a forbidden prototype key.`,
      };
    }
    resolved[key] = desc.value;
  }
  return {
    ok: true,
    mapping: resolved as unknown as Required<PartyCsvColumnMapping>,
  };
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function dedupePolicies(
  indicators: readonly PartyCsvPolicyIndicator[],
): readonly PartyCsvPolicyIndicator[] {
  const seen = new Set<string>();
  const out: PartyCsvPolicyIndicator[] = [];
  for (let i = 0; i < indicators.length; i += 1) {
    const item = indicators[i];
    if (!seen.has(item.code)) {
      seen.add(item.code);
      out.push(item);
    }
  }
  return out;
}

function zeroCounts(sourceRecordCount = 0): PartyCsvPreviewCounts {
  return {
    sourceRecordCount,
    processedRowCount: 0,
    validCandidateCount: 0,
    structurallyInvalidCount: 0,
    canonicallyInvalidCount: 0,
    duplicateCandidateCount: 0,
    conflictManualReviewCount: 0,
    crossTenantRejectedCount: 0,
    unresolvedExternalMappingCount: 0,
    ambiguousIdentityOrMappingCount: 0,
  };
}

function resolveParseOption(
  raw: number | undefined,
  fallback: number,
  name: string,
  errors: PartyCsvError[],
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!isPositiveSafeInt(raw)) {
    errors.push(
      makeError(
        PartyCsvErrorCode.InputInvalidOptions,
        'INPUT',
        'CRITICAL',
        `parseOptions.${name}`,
        `Option "${name}" must be a positive safe integer.`,
        null,
      ),
    );
    return fallback;
  }
  return raw;
}

function emptyToNull(value: string | undefined): string | null {
  if (value === undefined || value === '') {
    return null;
  }
  return value;
}

function mapCanonicalFinding(
  finding: PartyImportOfflineFinding,
  location: PartyCsvSourceLocation,
): PartyCsvError {
  return makeError(
    finding.code,
    'CANONICAL_VALIDATION',
    finding.severity,
    finding.field,
    finding.message,
    location,
  );
}

// ---------------------------------------------------------------------------
// Stage 1: Linear-Time Pure CSV Structural Parser
// ---------------------------------------------------------------------------

/**
 * Pure, linear-time RFC-4180-aligned CSV parser.
 *
 * Supported:
 * - Comma-separated fields, quoted fields, escaped double quotes (`""`).
 * - Embedded commas and LF/CRLF line breaks inside quoted fields.
 * - CRLF and LF record separators.
 * - Single leading UTF-8 BOM (`\uFEFF`) at position 0.
 * - Empty fields and trailing empty fields.
 *
 * Rejected fail-closed (never silently repaired):
 * - Non-string or empty input.
 * - Unterminated quoted fields.
 * - Illegal quote placement (unquoted mid-field quote, junk after closing quote).
 * - Standalone CR (`\r` not followed by `\n`).
 * - Inputs exceeding canonical `MAX_IMPORT_BATCH_ROWS` or technical bounds.
 */
export function parseCsv(
  input: unknown,
  options?: CsvParseOptions,
): CsvParseResult {
  const errors: PartyCsvError[] = [];
  const policyIndicators: PartyCsvPolicyIndicator[] = [POLICY_TECHNICAL_LIMITS];

  if (typeof input !== 'string') {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: false,
      records: [],
      dataRowCount: 0,
      errors: [
        makeError(
          PartyCsvErrorCode.InputInvalidType,
          'INPUT',
          'CRITICAL',
          'csvInput',
          'CSV input must be a string.',
          null,
        ),
      ],
      policyIndicators,
    });
  }

  if (options !== undefined && (!isPlainObject(options) || hasOwnAccessor(options))) {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: false,
      records: [],
      dataRowCount: 0,
      errors: [
        makeError(
          PartyCsvErrorCode.InputInvalidOptions,
          'INPUT',
          'CRITICAL',
          'parseOptions',
          'parseOptions must be a plain data object without accessor properties when provided.',
          null,
        ),
      ],
      policyIndicators,
    });
  }

  const maxInputChars = resolveParseOption(
    options?.maxInputChars,
    CSV_TECHNICAL_MAX_INPUT_CHARS,
    'maxInputChars',
    errors,
  );
  const maxColumns = resolveParseOption(
    options?.maxColumns,
    CSV_TECHNICAL_MAX_COLUMNS,
    'maxColumns',
    errors,
  );
  const maxFieldChars = resolveParseOption(
    options?.maxFieldChars,
    CSV_TECHNICAL_MAX_FIELD_CHARS,
    'maxFieldChars',
    errors,
  );
  const maxDataRows = resolveParseOption(
    options?.maxDataRows,
    MAX_IMPORT_BATCH_ROWS,
    'maxDataRows',
    errors,
  );

  if (errors.length > 0) {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: false,
      records: [],
      dataRowCount: 0,
      errors,
      policyIndicators,
    });
  }

  // Enforce input char bound BEFORE slicing/copying BOM
  if (input.length > maxInputChars) {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: false,
      records: [],
      dataRowCount: 0,
      errors: [
        makeError(
          PartyCsvErrorCode.InputLimitExceeded,
          'INPUT',
          'CRITICAL',
          'csvInput',
          `CSV input exceeds technical character limit (${maxInputChars}).`,
          null,
        ),
      ],
      policyIndicators,
    });
  }

  if (input.length === 0) {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: false,
      records: [],
      dataRowCount: 0,
      errors: [
        makeError(
          PartyCsvErrorCode.InputEmpty,
          'INPUT',
          'ERROR',
          'csvInput',
          'CSV input is empty; a header row is required.',
          null,
        ),
      ],
      policyIndicators,
    });
  }

  const hasUtf8Bom = input.charCodeAt(0) === UTF8_BOM_CHAR_CODE;
  const startOffset = hasUtf8Bom ? 1 : 0;
  const len = input.length;

  if (startOffset === len) {
    return deepFreeze({
      ok: false,
      hasUtf8Bom: true,
      records: [],
      dataRowCount: 0,
      errors: [
        makeError(
          PartyCsvErrorCode.InputEmpty,
          'INPUT',
          'ERROR',
          'csvInput',
          'CSV input contains only a UTF-8 BOM; a header row is required.',
          null,
        ),
      ],
      policyIndicators,
    });
  }

  const records: ParsedCsvRecord[] = [];
  let i = startOffset;
  let line = 1;
  let col = 1;

  while (i < len) {
    const recordNumber = records.length + 1;
    // Header record (recordNumber === 1) does not count toward maxDataRows
    if (recordNumber - 1 > maxDataRows) {
      return deepFreeze({
        ok: false,
        hasUtf8Bom,
        records: [],
        dataRowCount: 0,
        errors: [
          makeError(
            PartyCsvErrorCode.InputBatchRowLimitExceeded,
            'INPUT',
            'CRITICAL',
            'csvInput',
            `CSV exceeds maximum data row limit (${maxDataRows}).`,
            { recordNumber, startLine: line, endLine: line, column: 1 },
          ),
        ],
        policyIndicators,
      });
    }

    const recordStartLine = line;
    const fields: ParsedCsvField[] = [];
    let recordEnded = false;

    while (!recordEnded) {
      if (fields.length >= maxColumns) {
        return deepFreeze({
          ok: false,
          hasUtf8Bom,
          records: [],
          dataRowCount: 0,
          errors: [
            makeError(
              PartyCsvErrorCode.InputColumnLimitExceeded,
              'INPUT',
              'CRITICAL',
              'csvInput',
              `CSV record exceeds technical column limit (${maxColumns}).`,
              { recordNumber, startLine: recordStartLine, endLine: line, column: fields.length + 1 },
            ),
          ],
          policyIndicators,
        });
      }

      const fieldIndex = fields.length;
      const fieldStartLine = line;
      const fieldStartCol = col;
      let fieldValue = '';
      let wasQuoted = false;

      if (i < len && input.charCodeAt(i) === 0x22 /* " */) {
        wasQuoted = true;
        i += 1;
        col += 1;

        const chunks: string[] = [];
        let segStart = i;
        let accumulatedLen = 0;
        let closed = false;

        while (i < len) {
          const ch = input.charCodeAt(i);
          if (ch === 0x22 /* " */) {
            const segLen = i - segStart;
            accumulatedLen += segLen;
            if (accumulatedLen > maxFieldChars) {
              return deepFreeze({
                ok: false,
                hasUtf8Bom,
                records: [],
                dataRowCount: 0,
                errors: [
                  makeError(
                    PartyCsvErrorCode.InputFieldLimitExceeded,
                    'INPUT',
                    'CRITICAL',
                    `record[${recordNumber}].field[${fieldIndex}]`,
                    `CSV field exceeds technical character limit (${maxFieldChars}).`,
                    { recordNumber, startLine: fieldStartLine, endLine: line, column: fieldIndex + 1 },
                  ),
                ],
                policyIndicators,
              });
            }
            if (segLen > 0) {
              chunks.push(input.slice(segStart, i));
            }
            if (i + 1 < len && input.charCodeAt(i + 1) === 0x22 /* "" */) {
              accumulatedLen += 1;
              if (accumulatedLen > maxFieldChars) {
                return deepFreeze({
                  ok: false,
                  hasUtf8Bom,
                  records: [],
                  dataRowCount: 0,
                  errors: [
                    makeError(
                      PartyCsvErrorCode.InputFieldLimitExceeded,
                      'INPUT',
                      'CRITICAL',
                      `record[${recordNumber}].field[${fieldIndex}]`,
                      `CSV field exceeds technical character limit (${maxFieldChars}).`,
                      { recordNumber, startLine: fieldStartLine, endLine: line, column: fieldIndex + 1 },
                    ),
                  ],
                  policyIndicators,
                });
              }
              chunks.push('"');
              i += 2;
              col += 2;
              segStart = i;
              continue;
            }
            // Closing quote
            i += 1;
            col += 1;
            closed = true;
            break;
          }

          if (ch === 0x0d /* \r */) {
            if (i + 1 < len && input.charCodeAt(i + 1) === 0x0a /* \n */) {
              i += 2;
              line += 1;
              col = 1;
              continue;
            }
            return deepFreeze({
              ok: false,
              hasUtf8Bom,
              records: [],
              dataRowCount: 0,
              errors: [
                makeError(
                  PartyCsvErrorCode.SyntaxIllegalLineEnding,
                  'CSV_SYNTAX',
                  'ERROR',
                  `record[${recordNumber}].field[${fieldIndex}]`,
                  'Standalone CR line ending is not permitted inside a quoted field.',
                  { recordNumber, startLine: fieldStartLine, endLine: line, column: col },
                ),
              ],
              policyIndicators,
            });
          }

          if (ch === 0x0a /* \n */) {
            i += 1;
            line += 1;
            col = 1;
            continue;
          }

          if (accumulatedLen + (i - segStart + 1) > maxFieldChars) {
            return deepFreeze({
              ok: false,
              hasUtf8Bom,
              records: [],
              dataRowCount: 0,
              errors: [
                makeError(
                  PartyCsvErrorCode.InputFieldLimitExceeded,
                  'INPUT',
                  'CRITICAL',
                  `record[${recordNumber}].field[${fieldIndex}]`,
                  `CSV field exceeds technical character limit (${maxFieldChars}).`,
                  { recordNumber, startLine: fieldStartLine, endLine: line, column: fieldIndex + 1 },
                ),
              ],
              policyIndicators,
            });
          }
          i += 1;
          col += 1;
        }

        if (!closed) {
          return deepFreeze({
            ok: false,
            hasUtf8Bom,
            records: [],
            dataRowCount: 0,
            errors: [
              makeError(
                PartyCsvErrorCode.SyntaxUnterminatedQuote,
                'CSV_SYNTAX',
                'ERROR',
                `record[${recordNumber}].field[${fieldIndex}]`,
                'Unterminated quoted field reached end of input.',
                { recordNumber, startLine: fieldStartLine, endLine: line, column: fieldStartCol },
              ),
            ],
            policyIndicators,
          });
        }

        fieldValue = chunks.length === 0 ? '' : chunks.length === 1 ? chunks[0] : chunks.join('');
        const fieldEndLine = line;

        if (i < len) {
          const next = input.charCodeAt(i);
          if (next === 0x2c /* , */) {
            fields.push({ columnIndex: fieldIndex, value: fieldValue, wasQuoted, startLine: fieldStartLine, endLine: fieldEndLine });
            i += 1;
            col += 1;
            if (i === len) {
              // Trailing comma before EOF produces an explicit empty field
              if (fields.length >= maxColumns) {
                return deepFreeze({
                  ok: false,
                  hasUtf8Bom,
                  records: [],
                  dataRowCount: 0,
                  errors: [
                    makeError(
                      PartyCsvErrorCode.InputColumnLimitExceeded,
                      'INPUT',
                      'CRITICAL',
                      'csvInput',
                      `CSV record exceeds technical column limit (${maxColumns}).`,
                      { recordNumber, startLine: recordStartLine, endLine: line, column: fields.length + 1 },
                    ),
                  ],
                  policyIndicators,
                });
              }
              fields.push({ columnIndex: fields.length, value: '', wasQuoted: false, startLine: line, endLine: line });
              recordEnded = true;
            }
            continue;
          }
          if (next === 0x0d /* \r */) {
            if (i + 1 < len && input.charCodeAt(i + 1) === 0x0a /* \n */) {
              fields.push({ columnIndex: fieldIndex, value: fieldValue, wasQuoted, startLine: fieldStartLine, endLine: fieldEndLine });
              i += 2;
              line += 1;
              col = 1;
              recordEnded = true;
              continue;
            }
            return deepFreeze({
              ok: false,
              hasUtf8Bom,
              records: [],
              dataRowCount: 0,
              errors: [
                makeError(
                  PartyCsvErrorCode.SyntaxIllegalLineEnding,
                  'CSV_SYNTAX',
                  'ERROR',
                  `record[${recordNumber}]`,
                  'Standalone CR line ending is not permitted; use LF or CRLF.',
                  { recordNumber, startLine: recordStartLine, endLine: line, column: col },
                ),
              ],
              policyIndicators,
            });
          }
          if (next === 0x0a /* \n */) {
            fields.push({ columnIndex: fieldIndex, value: fieldValue, wasQuoted, startLine: fieldStartLine, endLine: fieldEndLine });
            i += 1;
            line += 1;
            col = 1;
            recordEnded = true;
            continue;
          }
          return deepFreeze({
            ok: false,
            hasUtf8Bom,
            records: [],
            dataRowCount: 0,
            errors: [
              makeError(
                PartyCsvErrorCode.SyntaxIllegalQuote,
                'CSV_SYNTAX',
                'ERROR',
                `record[${recordNumber}].field[${fieldIndex}]`,
                'Unexpected character immediately following closing quote.',
                { recordNumber, startLine: fieldStartLine, endLine: line, column: col },
              ),
            ],
            policyIndicators,
          });
        }

        // EOF right after closing quote
        fields.push({ columnIndex: fieldIndex, value: fieldValue, wasQuoted, startLine: fieldStartLine, endLine: fieldEndLine });
        recordEnded = true;
      } else {
        // Unquoted field
        const segStart = i;
        while (i < len) {
          const ch = input.charCodeAt(i);
          if (ch === 0x2c /* , */ || ch === 0x0a /* \n */ || ch === 0x0d /* \r */) {
            break;
          }
          if (ch === 0x22 /* " */) {
            return deepFreeze({
              ok: false,
              hasUtf8Bom,
              records: [],
              dataRowCount: 0,
              errors: [
                makeError(
                  PartyCsvErrorCode.SyntaxIllegalQuote,
                  'CSV_SYNTAX',
                  'ERROR',
                  `record[${recordNumber}].field[${fieldIndex}]`,
                  'Illegal quote character inside an unquoted field.',
                  { recordNumber, startLine: fieldStartLine, endLine: line, column: col },
                ),
              ],
              policyIndicators,
            });
          }
          if (i - segStart + 1 > maxFieldChars) {
            return deepFreeze({
              ok: false,
              hasUtf8Bom,
              records: [],
              dataRowCount: 0,
              errors: [
                makeError(
                  PartyCsvErrorCode.InputFieldLimitExceeded,
                  'INPUT',
                  'CRITICAL',
                  `record[${recordNumber}].field[${fieldIndex}]`,
                  `CSV field exceeds technical character limit (${maxFieldChars}).`,
                  { recordNumber, startLine: fieldStartLine, endLine: line, column: fieldIndex + 1 },
                ),
              ],
              policyIndicators,
            });
          }
          i += 1;
          col += 1;
        }

        fieldValue = input.slice(segStart, i);
        fields.push({ columnIndex: fieldIndex, value: fieldValue, wasQuoted: false, startLine: fieldStartLine, endLine: line });

        if (i < len) {
          const sep = input.charCodeAt(i);
          if (sep === 0x2c /* , */) {
            i += 1;
            col += 1;
            if (i === len) {
              // Trailing comma before EOF produces an explicit empty field
              if (fields.length >= maxColumns) {
                return deepFreeze({
                  ok: false,
                  hasUtf8Bom,
                  records: [],
                  dataRowCount: 0,
                  errors: [
                    makeError(
                      PartyCsvErrorCode.InputColumnLimitExceeded,
                      'INPUT',
                      'CRITICAL',
                      'csvInput',
                      `CSV record exceeds technical column limit (${maxColumns}).`,
                      { recordNumber, startLine: recordStartLine, endLine: line, column: fields.length + 1 },
                    ),
                  ],
                  policyIndicators,
                });
              }
              fields.push({ columnIndex: fields.length, value: '', wasQuoted: false, startLine: line, endLine: line });
              recordEnded = true;
            }
          } else if (sep === 0x0d /* \r */) {
            if (i + 1 < len && input.charCodeAt(i + 1) === 0x0a /* \n */) {
              i += 2;
              line += 1;
              col = 1;
              recordEnded = true;
            } else {
              return deepFreeze({
                ok: false,
                hasUtf8Bom,
                records: [],
                dataRowCount: 0,
                errors: [
                  makeError(
                    PartyCsvErrorCode.SyntaxIllegalLineEnding,
                    'CSV_SYNTAX',
                    'ERROR',
                    `record[${recordNumber}]`,
                    'Standalone CR line ending is not permitted; use LF or CRLF.',
                    { recordNumber, startLine: recordStartLine, endLine: line, column: col },
                  ),
                ],
                policyIndicators,
              });
            }
          } else if (sep === 0x0a /* \n */) {
            i += 1;
            line += 1;
            col = 1;
            recordEnded = true;
          }
        } else {
          recordEnded = true;
        }
      }
    }

    const lastField = fields[fields.length - 1];
    records.push({
      recordNumber,
      startLine: recordStartLine,
      endLine: lastField ? lastField.endLine : recordStartLine,
      fields,
    });
  }

  return deepFreeze({
    ok: true,
    hasUtf8Bom,
    records,
    dataRowCount: Math.max(0, records.length - 1),
    errors: [],
    policyIndicators,
  });
}

// ---------------------------------------------------------------------------
// Stage 2: Header Validation
// ---------------------------------------------------------------------------

/**
 * Validates parsed CSV headers without inventing normalization, required
 * columns, or unexpected-column policies not established in P5.16.
 */
export function validateCsvHeaders(
  headerRecord: ParsedCsvRecord,
  policy?: CsvHeaderPolicy,
): CsvHeaderValidationResult {
  const errors: PartyCsvError[] = [];
  const policyIndicators: PartyCsvPolicyIndicator[] = [];

  if (!isPlainObject(headerRecord) || !Array.isArray(headerRecord.fields)) {
    return deepFreeze({
      ok: false,
      rawHeaders: [],
      normalizedHeaders: [],
      errors: [
        makeError(
          PartyCsvErrorCode.HeaderEmpty,
          'HEADER',
          'CRITICAL',
          'headerRecord',
          'Header record must be a plain object with a fields array.',
          null,
        ),
      ],
      policyIndicators: dedupePolicies(policyIndicators),
    });
  }

  if (policy !== undefined && (!isPlainObject(policy) || hasOwnAccessor(policy))) {
    return deepFreeze({
      ok: false,
      rawHeaders: [],
      normalizedHeaders: [],
      errors: [
        makeError(
          PartyCsvErrorCode.InputInvalidOptions,
          'HEADER',
          'CRITICAL',
          'headerPolicy',
          'headerPolicy must be a plain data object without accessor properties.',
          null,
        ),
      ],
      policyIndicators: dedupePolicies(policyIndicators),
    });
  }

  const normalizer = policy?.normalizer ?? ((h: string) => h);
  if (policy === undefined) {
    policyIndicators.push(POLICY_HEADER_UNSPECIFIED);
    policyIndicators.push(POLICY_HEADER_NORM_UNSPECIFIED);
  } else if (policy.normalizer === undefined) {
    policyIndicators.push(POLICY_HEADER_NORM_UNSPECIFIED);
  }

  const rawHeaders: string[] = [];
  const normalizedHeaders: string[] = [];
  const seenPositions = new Map<string, number[]>();

  for (let idx = 0; idx < headerRecord.fields.length; idx += 1) {
    const field = headerRecord.fields[idx];
    const raw = field.value;
    let normalized: string;
    try {
      const candidate = normalizer(raw);
      if (typeof candidate !== 'string') {
        throw new TypeError('Normalizer did not return a string.');
      }
      normalized = candidate;
    } catch {
      errors.push(
        makeError(
          PartyCsvErrorCode.InputInvalidOptions,
          'HEADER',
          'CRITICAL',
          `header[${idx}]`,
          `Header normalizer failed or returned a non-string for column ${idx + 1}.`,
          {
            recordNumber: headerRecord.recordNumber,
            startLine: field.startLine,
            endLine: field.endLine,
            column: idx + 1,
          },
        ),
      );
      normalized = '';
    }
    rawHeaders.push(raw);
    normalizedHeaders.push(normalized);

    const loc: PartyCsvSourceLocation = {
      recordNumber: headerRecord.recordNumber,
      startLine: field.startLine,
      endLine: field.endLine,
      column: idx + 1,
    };

    if (normalized.trim().length === 0) {
      errors.push(
        makeError(
          PartyCsvErrorCode.HeaderEmpty,
          'HEADER',
          'ERROR',
          `header[${idx}]`,
          `Header at column ${idx + 1} is empty after normalization.`,
          loc,
        ),
      );
      continue;
    }

    if (FORBIDDEN_HEADER_KEYS.has(normalized) || FORBIDDEN_HEADER_KEYS.has(raw)) {
      errors.push(
        makeError(
          PartyCsvErrorCode.HeaderForbiddenKey,
          'HEADER',
          'CRITICAL',
          normalized,
          `Header "${raw}" is forbidden for prototype safety.`,
          loc,
        ),
      );
    }

    const existing = seenPositions.get(normalized);
    if (existing) {
      existing.push(idx + 1);
    } else {
      seenPositions.set(normalized, [idx + 1]);
    }
  }

  // Report all duplicate headers deterministically
  for (const [headerName, positions] of seenPositions.entries()) {
    if (positions.length > 1) {
      errors.push(
        makeError(
          PartyCsvErrorCode.HeaderDuplicate,
          'HEADER',
          'ERROR',
          headerName,
          `Duplicate header "${headerName}" detected at columns ${positions.join(', ')}.`,
          {
            recordNumber: headerRecord.recordNumber,
            startLine: headerRecord.startLine,
            endLine: headerRecord.endLine,
            column: positions[1],
          },
        ),
      );
    }
  }

  // Required headers check (only when explicitly provided by caller policy)
  if (policy?.requiredHeaders !== undefined) {
    const reqArr = readOwnDataArrayElements(
      policy.requiredHeaders,
      CSV_TECHNICAL_MAX_COLUMNS,
    );
    if (!reqArr.ok) {
      return deepFreeze({
        ok: false,
        rawHeaders,
        normalizedHeaders,
        errors: [
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'HEADER',
            'CRITICAL',
            'headerPolicy.requiredHeaders',
            'headerPolicy.requiredHeaders must be a plain array without accessor elements.',
            null,
          ),
        ],
        policyIndicators: dedupePolicies(policyIndicators),
      });
    }
    for (let i = 0; i < reqArr.values.length; i += 1) {
      const reqHeader = reqArr.values[i];
      if (typeof reqHeader !== 'string' || reqHeader.trim().length === 0) {
        errors.push(
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'HEADER',
            'CRITICAL',
            `headerPolicy.requiredHeaders[${i}]`,
            'headerPolicy.requiredHeaders entries must be non-empty strings.',
            null,
          ),
        );
        continue;
      }
      if (!seenPositions.has(reqHeader)) {
        errors.push(
          makeError(
            PartyCsvErrorCode.HeaderMissingRequired,
            'HEADER',
            'ERROR',
            reqHeader,
            `Missing required header "${reqHeader}".`,
            {
              recordNumber: headerRecord.recordNumber,
              startLine: headerRecord.startLine,
              endLine: headerRecord.endLine,
            },
          ),
        );
      }
    }
  }

  // Unexpected headers check (only when allowedHeaders explicitly provided)
  if (policy?.allowedHeaders !== undefined) {
    const allowedArr = readOwnDataArrayElements(
      policy.allowedHeaders,
      CSV_TECHNICAL_MAX_COLUMNS,
    );
    if (!allowedArr.ok) {
      return deepFreeze({
        ok: false,
        rawHeaders,
        normalizedHeaders,
        errors: [
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'HEADER',
            'CRITICAL',
            'headerPolicy.allowedHeaders',
            'headerPolicy.allowedHeaders must be a plain array without accessor elements.',
            null,
          ),
        ],
        policyIndicators: dedupePolicies(policyIndicators),
      });
    }
    const allowedSet = new Set<string>();
    for (let i = 0; i < allowedArr.values.length; i += 1) {
      const entry = allowedArr.values[i];
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        errors.push(
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'HEADER',
            'CRITICAL',
            `headerPolicy.allowedHeaders[${i}]`,
            'headerPolicy.allowedHeaders entries must be non-empty strings.',
            null,
          ),
        );
        continue;
      }
      allowedSet.add(entry);
    }
    const unexpectedMode = policy.unexpectedHeaderPolicy ?? 'reject';
    for (let idx = 0; idx < normalizedHeaders.length; idx += 1) {
      const h = normalizedHeaders[idx];
      if (h.trim().length === 0) continue;
      if (!allowedSet.has(h)) {
        const loc: PartyCsvSourceLocation = {
          recordNumber: headerRecord.recordNumber,
          startLine: headerRecord.fields[idx].startLine,
          endLine: headerRecord.fields[idx].endLine,
          column: idx + 1,
        };
        if (unexpectedMode === 'reject') {
          errors.push(
            makeError(
              PartyCsvErrorCode.HeaderUnexpected,
              'HEADER',
              'ERROR',
              h,
              `Unexpected header "${h}" is not permitted by the supplied headerPolicy.`,
              loc,
            ),
          );
        } else {
          errors.push(
            makeError(
              PartyCsvErrorCode.HeaderUnexpected,
              'HEADER',
              'WARNING',
              h,
              `Unexpected header "${h}" preserved in payload per headerPolicy.`,
              loc,
            ),
          );
        }
      }
    }
  }

  const hasBlockingError = errors.some(
    (e) => e.severity === 'ERROR' || e.severity === 'CRITICAL',
  );

  return deepFreeze({
    ok: !hasBlockingError,
    rawHeaders,
    normalizedHeaders,
    errors,
    policyIndicators: dedupePolicies(policyIndicators),
  });
}

// ---------------------------------------------------------------------------
// Stage 3–6: Row Extraction, Mapping Resolution, P5.16 Validation & Preview
// ---------------------------------------------------------------------------

interface ExtractedRow {
  readonly rowIndex: number;
  readonly record: ParsedCsvRecord;
  readonly sourceLocation: PartyCsvSourceLocation;
  readonly rawFields: readonly string[];
  readonly rawValues: Record<string, string>;
  readonly normalizedValues: PartyCsvNormalizedRowValues | null;
  readonly structuralError: PartyCsvError | null;
  readonly preCanonicalIssues: PartyCsvError[];
  readonly canonicalRow: PartyImportRowInput | null;
  readonly canonicalChecksum: string | null;
}

function parseStrictNonNegInt(
  raw: string | undefined,
  fieldName: string,
  location: PartyCsvSourceLocation,
  issues: PartyCsvError[],
  requiredIfColumnPresent: boolean,
): number | null {
  if (raw === undefined) {
    return null;
  }
  if (raw === '') {
    if (requiredIfColumnPresent) {
      issues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          fieldName,
          `Field "${fieldName}" cannot be empty when the column is provided.`,
          location,
        ),
      );
    }
    return null;
  }
  if (!STRICT_NON_NEGATIVE_INT_PATTERN.test(raw)) {
    issues.push(
      makeError(
        PartyCsvErrorCode.FieldInvalidInteger,
        'CANONICAL_VALIDATION',
        'ERROR',
        fieldName,
        `Field "${fieldName}" must be a non-negative integer string (invalid value suppressed).`,
        location,
      ),
    );
    return null;
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) {
    issues.push(
      makeError(
        PartyCsvErrorCode.FieldInvalidInteger,
        'CANONICAL_VALIDATION',
        'ERROR',
        fieldName,
        `Field "${fieldName}" exceeds safe integer bounds.`,
        location,
      ),
    );
    return null;
  }
  return num;
}

function resolveExternalMappingForRow(
  row: ExtractedRow,
  requestSourceSystem: string,
  hasRegistry: boolean,
  validMappings: readonly ExternalMappingRecord[],
): {
  readonly resolution: PartyCsvMappingResolution;
  readonly issues: readonly PartyCsvError[];
  readonly policies: readonly PartyCsvPolicyIndicator[];
} {
  const nv = row.normalizedValues;
  if (nv === null) {
    return {
      resolution: {
        status: 'NOT_APPLICABLE',
        referenceKey: null,
        matchedMappingIds: [],
        matchedPartyIds: [],
        reason: null,
      },
      issues: [],
      policies: [],
    };
  }

  const hasStructuredRef = nv.rawExternalCode !== null;
  const hasCompositeRef = nv.existingExternalRefKey !== null;

  if (!hasStructuredRef && !hasCompositeRef) {
    return {
      resolution: {
        status: 'NOT_APPLICABLE',
        referenceKey: null,
        matchedMappingIds: [],
        matchedPartyIds: [],
        reason: null,
      },
      issues: [],
      policies: [],
    };
  }

  const effectiveSourceSystem = nv.sourceSystem ?? requestSourceSystem;
  const rawReferenceKey = hasStructuredRef
    ? `${effectiveSourceSystem}:${nv.identifierType ?? '*'}:${nv.rawExternalCode}`
    : nv.existingExternalRefKey;
  const referenceKey = redactExternalReferenceKey(rawReferenceKey);

  if (!hasRegistry) {
    // Without a mapping registry, only treat rows lacking a canonical partyId as unresolved
    if (nv.existingPartyId === null) {
      return {
        resolution: {
          status: 'UNRESOLVED',
          referenceKey,
          matchedMappingIds: [],
          matchedPartyIds: [],
          reason: 'EXTERNAL_MAPPING_REGISTRY_NOT_PROVIDED',
        },
        issues: [
          makeError(
            PartyCsvErrorCode.MappingUnresolved,
            'MAPPING_RESOLUTION',
            'ERROR',
            hasStructuredRef ? 'rawExternalCode' : 'existingExternalRefKey',
            'External reference cannot be resolved because no validated ExternalMappingRecord registry was provided.',
            row.sourceLocation,
          ),
        ],
        policies: [POLICY_MAPPING_AUTHORITY_UNAVAILABLE],
      };
    }
    return {
      resolution: {
        status: 'NOT_APPLICABLE',
        referenceKey,
        matchedMappingIds: [],
        matchedPartyIds: [],
        reason: 'NO_REGISTRY_PROVIDED_EXPLICIT_PARTY_ID_PRESENT',
      },
      issues: [],
      policies: [POLICY_MAPPING_AUTHORITY_UNAVAILABLE],
    };
  }

  // Deterministic tenant-scoped lookup against P5.16-validated mappings
  const matches: ExternalMappingRecord[] = [];
  for (let i = 0; i < validMappings.length; i += 1) {
    const m = validMappings[i];
    if (hasStructuredRef) {
      const codeMatches =
        m.rawExternalCode === nv.rawExternalCode ||
        (m.normalizedExternalCode !== null &&
          m.normalizedExternalCode === nv.rawExternalCode);
      if (!codeMatches) continue;
      if (nv.sourceSystem !== null && m.sourceSystem !== nv.sourceSystem) continue;
      if (nv.identifierType !== null && m.identifierType !== nv.identifierType) continue;
      matches.push(m);
    } else if (hasCompositeRef) {
      const composite = `${m.sourceSystem}:${m.rawExternalCode}`;
      if (
        composite === nv.existingExternalRefKey ||
        m.rawExternalCode === nv.existingExternalRefKey
      ) {
        matches.push(m);
      }
    }
  }

  if (matches.length === 0) {
    return {
      resolution: {
        status: 'UNRESOLVED',
        referenceKey,
        matchedMappingIds: [],
        matchedPartyIds: [],
        reason: 'NO_MATCHING_EXTERNAL_MAPPING',
      },
      issues: [
        makeError(
          PartyCsvErrorCode.MappingUnresolved,
          'MAPPING_RESOLUTION',
          'ERROR',
          hasStructuredRef ? 'rawExternalCode' : 'existingExternalRefKey',
          'No valid tenant-scoped external mapping found for the supplied external reference.',
          row.sourceLocation,
        ),
      ],
      policies: [],
    };
  }

  const matchedMappingIds = matches.map((m) => m.mappingId);
  const matchedPartyIdSet = new Set<string>(matches.map((m) => m.partyId));
  const matchedPartyIds = Array.from(matchedPartyIdSet).sort();

  if (matches.length > 1) {
    return {
      resolution: {
        status: 'AMBIGUOUS',
        referenceKey,
        matchedMappingIds,
        matchedPartyIds,
        reason:
          matchedPartyIds.length > 1
            ? 'MULTIPLE_MAPPINGS_DIFFERENT_PARTIES'
            : 'MULTIPLE_MATCHING_MAPPINGS',
      },
      issues: [
        makeError(
          PartyCsvErrorCode.MappingAmbiguous,
          'MAPPING_RESOLUTION',
          'ERROR',
          hasStructuredRef ? 'rawExternalCode' : 'existingExternalRefKey',
          `External reference matched ${matches.length} mapping records; ambiguous mappings are never auto-resolved.`,
          row.sourceLocation,
        ),
      ],
      policies: [POLICY_DUP_PRECEDENCE],
    };
  }

  const single = matches[0];

  if (single.verificationState === 'CONFLICTED') {
    return {
      resolution: {
        status: 'AMBIGUOUS',
        referenceKey,
        matchedMappingIds,
        matchedPartyIds,
        reason: 'MAPPING_VERIFICATION_STATE_CONFLICTED',
      },
      issues: [
        makeError(
          PartyCsvErrorCode.MappingConflicted,
          'MAPPING_RESOLUTION',
          'ERROR',
          hasStructuredRef ? 'rawExternalCode' : 'existingExternalRefKey',
          `External mapping "${single.mappingId}" has verification state CONFLICTED and cannot be used as a valid identity.`,
          row.sourceLocation,
        ),
      ],
      policies: [],
    };
  }

  if (
    single.verificationState === 'REJECTED' ||
    single.verificationState === 'EXPIRED'
  ) {
    return {
      resolution: {
        status: 'UNRESOLVED',
        referenceKey,
        matchedMappingIds,
        matchedPartyIds,
        reason: `MAPPING_VERIFICATION_STATE_${single.verificationState}`,
      },
      issues: [
        makeError(
          PartyCsvErrorCode.MappingNotUsable,
          'MAPPING_RESOLUTION',
          'ERROR',
          hasStructuredRef ? 'rawExternalCode' : 'existingExternalRefKey',
          `External mapping "${single.mappingId}" is ${single.verificationState} and cannot be treated as a valid identity.`,
          row.sourceLocation,
        ),
      ],
      policies: [],
    };
  }

  if (nv.existingPartyId !== null && single.partyId !== nv.existingPartyId) {
    return {
      resolution: {
        status: 'AMBIGUOUS',
        referenceKey,
        matchedMappingIds,
        matchedPartyIds,
        reason: 'MAPPING_PARTY_ID_CONFLICT',
      },
      issues: [
        makeError(
          PartyCsvErrorCode.MappingPartyConflict,
          'MAPPING_RESOLUTION',
          'ERROR',
          'existingPartyId',
          `Row existingPartyId conflicts with matched external mapping "${single.mappingId}"; canonical identifiers are never reassigned automatically.`,
          row.sourceLocation,
        ),
      ],
      policies: [POLICY_DUP_PRECEDENCE],
    };
  }

  return {
    resolution: {
      status: 'RESOLVED_UNVERIFIED_MAPPING',
      referenceKey,
      matchedMappingIds,
      matchedPartyIds,
      reason: null,
    },
    issues: [],
    policies: [],
  };
}

function failPreview(
  status: PartyCsvPreviewStatus,
  request: Partial<PartyCsvPreviewRequest>,
  errors: readonly PartyCsvError[],
  unresolvedPolicies: readonly PartyCsvPolicyIndicator[],
  options: {
    readonly hasUtf8Bom?: boolean;
    readonly rawHeaders?: readonly string[];
    readonly normalizedHeaders?: readonly string[];
    readonly sourceRecordCount?: number;
  } = {},
): PartyCsvImportPreviewResult {
  return deepFreeze({
    contractVersion: PARTY_CSV_IMPORT_PREVIEW_VERSION,
    p516ContractVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
    status,
    batchId: request.batchId ?? null,
    tenantId: request.tenantId ?? null,
    hasUtf8Bom: options.hasUtf8Bom ?? false,
    rawHeaders: options.rawHeaders ?? [],
    normalizedHeaders: options.normalizedHeaders ?? [],
    counts: zeroCounts(options.sourceRecordCount ?? 0),
    rows: [],
    canonicalBatchAssessment: null,
    errors,
    unresolvedPolicies: dedupePolicies([...unresolvedPolicies, POLICY_P5_OD_05]),
    nonClaims: PARTY_CSV_IMPORT_PREVIEW_NON_CLAIMS,
  });
}

/**
 * Executes the complete pure, deterministic, non-persistent P5.17 preview pipeline
 * over untrusted CSV input using P5.16 canonical validators and non-claims.
 */
export function previewPartyCsvImport(
  request: PartyCsvPreviewRequest,
): PartyCsvImportPreviewResult {
  const globalErrors: PartyCsvError[] = [];
  const globalPolicies: PartyCsvPolicyIndicator[] = [POLICY_P5_OD_05];

  if (!isPlainObject(request) || hasOwnAccessor(request)) {
    return failPreview(
      'FAILED_INPUT',
      {},
      [
        makeError(
          PartyCsvErrorCode.InputInvalidOptions,
          'INPUT',
          'CRITICAL',
          'request',
          'Preview request must be a plain data object without accessor properties.',
          null,
        ),
      ],
      globalPolicies,
    );
  }

  // Fail-closed auth & tenant pre-check matching P5.16 authority semantics
  const requiredPermission =
    request.requiredPermission ?? PARTY_PROVISIONAL_PERMISSIONS.WRITE;
  if (
    !isPlainObject(request.tenantContext) ||
    hasOwnAccessor(request.tenantContext) ||
    typeof request.tenantContext.tenantId !== 'string' ||
    request.tenantContext.tenantId.length === 0 ||
    request.tenantContext.source !== 'auth_token'
  ) {
    return failPreview(
      'FAILED_INPUT',
      request,
      [
        makeError(
          PartyCsvErrorCode.InputAuthOrTenantRejected,
          'INPUT',
          'CRITICAL',
          'tenantContext',
          'Valid verified TenantContext with source "auth_token" is required (fail-closed).',
          null,
        ),
      ],
      globalPolicies,
    );
  }
  if (
    !isPlainObject(request.actor) ||
    hasOwnAccessor(request.actor) ||
    typeof request.actor.actorId !== 'string' ||
    request.actor.actorId.length === 0 ||
    request.actor.actorKind === ActorKind.AiAgent ||
    request.actor.tenantId !== request.tenantContext.tenantId ||
    !Array.isArray(request.actor.permissions) ||
    !request.actor.permissions.includes(requiredPermission)
  ) {
    return failPreview(
      'FAILED_INPUT',
      request,
      [
        makeError(
          PartyCsvErrorCode.InputAuthOrTenantRejected,
          'INPUT',
          'CRITICAL',
          'actor',
          'Actor failed tenant, NO_AI, or provisional permission checks.',
          null,
        ),
      ],
      globalPolicies,
    );
  }

  // Stage 1: Structural CSV parsing
  const parsed = parseCsv(request.csvInput, request.parseOptions);
  globalPolicies.push(...parsed.policyIndicators);
  if (!parsed.ok) {
    const isSyntaxFailure = parsed.errors.some((e) => e.category === 'CSV_SYNTAX');
    return failPreview(
      isSyntaxFailure ? 'FAILED_SYNTAX' : 'FAILED_INPUT',
      request,
      parsed.errors,
      globalPolicies,
      { hasUtf8Bom: parsed.hasUtf8Bom },
    );
  }

  // Stage 2: Header validation
  const headerRecord = parsed.records[0];
  const headerResult = validateCsvHeaders(headerRecord, request.headerPolicy);
  globalPolicies.push(...headerResult.policyIndicators);
  globalErrors.push(...headerResult.errors);

  if (!headerResult.ok) {
    return failPreview(
      'FAILED_HEADER',
      request,
      globalErrors,
      globalPolicies,
      {
        hasUtf8Bom: parsed.hasUtf8Bom,
        rawHeaders: headerResult.rawHeaders,
        normalizedHeaders: headerResult.normalizedHeaders,
      },
    );
  }

  // Validate columnMapping and headerPolicy array inputs BEFORE empty-CSV short-circuit
  const colMapRes = resolveSafeColumnMapping(request.columnMapping);
  if (!colMapRes.ok) {
    return failPreview(
      'FAILED_INPUT',
      request,
      [
        makeError(
          PartyCsvErrorCode.InputInvalidOptions,
          'INPUT',
          'CRITICAL',
          colMapRes.field,
          colMapRes.message,
          null,
        ),
      ],
      globalPolicies,
      {
        hasUtf8Bom: parsed.hasUtf8Bom,
        rawHeaders: headerResult.rawHeaders,
        normalizedHeaders: headerResult.normalizedHeaders,
      },
    );
  }
  const colMap = colMapRes.mapping;

  const requiredValueSet = new Set<string>();
  if (request.headerPolicy?.requiredValueHeaders !== undefined) {
    const reqValArr = readOwnDataArrayElements(
      request.headerPolicy.requiredValueHeaders,
      CSV_TECHNICAL_MAX_COLUMNS,
    );
    if (!reqValArr.ok) {
      return failPreview(
        'FAILED_INPUT',
        request,
        [
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'INPUT',
            'CRITICAL',
            'headerPolicy.requiredValueHeaders',
            'headerPolicy.requiredValueHeaders must be a plain array without accessor elements.',
            null,
          ),
        ],
        globalPolicies,
        {
          hasUtf8Bom: parsed.hasUtf8Bom,
          rawHeaders: headerResult.rawHeaders,
          normalizedHeaders: headerResult.normalizedHeaders,
        },
      );
    }
    for (let i = 0; i < reqValArr.values.length; i += 1) {
      const entry = reqValArr.values[i];
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        return failPreview(
          'FAILED_INPUT',
          request,
          [
            makeError(
              PartyCsvErrorCode.InputInvalidOptions,
              'INPUT',
              'CRITICAL',
              `headerPolicy.requiredValueHeaders[${i}]`,
              'headerPolicy.requiredValueHeaders entries must be non-empty strings.',
              null,
            ),
          ],
          globalPolicies,
          {
            hasUtf8Bom: parsed.hasUtf8Bom,
            rawHeaders: headerResult.rawHeaders,
            normalizedHeaders: headerResult.normalizedHeaders,
          },
        );
      }
      requiredValueSet.add(entry);
    }
  }
  if (request.headerPolicy?.requiredHeaders !== undefined) {
    const reqHdrArr = readOwnDataArrayElements(
      request.headerPolicy.requiredHeaders,
      CSV_TECHNICAL_MAX_COLUMNS,
    );
    if (!reqHdrArr.ok) {
      return failPreview(
        'FAILED_INPUT',
        request,
        [
          makeError(
            PartyCsvErrorCode.InputInvalidOptions,
            'INPUT',
            'CRITICAL',
            'headerPolicy.requiredHeaders',
            'headerPolicy.requiredHeaders must be a plain array without accessor elements.',
            null,
          ),
        ],
        globalPolicies,
        {
          hasUtf8Bom: parsed.hasUtf8Bom,
          rawHeaders: headerResult.rawHeaders,
          normalizedHeaders: headerResult.normalizedHeaders,
        },
      );
    }
    for (let i = 0; i < reqHdrArr.values.length; i += 1) {
      const entry = reqHdrArr.values[i];
      if (typeof entry === 'string' && entry.trim().length > 0) {
        requiredValueSet.add(entry);
      }
    }
  }

  // Validate caller-supplied ExternalMappingRecord registry safely (also before empty-CSV return)
  const hasRegistry = request.externalMappings !== undefined;
  const validMappings: ExternalMappingRecord[] = [];
  if (hasRegistry) {
    const mappingsArr = readOwnDataArrayElements(
      request.externalMappings,
      MAX_IMPORT_PRIOR_KEYS,
    );
    if (!mappingsArr.ok) {
      return failPreview(
        'FAILED_INPUT',
        request,
        [
          makeError(
            PartyCsvErrorCode.MappingRegistryInvalid,
            'INPUT',
            'CRITICAL',
            'externalMappings',
            !mappingsArr.ok && mappingsArr.reason === 'ACCESSOR_ELEMENT'
              ? 'externalMappings must not contain accessor elements.'
              : `externalMappings must be an array of at most ${MAX_IMPORT_PRIOR_KEYS} entries when provided.`,
            null,
          ),
        ],
        globalPolicies,
        {
          hasUtf8Bom: parsed.hasUtf8Bom,
          rawHeaders: headerResult.rawHeaders,
          normalizedHeaders: headerResult.normalizedHeaders,
        },
      );
    }
    for (let i = 0; i < mappingsArr.values.length; i += 1) {
      const mRes = validateExternalMappingRecord(
        mappingsArr.values[i] as ExternalMappingRecord,
        request.tenantContext,
        request.actor,
        requiredPermission,
      );
      if (mRes.valid && mRes.value !== null) {
        validMappings.push(mRes.value);
      } else {
        globalErrors.push(
          makeError(
            PartyCsvErrorCode.MappingRegistryInvalid,
            'MAPPING_RESOLUTION',
            'WARNING',
            `externalMappings[${i}]`,
            `External mapping entry ${i} failed P5.16 validation and was excluded from identity resolution.`,
            null,
          ),
        );
      }
    }
  }

  const dataRecords = parsed.records.slice(1);
  if (dataRecords.length === 0) {
    return deepFreeze({
      contractVersion: PARTY_CSV_IMPORT_PREVIEW_VERSION,
      p516ContractVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
      status: 'EMPTY_VALID',
      batchId: request.batchId,
      tenantId: request.tenantId,
      hasUtf8Bom: parsed.hasUtf8Bom,
      rawHeaders: headerResult.rawHeaders,
      normalizedHeaders: headerResult.normalizedHeaders,
      counts: zeroCounts(0),
      rows: [],
      canonicalBatchAssessment: null,
      errors: globalErrors,
      unresolvedPolicies: dedupePolicies(globalPolicies),
      nonClaims: PARTY_CSV_IMPORT_PREVIEW_NON_CLAIMS,
    });
  }

  const reservedColumns = new Set<string>(Object.values(colMap));
  const headerSet = new Set<string>(headerResult.normalizedHeaders);

  // Stage 3: Row extraction (strictly preserving input order and raw vs normalized values)
  const expectedWidth = headerResult.normalizedHeaders.length;
  const extractedRows: ExtractedRow[] = [];

  for (let rowIndex = 0; rowIndex < dataRecords.length; rowIndex += 1) {
    const rec = dataRecords[rowIndex];
    const sourceLocation: PartyCsvSourceLocation = {
      recordNumber: rec.recordNumber,
      startLine: rec.startLine,
      endLine: rec.endLine,
    };
    const rawFields = rec.fields.map((f) => f.value);
    const rawValues: Record<string, string> = {};
    for (let c = 0; c < Math.min(expectedWidth, rec.fields.length); c += 1) {
      defineSafeProp(rawValues, headerResult.rawHeaders[c], rec.fields[c].value);
    }

    if (rec.fields.length !== expectedWidth) {
      extractedRows.push({
        rowIndex,
        record: rec,
        sourceLocation,
        rawFields,
        rawValues,
        normalizedValues: null,
        structuralError: makeError(
          PartyCsvErrorCode.RowWidthMismatch,
          'ROW_STRUCTURE',
          'ERROR',
          `record[${rec.recordNumber}]`,
          `Row has ${rec.fields.length} field(s), expected ${expectedWidth} matching header count.`,
          sourceLocation,
        ),
        preCanonicalIssues: [],
        canonicalRow: null,
        canonicalChecksum: null,
      });
      continue;
    }

    // Build normalized lookup keyed by normalized header name
    const byNormHeader: Record<string, string> = {};
    for (let c = 0; c < expectedWidth; c += 1) {
      defineSafeProp(byNormHeader, headerResult.normalizedHeaders[c], rec.fields[c].value);
    }

    const getCol = (colName: string): string | undefined =>
      headerSet.has(colName) ? byNormHeader[colName] : undefined;

    const preCanonicalIssues: PartyCsvError[] = [];

    // Enforce explicit required value checks without inventing policy
    for (const reqCol of requiredValueSet) {
      const val = getCol(reqCol);
      if (val !== undefined && val === '') {
        preCanonicalIssues.push(
          makeError(
            PartyCsvErrorCode.FieldRequiredEmpty,
            'CANONICAL_VALIDATION',
            'ERROR',
            reqCol,
            `Required column "${reqCol}" has an empty value.`,
            sourceLocation,
          ),
        );
      }
    }

    const payload: Record<string, string> = {};
    for (let c = 0; c < expectedWidth; c += 1) {
      const normName = headerResult.normalizedHeaders[c];
      if (!reservedColumns.has(normName)) {
        defineSafeProp(payload, normName, rec.fields[c].value);
      }
    }

    const rowIdRaw = getCol(colMap.rowId);
    const tenantIdRaw = getCol(colMap.tenantId);
    const entityKindRaw = getCol(colMap.entityKind);
    const idempotencyKeyRaw = getCol(colMap.idempotencyKey);
    const payloadChecksumRaw = getCol(colMap.payloadChecksum);
    const existingPartyIdRaw = getCol(colMap.existingPartyId);
    const existingExternalRefKeyRaw = getCol(colMap.existingExternalRefKey);
    const existingDuplicateCandidateIdRaw = getCol(colMap.existingDuplicateCandidateId);
    const contactIdRaw = getCol(colMap.contactId);
    const contactAssociationIdRaw = getCol(colMap.contactAssociationId);
    const outletIdRaw = getCol(colMap.outletId);
    const sourceSystemRaw = getCol(colMap.sourceSystem);
    const identifierTypeRaw = getCol(colMap.identifierType);
    const rawExternalCodeRaw = getCol(colMap.rawExternalCode);

    // Build payload snapshot for canonical SHA-256 (includes structured external code if no extra payload cols)
    const canonicalPayload: Record<string, unknown> = {};
    const payloadKeys = Object.getOwnPropertyNames(payload);
    for (let p = 0; p < payloadKeys.length; p += 1) {
      defineSafeProp(canonicalPayload, payloadKeys[p], payload[payloadKeys[p]]);
    }
    if (rawExternalCodeRaw !== undefined) {
      defineSafeProp(canonicalPayload, 'rawExternalCode', rawExternalCodeRaw);
    }
    if (sourceSystemRaw !== undefined) {
      defineSafeProp(canonicalPayload, 'sourceSystem', sourceSystemRaw);
    }
    if (identifierTypeRaw !== undefined) {
      defineSafeProp(canonicalPayload, 'identifierType', identifierTypeRaw);
    }
    if (existingExternalRefKeyRaw !== undefined) {
      defineSafeProp(canonicalPayload, 'existingExternalRefKey', existingExternalRefKeyRaw);
    }

    const baseVersionParsed = parseStrictNonNegInt(
      getCol(colMap.baseVersion),
      colMap.baseVersion,
      sourceLocation,
      preCanonicalIssues,
      headerSet.has(colMap.baseVersion),
    );
    const currentAuthVersionParsed = parseStrictNonNegInt(
      getCol(colMap.currentAuthoritativeVersion),
      colMap.currentAuthoritativeVersion,
      sourceLocation,
      preCanonicalIssues,
      false,
    );

    if (
      !headerSet.has(colMap.baseVersion) &&
      currentAuthVersionParsed !== null
    ) {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          colMap.baseVersion,
          `Field "${colMap.baseVersion}" is required when "${colMap.currentAuthoritativeVersion}" is provided.`,
          sourceLocation,
        ),
      );
    }

    // Check explicit empty required canonical fields only when the column exists
    if (rowIdRaw === '') {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          colMap.rowId,
          `Column "${colMap.rowId}" cannot be empty.`,
          sourceLocation,
        ),
      );
    }
    if (idempotencyKeyRaw === '') {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          colMap.idempotencyKey,
          `Column "${colMap.idempotencyKey}" cannot be empty.`,
          sourceLocation,
        ),
      );
    }
    if (tenantIdRaw === '') {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          colMap.tenantId,
          `Column "${colMap.tenantId}" cannot be empty.`,
          sourceLocation,
        ),
      );
    }
    if (entityKindRaw === '') {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.FieldRequiredEmpty,
          'CANONICAL_VALIDATION',
          'ERROR',
          colMap.entityKind,
          `Column "${colMap.entityKind}" cannot be empty.`,
          sourceLocation,
        ),
      );
    }

    const effectiveEntityKind =
      entityKindRaw !== undefined
        ? entityKindRaw
        : request.defaultEntityKind ?? '';

    const normalizedValues: PartyCsvNormalizedRowValues = {
      rowId: emptyToNull(rowIdRaw),
      tenantId: emptyToNull(tenantIdRaw),
      entityKind: emptyToNull(effectiveEntityKind),
      idempotencyKey: emptyToNull(idempotencyKeyRaw),
      payloadChecksum: emptyToNull(payloadChecksumRaw),
      baseVersion: baseVersionParsed,
      currentAuthoritativeVersion: currentAuthVersionParsed,
      existingPartyId: emptyToNull(existingPartyIdRaw),
      existingExternalRefKey: emptyToNull(existingExternalRefKeyRaw),
      existingDuplicateCandidateId: emptyToNull(existingDuplicateCandidateIdRaw),
      contactId: emptyToNull(contactIdRaw),
      contactAssociationId: emptyToNull(contactAssociationIdRaw),
      outletId: emptyToNull(outletIdRaw),
      sourceSystem: emptyToNull(sourceSystemRaw),
      identifierType: emptyToNull(identifierTypeRaw),
      rawExternalCode: emptyToNull(rawExternalCodeRaw),
      payload,
    };

    const computedHashRes = computeCanonicalPayloadSha256Hex(canonicalPayload);
    const computedChecksum = computedHashRes.ok ? computedHashRes.hash : null;
    if (!computedHashRes.ok) {
      preCanonicalIssues.push(
        makeError(
          PartyCsvErrorCode.CanonicalValidationFailed,
          'CANONICAL_VALIDATION',
          'ERROR',
          'payload',
          `Canonical payload hashing failed: ${computedHashRes.reason}`,
          sourceLocation,
        ),
      );
    }

    const canonicalRowId = asPartyImportRowId(
      rowIdRaw !== undefined && rowIdRaw !== ''
        ? rowIdRaw
        : `${request.batchId}-row-${rowIndex + 1}`,
    );
    const canonicalIdempotencyKey =
      idempotencyKeyRaw !== undefined && idempotencyKeyRaw !== ''
        ? idempotencyKeyRaw
        : `${request.idempotencyKey}-row-${rowIndex + 1}`;
    const canonicalTenantId = (
      tenantIdRaw !== undefined && tenantIdRaw !== ''
        ? tenantIdRaw
        : request.tenantId
    ) as TenantId;
    const canonicalChecksum =
      payloadChecksumRaw !== undefined && payloadChecksumRaw !== ''
        ? payloadChecksumRaw
        : computedChecksum ?? 'invalid';

    const canonicalRow: PartyImportRowInput = {
      rowId: canonicalRowId,
      rowIndex,
      tenantId: canonicalTenantId,
      entityKind: effectiveEntityKind as PartyImportEntityKind,
      idempotencyKey: canonicalIdempotencyKey,
      payloadChecksum: canonicalChecksum,
      // EXT-CSV-03: Omitted baseVersion header defaults to 0 (present empty/invalid cells fail preCanonicalIssues).
      baseVersion: baseVersionParsed ?? 0,
      currentAuthoritativeVersion: currentAuthVersionParsed,
      existingPartyId: (emptyToNull(existingPartyIdRaw) as PartyId | null),
      existingExternalRefKey: emptyToNull(existingExternalRefKeyRaw),
      existingDuplicateCandidateId: (emptyToNull(
        existingDuplicateCandidateIdRaw,
      ) as DuplicateCandidateId | null),
      contactId: (emptyToNull(contactIdRaw) as ContactId | null),
      contactAssociationId: (emptyToNull(
        contactAssociationIdRaw,
      ) as PartyContactAssociationId | null),
      outletId: (emptyToNull(outletIdRaw) as OutletId | null),
      payload: canonicalPayload,
    };

    extractedRows.push({
      rowIndex,
      record: rec,
      sourceLocation,
      rawFields,
      rawValues,
      normalizedValues,
      structuralError: null,
      preCanonicalIssues,
      canonicalRow,
      canonicalChecksum: computedChecksum,
    });
  }

  // Stage 4: Canonical P5.16 batch evaluation over all structurally valid rows
  const canonicalRows: PartyImportRowInput[] = [];
  for (let i = 0; i < extractedRows.length; i += 1) {
    const r = extractedRows[i];
    if (r.structuralError === null && r.canonicalRow !== null) {
      canonicalRows.push(r.canonicalRow);
    }
  }

  let canonicalBatchAssessment: PartyImportBatchAssessment | null = null;
  const assessmentByRowIndex = new Map<number, PartyImportRowAssessment>();

  if (canonicalRows.length > 0) {
    const batchFingerprint = {
      batchId: request.batchId,
      tenantId: request.tenantId,
      sourceSystem: request.sourceSystem,
      idempotencyKey: request.idempotencyKey,
      rowChecksums: canonicalRows.map((r) => ({
        rowId: r.rowId,
        rowIndex: r.rowIndex,
        idempotencyKey: r.idempotencyKey,
        payloadChecksum: r.payloadChecksum,
      })),
    };
    const batchHashRes = computeCanonicalPayloadSha256Hex(batchFingerprint);
    if (!batchHashRes.ok) {
      return failPreview(
        'FAILED_INPUT',
        request,
        [
          makeError(
            PartyCsvErrorCode.CanonicalValidationFailed,
            'CANONICAL_VALIDATION',
            'CRITICAL',
            'batch',
            `Canonical batch checksum computation failed: ${batchHashRes.reason}`,
            null,
          ),
        ],
        globalPolicies,
        {
          hasUtf8Bom: parsed.hasUtf8Bom,
          rawHeaders: headerResult.rawHeaders,
          normalizedHeaders: headerResult.normalizedHeaders,
          sourceRecordCount: dataRecords.length,
        },
      );
    }

    const batchRecord: PartyImportBatchRecord = {
      batchId: request.batchId,
      tenantId: request.tenantId,
      sourceSystem: request.sourceSystem,
      idempotencyKey: request.idempotencyKey,
      batchChecksum: batchHashRes.hash,
      submittedByActorId: request.actor.actorId,
      submittedByActorKind: request.actor.actorKind,
      submittedAtIso: request.submittedAtIso,
      requestedCommitMode: 'unspecified',
      claimsCommitPolicyRatified: false,
      rows: canonicalRows,
      nonClaims: PARTY_IMPORT_OFFLINE_NON_CLAIMS,
    };

    const batchEval = evaluatePartyImportBatch({
      batch: batchRecord,
      priorBatchKeys: request.priorBatchKeys ?? [],
      existingExternalRefKeys: request.existingExternalRefKeys ?? [],
      existingRowIdempotencyKeys: request.existingRowIdempotencyKeys ?? [],
      requiredPermission,
      actor: request.actor,
      tenantContext: request.tenantContext,
    });

    if (!batchEval.valid || batchEval.value === null) {
      const mapped = batchEval.findings.map((f) =>
        mapCanonicalFinding(f, { recordNumber: 1, startLine: 1, endLine: 1 }),
      );
      return failPreview('FAILED_INPUT', request, [...globalErrors, ...mapped], globalPolicies, {
        hasUtf8Bom: parsed.hasUtf8Bom,
        rawHeaders: headerResult.rawHeaders,
        normalizedHeaders: headerResult.normalizedHeaders,
        sourceRecordCount: dataRecords.length,
      });
    }

    canonicalBatchAssessment = batchEval.value;
    for (let i = 0; i < batchEval.value.rowAssessments.length; i += 1) {
      const a = batchEval.value.rowAssessments[i];
      assessmentByRowIndex.set(a.rowIndex, a);
    }
  }

  // Stage 5: Detect conflicting intra-batch identities/keys (never pick a winner)
  const conflictingRowIndices = new Set<number>();
  const keyGroups = new Map<
    string,
    { rowIndex: number; checksum: string | null; partyId: string | null }[]
  >();

  const registerKey = (
    namespace: string,
    key: string | null,
    rowIndex: number,
    checksum: string | null,
    partyId: string | null,
  ) => {
    if (key === null || key === '') return;
    const composite = `${namespace}\u0000${key}`;
    const group = keyGroups.get(composite);
    if (group) {
      group.push({ rowIndex, checksum, partyId });
    } else {
      keyGroups.set(composite, [{ rowIndex, checksum, partyId }]);
    }
  };

  for (let i = 0; i < extractedRows.length; i += 1) {
    const r = extractedRows[i];
    if (r.structuralError !== null || r.canonicalRow === null || r.normalizedValues === null) {
      continue;
    }
    const assessment = assessmentByRowIndex.get(r.rowIndex);
    if (
      assessment &&
      (assessment.classification === 'CROSS_TENANT_REJECTED' ||
        assessment.classification === 'INVALID_QUARANTINED')
    ) {
      continue;
    }
    if (r.preCanonicalIssues.length > 0) {
      continue;
    }
    registerKey(
      'rowId',
      r.normalizedValues.rowId,
      r.rowIndex,
      r.canonicalChecksum,
      r.normalizedValues.existingPartyId,
    );
    registerKey(
      'idempotencyKey',
      r.normalizedValues.idempotencyKey,
      r.rowIndex,
      r.canonicalChecksum,
      r.normalizedValues.existingPartyId,
    );
    registerKey(
      'externalRefKey',
      r.normalizedValues.existingExternalRefKey,
      r.rowIndex,
      r.canonicalChecksum,
      r.normalizedValues.existingPartyId,
    );
    if (r.normalizedValues.rawExternalCode !== null) {
      const extKey = `${r.normalizedValues.sourceSystem ?? request.sourceSystem}:${r.normalizedValues.identifierType ?? '*'}:${r.normalizedValues.rawExternalCode}`;
      registerKey(
        'structuredExt',
        extKey,
        r.rowIndex,
        r.canonicalChecksum,
        r.normalizedValues.existingPartyId,
      );
    }
  }

  for (const group of keyGroups.values()) {
    if (group.length < 2) continue;
    const first = group[0];
    let hasConflict = false;
    for (let j = 1; j < group.length; j += 1) {
      if (
        group[j].checksum !== first.checksum ||
        group[j].partyId !== first.partyId
      ) {
        hasConflict = true;
        break;
      }
    }
    if (hasConflict) {
      for (let j = 0; j < group.length; j += 1) {
        conflictingRowIndices.add(group[j].rowIndex);
      }
    }
  }

  // Stage 6: Mutually exclusive classification & count reconciliation in input order
  const rowOutcomes: PartyCsvPreviewRowOutcome[] = [];
  let validCandidateCount = 0;
  let structurallyInvalidCount = 0;
  let canonicallyInvalidCount = 0;
  let duplicateCandidateCount = 0;
  let conflictManualReviewCount = 0;
  let crossTenantRejectedCount = 0;
  let unresolvedExternalMappingCount = 0;
  let ambiguousIdentityOrMappingCount = 0;

  for (let i = 0; i < extractedRows.length; i += 1) {
    const r = extractedRows[i];
    const rowIssues: PartyCsvError[] = [];
    const rowPolicies: PartyCsvPolicyIndicator[] = [];

    if (r.structuralError !== null) {
      structurallyInvalidCount += 1;
      rowOutcomes.push({
        rowIndex: r.rowIndex,
        sourceLocation: r.sourceLocation,
        classification: 'STRUCTURALLY_INVALID',
        rawFields: r.rawFields,
        rawValues: r.rawValues,
        normalizedValues: null,
        canonicalClassification: null,
        canonicalAssessment: null,
        mappingResolution: {
          status: 'NOT_APPLICABLE',
          referenceKey: null,
          matchedMappingIds: [],
          matchedPartyIds: [],
          reason: null,
        },
        issues: [r.structuralError],
        policyIndicators: [],
      });
      continue;
    }

    const assessment = assessmentByRowIndex.get(r.rowIndex) ?? null;
    const canonicalClassification: PartyImportRowClassification | null =
      assessment ? assessment.classification : null;

    rowIssues.push(...r.preCanonicalIssues);
    if (assessment) {
      for (let f = 0; f < assessment.findings.length; f += 1) {
        rowIssues.push(mapCanonicalFinding(assessment.findings[f], r.sourceLocation));
      }
    }

    // Mapping resolution (skip echoing details for cross-tenant rows)
    const mappingRes =
      canonicalClassification === 'CROSS_TENANT_REJECTED'
        ? {
            resolution: {
              status: 'NOT_APPLICABLE' as const,
              referenceKey: null,
              matchedMappingIds: [],
              matchedPartyIds: [],
              reason: 'CROSS_TENANT_ROW_REJECTED',
            },
            issues: [],
            policies: [],
          }
        : resolveExternalMappingForRow(
            r,
            request.sourceSystem,
            hasRegistry,
            validMappings,
          );

    rowIssues.push(...mappingRes.issues);
    rowPolicies.push(...mappingRes.policies);

    const hasIntraBatchConflict = conflictingRowIndices.has(r.rowIndex);
    if (hasIntraBatchConflict) {
      rowIssues.push(
        makeError(
          PartyCsvErrorCode.IntraBatchIdentityConflict,
          'MAPPING_RESOLUTION',
          'ERROR',
          'identity',
          'Conflicting rows in this CSV share an identifier or external reference with different payloads or Party IDs; no winner was chosen.',
          r.sourceLocation,
        ),
      );
      rowPolicies.push(POLICY_DUP_PRECEDENCE);
    }

    // Strict mutually exclusive precedence (failures never downgraded to valid)
    let classification: PartyCsvPreviewRowClassification;
    if (canonicalClassification === 'CROSS_TENANT_REJECTED') {
      classification = 'CROSS_TENANT_REJECTED';
      crossTenantRejectedCount += 1;
    } else if (
      canonicalClassification === 'INVALID_QUARANTINED' ||
      r.preCanonicalIssues.length > 0
    ) {
      classification = 'CANONICALLY_INVALID';
      canonicallyInvalidCount += 1;
    } else if (canonicalClassification === 'CONFLICT_MANUAL_REVIEW') {
      classification = 'CONFLICT_MANUAL_REVIEW';
      conflictManualReviewCount += 1;
    } else if (
      hasIntraBatchConflict ||
      mappingRes.resolution.status === 'AMBIGUOUS'
    ) {
      classification = 'AMBIGUOUS_IDENTITY_OR_MAPPING';
      ambiguousIdentityOrMappingCount += 1;
    } else if (mappingRes.resolution.status === 'UNRESOLVED') {
      classification = 'UNRESOLVED_EXTERNAL_MAPPING';
      unresolvedExternalMappingCount += 1;
    } else if (canonicalClassification === 'DUPLICATE_QUARANTINED') {
      classification = 'DUPLICATE_CANDIDATE';
      duplicateCandidateCount += 1;
    } else {
      classification = 'VALID_CANDIDATE';
      validCandidateCount += 1;
    }

    globalPolicies.push(...rowPolicies);

    rowOutcomes.push({
      rowIndex: r.rowIndex,
      sourceLocation: r.sourceLocation,
      classification,
      rawFields: r.rawFields,
      rawValues: r.rawValues,
      normalizedValues: r.normalizedValues,
      canonicalClassification,
      canonicalAssessment: assessment,
      mappingResolution: mappingRes.resolution,
      issues: rowIssues,
      policyIndicators: dedupePolicies(rowPolicies),
    });
  }

  const processedRowCount =
    validCandidateCount +
    structurallyInvalidCount +
    canonicallyInvalidCount +
    duplicateCandidateCount +
    conflictManualReviewCount +
    crossTenantRejectedCount +
    unresolvedExternalMappingCount +
    ambiguousIdentityOrMappingCount;

  const counts: PartyCsvPreviewCounts = {
    sourceRecordCount: dataRecords.length,
    processedRowCount,
    validCandidateCount,
    structurallyInvalidCount,
    canonicallyInvalidCount,
    duplicateCandidateCount,
    conflictManualReviewCount,
    crossTenantRejectedCount,
    unresolvedExternalMappingCount,
    ambiguousIdentityOrMappingCount,
  };

  const status: PartyCsvPreviewStatus =
    validCandidateCount === processedRowCount
      ? 'PREVIEW_READY'
      : 'PREVIEW_REQUIRES_ACTION';

  return deepFreeze({
    contractVersion: PARTY_CSV_IMPORT_PREVIEW_VERSION,
    p516ContractVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
    status,
    batchId: request.batchId,
    tenantId: request.tenantId,
    hasUtf8Bom: parsed.hasUtf8Bom,
    rawHeaders: headerResult.rawHeaders,
    normalizedHeaders: headerResult.normalizedHeaders,
    counts,
    rows: rowOutcomes,
    canonicalBatchAssessment,
    errors: globalErrors,
    unresolvedPolicies: dedupePolicies(globalPolicies),
    nonClaims: PARTY_CSV_IMPORT_PREVIEW_NON_CLAIMS,
  });
}

// Re-export type guard convenience for callers checking Identifier type
export type { PartyExternalIdentifierType };
